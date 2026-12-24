//! `complete_todo`: the owner's claim goes, the note is appended, the file moves
//! to `done/` and its PLAN.md line is pruned. The move itself is
//! `todo_actions::archive`, the same code the Backlog panel's Archive uses, so a
//! todo completed by a chat and one archived by hand end in the same state.

use super::claims::clear_for_completion;
use super::proc_id::{Env, Owner};
use super::FileStore;
use crate::ipc::ai_todos::AiTodoArchived;
use crate::project_dashboard::{todo_actions, todo_ids};

pub fn complete(store: &FileStore, id: &str, note: Option<&str>, owner: &Owner, device: &str, env: &Env) -> Result<AiTodoArchived, String> {
    let path = todo_ids::find_todo_file(store.dir(), id, device)?;
    let key = path
        .file_name()
        .and_then(|n| todo_ids::parse_file_name(&n.to_string_lossy()))
        .map(|p| p.key)
        .ok_or_else(|| format!("{} is not a todo file", path.display()))?;
    // A live peer's claim refuses before anything is touched; this session's own
    // and a dead session's are cleared so `archive` (which refuses a live claim)
    // can run.
    clear_for_completion(store, &key, owner, env)?;
    todo_actions::archive(store.dir(), id, note, device)
}
