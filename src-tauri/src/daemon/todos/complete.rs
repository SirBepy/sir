//! `complete_todo`: the note is appended, the file moves to `done/`, its PLAN.md
//! line is pruned, and only then the owner's claim goes. The move itself is
//! `todo_actions::archive_claimed`, the Backlog panel's Archive without its claim
//! check, so a todo completed by a chat and one archived by hand end in the same state.

use super::claims::{check_completion, clear_after_completion};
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
        // Only a missing todo can mean done; an ambiguous id or a text that is no id stays an error.
        Err(e @ (todo_ids::TodoLookupError::NotAnId { .. } | todo_ids::TodoLookupError::Ambiguous { .. })) => return Err(e.into()),
        Err(e @ todo_ids::TodoLookupError::NotFound { .. }) => {
            let done = already_done(store, id, device).ok_or_else(|| e.to_string())?;
            // A claim left on a todo that is already done has nothing to guard.
            if let Some(key) = todo_ids::parse_wanted(&done.id).and_then(|w| match w {
                todo_ids::Wanted::Key(k) => Some(k),
                _ => None,
            }) {
                clear_after_completion(store, &key, owner, env);
            }
            return Ok(done);
        }
    };
    let key = path
        .file_name()
        .and_then(|n| todo_ids::parse_file_name(&n.to_string_lossy()))
        .map(|p| p.key)
        .ok_or_else(|| format!("{} is not a todo file", path.display()))?;
    // The caller must hold the claim and no live peer may: checked before anything is
    // touched. The claim stays through the move, so a move that fails leaves the todo
    // still held by this chat instead of free for a peer.
    check_completion(store, &key, owner, env)?;
    let a = todo_actions::archive_claimed(store.dir(), id, note, device)?;
    clear_after_completion(store, &key, owner, env);
    Ok(Completed { id: a.id, done_path: a.done_path, already_done: false })
}

fn already_done(store: &FileStore, id: &str, device: &str) -> Option<Completed> {
    let path = todo_ids::find_todo_file(&store.done_dir(), id, device).ok()?;
    let key = todo_ids::parse_file_name(&path.file_name()?.to_string_lossy())?.key;
    Some(Completed { id: key.canonical(), done_path: path.to_string_lossy().into_owned(), already_done: true })
}
