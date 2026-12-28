//! `clarify_question`: Joe's "I do not understand this" line on a question card.
//!
//! The card's chat column (docs/design/question-clarify-chat) sends what Joe types to the
//! chat that asked. The asker is not blocked on the card (it ended its turn when the card
//! posted), so the line travels as an ordinary message to that chat, and the asker answers by
//! asking again with `replaces` (the card to take down) and `clarify_reply` (its words to Joe).
//!
//! This method is the strict front door for the first half: it keeps Joe's line on the card's
//! own record (`clarify_thread`, so a reopened window, a phone and a peer machine read the same
//! thread), says whether the asker is still there to answer, and hands back the one message
//! the client then sends. It never delivers anything itself: delivery is the usual
//! `send_message`, with its busy, held and respawn handling.
//!
//! The second half is [`take_over`] and [`retract`], called by `hooks_server::question` when
//! an `ask_user_question` call carries `replaces`: the thread moves to the new card and the
//! old one is withdrawn, so the card Joe is reading changes in place.

use crate::daemon::rpc::{RpcError, Router};
use crate::daemon::state::DaemonState;
use serde_json::{json, Value};
use std::sync::Arc;

/// Cap on one typed line. Far past any sentence put in a card's side column.
const MAX_TEXT_BYTES: usize = 4 * 1024;
/// A thread older than this loses its oldest lines: it rides every card poll.
pub(crate) const MAX_THREAD_LINES: usize = 40;
/// Cap on the asker's words to Joe, in bytes.
pub(crate) const MAX_REPLY_BYTES: usize = 8 * 1024;

fn refused(error: String) -> Value {
    json!({ "ok": false, "error": error })
}

/// Whether the chat that asked can no longer answer: no such chat, or one that has ended
/// (a finished or stopped sub included). The daemon takes the cards of an ended chat down, so
/// this is mostly the moment between Joe typing and the sweep; a chat that merely went idle
/// (its child stopped) is not gone, a message wakes it like any typed send.
pub(crate) fn asker_gone(state: &DaemonState, session_id: &str) -> bool {
    state.registry.get(session_id).map_or(true, |i| i.ended_at.is_some())
}

/// The message the client sends to the asking chat for Joe's `text` about card `id`.
fn message_for(id: &str, text: &str) -> String {
    format!("About your open question card {id}: {text}")
}

/// The card's recorded thread lines, oldest first, with anything that is not a well-formed line dropped.
fn thread_of(payload: &Value) -> Vec<Value> {
    payload["clarify_thread"]
        .as_array()
        .map(|lines| {
            lines
                .iter()
                .filter(|l| matches!(l["from"].as_str(), Some("joe" | "claude")) && l["text"].as_str().is_some())
                .cloned()
                .collect()
        })
        .unwrap_or_default()
}

fn push_line(thread: &mut Vec<Value>, from: &str, text: &str) {
    thread.push(json!({ "from": from, "text": text }));
    if thread.len() > MAX_THREAD_LINES {
        let extra = thread.len() - MAX_THREAD_LINES;
        thread.drain(..extra);
    }
}

/// The whole method, split out of the router closure so tests drive it directly.
///
/// `text` of `None` is a look at the column (the asker's state and the thread so far) and
/// writes nothing.
pub(crate) async fn clarify_question(
    state: &Arc<DaemonState>,
    request_id: &str,
    session_id: Option<&str>,
    text: Option<&str>,
) -> Value {
    let Some(payload) = state.prompt_payload(request_id).await else {
        return refused(format!(
            "no open question card has the id {request_id:?}: it was already answered, withdrawn or reworded, or the id is wrong"
        ));
    };
    let is_card = state.prompt_event(request_id).await.as_deref() == Some("question-requested");
    // A daemon card (stuck sub, close approval) has no asker to put a question to; a tiny yes/no
    // has no card to hold a column.
    if !is_card || payload["daemon_card"].as_bool() == Some(true) || crate::daemon::hooks_server::tiny_question::payload_is_tiny(&payload) {
        return refused(format!("{request_id:?} is not a question card that a chat asked, so there is nobody to put a question to"));
    }
    let owner = payload["session_id"].as_str().unwrap_or_default().to_string();
    // A sub's card shows in its main chat, so a client that only knows the window it drew the
    // card in names that chat; the asker and the display chat both belong to this card.
    let display = payload["display_session_id"].as_str().unwrap_or_default();
    if let Some(sid) = session_id.filter(|s| !s.is_empty()) {
        if sid != owner && sid != display {
            return refused(format!("the card {request_id:?} belongs to another chat than {sid:?}: ask from the chat that asked it"));
        }
    }
    let gone = asker_gone(state, &owner);
    let Some(text) = text else {
        return json!({ "ok": true, "gone": gone, "thread": thread_of(&payload) });
    };
    let text = text.trim();
    if text.is_empty() {
        return refused("an empty line: send the words Joe typed".to_string());
    }
    if text.len() > MAX_TEXT_BYTES {
        return refused(format!("the line is {} bytes, over the {MAX_TEXT_BYTES}-byte cap: shorten it", text.len()));
    }
    if gone {
        return json!({ "ok": true, "gone": true, "thread": thread_of(&payload) });
    }
    let line = text.to_string();
    let kept = state
        .update_prompt_payload(request_id, |p| {
            let mut thread = thread_of(p);
            push_line(&mut thread, "joe", &line);
            p["clarify_thread"] = Value::Array(thread);
        })
        .await;
    // Joe answered or skipped the card between the read above and this write: nothing to send about.
    if !kept {
        return refused(format!("the question card {request_id:?} was answered or withdrawn a moment ago, so the line was not sent"));
    }
    let thread = state.prompt_payload(request_id).await.map(|p| thread_of(&p)).unwrap_or_default();
    json!({ "ok": true, "gone": false, "thread": thread, "message": message_for(request_id, text) })
}

/// What a reworded card inherits from the card it replaces, or why it replaces nothing.
pub(crate) struct Takeover {
    /// The card to withdraw.
    pub old_id: String,
}

/// Moves the thread of the card `replaces` onto `payload` (the new card) and appends the
/// asker's `clarify_reply` to it. `None` when `replaces` names no open card of this asker
/// (Joe answered or skipped it meanwhile, or the id is another chat's), in which case the new
/// card is an ordinary one and nothing is withdrawn: a call can never take down a card it did
/// not ask.
pub(crate) async fn take_over(
    state: &Arc<DaemonState>,
    payload: &mut Value,
    replaces: &str,
    session_id: Option<&str>,
    reply: Option<&str>,
) -> Option<Takeover> {
    let old = state.prompt_payload(replaces).await?;
    if state.prompt_event(replaces).await.as_deref() != Some("question-requested")
        || old["daemon_card"].as_bool() == Some(true)
        // Two chat-less calls must not count as the same asker (None == None).
        || session_id.is_none()
        || old["session_id"].as_str() != session_id
        // The cards clarify_question refuses to hold a column for are not taken down by it either:
        // a sub's final-stamp card and a yes/no must stay until Joe answers them.
        || !old["final_stamp"].is_null()
        || crate::daemon::hooks_server::tiny_question::payload_is_tiny(&old)
        || crate::daemon::hooks_server::tiny_question::payload_is_tiny(payload)
    {
        return None;
    }
    let mut thread = thread_of(&old);
    // The MCP tool caps the reply, but the loopback route does not pass through it.
    let reply = reply.map(|r| &r[..r.floor_char_boundary(MAX_REPLY_BYTES)]);
    if let Some(reply) = reply.map(str::trim).filter(|r| !r.is_empty()) {
        push_line(&mut thread, "claude", reply);
    }
    payload["clarify_thread"] = Value::Array(thread);
    payload["replaces"] = json!(replaces);
    Some(Takeover { old_id: replaces.to_string() })
}

/// Withdraws the replaced card the way any dropped card goes: its record, its waiters and a
/// `question_expired` frame so every window takes the card down.
pub(crate) async fn retract(state: &Arc<DaemonState>, old_id: &str) {
    let Some(old) = state.prompt_payload(old_id).await else { return };
    state.remove_prompt(old_id).await;
    crate::daemon::hooks_server::ask_dedupe_wake::on_settled(state, old_id);
    crate::daemon::subchats::card_log::release_reply(state, old_id, &old);
    state.notifier.publish("question_expired", json!({ "session_id": old["session_id"], "id": old_id }));
}

/// The asker takes down its own open card because Joe's reply made it stale (`withdraw_question`).
/// Only the asker's own durable question card goes: another chat's, a broker or daemon card and a
/// sub's final stamp stay until Joe answers them. The chat's `question` awaiting clears unless a
/// sibling card is still open, so the dashboard's count and its click agree again.
pub(crate) async fn withdraw(state: &Arc<DaemonState>, id: &str, session_id: Option<&str>) -> Result<(), String> {
    let gone = || format!("{id:?} is not an open question card of this chat (Joe may have answered it already), so nothing was withdrawn.");
    let Some(old) = state.prompt_payload(id).await else { return Err(gone()) };
    if state.prompt_event(id).await.as_deref() != Some("question-requested")
        || old["daemon_card"].as_bool() == Some(true)
        // Two chat-less calls must not count as the same asker (None == None).
        || session_id.is_none()
        || old["session_id"].as_str() != session_id
        || !old["final_stamp"].is_null()
        || crate::daemon::broker::cards::is_broker_prompt(state, id).await
    {
        return Err(gone());
    }
    retract(state, id).await;
    if let Some(sid) = session_id {
        if state.clear_question_awaiting_if_no_others_pending(sid).await {
            crate::daemon::machines::publish_instances_changed(state);
        }
    }
    Ok(())
}

pub(super) fn register(router: &mut Router, state: Arc<DaemonState>) {
    router.register("clarify_question", move |params, _ctx| {
        let state = state.clone();
        async move {
            #[derive(serde::Deserialize)]
            struct Body {
                request_id: String,
                /// The chat the card shows in, as the client knows it. Also what lets
                /// `machines/forward.rs` route a mirrored chat's line to its host.
                #[serde(default)]
                session_id: Option<String>,
                /// Joe's line; absent for a look at the column.
                #[serde(default)]
                text: Option<String>,
            }
            let b: Body = serde_json::from_value(params.unwrap_or(Value::Null))
                .map_err(|e| RpcError::invalid_params(e.to_string()))?;
            Ok(clarify_question(&state, &b.request_id, b.session_id.as_deref(), b.text.as_deref()).await)
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::daemon::session::new_session_map;
    use crate::daemon::settings_cache::SettingsCache;
    use crate::types::Settings;
    use std::path::Path;

    fn world() -> Arc<DaemonState> {
        let st = DaemonState::new(new_session_map(), SettingsCache::new(Settings::default()));
        for id in ["cq-asker", "cq-other"] {
            st.registry.upsert_interactive(id, Path::new("."), "proj", "2026-12-21T00:00:00Z");
        }
        st
    }

    async fn card(st: &Arc<DaemonState>, id: &str, session: &str) {
        let payload = json!({"id": id, "session_id": session, "questions": [{"question": "Pick a lane?", "options": []}]});
        st.add_prompt(id, "question-requested", payload, true).await;
    }

    #[tokio::test]
    async fn a_line_lands_on_the_card_and_the_client_gets_the_message_to_send() {
        let st = world();
        card(&st, "c1", "cq-asker").await;
        let out = clarify_question(&st, "c1", Some("cq-asker"), Some("  what is a lane?  ")).await;
        assert_eq!(out["ok"], true, "{out}");
        assert_eq!(out["gone"], false);
        assert_eq!(out["message"], "About your open question card c1: what is a lane?");
        assert_eq!(out["thread"], json!([{"from": "joe", "text": "what is a lane?"}]));
        let stored = st.prompt_payload("c1").await.unwrap();
        assert_eq!(stored["clarify_thread"][0]["text"], "what is a lane?", "the thread is on the card's own record");
    }

    #[tokio::test]
    async fn a_look_without_text_writes_nothing_and_reports_the_asker() {
        let st = world();
        card(&st, "c1", "cq-asker").await;
        let look = clarify_question(&st, "c1", None, None).await;
        assert_eq!(look, json!({"ok": true, "gone": false, "thread": []}));
        assert!(st.prompt_payload("c1").await.unwrap().get("clarify_thread").is_none());
    }

    #[tokio::test]
    async fn an_ended_or_missing_asker_is_gone_and_its_thread_keeps_what_was_said() {
        let st = world();
        card(&st, "c1", "cq-asker").await;
        clarify_question(&st, "c1", None, Some("first")).await;
        st.registry.mark_ended("cq-asker", crate::types::EndReason::Manual, "2026-12-21T00:01:00Z");
        let out = clarify_question(&st, "c1", None, Some("second")).await;
        assert_eq!(out["ok"], true);
        assert_eq!(out["gone"], true, "{out}");
        assert!(out.get("message").is_none(), "nothing is sent to a chat that cannot answer");
        assert_eq!(out["thread"].as_array().unwrap().len(), 1, "the line to a gone asker is not kept: {out}");
        card(&st, "c2", "cq-nobody").await;
        assert_eq!(clarify_question(&st, "c2", None, None).await["gone"], true, "a chat the registry never heard of is gone");
    }

    #[tokio::test]
    async fn another_chats_card_a_tiny_card_a_daemon_card_a_ghost_and_an_empty_line_are_refused() {
        let st = world();
        card(&st, "c1", "cq-asker").await;
        st.add_prompt("t1", "question-requested", json!({"session_id": "cq-asker", "tiny": true, "kind": "yes_no", "questions": [{"question": "Ok?"}]}), true).await;
        st.add_prompt("d1", "question-requested", json!({"session_id": "cq-asker", "daemon_card": true, "questions": [{"question": "Stuck?"}]}), true).await;
        for (id, who, text) in [("c1", Some("cq-other"), Some("hi")), ("t1", None, Some("hi")), ("d1", None, Some("hi")), ("ghost", None, Some("hi")), ("c1", None, Some("   "))] {
            let out = clarify_question(&st, id, who, text).await;
            assert_eq!(out["ok"], false, "{id}: {out}");
            assert!(out["error"].as_str().is_some_and(|e| !e.is_empty()));
        }
        assert!(st.prompt_payload("c1").await.unwrap().get("clarify_thread").is_none(), "no refusal wrote a line");
    }

    #[tokio::test]
    async fn the_chat_a_subs_card_shows_in_may_ask_and_the_thread_is_capped() {
        let st = world();
        st.add_prompt("s1", "question-requested", json!({"session_id": "cq-asker", "display_session_id": "cq-other", "questions": [{"question": "Q?"}]}), true).await;
        for n in 0..(MAX_THREAD_LINES + 5) {
            let out = clarify_question(&st, "s1", Some("cq-other"), Some(&format!("line {n}"))).await;
            assert_eq!(out["ok"], true, "{out}");
        }
        let thread = thread_of(&st.prompt_payload("s1").await.unwrap());
        assert_eq!(thread.len(), MAX_THREAD_LINES);
        assert_eq!(thread[0]["text"], "line 5", "the oldest lines go first");
    }

    #[tokio::test]
    async fn a_reworded_card_inherits_the_thread_and_the_replies_words_and_takes_the_old_card_down() {
        let st = world();
        card(&st, "old", "cq-asker").await;
        clarify_question(&st, "old", None, Some("what is a lane?")).await;
        let mut rx = st.notifier.subscribe();
        let mut fresh = json!({"id": "new", "session_id": "cq-asker", "questions": [{"question": "Pick a lane (a lane is a branch)?"}]});
        let took = take_over(&st, &mut fresh, "old", Some("cq-asker"), Some("A lane is one branch of work.")).await.expect("replaces the old card");
        assert_eq!(took.old_id, "old");
        assert_eq!(fresh["replaces"], "old");
        assert_eq!(
            fresh["clarify_thread"],
            json!([{"from": "joe", "text": "what is a lane?"}, {"from": "claude", "text": "A lane is one branch of work."}])
        );
        retract(&st, "old").await;
        assert!(st.prompt_payload("old").await.is_none(), "the old card is gone");
        let frame = rx.recv().await.unwrap();
        assert_eq!(frame["method"], "question_expired");
        assert_eq!(frame["params"]["id"], "old");
    }

    #[tokio::test]
    async fn replaces_never_takes_down_another_chats_card_or_one_that_is_already_gone() {
        let st = world();
        card(&st, "theirs", "cq-other").await;
        let mut fresh = json!({"id": "new", "session_id": "cq-asker", "questions": []});
        assert!(take_over(&st, &mut fresh, "theirs", Some("cq-asker"), Some("x")).await.is_none());
        assert!(take_over(&st, &mut fresh, "answered-long-ago", Some("cq-asker"), Some("x")).await.is_none());
        assert!(fresh.get("replaces").is_none() && fresh.get("clarify_thread").is_none(), "an ordinary card stays ordinary");
        assert!(st.prompt_payload("theirs").await.is_some(), "the other chat's card is untouched");
    }

    #[tokio::test]
    async fn a_final_stamp_card_and_a_yes_no_are_not_taken_down_and_a_huge_reply_is_cut() {
        let st = world();
        st.add_prompt("stamp", "question-requested", json!({"id": "stamp", "session_id": "cq-asker", "final_stamp": {"facts": {}}, "questions": [{"question": "Good?"}]}), true).await;
        st.add_prompt("yn", "question-requested", json!({"id": "yn", "session_id": "cq-asker", "tiny": true, "kind": "yes_no", "questions": [{"question": "Ok?"}]}), true).await;
        let mut fresh = json!({"id": "new", "session_id": "cq-asker", "questions": []});
        assert!(take_over(&st, &mut fresh, "stamp", Some("cq-asker"), Some("x")).await.is_none());
        assert!(take_over(&st, &mut fresh, "yn", Some("cq-asker"), Some("x")).await.is_none());
        card(&st, "old", "cq-asker").await;
        let huge = "é".repeat(MAX_REPLY_BYTES);
        take_over(&st, &mut fresh, "old", Some("cq-asker"), Some(&huge)).await.expect("takes over");
        assert!(fresh["clarify_thread"][0]["text"].as_str().unwrap().len() <= MAX_REPLY_BYTES);
    }

    #[tokio::test]
    async fn two_chat_less_calls_are_not_the_same_asker() {
        let st = world();
        st.add_prompt("anon", "question-requested", json!({"id": "anon", "questions": [{"question": "Q?"}]}), true).await;
        let mut fresh = json!({"id": "new", "questions": []});
        assert!(take_over(&st, &mut fresh, "anon", None, Some("x")).await.is_none(), "None == None must not pass as one chat");
        assert!(st.prompt_payload("anon").await.is_some());
    }
}
