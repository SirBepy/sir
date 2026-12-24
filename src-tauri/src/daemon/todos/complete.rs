//! `complete_todo`: the owner's claim goes, the note is appended, the file moves
//! to `done/` and its PLAN.md line is pruned. The move itself is
//! `todo_actions::archive`, the same code the Backlog panel's Archive uses, so a
//! todo completed by a chat and one archived by hand end in the same state.

use super::claims::{clear_for_completion, restore_claims};
use super::proc_id::{Env, Owner};
use super::FileStore;
use crate::project_dashboard::{todo_actions, todo_ids};

/// What `complete_todo` reports.
#[derive(Clone, Debug)]
pub struct Completed {
    pub id: String,
    pub done_path: String,
    /// The todo was already in `done/`, so nothing moved.
    pub already_done: bool,
}

pub fn complete(store: &FileStore, id: &str, note: Option<&str>, owner: &Owner, device: &str, env: &Env) -> Result<Completed, String> {
    let path = match todo_ids::find_todo_file(store.dir(), id, device) {
        Ok(p) => p,
        // A second complete of a todo that is already done (a retry after a lost answer)
        // is a no-op, not a "no todo" error.
        // Only "no such todo" can mean done; an ambiguous id or unreadable folder stays an error.
        Err(e) if !e.starts_with("no todo") => return Err(e),
        Err(e) => {
            let done = already_done(store, id, device).ok_or(e)?;
            // A claim left on a todo that is already done has nothing to guard.
            if let Some(key) = todo_ids::parse_wanted(&done.id).and_then(|w| match w {
                todo_ids::Wanted::Key(k) => Some(k),
                _ => None,
            }) {
                let _ = clear_for_completion(store, &key, owner, env);
            }
            return Ok(done);
        }
    };
    let key = path
        .file_name()
        .and_then(|n| todo_ids::parse_file_name(&n.to_string_lossy()))
        .map(|p| p.key)
        .ok_or_else(|| format!("{} is not a todo file", path.display()))?;
    // A live peer's claim refuses before anything is touched; this session's own
    // and a dead session's are cleared so `archive` (which refuses a live claim)
    // can run. If the move then fails, this session's own claim is put back so the
    // todo is not left free for a peer while the chat still holds it.
    let removed = clear_for_completion(store, &key, owner, env)?;
    match todo_actions::archive(store.dir(), id, note, device) {
        Ok(a) => Ok(Completed { id: a.id, done_path: a.done_path, already_done: false }),
        Err(e) => {
            restore_claims(store, &removed);
            Err(e)
        }
    }
}

fn already_done(store: &FileStore, id: &str, device: &str) -> Option<Completed> {
    let path = todo_ids::find_todo_file(&store.done_dir(), id, device).ok()?;
    let key = todo_ids::parse_file_name(&path.file_name()?.to_string_lossy())?.key;
    Some(Completed { id: key.canonical(), done_path: path.to_string_lossy().into_owned(), already_done: true })
}
