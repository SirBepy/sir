//! The five todo MCP tools over one [`FileStore`]: `file_todo`, `claim_todo`,
//! `release_todo`, `complete_todo`, `list_todos`. This is the pure half (JSON in,
//! JSON out, no session or settings lookup) so a test drives it with a temp
//! folder; `hooks_server::todos` resolves the repo and the owner and calls it.
//! Every answer is `{"ok": bool, ...}`, a refusal naming what to change.

use super::claims::{self, ClaimKind};
use super::file::{self, NewTodo};
use super::{complete, Env, FileStore, Owner};
use crate::project_dashboard::todo_read;
use serde_json::{json, Value};

pub const TOOL_FILE: &str = "file_todo";
pub const TOOL_CLAIM: &str = "claim_todo";
pub const TOOL_RELEASE: &str = "release_todo";
pub const TOOL_COMPLETE: &str = "complete_todo";
pub const TOOL_LIST: &str = "list_todos";

/// Every tool name, in the order the schema lists them.
pub const TOOLS: [&str; 5] = [TOOL_FILE, TOOL_CLAIM, TOOL_RELEASE, TOOL_COMPLETE, TOOL_LIST];

/// A todo rated this or lower by the cleanup pass is a delete candidate; the
/// Backlog panel's "Rated low" lens uses the same line.
pub const RATED_LOW_MAX: u8 = 4;

/// Most rows `list_todos` returns, so one call cannot flood a chat's context.
const LIST_MAX: usize = 200;

fn fail(error: impl Into<String>) -> Value {
    json!({"ok": false, "error": error.into()})
}

/// The ids a claim or release call names: `ids` (a list) or `id` (one).
fn ids_arg(args: &Value) -> Vec<String> {
    let mut out: Vec<String> = match args.get("ids") {
        Some(Value::Array(a)) => a.iter().filter_map(Value::as_str).map(str::to_string).collect(),
        Some(Value::String(s)) => vec![s.clone()],
        _ => Vec::new(),
    };
    if let Some(one) = args.get("id").and_then(Value::as_str) {
        out.push(one.to_string());
    }
    out.retain(|s| !s.trim().is_empty());
    out
}

/// Runs `tool` on `store` with the call's `args`. `device` is this machine's
/// todo label, `owner` the calling chat.
pub fn run(tool: &str, args: &Value, store: &FileStore, owner: &Owner, device: &str, env: &Env) -> Value {
    match tool {
        TOOL_FILE => file(args, store, owner, device, env),
        TOOL_CLAIM => {
            let ids = ids_arg(args);
            if ids.is_empty() {
                return fail("claim_todo needs ids (a list of todo ids)");
            }
            let results = claims::claim(store, &ids, owner, device, env);
            // Whole call is ok only when every id is now this chat's, so a model
            // that skims the flag cannot run a todo a peer holds.
            let all = results.iter().all(|r| matches!(r.kind, ClaimKind::Claimed | ClaimKind::Reclaimed));
            json!({"ok": all, "results": results})
        }
        TOOL_RELEASE => {
            let ids = ids_arg(args);
            if ids.is_empty() {
                return fail("release_todo needs ids (a list of todo ids)");
            }
            let results = claims::release(store, &ids, owner, device, env);
            // A refused release (a peer's claim, a failed delete) must not read as success;
            // an id with no claim at all has nothing to release and is fine.
            let ok = results.iter().all(|r| r.released || r.message.starts_with("no claim"));
            json!({"ok": ok, "results": results})
        }
        TOOL_COMPLETE => {
            let Some(id) = args.get("id").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) else {
                return fail("complete_todo needs id");
            };
            let note = args.get("note").and_then(Value::as_str);
            match complete::complete(store, id, note, owner, device, env) {
                Ok(done) => json!({"ok": true, "id": done.id, "done_path": done.done_path, "already_done": done.already_done}),
                Err(e) => fail(e),
            }
        }
        TOOL_LIST => list(args, store),
        other => fail(format!("unknown todo tool {other}")),
    }
}

fn file(args: &Value, store: &FileStore, owner: &Owner, device: &str, env: &Env) -> Value {
    let todo: NewTodo = match serde_json::from_value(args.clone()) {
        Ok(t) => t,
        Err(e) => return fail(format!("file_todo needs title, kind, origin, summary and sections: {e}")),
    };
    match file::file_todo(store, device, &todo, owner, env) {
        Ok(f) => json!({"ok": true, "id": f.id, "path": f.path}),
        Err(e) => fail(e),
    }
}

fn list(args: &Value, store: &FileStore) -> Value {
    // `guide` returns a shipped workflow prompt instead of a list: the long text is
    // read on demand so it costs nothing on a turn that never touches todos.
    if let Some(name) = args.get("guide").and_then(Value::as_str).map(str::trim).filter(|g| !g.is_empty()) {
        return match crate::daemon::claude_config::todo_prompts::guide(name) {
            Some(text) => json!({"ok": true, "guide": name, "text": text}),
            None => {
                let names: Vec<&str> = crate::daemon::claude_config::todo_prompts::GUIDES.iter().map(|(n, _)| *n).collect();
                fail(format!("no guide named {name:?}; the guides are {}", names.join(", ")))
            }
        };
    }
    let flag = |k: &str| args.get(k).and_then(Value::as_bool);
    let group = args.get("group").and_then(Value::as_str).map(str::trim).filter(|g| !g.is_empty());
    let backlog = todo_read::list_backlog(store.dir());
    let rows: Vec<_> = backlog
        .todos
        .iter()
        .filter(|t| flag("needs_input").is_none_or(|w| t.needs_input == w))
        .filter(|t| flag("claimed").is_none_or(|w| t.claimed == w))
        .filter(|t| flag("rated_low").is_none_or(|w| t.worth.is_some_and(|n| n <= RATED_LOW_MAX) == w))
        // "unplanned" names the todos no PLAN.md group holds, as the panel does.
        .filter(|t| match group {
            None => true,
            Some(g) if g.eq_ignore_ascii_case("unplanned") => t.group.is_none(),
            Some(g) => t.group.as_deref().is_some_and(|tg| tg.eq_ignore_ascii_case(g)),
        })
        .collect();
    let total = rows.len();
    let todos: Vec<Value> = rows
        .into_iter()
        .take(LIST_MAX)
        .map(|t| {
            json!({
                "id": t.id, "title": t.title, "summary": t.summary, "origin": t.origin,
                "type": t.todo_type, "group": t.group, "claimed": t.claimed,
                "needs_input": t.needs_input, "worth": t.worth, "due": t.due,
            })
        })
        .collect();
    json!({"ok": true, "total": total, "groups": backlog.groups, "todos": todos})
}
