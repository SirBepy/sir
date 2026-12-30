//! `FileStore`: the hub as plain files in a folder. Nothing outside this file touches a hub
//! path; every other consumer takes a [`Hub`] value, so a database store later (round R6)
//! replaces this file and nothing else.
//!
//! ```text
//! <hub>/hub.json                 schema version, providers on, where the hooks were imported from
//! <hub>/hooks/hooks.json         the hook list
//! <hub>/hooks/scripts/*          byte-for-byte copies of the scripts, never rewritten by the app
//! <hub>/.hub-import/base.json    sha256 of every imported file, for a later three-way re-import
//! <hub>/NOT-ENFORCED.<provider>.md   generated
//! ```

use std::collections::BTreeMap;
use std::io;
use std::path::{Component, Path, PathBuf};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::entry::HookEntry;

const SCHEMA: u32 = 1;

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct HubConfig {
    #[serde(default)]
    pub version: u32,
    /// Provider ids the hub serves.
    #[serde(default)]
    pub providers: Vec<String>,
    /// The folder the hooks were imported from, for the report; never read as a source again.
    #[serde(default)]
    pub imported_from: String,
}

/// What the hook list on disk was.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HooksState {
    /// No `hooks.json` yet: the hub was never imported.
    Missing,
    Present,
    /// The file was there and did not parse; a copy is kept as `hooks.json.bad`.
    Unreadable,
}

/// The in-memory hub every writer, runner and importer takes.
#[derive(Clone, Debug)]
pub struct Hub {
    pub config: HubConfig,
    pub hooks: Vec<HookEntry>,
    pub hooks_state: HooksState,
    /// Import base: relative path to the sha256 of the source file it was copied from.
    pub base: BTreeMap<String, String>,
}

/// One file of `hooks/scripts`.
#[derive(Clone, Debug)]
pub struct Script {
    /// Relative to `hooks/scripts`, forward slashes.
    pub rel: String,
    pub bytes: Vec<u8>,
}

/// A change handed to [`HubStore::save`]; every part is optional.
#[derive(Clone, Debug, Default)]
pub struct HubChange {
    pub config: Option<HubConfig>,
    pub hooks: Option<Vec<HookEntry>>,
    pub scripts: Vec<Script>,
    pub base: Option<BTreeMap<String, String>>,
    /// Generated top-level files (`NOT-ENFORCED.antigravity.md`): name and text.
    pub generated: Vec<(String, String)>,
}

pub trait HubStore {
    fn load(&self) -> Hub;
    fn save(&self, change: &HubChange) -> io::Result<()>;
    /// Changes whenever the hook list, the config or the import base does.
    fn revision(&self) -> String;
    /// What `{{HUB}}` resolves to on this machine.
    fn hub_ref(&self) -> String;
}

pub struct FileStore {
    root: PathBuf,
}

impl FileStore {
    pub fn new(root: impl Into<PathBuf>) -> FileStore {
        FileStore { root: root.into() }
    }

    fn hooks_json(&self) -> PathBuf {
        self.root.join("hooks").join("hooks.json")
    }

    fn base_json(&self) -> PathBuf {
        self.root.join(".hub-import").join("base.json")
    }

    fn config_json(&self) -> PathBuf {
        self.root.join("hub.json")
    }

    /// `hooks.json.bad`, then `.bad.1`, ...: an earlier copy is never overwritten.
    fn keep_bad(&self, path: &Path) {
        let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("file").to_string();
        // The same unreadable bytes are kept once: a chat start that finds the file still broken
        // (no settings.json to re-import from) must not add a copy every time.
        if let (Ok(now), Ok(dir)) = (std::fs::read(path), path.parent().map_or(Err(io::ErrorKind::NotFound), |p| std::fs::read_dir(p).map_err(|e| e.kind()))) {
            let same = dir.flatten().any(|e| {
                let n = e.file_name().to_string_lossy().into_owned();
                n.starts_with(&format!("{name}.bad")) && std::fs::read(e.path()).is_ok_and(|b| b == now)
            });
            if same {
                return;
            }
        }
        let mut target = path.with_file_name(format!("{}.bad", path.file_name().and_then(|n| n.to_str()).unwrap_or("file")));
        let mut n = 0;
        while target.exists() {
            n += 1;
            target = path.with_file_name(format!("{}.bad.{n}", path.file_name().and_then(|f| f.to_str()).unwrap_or("file")));
        }
        if let Err(e) = std::fs::copy(path, &target) {
            log::error!("hub: cannot keep a copy of the unreadable {} as {}: {e}", path.display(), target.display());
        }
    }

    fn read_json<T: for<'de> Deserialize<'de>>(&self, path: &Path) -> Result<Option<T>, ()> {
        let text = match std::fs::read_to_string(path) {
            Ok(t) => t,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(e) => {
                log::error!("hub: cannot read {}: {e}", path.display());
                return Err(());
            }
        };
        match serde_json::from_str(&text) {
            Ok(v) => Ok(Some(v)),
            Err(e) => {
                log::error!("hub: {} does not parse ({e}); a copy is kept as .bad", path.display());
                self.keep_bad(path);
                Err(())
            }
        }
    }
}

#[derive(Serialize, Deserialize)]
struct HooksFile {
    #[serde(default)]
    version: u32,
    #[serde(default)]
    hooks: Vec<HookEntry>,
}

/// Temp file in the same folder, then rename: a reader never sees half a file.
fn write_atomic(path: &Path, bytes: &[u8]) -> io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    // Unique per process AND per call: two chats start together on one hub, and a shared
    // temp name would let one rename the other's half-written file into place (an empty
    // guard script exits 0, which allows the call). The full file name is kept, so `x.py`
    // and `x.sh` never share a temp file either.
    static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let seq = SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("file");
    let tmp = path.with_file_name(format!(".{name}.{}.{seq}.tmp", std::process::id()));
    // A failed write (disk full) leaves a partial temp file; the names are unique, so they
    // would pile up if not removed here.
    std::fs::write(&tmp, bytes)
        .and_then(|()| rename_retrying(|| std::fs::rename(&tmp, path), RENAME_TRIES, RENAME_WAIT))
        .inspect_err(|_| {
            let _ = std::fs::remove_file(&tmp);
        })
}

const RENAME_TRIES: u32 = 40;
const RENAME_WAIT: std::time::Duration = std::time::Duration::from_millis(5);

/// On Windows a rename over a file that another writer (or a scanner) has open is refused
/// with Access denied for a moment; the next try goes through. Any other error is final.
pub(super) fn rename_retrying(mut rename: impl FnMut() -> io::Result<()>, tries: u32, wait: std::time::Duration) -> io::Result<()> {
    let mut left = tries;
    loop {
        match rename() {
            Err(e) if e.kind() == io::ErrorKind::PermissionDenied && left > 1 => {
                left -= 1;
                std::thread::sleep(wait);
            }
            other => return other,
        }
    }
}

/// A relative path that stays inside its folder.
fn is_inside(rel: &str) -> bool {
    let p = Path::new(rel);
    !rel.is_empty() && p.components().all(|c| matches!(c, Component::Normal(_)))
}

impl HubStore for FileStore {
    fn load(&self) -> Hub {
        let config = self.read_json::<HubConfig>(&self.config_json()).ok().flatten().unwrap_or_default();
        let base = self.read_json::<BTreeMap<String, String>>(&self.base_json()).ok().flatten().unwrap_or_default();
        let (hooks, hooks_state) = match self.read_json::<HooksFile>(&self.hooks_json()) {
            Ok(Some(f)) => (f.hooks, HooksState::Present),
            Ok(None) => (Vec::new(), HooksState::Missing),
            Err(()) => (Vec::new(), HooksState::Unreadable),
        };
        Hub { config, hooks, hooks_state, base }
    }

    fn save(&self, change: &HubChange) -> io::Result<()> {
        let scripts = self.root.join("hooks").join("scripts");
        for s in &change.scripts {
            if !is_inside(&s.rel) {
                return Err(io::Error::new(io::ErrorKind::InvalidInput, format!("script path {} leaves the hub", s.rel)));
            }
            write_atomic(&scripts.join(&s.rel), &s.bytes)?;
        }
        if let Some(hooks) = &change.hooks {
            let body = serde_json::to_vec_pretty(&HooksFile { version: SCHEMA, hooks: hooks.clone() }).map_err(io::Error::other)?;
            write_atomic(&self.hooks_json(), &body)?;
        }
        if let Some(base) = &change.base {
            write_atomic(&self.base_json(), &serde_json::to_vec_pretty(base).map_err(io::Error::other)?)?;
        }
        let config = match &change.config {
            Some(c) => Some(c.clone()),
            None if !self.config_json().exists() => Some(HubConfig::default()),
            None => None,
        };
        if let Some(mut c) = config {
            c.version = SCHEMA;
            write_atomic(&self.config_json(), &serde_json::to_vec_pretty(&c).map_err(io::Error::other)?)?;
        }
        for (name, text) in &change.generated {
            if !is_inside(name) {
                return Err(io::Error::new(io::ErrorKind::InvalidInput, format!("generated file {name} leaves the hub")));
            }
            write_atomic(&self.root.join(name), text.as_bytes())?;
        }
        Ok(())
    }

    fn revision(&self) -> String {
        let mut h = Sha256::new();
        for p in [self.config_json(), self.hooks_json(), self.base_json()] {
            h.update(std::fs::read(&p).unwrap_or_default());
            h.update([0]);
        }
        h.finalize().iter().take(8).map(|b| format!("{b:02x}")).collect()
    }

    fn hub_ref(&self) -> String {
        super::tokens::slashes(&self.root.to_string_lossy())
    }
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
}
