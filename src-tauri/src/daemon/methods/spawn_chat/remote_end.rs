//! Ending a chat a session started on a paired machine with `spawn_chat`'s `machine`
//! argument (`close_session` with `session_id`). `close_session` alone only ends the
//! calling chat, so before this nothing an agent could call ended a chat it had started
//! on another machine.
//!
//! The caller may end only a chat IT started there: `STARTED` remembers which session
//! started which remote chat. It is in memory on purpose: after a restart this daemon no
//! longer knows who started what, and the call is refused, never guessed. The host
//! enforces its side too: a peer with the "Can drive chats" switch off may still end the
//! chats it started (`machines::peer_scope`), and the host's own `end_session` puts a main
//! chat away or holds it for Joe rather than deleting it, which is reported back as not
//! closed.

use crate::daemon::state::DaemonState;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};

/// Remote chat id -> the session that started it.
static STARTED: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();

fn started() -> std::sync::MutexGuard<'static, HashMap<String, String>> {
    STARTED.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner())
}

/// Called with a forwarded `spawn_chat`'s answer: remembers `caller` as the starter of the
/// chat it names. A failed spawn names none.
pub(super) fn note_started(result: &Value, caller: &str) {
    if let Some(sid) = result["session_id"].as_str().filter(|_| result["ok"] == true) {
        started().insert(sid.to_string(), caller.to_string());
    }
}

/// End `target`, a chat on a paired machine that `caller` started. The body the tool answers
/// with: `ok:false` and the reason when it is refused, offline, or held for Joe.
pub(crate) async fn end_remote_chat(state: &Arc<DaemonState>, caller: &str, target: &str) -> Value {
    let Some(machine_id) = crate::daemon::machines::mirrored_owner(state, target) else {
        // A chat of this machine is not this tool's: `close_session` with no id ends the caller.
        return json!({"ok": false, "error": format!("no chat {target} on a paired machine: only a chat you started on another machine with spawn_chat can be ended this way")});
    };
    let label = crate::daemon::machines::forward::peer_label(state, &machine_id);
    if started().get(target).map(String::as_str) != Some(caller) {
        return json!({"ok": false, "error": format!("{target} on {label} was not started by this chat, so it is not yours to end")});
    }
    let client = match crate::daemon::machines::forward::resolve_peer_client(state, &machine_id).await {
        Ok(c) => c,
        Err(e) => return json!({"ok": false, "error": e.message, "code": e.code}),
    };
    match client.call("end_session", json!({"session_id": target, "via": "agent close_session"})).await {
        Ok(answer) if answer["held"] == true => json!({
            "ok": false,
            "error": format!("{label} did not close it: it is a main chat that is put away or waiting for Joe, never deleted"),
        }),
        Ok(_) => {
            started().remove(target);
            json!({"ok": true, "machine": label})
        }
        Err(e) => {
            let e = crate::daemon::machines::forward::map_peer_session_err(e, &label);
            json!({"ok": false, "error": e.message, "code": e.code})
        }
    }
}

#[cfg(test)]
mod tests;
