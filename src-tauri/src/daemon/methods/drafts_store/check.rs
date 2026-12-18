//! "Send after Claude checks" (pc-2008 round 4). Joe's click arms one wording: `arm_draft_send` (desktop or phone only,
//! the same gate as Send) records the exact version, words and ticket he saw. A chat then answers the check with
//! `write_draft` action `checked`: `ok` releases the armed post through `send_message_draft_in`, a failed check says
//! its note on the card and posts nothing. A chat can never post on its own: with no armed mark, or a mark whose
//! version or words changed since (Claude revised the draft, Joe edited it), `checked` posts nothing.
//!
//! The armed marks live in memory only. A daemon restart forgets them, which is the safe direction: nothing posts.

use super::people_resolve::target_of;
use super::send::{comment_call, posted_key, read_wording, send_message_draft_in, SendParams};
use super::{draft_project, publish_changed, recipient_from, resolve_id};
use crate::daemon::rpc::Transport;
use crate::daemon::state::DaemonState;
use crate::sessions::message_drafts::{self as store};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// A check that has not answered by now no longer releases a post Joe armed long ago.
const ARM_TTL: Duration = Duration::from_secs(30 * 60);

struct Armed {
    /// `posted_key` of the version and words Joe saw.
    key: String,
    session_id: String,
    /// The ticket Joe saw: the post goes there or nowhere.
    ticket: String,
    at: Instant,
}

static ARMED: Mutex<Option<HashMap<String, Armed>>> = Mutex::new(None);

fn with_armed<T>(f: impl FnOnce(&mut HashMap<String, Armed>) -> T) -> T {
    let mut guard = ARMED.lock().unwrap_or_else(|e| e.into_inner());
    f(guard.get_or_insert_with(HashMap::new))
}

pub(super) struct ArmParams {
    pub session_id: String,
    pub id: String,
    pub recipient: String,
    pub version: u32,
    pub ticket: String,
    /// Only forget the wording's armed mark: a plain Check, or a check that could not be sent, must not leave an
    /// older "send after the check" waiting for some later `checked` answer.
    pub disarm: bool,
}

/// The mark's key: one armed post per wording.
fn wording_of(draft_id: &str, recipient: &str) -> String {
    format!("{draft_id}/{}", recipient.trim().to_lowercase())
}

/// Joe's click on "Send after Claude checks". Refuses what Send itself would refuse, so a mark never exists for a
/// wording that could not be posted.
pub(super) fn arm_draft_send_in(root: Option<&Path>, state: &Arc<DaemonState>, transport: &Transport, p: ArmParams) -> Result<Value, String> {
    if !matches!(transport, Transport::Local | Transport::Phone) {
        return Err("sending is only for your own desktop or phone".to_string());
    }
    let project_id = draft_project(root, state, &p.session_id, &p.id)?;
    if p.disarm {
        // Forgotten before anything can fail: a wording renamed or dropped meanwhile must not keep its mark.
        with_armed(|m| m.remove(&wording_of(&p.id, &p.recipient)));
    }
    let (draft, variant) = read_wording(root, &project_id, &p.id, &p.recipient)?;
    if p.disarm {
        with_armed(|m| m.remove(&wording_of(&draft.id, &variant.recipient)));
        return Ok(json!({"ok": true, "armed": false}));
    }
    if variant.sent {
        return Err("this wording is already marked sent. Nothing will be sent.".to_string());
    }
    if variant.current != p.version {
        return Err("the draft changed after you opened it. Look at it again.".to_string());
    }
    let Some(body) = variant.versions.iter().find(|v| v.n == p.version).map(|v| v.body.clone()).filter(|b| !b.trim().is_empty()) else {
        return Err("there is nothing to send.".to_string());
    };
    let Some(target) = target_of(&draft, &variant) else {
        return Err("this draft has no ticket to post on: copy it instead.".to_string());
    };
    if !target.key.trim().eq_ignore_ascii_case(p.ticket.trim()) {
        return Err("the ticket on the draft changed after you opened it. Look at it again.".to_string());
    }
    comment_call(&target, &body)?;
    let wording = wording_of(&draft.id, &variant.recipient);
    with_armed(|m| {
        m.retain(|_, a| a.at.elapsed() < ARM_TTL);
        m.insert(wording, Armed { key: posted_key(&wording_of(&draft.id, &variant.recipient), p.version, &body), session_id: p.session_id.clone(), ticket: target.key.clone(), at: Instant::now() });
    });
    Ok(json!({"ok": true, "armed": true}))
}

/// Says a note on the shown version of the wording, for the card.
fn say(root: Option<&Path>, project_id: &str, draft_id: &str, recipient: &str, version: u32, note: &str) {
    let _ = match root {
        Some(r) => store::set_check_note_at(&store::draft_path(r, project_id), draft_id, recipient, version, Some(note)),
        None => store::set_check_note(project_id, draft_id, recipient, version, Some(note)),
    };
}

/// `write_draft` action `checked`. `ok` false (or no `ok`) says the note and posts nothing; `ok` true posts only
/// what Joe armed, only while its version and words are still the ones he saw.
pub(super) fn checked_in(root: Option<&Path>, state: &Arc<DaemonState>, project_id: &str, args: &Value) -> Result<Value, String> {
    let s = |key: &str| args.get(key).and_then(Value::as_str).unwrap_or("").to_string();
    let id = s("id");
    let recipient = recipient_from(root, project_id, &id, &s("recipient"));
    let full = resolve_id(root, project_id, &id)?;
    let (draft, variant) = read_wording(root, project_id, &full, &recipient)?;
    let wording = wording_of(&draft.id, &variant.recipient);
    let version = variant.current;
    let armed = with_armed(|m| m.remove(&wording)).filter(|a| a.at.elapsed() < ARM_TTL);
    let ok = args.get("ok").and_then(Value::as_bool).unwrap_or(false);
    if !ok {
        let note = s("note");
        let note = if note.trim().is_empty() { "Claude found a problem with it." } else { note.trim() };
        say(root, project_id, &draft.id, &variant.recipient, version, note);
        publish_changed(state, project_id);
        return Ok(json!({"ok": true, "sent": false, "held": armed.is_some()}));
    }
    // A passing check clears an older complaint about this wording.
    if variant.check_note.is_some() {
        let _ = match root {
            Some(r) => store::set_check_note_at(&store::draft_path(r, project_id), &draft.id, &variant.recipient, version, None),
            None => store::set_check_note(project_id, &draft.id, &variant.recipient, version, None),
        };
        publish_changed(state, project_id);
    }
    let Some(armed) = armed else {
        return Ok(json!({"ok": true, "sent": false, "armed": false}));
    };
    let body = variant.versions.iter().find(|v| v.n == version).map(|v| v.body.clone()).unwrap_or_default();
    if armed.key != posted_key(&wording, version, &body) {
        say(root, project_id, &draft.id, &variant.recipient, version, "The wording changed while it was being checked, so nothing was sent. Read it and press Send again.");
        publish_changed(state, project_id);
        return Ok(json!({"ok": true, "sent": false, "changed": true}));
    }
    // Undone, archived or already sent since Joe armed it: the mark is spent and nothing posts.
    if variant.sent || matches!(draft.state, store::DraftState::Archived | store::DraftState::Copied) {
        return Ok(json!({"ok": true, "sent": false, "stale": true}));
    }
    let Some(target) = target_of(&draft, &variant) else {
        return Err("this draft has no ticket to post on.".to_string());
    };
    if !target.key.trim().eq_ignore_ascii_case(armed.ticket.trim()) {
        say(root, project_id, &draft.id, &variant.recipient, version, "The ticket changed while it was being checked, so nothing was sent. Press Send again.");
        publish_changed(state, project_id);
        return Ok(json!({"ok": true, "sent": false, "changed": true}));
    }
    let handle = tokio::runtime::Handle::try_current().map_err(|_| "no runtime to send on".to_string())?;
    let (state, root, project_id) = (state.clone(), root.map(Path::to_path_buf), project_id.to_string());
    let params = SendParams {
        session_id: armed.session_id,
        id: draft.id.clone(),
        recipient: variant.recipient.clone(),
        version,
        client_msg_id: format!("check-{}", uuid::Uuid::new_v4().simple()),
        ticket: armed.ticket.clone(),
    };
    let (draft_id, who) = (draft.id.clone(), variant.recipient.clone());
    handle.spawn(async move {
        // The armed mark is Joe's click: the post is the same one a Send press makes, as the desktop.
        if let Err(e) = send_message_draft_in(root.as_deref(), &state, &Transport::Local, params).await {
            say(root.as_deref(), &project_id, &draft_id, &who, version, &e);
            publish_changed(&state, &project_id);
        }
    });
    Ok(json!({"ok": true, "sending": true}))
}
