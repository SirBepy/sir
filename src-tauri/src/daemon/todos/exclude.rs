//! Keeps the backlog out of git: a repo's local-only ignore file
//! (`.git/info/exclude`, never the shared `.gitignore`) gets the lines that stop
//! todo files, claims and id markers being committed. Idempotent self-healing at
//! the point of writing, as the older scripts did.
//!
//! The claim and marker lines are always added, even in a project that tracks
//! its backlog: a claim is machine-local state (it holds session ids and pids)
//! and a marker is transient. The broad `.claude/todos/` line is added unless a
//! file under it is already tracked, the sign that the project opted in.

use std::path::Path;

const BACKLOG: &str = ".claude/todos/";
const ALWAYS: [&str; 2] = [".claude/todos/.claims/", ".claude/todos/*-.reserved"];

/// Makes sure the three lines are in `<repo>/.git/info/exclude`. Does nothing
/// when `.git` is not a directory (a worktree or submodule pointer file: the
/// backlog lives in the main checkout). Never fails the caller.
pub fn ensure(repo: &Path) {
    let git = repo.join(".git");
    if !git.is_dir() {
        return;
    }
    let tracked = backlog_is_tracked(repo);
    if let Err(e) = ensure_lines(&git.join("info").join("exclude"), !tracked) {
        log::warn!("todos: could not update {}: {e}", git.join("info").join("exclude").display());
    }
}

fn backlog_is_tracked(repo: &Path) -> bool {
    let mut cmd = std::process::Command::new("git");
    cmd.arg("-C").arg(repo).args(["ls-files", "--", BACKLOG]);
    crate::util::process::hide_console(&mut cmd);
    cmd.output().map(|o| o.status.success() && !o.stdout.iter().all(u8::is_ascii_whitespace)).unwrap_or(false)
}

/// Appends the missing lines to the exclude file at `path`; `with_backlog`
/// says whether the broad backlog line is wanted too.
pub(crate) fn ensure_lines(path: &Path, with_backlog: bool) -> std::io::Result<()> {
    let existing = std::fs::read_to_string(path).unwrap_or_default();
    let has = |line: &str| existing.lines().any(|l| l.trim() == line);
    let mut wanted: Vec<&str> = ALWAYS.to_vec();
    if with_backlog {
        wanted.insert(0, BACKLOG);
    }
    let missing: Vec<&str> = wanted.into_iter().filter(|l| !has(l)).collect();
    if missing.is_empty() {
        return Ok(());
    }
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let mut text = existing;
    if !text.is_empty() && !text.ends_with('\n') {
        text.push('\n');
    }
    for l in missing {
        text.push_str(l);
        text.push('\n');
    }
    std::fs::write(path, text)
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

    #[test]
    fn a_worktree_pointer_file_is_left_alone() {
        let d = tempfile::tempdir().unwrap();
        std::fs::write(d.path().join(".git"), "gitdir: elsewhere\n").unwrap();
        ensure(d.path());
        assert!(!d.path().join("info").exists());
    }
}
