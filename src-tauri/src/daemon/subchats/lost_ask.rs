//! A sub whose last act was a question card that is no longer open gets the card back.
//!
//! A sub's `ask_user_question` posts a durable card and the turn ends (`hooks_server/question.rs`),
//! so the sub sits idle until Joe's answer arrives as a message. Two earlier nets cover an answer
//! that was given and lost (`methods::answer_delivery`) and a restart that kept the card on disk
//! (`state::pending_questions`). Neither covers a card that is simply gone with no answer: on
//! 2026-12-25 sub landing-batch2b ended its turn on a `final_stamp` card, the card was not kept,
//! Joe never saw it, and the row read RUNNING for four days (pc-2108).
//!
//! The transcript is the record that outlives every in-memory list, so it is what is read: a sub
//! that is idle, has no card open, and whose newest tool call is an `ask_user_question` that no
//! later user message answered (`<auq-answer id="..."/>`) gets that card raised again under its
//! own id, rebuilt from the call's own input (a final stamp's facts are recomputed, since they are
//! the daemon's and never the sub's).
//!
//! It waits [`QUIET_FOR`] after the transcript's last write, which is longer than the answer
//! delivery watch's window, so a card Joe answered whose answer is still on its way is never asked
//! twice. A card is re-raised once per daemon run; a restart that loses it again re-raises it again.

use crate::daemon::state::DaemonState;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime};

/// How long a sub's transcript stays unwritten before its missing card counts as lost.
pub(crate) const QUIET_FOR: Duration = Duration::from_secs(15 * 60);

/// How much of the transcript's end is read: the newest tool call is near it.
const TAIL_BYTES: u64 = 512 * 1024;

/// Ask ids this run already put back, so a card Joe skips is not raised every minute.
static RAISED: Mutex<Option<HashSet<String>>> = Mutex::new(None);

/// Sub id -> the transcript write time it was last judged at: an idle sub is read again only once
/// its transcript changed.
static JUDGED: Mutex<Option<HashMap<String, SystemTime>>> = Mutex::new(None);

/// The newest `ask_user_question` call of a transcript, when nothing answered it.
#[derive(Debug, PartialEq)]
struct LostAsk {
    id: String,
    input: Value,
}

fn names_answer(line: &str, id: &str) -> bool {
    // A transcript line is JSON, so the marker's quotes arrive escaped.
    line.contains(&format!("auq-answer id=\\\"{id}\\\"")) || line.contains(&format!("auq-answer id=\"{id}\""))
}

/// The id in "This card's id is <id>." of `hooks_server::question::fire_and_forget_note`.
fn card_id_in_ack(line: &str) -> Option<String> {
    const MARK: &str = "This card's id is ";
    let rest = &line[line.find(MARK)? + MARK.len()..];
    let id: String = rest.chars().take_while(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-')).collect();
    (!id.is_empty()).then_some(id)
}

/// A transcript line that is a user message with text in it, as opposed to a tool_result.
fn is_plain_user_message(line: &str) -> bool {
    let Ok(v) = serde_json::from_str::<Value>(line) else { return false };
    // Daemon wakes and nudges (`isMeta`) and the interrupt marker are not a reply: a sub poked on
    // a lost card is exactly the case this sweep exists for.
    if v["type"].as_str() != Some("user") || v["isMeta"].as_bool() == Some(true) {
        return false;
    }
    // A daemon line reaches the transcript as plain text led by the sentinel, never as `isMeta`.
    let says = |t: &str| {
        let t = t.trim_start_matches('\u{200B}').trim();
        !t.is_empty() && !t.starts_with("[daemon-meta]") && !t.starts_with("[Request interrupted")
    };
    match &v["message"]["content"] {
        Value::String(s) => says(s),
        Value::Array(blocks) => blocks.iter().any(|b| b["type"].as_str() == Some("text") && says(b["text"].as_str().unwrap_or_default())),
        _ => false,
    }
}

/// The call the transcript ends on, when it is an unanswered `ask_user_question`. Only the newest
/// tool call counts: a later call of any kind means the sub went on, and `withdraw_question` is one.
fn last_ask_in(path: &Path) -> Option<LostAsk> {
    use std::io::{Read, Seek, SeekFrom};
    let mut f = std::fs::File::open(path).ok()?;
    let len = f.metadata().ok()?.len();
    let start = len.saturating_sub(TAIL_BYTES);
    f.seek(SeekFrom::Start(start)).ok()?;
    let mut buf = Vec::new();
    f.read_to_end(&mut buf).ok()?;
    let text = String::from_utf8_lossy(&buf);
    let mut lines: Vec<&str> = text.lines().collect();
    // A read that began mid-file starts mid-line.
    if start > 0 && !lines.is_empty() {
        lines.remove(0);
    }
    let mut newest: Option<(usize, String, String, Value)> = None;
    for (at, line) in lines.iter().enumerate() {
        let Ok(v) = serde_json::from_str::<Value>(line) else { continue };
        if v["type"].as_str() != Some("assistant") {
            continue;
        }
        let Some(blocks) = v["message"]["content"].as_array() else { continue };
        for b in blocks.iter().filter(|b| b["type"].as_str() == Some("tool_use")) {
            let (name, id) = (b["name"].as_str().unwrap_or_default(), b["id"].as_str().unwrap_or_default());
            newest = Some((at, name.to_string(), id.to_string(), b["input"].clone()));
        }
    }
    let (at, name, tool_use_id, input) = newest?;
    if !name.ends_with("ask_user_question") || tool_use_id.is_empty() {
        return None;
    }
    // The card carries the call's own id unless Claude Code sent none; the ack the call got back
    // names the id the card really has.
    let id = lines[at..].iter().find_map(|l| card_id_in_ack(l)).unwrap_or(tool_use_id);
    if lines[at..].iter().any(|l| names_answer(l, &id)) {
        return None;
    }
    // A plain message to the sub after the ask (not the call's own tool_result) means it went on,
    // however it answered: the card would be stale.
    if lines[at + 1..].iter().any(|l| is_plain_user_message(l)) {
        return None;
    }
    Some(LostAsk { id, input })
}

fn modified(path: &Path) -> Option<SystemTime> {
    std::fs::metadata(path).ok()?.modified().ok()
}

/// The card's payload as the asking call would have posted it.
async fn payload_for(state: &Arc<DaemonState>, sid: &str, ask: &LostAsk) -> Option<Value> {
    use crate::mcp::server::question_args as qa;
    let raw = ask.input["questions"].clone();
    if !raw.is_array() {
        return None;
    }
    // The call was accepted once, so its input normalizes; a failure now (a picture that was
    // since deleted) must not cost Joe the card, so the raw questions are shown.
    let questions = qa::normalize(&raw).unwrap_or(raw);
    let mut payload = json!({
        "id": ask.id,
        "questions": questions,
        "session_id": sid,
        "seq": state.next_prompt_seq(),
    });
    if ask.input["final_stamp"].as_bool() == Some(true) {
        let reviewer = ask.input["reviewer_tool_use_id"].as_str();
        payload["final_stamp"] = super::stamp::final_stamp_payload(state, sid, reviewer).await.ok()?;
    }
    if let Some(reply) = ask.input.get("reply").filter(|r| r.is_object()) {
        payload["reply"] = qa::normalize_reply(reply, &payload["questions"]).ok().flatten().unwrap_or_else(|| reply.clone());
    }
    if let Some(title) = ask.input["title"].as_str().and_then(|t| qa::title_text(t).ok().flatten()) {
        payload["title"] = json!(title);
    }
    super::stamp_prompt_routing(state, &mut payload, Some(sid));
    Some(payload)
}

/// Whether Joe's answer to the card waits in the chat's held queue (`window_held` sends it once the
/// chat is free): the card was answered, its answer has just not been delivered yet.
fn answer_is_queued(state: &DaemonState, sid: &str, id: &str) -> bool {
    let marker = format!("auq-answer id=\"{id}\"");
    state.draft_store.get(sid).held.iter().any(|h| {
        h.blocks.iter().any(|b| matches!(b, crate::types::chat::ContentBlock::Text { text } if text.contains(&marker)))
    })
}

/// One pass over every sub, against the real transcripts and clock. Returns the subs whose card
/// came back.
pub(crate) async fn sweep(state: &Arc<DaemonState>) -> Vec<String> {
    let of = |id: &str| crate::context_status::resolve_transcript(&state.registry, id);
    sweep_with(state, SystemTime::now(), &of).await
}

pub(crate) async fn sweep_with(
    state: &Arc<DaemonState>,
    now: SystemTime,
    transcript_of: &(dyn Fn(&str) -> Option<PathBuf> + Sync),
) -> Vec<String> {
    let unix_now = chrono::Utc::now().timestamp();
    let mut back = Vec::new();
    for inst in state.registry.list() {
        let id = inst.session_id.clone();
        if !super::is_sub(&inst) || inst.ended_at.is_some() || inst.end_reason.is_some() || inst.subchat_finished || inst.subchat_moving {
            continue;
        }
        // A turn in flight may still be posting or answering this very card.
        if (inst.busy && state.sessions.contains_key(&id)) || super::pause::is_paused(&inst, unix_now) {
            continue;
        }
        // A limit or a gaming-mode park can hold an answer back for longer than the quiet period.
        if super::pause::held_back(state, &id) || super::pause::is_rate_limited(&inst, unix_now) || crate::daemon::gaming_mode::is_parked(&id) {
            continue;
        }
        let Some(path) = transcript_of(&id) else { continue };
        let Some(written) = modified(&path) else { continue };
        if now.duration_since(written).unwrap_or_default() < QUIET_FOR {
            continue;
        }
        if JUDGED.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(HashMap::new).get(&id) == Some(&written) {
            continue;
        }
        if crate::daemon::lifecycle::has_open_prompt(state, &id).await {
            continue;
        }
        let read_path = path.clone();
        let Ok(found) = tokio::task::spawn_blocking(move || last_ask_in(&read_path)).await else { continue };
        // Stamped only on a verdict that holds until the transcript changes: a held answer can be
        // cleared and a payload can fail for a moment (the final stamp's facts) with the file untouched,
        // and stamping those would never judge the card again.
        let judged = || JUDGED.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(HashMap::new).insert(id.clone(), written);
        let Some(ask) = found else {
            judged();
            continue;
        };
        if state.card_was_skipped(&id, &ask.id) || RAISED.lock().unwrap_or_else(|e| e.into_inner()).as_ref().is_some_and(|s| s.contains(&ask.id)) {
            judged();
            continue;
        }
        if answer_is_queued(state, &id, &ask.id) {
            continue;
        }
        let Some(payload) = payload_for(state, &id, &ask).await else { continue };
        judged();
        RAISED.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(HashSet::new).insert(ask.id.clone());
        log::warn!("subchats: sub {id} ended its turn on question card {} and no card is open, raising it again", ask.id);
        let record = json!({ "id": ask.id, "event": "question-requested", "payload": payload, "durable": true });
        crate::daemon::methods::answer_delivery::reraise(state, record).await;
        back.push(id);
    }
    back
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::daemon::session::new_session_map;
    use crate::daemon::settings_cache::SettingsCache;
    use crate::daemon::subchats::TempDataDir;
    use crate::types::Settings;

    fn sub_state(tag: &str) -> (Arc<DaemonState>, String) {
        let st = DaemonState::new(new_session_map(), SettingsCache::new(Settings::default()));
        let (main, sub) = (format!("{tag}-main"), format!("{tag}-sub"));
        for id in [&main, &sub] {
            st.registry.upsert_interactive(id, Path::new("."), "proj", "2026-12-25T03:00:00Z");
        }
        st.registry.set_subchat_of(&sub, Some(main));
        (st, sub)
    }

    fn call(id: &str, tool: &str, input: Value) -> Value {
        json!({"type": "assistant", "message": {"content": [{"type": "tool_use", "id": id, "name": format!("mcp__cc_conductor__{tool}"), "input": input}]}})
    }

    fn stamp_ask(id: &str) -> Value {
        call(
            id,
            "ask_user_question",
            json!({
                "final_stamp": true,
                "questions": [{"question": "Are all three pages good to keep now?", "options": [{"label": "Good"}, {"label": "Change something"}]}],
            }),
        )
    }

    fn result(id: &str) -> Value {
        json!({"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": id, "content": "shown"}]}})
    }

    fn answer(id: &str) -> Value {
        json!({"type": "user", "message": {"content": [{"type": "text", "text": format!("<auq-answer id=\"{id}\"/>User answered the question(s):\nQ: x\nA: Good")}]}})
    }

    fn write(dir: &Path, lines: &[Value]) -> PathBuf {
        let path = dir.join("sub.jsonl");
        std::fs::write(&path, lines.iter().map(Value::to_string).collect::<Vec<_>>().join("\n")).unwrap();
        path
    }

    /// A clock far enough past the transcript's write for the quiet period to be over.
    fn later() -> SystemTime {
        SystemTime::now() + QUIET_FOR + Duration::from_secs(60)
    }

    async fn open_ids(st: &DaemonState) -> Vec<String> {
        st.list_prompts().await.iter().filter_map(|p| p["id"].as_str().map(str::to_string)).collect()
    }

    /// The incident: the sub's last act is a final-stamp card, nothing is open for it.
    #[tokio::test]
    async fn a_lost_final_stamp_card_is_raised_again_under_its_own_id() {
        let _data = TempDataDir::new();
        let dir = tempfile::tempdir().unwrap();
        let (st, sub) = sub_state("la-stamp");
        let path = write(dir.path(), &[stamp_ask("toolu_stamp1"), result("toolu_stamp1")]);

        let back = sweep_with(&st, later(), &|_| Some(path.clone())).await;
        assert_eq!(back, [sub.clone()]);
        assert_eq!(open_ids(&st).await, ["toolu_stamp1"]);
        let card = st.list_prompts().await.remove(0);
        assert_eq!(card["payload"]["session_id"], sub.as_str());
        assert!(card["payload"]["final_stamp"]["facts"].is_object(), "the daemon recomputed the stamp's facts: {card}");
        assert_eq!(card["payload"]["questions"][0]["question"], "Are all three pages good to keep now?");
        assert_eq!(st.registry.get(&sub).unwrap().awaiting.as_deref(), Some("question"));
    }

    /// A daemon nudge or an interrupt marker after the ask is not a reply to it.
    #[tokio::test]
    async fn a_nudge_or_interrupt_after_the_ask_does_not_hide_a_lost_card() {
        let _data = TempDataDir::new();
        let dir = tempfile::tempdir().unwrap();
        let (st, sub) = sub_state("la-nudge");
        let nudge = json!({"type": "user", "isMeta": true, "message": {"content": "You stopped without finishing."}});
        let interrupt = json!({"type": "user", "message": {"content": [{"type": "text", "text": "[Request interrupted by user]"}]}});
        let daemon = json!({"type": "user", "message": {"content": format!("{}You stopped without finishing.", crate::types::chat::DAEMON_META_SENTINEL)}});
        let path = write(dir.path(), &[stamp_ask("toolu_nu1"), result("toolu_nu1"), nudge, daemon, interrupt]);
        assert_eq!(sweep_with(&st, later(), &|_| Some(path.clone())).await, [sub]);
    }

    #[tokio::test]
    async fn once_raised_it_is_not_raised_a_second_time_in_the_same_run() {
        let _data = TempDataDir::new();
        let dir = tempfile::tempdir().unwrap();
        let (st, _sub) = sub_state("la-once");
        let path = write(dir.path(), &[stamp_ask("toolu_once1")]);
        assert_eq!(sweep_with(&st, later(), &|_| Some(path.clone())).await.len(), 1);
        // Joe skips it; the transcript is touched so it is judged again.
        st.remove_prompt("toolu_once1").await;
        let path = write(dir.path(), &[stamp_ask("toolu_once1"), result("toolu_once1")]);
        assert!(sweep_with(&st, later() + Duration::from_secs(5), &|_| Some(path.clone())).await.is_empty());
        assert!(open_ids(&st).await.is_empty());
    }

    #[tokio::test]
    async fn an_answered_withdrawn_or_followed_up_card_is_left_alone() {
        let _data = TempDataDir::new();
        let dir = tempfile::tempdir().unwrap();
        let said = json!({"type": "user", "message": {"content": "never mind, carry on without the stamp"}});
        let cases: [(&str, Vec<Value>); 4] = [
            ("la-said", vec![stamp_ask("toolu_s1"), result("toolu_s1"), said]),
            ("la-ans", vec![stamp_ask("toolu_a1"), result("toolu_a1"), answer("toolu_a1")]),
            ("la-wd", vec![stamp_ask("toolu_w1"), result("toolu_w1"), call("toolu_w2", "withdraw_question", json!({"id": "toolu_w1"}))]),
            ("la-next", vec![stamp_ask("toolu_n1"), result("toolu_n1"), call("toolu_n2", "send_message", json!({"kind": "report"}))]),
        ];
        for (tag, lines) in cases {
            let (st, _sub) = sub_state(tag);
            let path = write(dir.path(), &lines);
            assert!(sweep_with(&st, later(), &|_| Some(path.clone())).await.is_empty(), "{tag}");
            assert!(open_ids(&st).await.is_empty(), "{tag}");
        }
    }

    #[tokio::test]
    async fn a_card_still_open_a_recent_transcript_or_a_sub_that_is_done_waits() {
        let _data = TempDataDir::new();
        let dir = tempfile::tempdir().unwrap();

        let (st, sub) = sub_state("la-open");
        let path = write(dir.path(), &[stamp_ask("toolu_o1")]);
        st.add_prompt("toolu_o1", "question-requested", json!({"session_id": sub, "seq": 1}), true).await;
        assert!(sweep_with(&st, later(), &|_| Some(path.clone())).await.is_empty(), "its card is open");
        assert_eq!(open_ids(&st).await, ["toolu_o1"], "and untouched");

        let (st, _sub) = sub_state("la-recent");
        let path = write(dir.path(), &[stamp_ask("toolu_r1")]);
        assert!(sweep_with(&st, SystemTime::now(), &|_| Some(path.clone())).await.is_empty(), "an answer may still be on its way");

        let (st, sub) = sub_state("la-fin");
        st.registry.set_subchat_finished(&sub, true);
        let path = write(dir.path(), &[stamp_ask("toolu_f1")]);
        assert!(sweep_with(&st, later(), &|_| Some(path.clone())).await.is_empty(), "a finished sub asks nothing");
    }

    /// Joe answered; the answer waits in the held queue for a chat that is not free yet.
    #[tokio::test]
    async fn an_answer_waiting_in_the_held_queue_is_not_asked_for_again() {
        let _data = TempDataDir::new();
        let dir = tempfile::tempdir().unwrap();
        let (st, sub) = sub_state("la-held");
        let path = write(dir.path(), &[stamp_ask("toolu_h1"), result("toolu_h1")]);
        let text = "<auq-answer id=\"toolu_h1\"/>User answered the question(s):\nQ: x\nA: Good".to_string();
        st.draft_store.add_held(&sub, vec![crate::types::chat::ContentBlock::Text { text }]);
        assert!(sweep_with(&st, later(), &|_| Some(path.clone())).await.is_empty());
        assert!(open_ids(&st).await.is_empty());
        // The held answer is cleared without reaching the sub: the untouched transcript is judged again.
        st.draft_store.clear_held(&sub);
        assert_eq!(sweep_with(&st, later() + Duration::from_secs(5), &|_| Some(path.clone())).await, [sub]);
        assert_eq!(open_ids(&st).await, ["toolu_h1"]);
    }

    /// Claude Code sent no tool_use id for the call: the card has the id the ack names, and an
    /// answer under that id settles it.
    #[tokio::test]
    async fn a_card_whose_id_is_not_the_tool_use_id_is_judged_by_the_id_its_ack_names() {
        let _data = TempDataDir::new();
        let dir = tempfile::tempdir().unwrap();
        let ack = json!({"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": "toolu_x1", "content": "waiting. This card's id is card-77. If their reply answers it"}]}});
        let (st, _sub) = sub_state("la-ackid");
        let path = write(dir.path(), &[stamp_ask("toolu_x1"), ack.clone(), answer("card-77")]);
        assert!(sweep_with(&st, later(), &|_| Some(path.clone())).await.is_empty(), "answered under the card's own id");

        let (st, _sub) = sub_state("la-ackid2");
        let path = write(dir.path(), &[stamp_ask("toolu_x1"), ack]);
        assert_eq!(sweep_with(&st, later() + Duration::from_secs(3), &|_| Some(path.clone())).await.len(), 1);
        assert_eq!(open_ids(&st).await, ["card-77"], "raised under the id the card had");
    }

    #[tokio::test]
    async fn a_chat_that_is_not_a_sub_is_never_given_a_card() {
        let _data = TempDataDir::new();
        let dir = tempfile::tempdir().unwrap();
        let (st, _sub) = sub_state("la-plain");
        let path = write(dir.path(), &[stamp_ask("toolu_p1")]);
        assert!(sweep_with(&st, later(), &|id| (id == "la-plain-main").then(|| path.clone())).await.is_empty());
    }
}
