//! The todo workflow's write side: reserve an id, file a todo, claim and release
//! it, complete it. One module owns every rule so a chat never has to run a
//! global script or hook for them (pc-1996, pc-1811).
//!
//! The on-disk format is the one `.claude/todos/` already has, byte for byte
//! where another writer can see it: a claim file or id marker written here and
//! one written by the older PowerShell scripts exclude each other, so a chat on
//! the old path and one on this path can never both run a todo. Reading and
//! PLAN.md editing stay in `project_dashboard` (`todo_read`, `todo_actions`,
//! `plan_edit`); this module reuses them rather than parsing a second time.
//!
//! The todo folder is always the MAIN checkout's `<repo>/.claude/todos`: the
//! backlog is gitignored, so a worktree never has one. [`FileStore::for_repo`]
//! takes that repo folder; resolving a chat's cwd to it is the caller's job.

pub mod claims;
pub mod complete;
pub mod exclude;
pub mod file;
pub mod guard;
pub mod ids;
mod proc_id;
pub mod tools;

use std::path::{Path, PathBuf};
use std::time::SystemTime;

pub use proc_id::{Env, Owner};

/// A repo's todo folder. Every operation takes one, so the store behind the
/// tools can change (pc-1813) without the tools changing.
#[derive(Clone, Debug)]
pub struct FileStore {
    dir: PathBuf,
}

impl FileStore {
    /// The store of the repo checked out at `repo`.
    pub fn for_repo(repo: &Path) -> FileStore {
        FileStore { dir: repo.join(".claude").join("todos") }
    }

    /// A store over an explicit todos folder (tests, and the daemon when it
    /// already resolved the folder).
    pub fn at(dir: PathBuf) -> FileStore {
        FileStore { dir }
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    pub fn done_dir(&self) -> PathBuf {
        self.dir.join("done")
    }

    pub fn claims_dir(&self) -> PathBuf {
        self.dir.join(".claims")
    }
}

/// How long a claim or an id marker may sit untouched before it can be stale:
/// the same four hours the older scripts and the dashboard use.
pub(crate) const STALE_AFTER_SECS: u64 = 4 * 60 * 60;

/// Creates `dir/name` with `text` only when nothing is there yet, atomically:
/// the text goes to a private temp file and a hard link publishes it, which
/// fails when the name exists. `rename` would silently replace the other
/// writer's file on Windows. `Ok(true)` means this call created it.
pub(crate) fn publish_new(dir: &Path, name: &str, text: &str) -> std::io::Result<bool> {
    use std::sync::atomic::{AtomicU64, Ordering};
    static SEQ: AtomicU64 = AtomicU64::new(0);
    std::fs::create_dir_all(dir)?;
    let tmp = dir.join(format!("{name}.tmp-{}-{}", std::process::id(), SEQ.fetch_add(1, Ordering::Relaxed)));
    std::fs::write(&tmp, text)?;
    let linked = std::fs::hard_link(&tmp, dir.join(name));
    let _ = std::fs::remove_file(&tmp);
    match linked {
        Ok(()) => Ok(true),
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => Ok(false),
        Err(e) => Err(e),
    }
}

/// Whole seconds from `then` to `now`, zero when `then` is in the future.
pub(crate) fn age_secs(then: SystemTime, now: SystemTime) -> u64 {
    now.duration_since(then).map(|d| d.as_secs()).unwrap_or(0)
}

#[cfg(test)]
mod tests;
#[cfg(test)]
mod tool_tests;
