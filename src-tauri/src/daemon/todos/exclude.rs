//! Keeps the backlog out of git: a repo's local-only ignore file
//! (`.git/info/exclude`, never the shared `.gitignore`) gets the lines that stop
//! todo files, claims and id markers being committed. Idempotent self-healing at
//! the point of writing, as the older scripts did.
//!
//! The claim and marker lines are always added, even in a project that tracks
//! its backlog: a claim is machine-local state (it holds session ids and pids)
//! and a marker is transient. The broad `.claude/todos/` line is added unless a
//! file under it is already tracked, the sign that the project opted in.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

const BACKLOG: &str = ".claude/todos/";
const ALWAYS: [&str; 2] = [".claude/todos/.claims/", ".claude/todos/*-.reserved"];

/// How long a repo's "is the backlog tracked" answer is reused. A project opts in to a
/// tracked backlog about once in its life, so a few minutes of a stale answer costs nothing
/// and saves a `git` process on every filing and claim.
const TRACKED_TTL: Duration = Duration::from_secs(10 * 60);

/// Serialises this process's read-modify-write of every exclude file, so two tool calls
/// at once cannot each append the same missing line.
static WRITE_LOCK: Mutex<()> = Mutex::new(());

/// Makes sure the three lines are in `<repo>/.git/info/exclude`. Does nothing
/// when `.git` is not a directory (a worktree or submodule pointer file: the
/// backlog lives in the main checkout). Never fails the caller.
pub fn ensure(repo: &Path) {
    ensure_with(repo, git_tracks_backlog);
}

/// [`ensure`] with the `git ls-files` call passed in, so a test can make it slow.
fn ensure_with(repo: &Path, ls_files: impl FnOnce(&Path) -> bool) {
    let git = repo.join(".git");
    if !git.is_dir() {
        return;
    }
    let path = git.join("info").join("exclude");
    if let Err(e) = ensure_lines_with(&path, || !backlog_is_tracked(repo, ls_files)) {
        log::warn!("todos: could not update {}: {e}", path.display());
    }
}

/// The lock covers the map only: `ls_files` runs outside it, so one slow `git` never holds up
/// another repo's check. Two first calls for the same repo may both run it; the answers agree.
fn backlog_is_tracked(repo: &Path, ls_files: impl FnOnce(&Path) -> bool) -> bool {
    static CACHE: Mutex<Option<HashMap<PathBuf, (Instant, bool)>>> = Mutex::new(None);
    let cached = CACHE.lock().unwrap_or_else(|p| p.into_inner()).as_ref().and_then(|m| m.get(repo).copied());
    if let Some((at, tracked)) = cached {
        if at.elapsed() < TRACKED_TTL {
            return tracked;
        }
    }
    let tracked = ls_files(repo);
    CACHE.lock().unwrap_or_else(|p| p.into_inner()).get_or_insert_with(HashMap::new).insert(repo.to_path_buf(), (Instant::now(), tracked));
    tracked
}

fn git_tracks_backlog(repo: &Path) -> bool {
    let mut cmd = std::process::Command::new("git");
    cmd.arg("-C").arg(repo).args(["ls-files", "--", BACKLOG]);
    crate::util::process::hide_console(&mut cmd);
    cmd.output().map(|o| o.status.success() && !o.stdout.iter().all(u8::is_ascii_whitespace)).unwrap_or(false)
}

/// Appends the missing lines to the exclude file at `path`; `with_backlog`
/// says whether the broad backlog line is wanted too.
#[cfg(test)]
pub(crate) fn ensure_lines(path: &Path, with_backlog: bool) -> std::io::Result<()> {
    ensure_lines_with(path, || with_backlog)
}

/// [`ensure_lines`] that asks `with_backlog` only when the answer matters: a file that
/// already has every line (the usual case) needs no `git` call.
fn ensure_lines_with(path: &Path, with_backlog: impl FnOnce() -> bool) -> std::io::Result<()> {
    let has_line = |text: &str, line: &str| text.lines().any(|l| l.trim() == line);
    // Asked before the lock, since it may run `git`: WRITE_LOCK is one lock for every repo's
    // file, so holding it across a slow `git` would stall them all. The file is read again
    // under the lock, so a line another writer added meanwhile is still not repeated.
    let want_backlog = !has_line(&std::fs::read_to_string(path).unwrap_or_default(), BACKLOG) && with_backlog();
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let existing = std::fs::read_to_string(path).unwrap_or_default();
    let has = |line: &str| has_line(&existing, line);
    let mut wanted: Vec<&str> = ALWAYS.to_vec();
    if want_backlog {
        wanted.insert(0, BACKLOG);
    }
    let missing: Vec<&str> = wanted.into_iter().filter(|l| !has(l)).collect();
    if missing.is_empty() {
        return Ok(());
    }
    let mut text = existing;
    if !text.is_empty() && !text.ends_with('\n') {
        text.push('\n');
    }
    for l in missing {
        text.push_str(l);
        text.push('\n');
    }
    replace_whole(path, &text)
}

/// Writes `text` to a private temp file and renames it over `path`, so git or another
/// writer reading the exclude file never sees half of it.
fn replace_whole(path: &Path, text: &str) -> std::io::Result<()> {
    use std::sync::atomic::{AtomicU64, Ordering};
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let dir = path.parent().ok_or_else(|| std::io::Error::other("the exclude file has no folder"))?;
    std::fs::create_dir_all(dir)?;
    let tmp = dir.join(format!("exclude.tmp-{}-{}", std::process::id(), SEQ.fetch_add(1, Ordering::Relaxed)));
    std::fs::write(&tmp, text)?;
    std::fs::rename(&tmp, path).inspect_err(|_| {
        let _ = std::fs::remove_file(&tmp);
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(p: &Path) -> String {
        std::fs::read_to_string(p).unwrap()
    }

    #[test]
    fn a_missing_file_gets_all_three_lines_once() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("info").join("exclude");
        ensure_lines(&p, true).unwrap();
        ensure_lines(&p, true).unwrap();
        assert_eq!(read(&p), ".claude/todos/\n.claude/todos/.claims/\n.claude/todos/*-.reserved\n");
    }

    #[test]
    fn a_tracked_backlog_still_gets_the_claim_and_marker_lines_only() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("exclude");
        std::fs::write(&p, "target/").unwrap();
        ensure_lines(&p, false).unwrap();
        assert_eq!(read(&p), "target/\n.claude/todos/.claims/\n.claude/todos/*-.reserved\n");
    }

    #[test]
    fn a_line_the_user_already_has_is_not_repeated() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("exclude");
        std::fs::write(&p, ".claude/todos/\r\n").unwrap();
        ensure_lines(&p, true).unwrap();
        assert_eq!(read(&p).matches(".claude/todos/\n").count() + read(&p).matches(".claude/todos/\r\n").count(), 1);
    }

    /// pc-1996 (d): a file that already has every line asks nothing, so no `git` runs.
    #[test]
    fn a_complete_file_never_asks_whether_the_backlog_is_tracked() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("exclude");
        std::fs::write(&p, ".claude/todos/\n.claude/todos/.claims/\n.claude/todos/*-.reserved\n").unwrap();
        ensure_lines_with(&p, || panic!("asked")).unwrap();
        // Only the broad line missing: the answer is needed, and a tracked backlog adds nothing.
        std::fs::write(&p, ".claude/todos/.claims/\n.claude/todos/*-.reserved\n").unwrap();
        let mut asked = false;
        ensure_lines_with(&p, || {
            asked = true;
            false
        })
        .unwrap();
        assert!(asked);
        assert_eq!(read(&p), ".claude/todos/.claims/\n.claude/todos/*-.reserved\n");
    }

    /// pc-1996 (d): concurrent writers in one process add each line once.
    #[test]
    fn concurrent_ensures_add_each_line_once_and_leave_no_temp_file() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("info").join("exclude");
        std::thread::scope(|s| {
            for _ in 0..8 {
                s.spawn(|| ensure_lines(&p, true).unwrap());
            }
        });
        assert_eq!(read(&p), ".claude/todos/\n.claude/todos/.claims/\n.claude/todos/*-.reserved\n");
        let others = std::fs::read_dir(d.path().join("info")).unwrap().count();
        assert_eq!(others, 1, "only the exclude file is left");
    }

    /// pc-2049: repo A's first check stuck in a slow `git` does not hold up repo B's.
    #[test]
    fn a_slow_git_for_one_repo_does_not_block_another_repos_check() {
        use std::sync::mpsc::channel;
        let repo = || {
            let d = tempfile::tempdir().unwrap();
            std::fs::create_dir_all(d.path().join(".git")).unwrap();
            d
        };
        let (a, b) = (repo(), repo());
        let (pa, pb) = (a.path().to_path_buf(), b.path().to_path_buf());
        let (started_tx, started_rx) = channel::<()>();
        let (release_tx, release_rx) = channel::<()>();
        let (b_done_tx, b_done_rx) = channel::<()>();
        std::thread::scope(|s| {
            s.spawn(move || {
                ensure_with(&pa, |_| {
                    started_tx.send(()).unwrap();
                    // Bounded, so a regression fails the assertion below instead of hanging the run.
                    let _ = release_rx.recv_timeout(Duration::from_secs(20));
                    false
                })
            });
            started_rx.recv_timeout(Duration::from_secs(10)).expect("repo A's git never started");
            s.spawn(move || {
                ensure_with(&pb, |_| false);
                b_done_tx.send(()).unwrap();
            });
            let b_finished = b_done_rx.recv_timeout(Duration::from_secs(5)).is_ok();
            release_tx.send(()).unwrap();
            assert!(b_finished, "repo B's check waited on repo A's git");
        });
        for r in [&a, &b] {
            assert_eq!(read(&r.path().join(".git").join("info").join("exclude")), ".claude/todos/\n.claude/todos/.claims/\n.claude/todos/*-.reserved\n");
        }
    }

    #[test]
    fn a_worktree_pointer_file_is_left_alone() {
        let d = tempfile::tempdir().unwrap();
        std::fs::write(d.path().join(".git"), "gitdir: elsewhere\n").unwrap();
        ensure(d.path());
        assert!(!d.path().join("info").exists());
    }
}
