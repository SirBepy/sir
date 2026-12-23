//! The disk budget of a repo's worktrees (R4 of docs/design/worktree-storage/plan.md):
//! what they really weigh, how many trees a project may keep, and the "Clean up now" pass.
//!
//! - [`measure`] adds up REAL bytes: a file reached through several hardlinks (the
//!   `node_modules` links, the shared build base) is counted once, and a link into a folder
//!   outside the measured one is told apart from a file the folder alone holds.
//! - [`sweep_over_cap`] removes the oldest idle trees of a project that has more live trees than
//!   its cap (`ProjectConfig.sub_tree_cap`, 4 when unset, 0 for none; a repo no project owns has
//!   none). It only ever takes the same trees the age sweep may (`remove_idle_tree`): merged,
//!   clean, finished for at least an hour, used by no chat, and never while the daemon's tree
//!   removal is switched off (`sub_tree_idle_hours` 0). A tree that holds work or is running keeps counting against the cap and stays.
//! - [`clean_up_now`] is the button: the age sweep, the cap sweep and the build-folder sweep for
//!   one repo, reporting the bytes they freed.

use super::*;
use std::collections::HashMap;

/// How many trees a project keeps when it set no number.
pub(super) const TREE_CAP_DEFAULT: u32 = 4;

/// What a folder weighs on disk.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub(in crate::daemon::subchats) struct Measure {
    /// Bytes of every file under the folder, each file counted once however many links
    /// reach it: what the folder pins on disk.
    pub(in crate::daemon::subchats) real_bytes: u64,
    /// The part of [`Self::real_bytes`] whose every link lies inside the folder, so deleting
    /// the folder gives it back. A file also linked from outside (the shared build base, the
    /// main checkout's `node_modules`) is not in it.
    pub(in crate::daemon::subchats) exclusive_bytes: u64,
    pub(in crate::daemon::subchats) files: u64,
}

/// A file's identity on its volume, the same for every hardlink to it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
struct FileId(u64, u64);

#[cfg(unix)]
fn file_id(_path: &Path, meta: &std::fs::Metadata) -> Option<(FileId, u64)> {
    use std::os::unix::fs::MetadataExt;
    Some((FileId(meta.dev(), meta.ino()), meta.nlink()))
}

/// Windows has no stable std call for a file's link count or index, so the handle is asked
/// directly. The handle is opened with no access at all, which a file another process holds
/// open still allows, and with backup semantics so it never fails on a directory-like entry.
#[cfg(windows)]
fn file_id(path: &Path, _meta: &std::fs::Metadata) -> Option<(FileId, u64)> {
    use std::os::windows::fs::OpenOptionsExt;
    use std::os::windows::io::AsRawHandle;

    #[repr(C)]
    struct FileTime {
        low: u32,
        high: u32,
    }
    #[repr(C)]
    struct ByHandleFileInformation {
        attributes: u32,
        created: FileTime,
        accessed: FileTime,
        written: FileTime,
        volume_serial: u32,
        size_high: u32,
        size_low: u32,
        links: u32,
        index_high: u32,
        index_low: u32,
    }
    extern "system" {
        fn GetFileInformationByHandle(handle: *mut std::ffi::c_void, info: *mut ByHandleFileInformation) -> i32;
    }
    const FILE_SHARE_ALL: u32 = 0x1 | 0x2 | 0x4;
    const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x0200_0000;
    let file = std::fs::OpenOptions::new().access_mode(0).share_mode(FILE_SHARE_ALL).custom_flags(FILE_FLAG_BACKUP_SEMANTICS).open(path).ok()?;
    let mut info = std::mem::MaybeUninit::<ByHandleFileInformation>::zeroed();
    // SAFETY: `info` is a zeroed out-struct of the layout the call fills, and the handle
    // stays open (owned by `file`) for the whole call.
    let ok = unsafe { GetFileInformationByHandle(file.as_raw_handle().cast(), info.as_mut_ptr()) };
    if ok == 0 {
        return None;
    }
    // SAFETY: the call returned success, so it filled the struct.
    let info = unsafe { info.assume_init() };
    Some((FileId(u64::from(info.volume_serial), (u64::from(info.index_high) << 32) | u64::from(info.index_low)), u64::from(info.links)))
}

/// How many hardlinks reach the file at `path` (1 for a file nothing else shares), `None` when the OS
/// would not say. A file with more than one is shared with the build base or another folder.
pub(in crate::daemon::subchats) fn link_count(path: &Path) -> Option<u64> {
    let meta = std::fs::symlink_metadata(path).ok()?;
    file_id(path, &meta).map(|(_, links)| links)
}

/// What `dir` weighs, links to folders never followed. Blocking: a build folder is hundreds
/// of thousands of files and each one is opened on Windows, so only a blocking thread calls it
/// (the sweep thread, or `spawn_blocking` in the RPC method).
pub(in crate::daemon::subchats) fn measure(dir: &Path) -> Measure {
    // Per file identity: its size, the links it has in total, and how many of them were met here.
    let mut seen: HashMap<FileId, (u64, u64, u64)> = HashMap::new();
    let mut unidentified = 0u64;
    let mut files = 0u64;
    let mut stack = vec![dir.to_path_buf()];
    while let Some(d) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&d) else { continue };
        for entry in entries.flatten() {
            let Ok(meta) = entry.metadata() else { continue };
            if is_link(&meta) {
                continue;
            }
            if meta.is_dir() {
                stack.push(entry.path());
                continue;
            }
            files += 1;
            match file_id(&entry.path(), &meta) {
                Some((id, links)) => {
                    let slot = seen.entry(id).or_insert((meta.len(), links.max(1), 0));
                    slot.2 += 1;
                }
                // A file the OS would not describe adds to what the folder weighs but never to
                // what deleting it gives back, so "freed" never over-claims.
                None => unidentified += meta.len(),
            }
        }
    }
    let mut m = Measure { real_bytes: unidentified, exclusive_bytes: 0, files };
    for (len, links, met) in seen.into_values() {
        m.real_bytes += len;
        if met >= links {
            m.exclusive_bytes += len;
        }
    }
    m
}

/// The `.claude/worktrees` folder a repo's sub trees live under.
fn worktrees_dir(repo: &str) -> PathBuf {
    Path::new(repo).join(WORKTREES_DIR)
}

/// How long a sub must have been finished before the cap may take its tree: a sub Joe just
/// saw finish is likely to get a reply, and a continue would rebuild the tree at once.
const CAP_GRACE: Duration = Duration::from_secs(3600);

/// How many trees `repo` keeps: `None` when its project turned the cap off, and when no
/// project owns the repo (a cap is a project setting, so a repo with no project has none).
pub(super) fn tree_cap(state: &DaemonState, repo: &str) -> Option<usize> {
    let projects = state.settings.snapshot().effective_projects();
    crate::settings::identity::resolve_project_id(&projects, Path::new(repo))?;
    match crate::settings::identity::resolve_sub_tree_cap(&projects, Path::new(repo)) {
        Some(0) => None,
        Some(n) => Some(n as usize),
        None => Some(TREE_CAP_DEFAULT as usize),
    }
}

/// Removes the oldest idle trees of every repo that holds more live trees than its cap
/// (`only_repo` limits it to one), and returns how many went. A live tree is any worktree a
/// sub row names that still exists, ended or not; only a finished open sub that
/// [`remove_idle_tree`] accepts is ever removed, so work and running chats stay even when
/// that leaves a repo over its cap.
pub(super) fn sweep_over_cap(state: &DaemonState, data_root: &Path, now: chrono::DateTime<chrono::Utc>, only_repo: Option<&str>) -> u32 {
    struct Live {
        id: String,
        info: WorktreeInfo,
        open: bool,
    }
    // Tree removal turned off for the whole daemon stays off, the cap included.
    if tree_idle_age(state).is_none() {
        return 0;
    }
    let mut by_repo: HashMap<String, Vec<Live>> = HashMap::new();
    let mut seen_trees = std::collections::HashSet::new();
    for row in state.registry.list() {
        if row.subchat_of.is_none() {
            continue;
        }
        let Some(info) = info_of(&row.session_id) else { continue };
        if only_repo.is_some_and(|repo| path_key(&info.repo) != path_key(repo)) || !Path::new(&info.path).join(".git").exists() {
            continue;
        }
        if !seen_trees.insert(path_key(&info.path)) {
            continue;
        }
        by_repo.entry(path_key(&info.repo)).or_default().push(Live { id: row.session_id.clone(), info, open: row.ended_at.is_none() });
    }
    let mut removed = 0;
    for trees in by_repo.into_values() {
        let Some(cap) = tree_cap(state, &trees[0].info.repo) else { continue };
        let mut live = trees.len();
        if live <= cap {
            continue;
        }
        let mut candidates: Vec<(chrono::DateTime<chrono::FixedOffset>, &Live)> = trees
            .iter()
            .filter(|t| t.open)
            .filter_map(|t| {
                let record = super::super::finish::read_record_in(data_root, &t.id)?;
                Some((chrono::DateTime::parse_from_rfc3339(&record.finished_at).ok()?, t))
            })
            .collect();
        candidates.sort_by_key(|(finished, _)| *finished);
        for (_, t) in candidates {
            if live <= cap {
                break;
            }
            if remove_idle_tree(state, data_root, &t.id, &t.info, now, CAP_GRACE) {
                live -= 1;
                removed += 1;
            }
        }
        if live > cap {
            log::info!("subchats: {} has {live} worktrees, over its cap of {cap}: the rest hold work or are in use, so they stay", trees[0].info.repo);
        }
    }
    removed
}

/// What one "Clean up now" did.
#[derive(Debug, Default, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize, ts_rs::TS)]
#[ts(export_to = "../../src/types/ipc.generated.ts")]
pub struct CleanupReport {
    /// Trees removed (branches kept).
    pub removed_trees: u32,
    /// Bytes the folder gave back: files every link of which lay in it, before minus after.
    #[ts(type = "number")]
    pub freed_bytes: u64,
    /// What the repo's worktrees still weigh, each hardlinked file counted once.
    #[ts(type = "number")]
    pub real_bytes: u64,
    /// Trees still on disk.
    pub live_trees: u32,
    /// The project's cap, 0 when it has none.
    pub cap: u32,
}

/// The "Clean up now" pass for `repo`: removes its idle merged trees (the age sweep), then the
/// oldest ones past the cap, then frees the build folders of finished subs, and reports the
/// bytes that gave back. Blocking, and `Err` while another sweep of this daemon runs (the
/// two would work on one folder).
pub fn clean_up_now(state: &Arc<DaemonState>, repo: &str, now: std::time::SystemTime) -> Result<CleanupReport, String> {
    let Some(_slot) = begin_sweep(state) else {
        return Err("A cleanup is already running. Try again in a moment.".into());
    };
    let data = crate::settings::paths::data_dir().map_err(|e| format!("could not read the data folder: {e}"))?;
    let root = worktrees_dir(repo);
    let before = measure(&root);
    let utc = chrono::DateTime::<chrono::Utc>::from(now);
    let mut removed = sweep_idle_trees_in(state, &data, utc, Some(repo));
    removed += sweep_over_cap(state, &data, utc, Some(repo));
    sweep_targets(state, std::slice::from_ref(&root), now);
    let after = measure(&root);
    let live_trees = state
        .registry
        .list()
        .into_iter()
        .filter(|i| i.subchat_of.is_some())
        .filter_map(|i| info_of(&i.session_id))
        .filter(|info| path_key(&info.repo) == path_key(repo) && Path::new(&info.path).join(".git").exists())
        .map(|info| path_key(&info.path))
        .collect::<std::collections::HashSet<_>>()
        .len();
    Ok(CleanupReport {
        removed_trees: removed,
        freed_bytes: before.exclusive_bytes.saturating_sub(after.exclusive_bytes),
        real_bytes: after.real_bytes,
        live_trees: live_trees as u32,
        cap: tree_cap(state, repo).map_or(0, |c| c as u32),
    })
}
