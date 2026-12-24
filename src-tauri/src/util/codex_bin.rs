//! Locating the Codex CLI (`codex`), the program behind a ChatGPT account's chat.
//!
//! Same shape as `agy_bin` and the same reason: a GUI-launched app does not inherit the user's
//! shell PATH, and on Windows an npm install leaves a `codex.cmd` shim that may sit in a folder
//! (an nvm version folder) that PATH never names. Resolution order, cheapest first:
//! 1. `CC_CODEX_BIN`, an explicit full path, wins over everything.
//! 2. `which::which("codex")`, which on Windows resolves `codex.cmd` through PATHEXT. The FULL
//!    path is returned (not the bare name), because the launcher needs the extension to know a
//!    `.cmd` must go through `cmd.exe`.
//! 3. Fixed install locations (`fixed_candidates`): npm's global folder, each nvm version folder
//!    (newest first) on Windows; the usual per-user and Homebrew prefixes elsewhere.
//! 4. Unix only: the user's login shell (`command -v codex`), through the probe `claude_bin`
//!    already owns.
//!
//! There is no version lookup here and nothing is run: the locator only names the program.

use std::ffi::OsString;
use std::path::{Path, PathBuf};

use super::claude_bin::{first_existing, run_shell_command};

/// Escape hatch: full path to `codex`, honored ahead of every other lookup. It is also in the
/// child env allowlist so a test rig can name the fake the same way.
pub const BIN_ENV: &str = "CC_CODEX_BIN";

/// The `codex` CLI could not be located; carries what was searched.
#[derive(Debug, Clone)]
pub struct NotFound {
    searched: Vec<PathBuf>,
    shell_probed: bool,
}

impl std::fmt::Display for NotFound {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "codex (the Codex CLI) not found. Searched PATH")?;
        if self.shell_probed {
            write!(f, ", your login shell")?;
        }
        for p in &self.searched {
            write!(f, ", {}", p.display())?;
        }
        write!(f, ". Install Codex, or set {BIN_ENV} to the full path of codex, then restart {}.", crate::util::APP_NAME)
    }
}

impl std::error::Error for NotFound {}

/// Where an npm-installed Codex may sit under an nvm root (`<root>/v22.13.0/codex.cmd`), newest
/// version name first. Empty for a missing or unreadable root.
fn nvm_candidates(root: &Path) -> Vec<PathBuf> {
    let Ok(read) = std::fs::read_dir(root) else { return Vec::new() };
    let mut dirs: Vec<PathBuf> = read.flatten().map(|e| e.path()).filter(|p| p.is_dir() && p.file_name().is_some_and(|n| n.to_string_lossy().starts_with('v'))).collect();
    // A plain descending name sort puts v22 before v8; good enough to prefer a recent one, and
    // the first existing file wins either way.
    dirs.sort_by(|a, b| b.file_name().cmp(&a.file_name()));
    dirs.into_iter().map(|d| d.join(if cfg!(windows) { "codex.cmd" } else { "bin/codex" })).collect()
}

/// Fixed install locations checked when the PATH lookup fails. Every input is a parameter so a
/// test names them instead of reading the env.
fn fixed_candidates(home: Option<&Path>, appdata: Option<&Path>, nvm_root: Option<&Path>) -> Vec<PathBuf> {
    let mut v = Vec::new();
    #[cfg(windows)]
    {
        let _ = home;
        if let Some(a) = appdata {
            v.push(a.join("npm").join("codex.cmd"));
        }
        if let Some(r) = nvm_root {
            v.extend(nvm_candidates(r));
        }
    }
    #[cfg(not(windows))]
    {
        let _ = (appdata, nvm_root);
        if let Some(h) = home {
            v.push(h.join(".local/bin/codex"));
            v.push(h.join(".npm-global/bin/codex"));
        }
        v.push(PathBuf::from("/opt/homebrew/bin/codex"));
        v.push(PathBuf::from("/usr/local/bin/codex"));
        v.push(PathBuf::from("/usr/bin/codex"));
    }
    v
}

/// One `$SHELL <flags> 'command -v codex'` attempt. Windows has no login shell to ask.
fn login_shell_probe() -> Option<PathBuf> {
    if cfg!(windows) {
        return None;
    }
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".to_string());
    ["-lic", "-lc", "-ic", "-c"].iter().find_map(|flags| run_shell_command(&shell, &[flags, "command -v codex"]))
}

/// The lookup order, with every input a parameter so the order is testable. `on_path` is what
/// PATH resolves `codex` to, if anything.
fn search_with(
    override_bin: Option<OsString>,
    on_path: Option<PathBuf>,
    home: Option<&Path>,
    appdata: Option<&Path>,
    nvm_root: Option<&Path>,
    shell_probe: &dyn Fn() -> Option<PathBuf>,
) -> Result<PathBuf, NotFound> {
    if let Some(over) = override_bin {
        let p = PathBuf::from(&over);
        if p.is_file() {
            return Ok(p);
        }
        log::warn!("codex_bin: {BIN_ENV} is set to {} but that is not a file", p.display());
    }
    if let Some(p) = on_path {
        return Ok(p);
    }
    let candidates = fixed_candidates(home, appdata, nvm_root);
    if let Some(p) = first_existing(&candidates) {
        return Ok(p);
    }
    if let Some(p) = shell_probe() {
        return Ok(p);
    }
    Err(NotFound { searched: candidates, shell_probed: cfg!(not(windows)) })
}

/// The program to launch, or a `NotFound` naming what was tried. Not cached: installing Codex
/// and then adding the account must work without a restart.
pub fn resolve() -> Result<PathBuf, NotFound> {
    let appdata = std::env::var_os("APPDATA").map(PathBuf::from);
    let local = std::env::var_os("LOCALAPPDATA").map(PathBuf::from);
    // `NVM_HOME` is nvm-windows' own variable; its default root is under the local app data.
    let nvm = std::env::var_os("NVM_HOME").map(PathBuf::from).or_else(|| local.as_ref().map(|l| l.join("nvm")));
    search_with(std::env::var_os(BIN_ENV), which::which("codex").ok(), dirs::home_dir().as_deref(), appdata.as_deref(), nvm.as_deref(), &login_shell_probe)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn no_shell() -> Option<PathBuf> {
        None
    }

    #[test]
    fn the_override_env_wins_over_path_and_the_fixed_locations() {
        let dir = tempfile::tempdir().unwrap();
        let real = dir.path().join("my-codex");
        std::fs::write(&real, b"x").unwrap();
        let got = search_with(Some(real.clone().into_os_string()), Some(PathBuf::from("/bin/codex")), None, None, None, &no_shell).unwrap();
        assert_eq!(got, real);
    }

    #[test]
    fn an_override_that_is_not_a_file_falls_through_to_path() {
        let dir = tempfile::tempdir().unwrap();
        let missing = dir.path().join("nope");
        let got = search_with(Some(missing.into_os_string()), Some(PathBuf::from("/bin/codex")), None, None, None, &no_shell).unwrap();
        assert_eq!(got, PathBuf::from("/bin/codex"));
    }

    #[test]
    fn a_path_hit_keeps_the_full_path_so_the_launcher_sees_the_extension() {
        let on_path = PathBuf::from("C:/npm/codex.cmd");
        assert_eq!(search_with(None, Some(on_path.clone()), None, None, None, &no_shell).unwrap(), on_path);
    }

    #[test]
    fn the_fixed_location_is_used_when_path_has_no_codex() {
        let dir = tempfile::tempdir().unwrap();
        #[cfg(windows)]
        let (home, appdata, want) = {
            let appdata = dir.path().to_path_buf();
            let want = appdata.join("npm").join("codex.cmd");
            std::fs::create_dir_all(want.parent().unwrap()).unwrap();
            (None::<PathBuf>, Some(appdata), want)
        };
        #[cfg(not(windows))]
        let (home, appdata, want) = {
            let home = dir.path().to_path_buf();
            let want = home.join(".local/bin/codex");
            std::fs::create_dir_all(want.parent().unwrap()).unwrap();
            (Some(home), None::<PathBuf>, want)
        };
        std::fs::write(&want, b"x").unwrap();
        let got = search_with(None, None, home.as_deref(), appdata.as_deref(), None, &no_shell).unwrap();
        assert_eq!(got, want);
    }

    /// nvm puts an npm global in the version folder, which PATH need not name.
    #[cfg(windows)]
    #[test]
    fn an_nvm_version_folder_is_searched_newest_name_first() {
        let root = tempfile::tempdir().unwrap();
        for v in ["v18.0.0", "v22.13.0"] {
            std::fs::create_dir_all(root.path().join(v)).unwrap();
            std::fs::write(root.path().join(v).join("codex.cmd"), b"x").unwrap();
        }
        std::fs::create_dir_all(root.path().join("settings")).unwrap();
        let got = search_with(None, None, None, None, Some(root.path()), &no_shell).unwrap();
        assert_eq!(got, root.path().join("v22.13.0").join("codex.cmd"));
    }

    #[test]
    fn the_login_shell_probe_is_the_last_resort() {
        let dir = tempfile::tempdir().unwrap();
        let found = dir.path().join("codex-from-shell");
        let probe = || Some(found.clone());
        let got = search_with(None, None, Some(dir.path()), Some(dir.path()), Some(dir.path()), &probe).unwrap();
        assert_eq!(got, found);
    }

    #[test]
    fn nothing_found_names_the_override_and_what_was_searched() {
        let dir = tempfile::tempdir().unwrap();
        let err = search_with(None, None, Some(dir.path()), Some(dir.path()), Some(dir.path()), &no_shell).unwrap_err();
        let msg = err.to_string();
        assert!(msg.contains(BIN_ENV), "the escape hatch must be discoverable from the error: {msg}");
        assert!(msg.contains("codex"), "{msg}");
    }
}
