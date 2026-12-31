//! A worktree sub's private cargo build folder, `sub-<id>/target` beside its
//! tree (`worktree::write_build_config`). Each one recompiles the project's whole
//! dependency tree, 5 to 17GB, and the folder lives as long as the sub's folder:
//! a finished sub keeps its tree until its main chat closes (21 of them held
//! 130GB on 2026-11-15). Two ways it is freed before then:
//!
//! - [`free`] when a sub finishes and its commits landed, called by
//!   `worktree::defer`;
//! - [`sweep_idle`] at daemon start and hourly, for subs the registry says are finished and
//!   for holders no row names (`worktree::holder_is_idle`), once the folder sat unwritten.
//!
//! A third, lighter way keeps the folder and deletes only `debug/incremental`
//! ([`free_incremental`], [`sweep_incremental`]): a sub that finished with its merge
//! blocked, or one idle for a few minutes, loses rustc's cache and keeps the compiled
//! dependencies. `Settings.sub_incremental_cleanup` turns it off.
//!
//! With `Settings.sub_compress_idle_builds` on (Windows only, off by default) an idle sub's
//! folder is not deleted after 3 hours but NTFS-compressed ([`compress_cold`], R7 of
//! docs/design/worktree-storage/plan.md) and kept for `worktree::sweep::COMPRESSED_KEEP` (a week), so a continue
//! skips the full rebuild; [`sweep_idle`] then deletes it as before once it is that old.
//!
//! Only the folder the daemon's own config names is ever deleted: the path is
//! built from a holder that `worktree::holder_of` checked sits under the repo's
//! `.claude/worktrees`, never from anything a chat sent, and a holder without the
//! daemon's `.cargo/config.toml` is left alone (a tree from before holders had one
//! keeps its project's own `target`).

use super::build_base::{self, Promoted};
use super::worktree::{is_link, unlink_reparse_points};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

const TARGET: &str = "target";

/// How deep below the build folder a folder's mtime is read (`target/debug/deps`).
const MTIME_DEPTH: usize = 3;

/// The holder's build folder, if the daemon made this holder and the folder is a
/// real directory (a link is never followed).
fn own_target(holder: &Path) -> Option<PathBuf> {
    if !holder.join(".cargo").join("config.toml").is_file() {
        return None;
    }
    let target = holder.join(TARGET);
    let meta = std::fs::symlink_metadata(&target).ok()?;
    (meta.is_dir() && !is_link(&meta)).then_some(target)
}

/// Bytes of the files under `dir`, links not followed.
pub(super) fn dir_size(dir: &Path) -> u64 {
    let mut total = 0u64;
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
            } else {
                total += meta.len();
            }
        }
    }
    total
}

/// Deletes the holder's build folder and returns the bytes it held, `0` when it
/// has none. The tree and the build config stay, so a sub that is continued
/// builds again into the same place. The bytes are the files' sizes added up, so a
/// seeded folder counts what it shares with the base (`build_base`) as its own.
///
/// Before the folder goes, its third-party dependencies are offered to
/// `build_base::promote`, which hardlinks them into the base when there is none,
/// it is a week old, or it is much smaller than this build: they stay on disk,
/// shared, and new subs start from them.
pub(super) fn free(holder: &Path) -> Result<u64, String> {
    let Some(target) = own_target(holder) else { return Ok(0) };
    match build_base::promote(holder, SystemTime::now()) {
        Ok(Promoted::Made(c)) => log::info!(
            "subchats: made the shared build base from {}: {} compiled files shared ({} bytes), {} small files copied",
            holder.display(),
            c.linked,
            c.linked_bytes,
            c.copied
        ),
        Ok(Promoted::Skipped(why)) => log::debug!("subchats: {} does not become the shared build base: {why}", holder.display()),
        // A base that could not be made never stops the folder from being freed.
        Err(why) => log::warn!("subchats: could not make the shared build base from {}: {why}", holder.display()),
    }
    unlink_reparse_points(&target)?;
    let bytes = dir_size(&target);
    std::fs::remove_dir_all(&target).map_err(|e| format!("its build folder {} could not be deleted: {e}", target.display()))?;
    // A build folder made later is not compressed, so the old pass's mark must not skip its files.
    let _ = std::fs::remove_file(compressed_mark(holder));
    Ok(bytes)
}

/// What [`free_incremental`] did.
#[derive(Debug, PartialEq)]
pub(super) enum Incremental {
    /// The folder went; the bytes it held.
    Freed(u64),
    /// A cargo holds the build folder's lock, so nothing was touched.
    Busy,
    /// The holder has no incremental folder (or is not one the daemon made).
    Absent,
}

/// `target/debug/incremental` of the holder's build folder, when the daemon made the
/// holder and both folders are real directories (a link is never followed).
fn incremental_dir(holder: &Path) -> Option<PathBuf> {
    let debug = own_target(holder)?.join("debug");
    let incremental = debug.join("incremental");
    [&debug, &incremental].iter().all(|p| std::fs::symlink_metadata(p).is_ok_and(|m| m.is_dir() && !is_link(&m))).then_some(incremental)
}

/// Deletes only `target/debug/incremental`: rustc's per-crate incremental cache, about
/// 85 percent of a sub's own build, which a finished sub does not need until it is
/// continued. The compiled dependencies stay, so that next build recompiles the
/// project's own crate (once, without the cache) and nothing else.
///
/// Cargo holds an exclusive lock on `debug/.cargo-lock` for the whole of a build, so
/// the folder is deleted only while this call holds that lock itself: a cargo that is
/// running makes this return [`Incremental::Busy`], and one that starts meanwhile waits
/// for the delete instead of building into a folder going away. Meant to run on a
/// thread of its own, as the folder is gigabytes.
pub(super) fn free_incremental(holder: &Path) -> Result<Incremental, String> {
    let Some(incremental) = incremental_dir(holder) else { return Ok(Incremental::Absent) };
    let lock_path = incremental.with_file_name(".cargo-lock");
    // Dropped (and the lock released) when this function returns.
    let _lock = match std::fs::OpenOptions::new().read(true).write(true).open(&lock_path) {
        Ok(file) => match file.try_lock() {
            Ok(()) => file,
            Err(std::fs::TryLockError::WouldBlock) => return Ok(Incremental::Busy),
            Err(std::fs::TryLockError::Error(e)) => return Err(format!("the build lock {} could not be taken: {e}", lock_path.display())),
        },
        // Cargo creates the lock before it writes an incremental folder and never removes it,
        // so an incremental folder without one is not cargo's: nothing to protect, nothing to
        // delete unlocked.
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Incremental::Absent),
        Err(e) => return Err(format!("the build lock {} could not be opened: {e}", lock_path.display())),
    };
    unlink_reparse_points(&incremental)?;
    let bytes = dir_size(&incremental);
    std::fs::remove_dir_all(&incremental).map_err(|e| format!("its incremental folder {} could not be deleted: {e}", incremental.display()))?;
    Ok(Incremental::Freed(bytes))
}

/// Whether nothing was added to or removed from the build folder's first three
/// levels for `idle_for` before `now`. A build creates files in `deps`,
/// `.fingerprint` and `build`, which moves those folders' mtimes; a clock that
/// cannot be compared counts as not idle.
pub(super) fn quiet_for(target: &Path, now: SystemTime, idle_for: Duration) -> bool {
    let mut newest: Option<SystemTime> = None;
    let mut stack = vec![(target.to_path_buf(), 0usize)];
    while let Some((dir, depth)) = stack.pop() {
        let Ok(modified) = std::fs::metadata(&dir).and_then(|m| m.modified()) else { return false };
        newest = Some(newest.map_or(modified, |n| n.max(modified)));
        if depth >= MTIME_DEPTH {
            continue;
        }
        let Ok(entries) = std::fs::read_dir(&dir) else { continue };
        for entry in entries.flatten() {
            let Ok(meta) = entry.metadata() else { continue };
            if meta.is_dir() && !is_link(&meta) {
                stack.push((entry.path(), depth + 1));
            }
        }
    }
    newest.and_then(|n| now.duration_since(n).ok()).is_some_and(|quiet| quiet >= idle_for)
}

#[derive(Debug, Default, PartialEq)]
pub struct Swept {
    /// Bytes in every build folder found, before anything was deleted.
    pub total: u64,
    /// Bytes deleted.
    pub freed: u64,
    pub freed_subs: usize,
    pub kept_subs: usize,
}

impl Swept {
    pub(super) fn add(&mut self, other: Swept) {
        self.total += other.total;
        self.freed += other.freed;
        self.freed_subs += other.freed_subs;
        self.kept_subs += other.kept_subs;
    }
}

/// Deletes the build folder of each `sub-*` holder under `worktrees_root` that
/// `is_idle` (given the holder's folder name) calls finished and that nothing wrote
/// to for `idle_for` before `now`. The clock and the predicate are parameters so a
/// test needs neither real time nor a registry; the daemon's predicate is the
/// registry's, which never names a running or queued sub. `worktrees_root` must
/// be a repo's `.claude/worktrees`, so a wrong argument deletes nothing.
pub(super) fn sweep_idle(worktrees_root: &Path, now: SystemTime, idle_for: Duration, is_idle: &dyn Fn(&str) -> bool) -> Swept {
    let mut swept = Swept::default();
    if !worktrees_root.ends_with(".claude/worktrees") {
        log::warn!("subchats: not sweeping build folders under {}: not a .claude/worktrees folder", worktrees_root.display());
        return swept;
    }
    let Ok(entries) = std::fs::read_dir(worktrees_root) else { return swept };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let Ok(meta) = entry.metadata() else { continue };
        if !name.starts_with("sub-") || !meta.is_dir() || is_link(&meta) {
            continue;
        }
        let holder = entry.path();
        let Some(target) = own_target(&holder) else { continue };
        let size = dir_size(&target);
        swept.total += size;
        if !is_idle(&name) || !quiet_for(&target, now, idle_for) {
            swept.kept_subs += 1;
            continue;
        }
        match free(&holder) {
            Ok(bytes) => {
                swept.freed += bytes;
                swept.freed_subs += 1;
            }
            Err(why) => {
                log::warn!("subchats: could not free the build folder of {name}: {why}");
                swept.kept_subs += 1;
            }
        }
    }
    swept
}

/// [`free_incremental`] for each `sub-*` holder under `worktrees_root` that `is_idle`
/// calls finished and whose build folder sat unwritten for `quiet` before `now`. The
/// build lock, not that quiet time, is what protects a build; the quiet time only keeps
/// the sweep from wasting a sub's cache that it is about to need again. [`Swept`]'s
/// `total` and `freed` count the incremental bytes deleted (a folder that is kept is never
/// measured).
pub(super) fn sweep_incremental(worktrees_root: &Path, now: SystemTime, quiet: Duration, is_idle: &dyn Fn(&str) -> bool) -> Swept {
    let mut swept = Swept::default();
    if !worktrees_root.ends_with(".claude/worktrees") {
        return swept;
    }
    let Ok(entries) = std::fs::read_dir(worktrees_root) else { return swept };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let Ok(meta) = entry.metadata() else { continue };
        if !name.starts_with("sub-") || !meta.is_dir() || is_link(&meta) {
            continue;
        }
        let holder = entry.path();
        let Some(_) = incremental_dir(&holder) else { continue };
        // Idle first: a running sub's cache is gigabytes that nothing here may walk every hour.
        if !is_idle(&name) || !own_target(&holder).is_some_and(|target| quiet_for(&target, now, quiet)) {
            swept.kept_subs += 1;
            continue;
        }
        match free_incremental(&holder) {
            Ok(Incremental::Freed(bytes)) => {
                swept.total += bytes;
                swept.freed += bytes;
                swept.freed_subs += 1;
            }
            Ok(_) => swept.kept_subs += 1,
            Err(why) => {
                log::warn!("subchats: could not free the incremental cache of {name}: {why}");
                swept.kept_subs += 1;
            }
        }
    }
    swept
}

/// A file smaller than this is not worth a `compact` argument: NTFS compresses in 4 KiB units.
const MIN_COMPRESS_BYTES: u64 = 4096;

/// A `compact.exe` command line is capped at 32767 characters; a batch stays well under it.
/// Small on purpose: a batch holds cargo's lock for as long as `compact` takes on it (about 10
/// seconds per 100 MB at idle priority), so a sub continued meanwhile waits seconds, not minutes.
const BATCH_CHARS: usize = 12_000;

/// A batch also stops at this many bytes: a few big rlibs fit in 12,000 characters but compress for
/// minutes, and the whole time cargo's lock is held.
const BATCH_BYTES: u64 = 256 * 1024 * 1024;

/// Whether this platform can compress a build folder (NTFS, so Windows only). Where it cannot, the
/// setting is ignored and an idle folder is deleted after 3 hours as before.
pub(super) fn compression_available() -> bool {
    cfg!(windows)
}

/// The file beside a holder's `target` whose mtime says when its build folder was last compressed.
/// It sits outside `target` so writing it never moves the folder's own mtimes (`quiet_for`).
fn compressed_mark(holder: &Path) -> PathBuf {
    holder.join(".cc-compressed")
}

/// Compresses a batch of files in place. The real one runs `compact.exe`; tests pass a recorder.
pub(super) type Compactor<'a> = &'a dyn Fn(&[PathBuf]) -> Result<(), String>;

/// `compact /c /exe:lzx` on `files`, one process at the lowest CPU priority and with no window.
/// A file another process holds open stays as it was (`/i` carries on past it), so a non-zero
/// exit is not an error: only a `compact.exe` that cannot start is.
#[cfg(windows)]
pub(super) fn compact_files(files: &[PathBuf]) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    use std::process::Stdio;
    const IDLE_PRIORITY_CLASS: u32 = 0x40;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let status = std::process::Command::new("compact.exe")
        .args(["/c", "/i", "/q", "/exe:lzx"])
        .args(files)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(IDLE_PRIORITY_CLASS | CREATE_NO_WINDOW)
        .status()
        .map_err(|e| format!("compact.exe could not start: {e}"))?;
    if !status.success() {
        log::debug!("subchats: compact.exe exited with {status} for a batch of {} file(s)", files.len());
    }
    Ok(())
}

#[cfg(not(windows))]
pub(super) fn compact_files(_files: &[PathBuf]) -> Result<(), String> {
    Err("NTFS compression is only available on Windows".into())
}

/// The files of `target/debug` worth compressing: written after `since` (the last pass), at least
/// [`MIN_COMPRESS_BYTES`], reached by no other hardlink (a file shared with the build base or
/// another folder stays as it is), and not under `debug/incremental`, which a continue reads
/// first and rewrites at once. Links are never followed. Only `debug`: cargo's lock is per
/// profile folder and `compress_target` takes the debug one, so no other profile is touched.
fn compressible_files(target: &Path, since: Option<SystemTime>) -> Vec<PathBuf> {
    let debug = target.join("debug");
    let incremental = debug.join("incremental");
    let mut files = Vec::new();
    let mut stack = vec![debug];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else { continue };
        for entry in entries.flatten() {
            let Ok(meta) = entry.metadata() else { continue };
            if is_link(&meta) {
                continue;
            }
            let path = entry.path();
            if meta.is_dir() {
                if path != incremental {
                    stack.push(path);
                }
                continue;
            }
            let fresh = since.is_none_or(|s| meta.modified().is_ok_and(|m| m > s));
            // The cheap tests first: the link count opens the file.
            if meta.len() >= MIN_COMPRESS_BYTES && fresh && super::worktree::link_count(&path) == Some(1) {
                files.push(path);
            }
        }
    }
    files
}

/// What [`compress_target`] did.
#[derive(Debug, PartialEq)]
pub(super) enum Compression {
    /// Files handed to the compactor and their size added up.
    Compressed { files: usize, bytes: u64 },
    /// A cargo holds the build folder's lock; nothing more was touched.
    Busy,
    /// Nothing to do: no build folder, no cargo lock, or no file written since the last pass.
    Nothing,
}

/// Compresses a holder's build folder in place, a batch of files at a time, each batch under
/// cargo's own `debug/.cargo-lock` so a build never reads a file while it is rewritten. The first
/// batch a running cargo blocks ends the pass ([`Compression::Busy`]), and so does the first one
/// that finds `still_idle` false (the sub was continued meanwhile: its cargo would otherwise wait
/// on the lock for a whole batch); the files already done stay compressed and the pass runs again
/// later. A file `compact` skipped (held open) is older than the mark and stays as it is. The
/// pass's START is stamped on [`compressed_mark`] once it finished, so a file cargo wrote during
/// the pass is newer than the mark and the next pass meets it. Meant for a thread of its own: it
/// takes minutes.
pub(super) fn compress_target(holder: &Path, still_idle: &dyn Fn() -> bool, compact: Compactor) -> Result<Compression, String> {
    let Some(target) = own_target(holder) else { return Ok(Compression::Nothing) };
    let lock_path = target.join("debug").join(".cargo-lock");
    // Cargo makes the lock with its first build, so a folder without one holds nothing of cargo's.
    if !lock_path.is_file() {
        return Ok(Compression::Nothing);
    }
    let mark = compressed_mark(holder);
    let since = std::fs::metadata(&mark).and_then(|m| m.modified()).ok();
    let started = SystemTime::now();
    let files = compressible_files(&target, since);
    if files.is_empty() {
        return Ok(Compression::Nothing);
    }
    let bytes = files.iter().filter_map(|f| std::fs::metadata(f).ok()).map(|m| m.len()).sum();
    let count = files.len();
    let mut pending = files.into_iter().peekable();
    while pending.peek().is_some() {
        let mut batch: Vec<PathBuf> = Vec::new();
        let mut chars = 0usize;
        let mut weight = 0u64;
        while let Some(next) = pending.peek() {
            let len = next.as_os_str().len() + 3;
            let size = std::fs::metadata(next).map_or(0, |m| m.len());
            if !batch.is_empty() && (chars + len > BATCH_CHARS || weight + size > BATCH_BYTES) {
                break;
            }
            chars += len;
            weight += size;
            batch.push(pending.next().expect("peeked"));
        }
        if !still_idle() {
            return Ok(Compression::Busy);
        }
        let lock = std::fs::OpenOptions::new().read(true).write(true).open(&lock_path).map_err(|e| format!("the build lock {} could not be opened: {e}", lock_path.display()))?;
        match lock.try_lock() {
            Ok(()) => {}
            Err(std::fs::TryLockError::WouldBlock) => return Ok(Compression::Busy),
            Err(std::fs::TryLockError::Error(e)) => return Err(format!("the build lock {} could not be taken: {e}", lock_path.display())),
        }
        compact(&batch)?;
        drop(lock);
    }
    std::fs::File::create(&mark)
        .and_then(|f| f.set_modified(started))
        .map_err(|e| format!("the compression mark {} could not be written: {e}", mark.display()))?;
    Ok(Compression::Compressed { files: count, bytes })
}

/// What [`compress_cold`] did.
#[derive(Debug, Default, PartialEq)]
pub struct Compacted {
    pub subs: usize,
    pub files: usize,
    pub bytes: u64,
    pub busy: usize,
}

/// Compresses the build folder of ONE `sub-*` holder under `worktrees_root` that `is_idle` calls
/// finished and whose build folder sat unwritten for `quiet` before `now` and has files not yet
/// compressed; the next call takes the next. One folder per call keeps the work to a single
/// low-priority `compact` at a time, off the hourly sweep's other jobs. `worktrees_root` must be a
/// repo's `.claude/worktrees`, so a wrong argument touches nothing.
pub(super) fn compress_cold(worktrees_root: &Path, now: SystemTime, quiet: Duration, is_idle: &dyn Fn(&str) -> bool, compact: Compactor) -> Compacted {
    let mut done = Compacted::default();
    if !worktrees_root.ends_with(".claude/worktrees") {
        return done;
    }
    let Ok(entries) = std::fs::read_dir(worktrees_root) else { return done };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let Ok(meta) = entry.metadata() else { continue };
        if !name.starts_with("sub-") || !meta.is_dir() || is_link(&meta) {
            continue;
        }
        let holder = entry.path();
        // Idle first: a running sub's folder is gigabytes that nothing here may walk every hour.
        if !is_idle(&name) || !own_target(&holder).is_some_and(|target| quiet_for(&target, now, quiet)) {
            continue;
        }
        match compress_target(&holder, &|| is_idle(&name), compact) {
            Ok(Compression::Compressed { files, bytes }) => {
                done.subs += 1;
                done.files += files;
                done.bytes += bytes;
                return done;
            }
            Ok(Compression::Busy) => {
                done.busy += 1;
                return done;
            }
            Ok(Compression::Nothing) => {}
            Err(why) => {
                log::warn!("subchats: could not compress the build folder of {name}: {why}");
                return done;
            }
        }
    }
    done
}

#[cfg(test)]
mod tests {
    use super::*;

    const HOUR: Duration = Duration::from_secs(3600);

    /// `<root>/.claude/worktrees/sub-<tag>/` with a tree, the daemon's cargo
    /// config and a build folder of `bytes` bytes (`with_config` false leaves the
    /// config out, as a tree from before holders had one).
    fn holder(root: &Path, tag: &str, bytes: usize, with_config: bool) -> PathBuf {
        let h = root.join(".claude").join("worktrees").join(format!("sub-{tag}"));
        std::fs::create_dir_all(h.join("tree")).unwrap();
        if with_config {
            std::fs::create_dir_all(h.join(".cargo")).unwrap();
            std::fs::write(h.join(".cargo").join("config.toml"), "[build]\n").unwrap();
        }
        let deps = h.join("target").join("debug").join("deps");
        std::fs::create_dir_all(&deps).unwrap();
        std::fs::write(deps.join("libapp.rlib"), vec![0u8; bytes]).unwrap();
        h
    }

    fn root_of(root: &Path) -> PathBuf {
        root.join(".claude").join("worktrees")
    }

    fn later(by: Duration) -> SystemTime {
        SystemTime::now() + by
    }

    #[test]
    fn an_idle_finished_subs_build_folder_is_freed_and_its_tree_and_config_stay() {
        let dir = tempfile::tempdir().unwrap();
        let h = holder(dir.path(), "aaaa", 4096, true);
        let swept = sweep_idle(&root_of(dir.path()), later(4 * HOUR), 3 * HOUR, &|_| true);
        assert_eq!(swept, Swept { total: 4096, freed: 4096, freed_subs: 1, kept_subs: 0 });
        assert!(!h.join("target").exists());
        assert!(h.join("tree").is_dir() && h.join(".cargo").join("config.toml").is_file(), "a continued sub builds into the same place again");
    }

    #[test]
    fn a_build_folder_written_to_within_the_idle_time_is_kept() {
        let dir = tempfile::tempdir().unwrap();
        let h = holder(dir.path(), "bbbb", 100, true);
        let swept = sweep_idle(&root_of(dir.path()), later(HOUR), 3 * HOUR, &|_| true);
        assert_eq!(swept, Swept { total: 100, freed: 0, freed_subs: 0, kept_subs: 1 });
        assert!(h.join("target").is_dir(), "an hour of quiet is not three");
        let before_it_was_written = SystemTime::now() - 4 * HOUR;
        let swept = sweep_idle(&root_of(dir.path()), before_it_was_written, 3 * HOUR, &|_| true);
        assert_eq!(swept.freed, 0, "a clock that is behind the files proves nothing");
        assert!(h.join("target").is_dir());
    }

    #[test]
    fn only_the_subs_the_predicate_names_lose_their_build_folder() {
        let dir = tempfile::tempdir().unwrap();
        let done = holder(dir.path(), "done", 10, true);
        let live = holder(dir.path(), "live", 20, true);
        let swept = sweep_idle(&root_of(dir.path()), later(4 * HOUR), 3 * HOUR, &|name| name == "sub-done");
        assert_eq!(swept, Swept { total: 30, freed: 10, freed_subs: 1, kept_subs: 1 });
        assert!(!done.join("target").exists());
        assert!(live.join("target").is_dir(), "a sub the registry does not call finished keeps its build");
    }

    #[test]
    fn a_holder_the_daemon_did_not_configure_and_a_folder_that_is_not_a_holder_are_left_alone() {
        let dir = tempfile::tempdir().unwrap();
        let old = holder(dir.path(), "old", 10, false);
        let stray = root_of(dir.path()).join("notes");
        std::fs::create_dir_all(stray.join("target")).unwrap();
        std::fs::write(stray.join("target").join("x"), b"x").unwrap();
        let swept = sweep_idle(&root_of(dir.path()), later(4 * HOUR), 3 * HOUR, &|_| true);
        assert_eq!(swept, Swept::default());
        assert!(old.join("target").is_dir() && stray.join("target").is_dir());
    }

    #[test]
    fn a_folder_that_is_not_a_repos_worktrees_folder_is_never_swept() {
        let dir = tempfile::tempdir().unwrap();
        let elsewhere = dir.path().join("cargo-target");
        let h = elsewhere.join("sub-zzzz");
        std::fs::create_dir_all(h.join(".cargo")).unwrap();
        std::fs::write(h.join(".cargo").join("config.toml"), "[build]\n").unwrap();
        std::fs::create_dir_all(h.join("target")).unwrap();
        std::fs::write(h.join("target").join("x"), b"x").unwrap();
        let swept = sweep_idle(&elsewhere, later(4 * HOUR), 3 * HOUR, &|_| true);
        assert_eq!(swept, Swept::default());
        assert!(h.join("target").join("x").is_file());
    }

    /// pc-1757: the third-party part of a finished sub's build becomes the shared
    /// base before the folder goes, and the folder goes either way.
    #[test]
    fn freeing_a_build_folder_first_keeps_its_dependencies_as_the_shared_base() {
        let dir = tempfile::tempdir().unwrap();
        let h = holder(dir.path(), "base", 10, true);
        let mut lock = String::new();
        let deps = h.join("target").join("debug").join("deps");
        for i in 0..25 {
            lock.push_str(&format!("[[package]]\nname = \"dep{i}\"\nversion = \"1\"\nsource = \"registry+x\"\n\n"));
            let unit = format!("dep{i}-{:016x}", i + 1);
            std::fs::write(deps.join(format!("lib{unit}.rlib")), b"rlib").unwrap();
            std::fs::write(deps.join(format!("{unit}.d")), format!("x.d: C:/u/.cargo/registry/src/idx/dep{i}-1/src/lib.rs\n")).unwrap();
            let fingerprint = h.join("target").join("debug").join(".fingerprint").join(&unit);
            std::fs::create_dir_all(&fingerprint).unwrap();
            std::fs::write(fingerprint.join("lib-dep.json"), b"{}").unwrap();
        }
        std::fs::write(h.join("tree").join("Cargo.lock"), lock).unwrap();

        assert!(free(&h).unwrap() > 0);
        assert!(!h.join("target").exists(), "the folder is freed");
        let base = root_of(dir.path()).join(build_base::BASE_DIR);
        assert_eq!(std::fs::read(base.join("debug/deps/libdep24-0000000000000019.rlib")).unwrap(), b"rlib", "its compiled dependency outlives the folder");
        assert!(base.join("debug/.fingerprint/dep24-0000000000000019/lib-dep.json").is_file());
        assert!(!base.join("debug/deps/libapp.rlib").exists(), "the project's own output is not shared");
    }

    /// Adds `target/debug/incremental/<crate>/s-1/dep-graph.bin` of `bytes` bytes and a
    /// fingerprint, as a cargo build leaves them.
    fn with_incremental(h: &Path, bytes: usize) -> PathBuf {
        let debug = h.join("target").join("debug");
        let session = debug.join("incremental").join("app-1abc").join("s-1");
        std::fs::create_dir_all(&session).unwrap();
        std::fs::write(session.join("dep-graph.bin"), vec![1u8; bytes]).unwrap();
        std::fs::write(debug.join(".cargo-lock"), b"").unwrap();
        std::fs::create_dir_all(debug.join(".fingerprint").join("app-1abc")).unwrap();
        std::fs::write(debug.join(".fingerprint").join("app-1abc").join("lib-app.json"), b"{}").unwrap();
        debug.join("incremental")
    }

    #[test]
    fn freeing_the_incremental_cache_keeps_the_rest_of_the_build_folder() {
        let dir = tempfile::tempdir().unwrap();
        let h = holder(dir.path(), "incr", 4096, true);
        let incremental = with_incremental(&h, 1000);
        assert_eq!(free_incremental(&h), Ok(Incremental::Freed(1000)));
        assert!(!incremental.exists(), "the incremental cache is gone");
        let debug = h.join("target").join("debug");
        assert_eq!(std::fs::read(debug.join("deps").join("libapp.rlib")).unwrap().len(), 4096, "the compiled output stays, so the next build reuses it");
        assert!(debug.join(".fingerprint/app-1abc/lib-app.json").is_file());
        assert!(h.join("tree").is_dir() && h.join(".cargo").join("config.toml").is_file());
        assert_eq!(free_incremental(&h), Ok(Incremental::Absent), "a second call finds nothing");
    }

    /// Cargo locks `debug/.cargo-lock` for a whole build: a held lock means a build runs.
    #[test]
    fn a_build_that_holds_the_cargo_lock_keeps_its_incremental_cache() {
        let dir = tempfile::tempdir().unwrap();
        let h = holder(dir.path(), "locked", 10, true);
        let incremental = with_incremental(&h, 500);
        let lock_path = h.join("target").join("debug").join(".cargo-lock");
        let cargo = std::fs::OpenOptions::new().create(true).write(true).truncate(false).open(&lock_path).unwrap();
        cargo.lock().unwrap();
        assert_eq!(free_incremental(&h), Ok(Incremental::Busy));
        assert!(incremental.join("app-1abc/s-1/dep-graph.bin").is_file(), "nothing under a running build is touched");
        drop(cargo);
        assert_eq!(free_incremental(&h), Ok(Incremental::Freed(500)), "the build ended, so the cache goes");
    }

    #[test]
    fn a_holder_the_daemon_did_not_configure_keeps_its_incremental_cache() {
        let dir = tempfile::tempdir().unwrap();
        let old = holder(dir.path(), "old", 10, false);
        let incremental = with_incremental(&old, 50);
        assert_eq!(free_incremental(&old), Ok(Incremental::Absent));
        assert!(incremental.is_dir(), "a tree from before holders had a config keeps its project's own target");
        let none = holder(dir.path(), "none", 10, true);
        assert_eq!(free_incremental(&none), Ok(Incremental::Absent), "no incremental folder is not an error");
    }

    /// Cargo makes `.cargo-lock` before it writes an incremental folder, so one without it
    /// is not deleted: there would be no lock to hold against a cargo starting meanwhile.
    #[test]
    fn an_incremental_folder_with_no_build_lock_is_left_alone() {
        let dir = tempfile::tempdir().unwrap();
        let h = holder(dir.path(), "nolock", 10, true);
        let incremental = with_incremental(&h, 80);
        std::fs::remove_file(h.join("target/debug/.cargo-lock")).unwrap();
        assert_eq!(free_incremental(&h), Ok(Incremental::Absent));
        assert!(incremental.is_dir());
    }

    #[test]
    fn the_incremental_sweep_frees_only_idle_quiet_holders_and_only_their_incremental_folder() {
        let dir = tempfile::tempdir().unwrap();
        let done = holder(dir.path(), "done", 10, true);
        let live = holder(dir.path(), "live", 10, true);
        let (done_i, live_i) = (with_incremental(&done, 300), with_incremental(&live, 700));
        let quiet = Duration::from_secs(600);
        let swept = sweep_incremental(&root_of(dir.path()), later(HOUR), quiet, &|name| name == "sub-done");
        assert_eq!(swept, Swept { total: 300, freed: 300, freed_subs: 1, kept_subs: 1 });
        assert!(!done_i.exists() && live_i.is_dir(), "a sub the registry does not call finished keeps its cache");
        assert!(done.join("target/debug/deps/libapp.rlib").is_file(), "the rest of the folder stays");

        let fresh = holder(dir.path(), "fresh", 10, true);
        let fresh_i = with_incremental(&fresh, 40);
        let swept = sweep_incremental(&root_of(dir.path()), SystemTime::now(), quiet, &|_| true);
        assert_eq!(swept.freed, 0, "written to a moment ago: kept");
        assert!(fresh_i.is_dir());
        let elsewhere = dir.path().join("cargo-target");
        std::fs::create_dir_all(&elsewhere).unwrap();
        assert_eq!(sweep_incremental(&elsewhere, later(HOUR), quiet, &|_| true), Swept::default(), "not a worktrees folder");
    }

    #[test]
    fn freeing_a_holder_with_no_build_folder_is_a_no_op() {
        let dir = tempfile::tempdir().unwrap();
        let h = holder(dir.path(), "none", 1, true);
        std::fs::remove_dir_all(h.join("target")).unwrap();
        assert_eq!(free(&h), Ok(0));
    }

    /// Stands in for `compact.exe`: records each batch it was handed.
    type Batches = std::cell::RefCell<Vec<Vec<PathBuf>>>;

    fn recording(seen: &Batches) -> impl Fn(&[PathBuf]) -> Result<(), String> + '_ {
        move |files| {
            seen.borrow_mut().push(files.to_vec());
            Ok(())
        }
    }

    fn write_sized(path: &Path, bytes: usize) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, vec![7u8; bytes]).unwrap();
    }

    #[test]
    fn compression_takes_only_a_folders_own_big_files_and_not_the_incremental_cache() {
        let dir = tempfile::tempdir().unwrap();
        let h = holder(dir.path(), "squeeze", 8192, true);
        with_incremental(&h, 8192);
        let deps = h.join("target/debug/deps");
        write_sized(&deps.join("small.d"), 100);
        write_sized(&deps.join("libshared.rlib"), 8192);
        std::fs::hard_link(deps.join("libshared.rlib"), dir.path().join("base-copy.rlib")).unwrap();
        // Cargo's lock is per profile folder, so a release folder (its lock is not taken) is left alone.
        write_sized(&h.join("target/release/deps/librelease.rlib"), 8192);

        let seen = Batches::default();
        let done = compress_target(&h, &|| true, &recording(&seen)).unwrap();

        assert_eq!(done, Compression::Compressed { files: 1, bytes: 8192 });
        assert_eq!(*seen.borrow(), vec![vec![deps.join("libapp.rlib")]], "not the small file, the hardlinked one or the incremental cache");
        assert!(compressed_mark(&h).is_file());
        assert_eq!(compress_target(&h, &|| true, &recording(&seen)), Ok(Compression::Nothing), "a second pass finds nothing new");

        let fresh = deps.join("libnew.rlib");
        write_sized(&fresh, 5000);
        std::fs::File::options().write(true).open(&fresh).unwrap().set_modified(SystemTime::now() + HOUR).unwrap();
        let again = Batches::default();
        assert_eq!(compress_target(&h, &|| true, &recording(&again)), Ok(Compression::Compressed { files: 1, bytes: 5000 }));
        assert_eq!(*again.borrow(), vec![vec![fresh]], "only what was written since the last pass");
    }

    #[test]
    fn a_running_build_blocks_compression_until_it_ends() {
        let dir = tempfile::tempdir().unwrap();
        let h = holder(dir.path(), "busy", 8192, true);
        with_incremental(&h, 10);
        let lock_path = h.join("target/debug/.cargo-lock");
        let cargo = std::fs::OpenOptions::new().create(true).write(true).truncate(false).open(&lock_path).unwrap();
        cargo.lock().unwrap();
        let seen = Batches::default();
        assert_eq!(compress_target(&h, &|| true, &recording(&seen)), Ok(Compression::Busy));
        assert!(seen.borrow().is_empty(), "nothing under a running build is rewritten");
        assert!(!compressed_mark(&h).exists(), "an unfinished pass leaves no mark");
        drop(cargo);
        assert_eq!(compress_target(&h, &|| true, &recording(&seen)), Ok(Compression::Compressed { files: 1, bytes: 8192 }));
    }

    /// A sub continued while its folder is being compressed: the pass stops before its next batch,
    /// so the new turn's cargo waits for at most the batch already running.
    #[test]
    fn compression_stops_before_the_next_batch_once_the_sub_is_no_longer_idle() {
        let dir = tempfile::tempdir().unwrap();
        let h = holder(dir.path(), "continued", 8192, true);
        with_incremental(&h, 10);
        let deps = h.join("target/debug/deps");
        let long = "y".repeat(200);
        for i in 0..300 {
            write_sized(&deps.join(format!("{long}{i}.rlib")), 4096);
        }
        let seen = Batches::default();
        let asked = std::cell::Cell::new(0);
        let idle_once = || {
            asked.set(asked.get() + 1);
            asked.get() == 1
        };
        assert_eq!(compress_target(&h, &idle_once, &recording(&seen)), Ok(Compression::Busy));
        assert_eq!(seen.borrow().len(), 1, "the one batch before the sub was continued");
        assert!(!compressed_mark(&h).exists(), "an unfinished pass leaves no mark");
    }

    #[test]
    fn a_folder_cargo_never_built_in_and_one_the_daemon_did_not_make_are_not_compressed() {
        let dir = tempfile::tempdir().unwrap();
        let no_lock = holder(dir.path(), "nolock", 8192, true);
        let old = holder(dir.path(), "old", 8192, false);
        with_incremental(&old, 10);
        let seen = Batches::default();
        assert_eq!(compress_target(&no_lock, &|| true, &recording(&seen)), Ok(Compression::Nothing));
        assert_eq!(compress_target(&old, &|| true, &recording(&seen)), Ok(Compression::Nothing));
        assert!(seen.borrow().is_empty());
    }

    #[test]
    fn a_batch_stays_under_the_command_line_cap() {
        let dir = tempfile::tempdir().unwrap();
        let h = holder(dir.path(), "many", 8192, true);
        with_incremental(&h, 10);
        let deps = h.join("target/debug/deps");
        let long = "x".repeat(200);
        for i in 0..300 {
            write_sized(&deps.join(format!("{long}{i}.rlib")), 4096);
        }
        let seen = Batches::default();
        assert!(matches!(compress_target(&h, &|| true, &recording(&seen)), Ok(Compression::Compressed { files: 301, .. })));
        let batches = seen.borrow();
        assert!(batches.len() > 1, "301 long paths do not fit one command line");
        assert!(batches.iter().all(|b| b.iter().map(|p| p.as_os_str().len() + 3).sum::<usize>() <= BATCH_CHARS));
        assert_eq!(batches.iter().map(Vec::len).sum::<usize>(), 301, "every file is in exactly one batch");
    }

    /// A few big files fit a command line but not a short lock hold: a batch also stops at
    /// `BATCH_BYTES`. Sparse-sized files, so nothing large is written.
    #[test]
    fn a_batch_stops_at_its_byte_cap_so_the_lock_is_held_briefly() {
        let dir = tempfile::tempdir().unwrap();
        let h = holder(dir.path(), "big", 8192, true);
        with_incremental(&h, 10);
        let deps = h.join("target/debug/deps");
        std::fs::create_dir_all(&deps).unwrap();
        let big = BATCH_BYTES / 2 + 1;
        for name in ["a.rlib", "b.rlib", "c.rlib"] {
            std::fs::File::create(deps.join(name)).unwrap().set_len(big).unwrap();
        }
        let seen = Batches::default();
        assert!(matches!(compress_target(&h, &|| true, &recording(&seen)), Ok(Compression::Compressed { .. })));
        let batches = seen.borrow();
        let is_big = |p: &PathBuf| std::fs::metadata(p).unwrap().len() == big;
        assert_eq!(batches.iter().filter(|b| b.iter().any(is_big)).count(), 3, "each big file is a batch of its own");
        assert!(batches.iter().all(|b| b.iter().filter(|p| is_big(p)).count() <= 1));
    }

    /// Cargo writes a file while the pass runs (the sub was continued after the last idle check):
    /// the mark is the pass's start, so the next pass still meets that file.
    #[test]
    fn a_file_written_during_a_pass_is_met_by_the_next_one() {
        let dir = tempfile::tempdir().unwrap();
        let h = holder(dir.path(), "during", 8192, true);
        with_incremental(&h, 10);
        let late = h.join("target/debug/deps/liblate.rlib");
        let writes_while_compacting = |_: &[PathBuf]| {
            write_sized(&late, 5000);
            // NTFS stamps mtimes from a coarser clock than `SystemTime::now`, so a file written a
            // few microseconds after the pass began can read as older than its start.
            std::fs::File::options().write(true).open(&late).unwrap().set_modified(SystemTime::now() + HOUR).unwrap();
            Ok(())
        };
        assert!(matches!(compress_target(&h, &|| true, &writes_while_compacting), Ok(Compression::Compressed { files: 1, .. })));
        let seen = Batches::default();
        assert_eq!(compress_target(&h, &|| true, &recording(&seen)), Ok(Compression::Compressed { files: 1, bytes: 5000 }));
        assert_eq!(*seen.borrow(), vec![vec![late]]);
    }

    #[test]
    fn the_cold_pass_compresses_one_idle_quiet_holder_per_call() {
        let dir = tempfile::tempdir().unwrap();
        let a = holder(dir.path(), "aaaa", 8192, true);
        let b = holder(dir.path(), "bbbb", 8192, true);
        let live = holder(dir.path(), "live", 8192, true);
        for h in [&a, &b, &live] {
            with_incremental(h, 10);
        }
        let seen = Batches::default();
        let idle = |name: &str| name != "sub-live";
        let (root, quiet) = (root_of(dir.path()), 3 * HOUR);

        let first = compress_cold(&root, later(4 * HOUR), quiet, &idle, &recording(&seen));
        assert_eq!((first.subs, first.files), (1, 1), "one folder per call");
        let second = compress_cold(&root, later(4 * HOUR), quiet, &idle, &recording(&seen));
        assert_eq!((second.subs, second.files), (1, 1));
        assert!(compressed_mark(&a).is_file() && compressed_mark(&b).is_file(), "each folder was done once");
        assert_eq!(compress_cold(&root, later(4 * HOUR), quiet, &idle, &recording(&seen)), Compacted::default(), "nothing left");
        assert!(!compressed_mark(&live).exists() && seen.borrow().len() == 2, "a sub the registry does not call finished is left alone");

        let c = holder(dir.path(), "cccc", 8192, true);
        with_incremental(&c, 10);
        assert_eq!(compress_cold(&root, later(HOUR), quiet, &idle, &recording(&seen)), Compacted::default(), "written to within the quiet time: kept as it is");
        assert_eq!(compress_cold(&dir.path().join("cargo-target"), later(4 * HOUR), quiet, &idle, &recording(&seen)), Compacted::default(), "not a worktrees folder");
    }

    #[test]
    fn freeing_a_build_folder_forgets_that_it_was_compressed() {
        let dir = tempfile::tempdir().unwrap();
        let h = holder(dir.path(), "forget", 10, true);
        std::fs::write(compressed_mark(&h), b"").unwrap();
        free(&h).unwrap();
        assert!(!compressed_mark(&h).exists(), "a build folder made later starts uncompressed");
    }

    /// The real `compact.exe`, on a path with a space: the file reads back whole, takes far less room
    /// on disk, and its folder's mtime (what `quiet_for` reads) does not move.
    #[cfg(windows)]
    #[test]
    fn compact_exe_compresses_a_file_and_leaves_its_folders_mtime_alone() {
        extern "system" {
            fn GetCompressedFileSizeW(name: *const u16, high: *mut u32) -> u32;
        }
        use std::os::windows::ffi::OsStrExt;
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("a folder").join("lib x.rlib");
        write_sized(&file, 1 << 20);
        let folder = file.parent().unwrap();
        let before = std::fs::metadata(folder).unwrap().modified().unwrap();
        let on_disk = |p: &Path| {
            let wide: Vec<u16> = p.as_os_str().encode_wide().chain(Some(0)).collect();
            let mut high = 0u32;
            // SAFETY: `wide` is a NUL-terminated path and `high` a live out-parameter.
            let low = unsafe { GetCompressedFileSizeW(wide.as_ptr(), &mut high) };
            (u64::from(high) << 32) | u64::from(low)
        };
        let plain = on_disk(&file);
        compact_files(&[file.clone()]).unwrap();
        assert_eq!(std::fs::read(&file).unwrap(), vec![7u8; 1 << 20], "the content is whole");
        assert!(on_disk(&file) < plain / 2, "{} bytes before, {} after", plain, on_disk(&file));
        assert_eq!(std::fs::metadata(folder).unwrap().modified().unwrap(), before);
    }
}
