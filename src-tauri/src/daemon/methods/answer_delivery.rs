//! The safety net behind a fire-and-forget question card's answer. Such a card's
//! asking turn ended the moment it posted, so `respond_question` has no waiter to
//! hand the answer to: it settles the card at once, and the answer reaches the chat
//! only as the separate message the client sends next. When that message never
//! arrives (the phone link dropped between the two requests, the page was hidden,
//! the send failed), the card was gone, the answer lived only in the decisions log,
//! and the chat sat idle with nothing open: on 2026-12-25 two design subs waited
//! 21 hours on answers Joe had given, and their main chat read them as idle.
//!
//! So a settled card is watched. Once its chat is idle again with no newer card,
//! and its transcript holds no `<auq-answer id="..."/>` naming the card, the card
//! is raised again under its own id: Joe can answer it, and a late copy of the
//! first answer still settles it through `settle_answered_questions`.

use crate::daemon::state::DaemonState;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

/// Long enough for the client's follow-up send, including a respawn of a chat with
/// no child and the phone's retry of a send the link dropped.
const DELIVERY_WINDOW: Duration = Duration::from_secs(180);

/// A chat still busy after this many windows (two hours) is left alone: whatever
/// it is doing, a card raised now could not be told apart from a stale one.
const MAX_ROUNDS: u32 = 40;

/// What became of a settled card's answer.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Delivery {
    /// The chat's transcript holds the answer.
    Landed,
    /// Nothing to do: the chat ended or finished, a newer card is open, the card is
    /// open again, or there is no transcript to judge by (neither a Claude transcript nor a
    /// core chat's driver journal).
    Moot,
    /// The chat is mid-turn, so the answer may still be on its way.
    Pending,
    /// The chat is idle and its transcript never got the answer.
    Lost,
}

#[cfg(test)]
#[derive(Clone)]
pub(crate) struct TestWatch {
    pub window: Duration,
    pub transcript: PathBuf,
}

#[cfg(test)]
tokio::task_local! {
    /// A test's shorter window and its own transcript, for a watch started inside it.
    pub(crate) static TEST_WATCH: TestWatch;
}

/// Starts watching the card `record` (a `pending_prompts` record, taken before it
/// was settled) for its answer to reach the chat.
pub(crate) fn watch(state: &Arc<DaemonState>, record: Value) {
    #[cfg(test)]
    if let Ok(t) = TEST_WATCH.try_with(Clone::clone) {
        tokio::spawn(run(state.clone(), record, t.window, move |_| Some(t.transcript.clone())));
        return;
    }
    tokio::spawn(run(state.clone(), record, DELIVERY_WINDOW, crate::daemon::jsonl_tail::jsonl_path_for));
}

pub(crate) async fn run(
    state: Arc<DaemonState>,
    record: Value,
    window: Duration,
    transcript_of: impl Fn(&str) -> Option<PathBuf> + Send + Sync + Clone + 'static,
) {
    // A held answer leaves the queue a moment before its chat turns busy, so one
    // Lost reading can be that gap: only a second one in a row re-raises the card.
    let mut lost_once = false;
    for _ in 0..MAX_ROUNDS {
        tokio::time::sleep(window).await;
        match check(&state, &record, transcript_of.clone()).await {
            Delivery::Pending => lost_once = false,
            Delivery::Lost if !lost_once => lost_once = true,
            Delivery::Lost => {
                reraise(&state, record).await;
                return;
            }
            Delivery::Landed | Delivery::Moot => return,
        }
    }
}

pub(crate) async fn check(
    state: &Arc<DaemonState>,
    record: &Value,
    transcript_of: impl Fn(&str) -> Option<PathBuf> + Send + 'static,
) -> Delivery {
    let (Some(id), Some(sid)) = (record["id"].as_str(), record["payload"]["session_id"].as_str()) else {
        return Delivery::Moot;
    };
    if state.prompt_payload(id).await.is_some() {
        return Delivery::Moot;
    }
    let Some(inst) = state.registry.get(sid) else { return Delivery::Moot };
    if inst.ended_at.is_some() || inst.subchat_finished {
        return Delivery::Moot;
    }
    if inst.busy {
        return Delivery::Pending;
    }
    // Queued for the chat (`subchats::window_held` sends it once the chat is free).
    let marker = format!("auq-answer id=\"{id}\"");
    let queued = state.draft_store.get(sid).held.iter().any(|h| {
        h.blocks.iter().any(|b| matches!(b, crate::types::chat::ContentBlock::Text { text } if text.contains(&marker)))
    });
    if queued {
        return Delivery::Pending;
    }
    // The chat asked something newer: it has moved on, and that card is the live one.
    if state.session_has_pending_question(sid).await {
        return Delivery::Moot;
    }
    let (id, sid) = (id.to_string(), sid.to_string());
    // A Google or Codex core chat writes no Claude transcript: its answer lands in the driver
    // journal its row names, which is on disk once the turn that carried it ended.
    let journal = inst.transcript_path.clone().filter(|p| crate::chat_core::journal_fmt::is_journal_path(p));
    let read = tokio::task::spawn_blocking(move || journal.or_else(|| transcript_of(&sid)).and_then(|p| transcript_names_answer(&p, &id))).await;
    match read {
        Ok(Some(true)) => Delivery::Landed,
        Ok(Some(false)) => Delivery::Lost,
        // No transcript, one not on disk (yet, or any more), or a panicked read: nothing says the answer is missing.
        Ok(None) | Err(_) => Delivery::Moot,
    }
}

/// Whether any line of `transcript` carries the answer marker for card `id`, or None when
/// the file cannot be opened (a journal not written yet, or rotated away). Looser
/// than the boot reconcile's check on purpose: an answer injected into a running turn
/// is not a plain user line, and a card raised again by mistake costs Joe a second
/// answer, where one missed costs the chat its answer only as it did before.
fn transcript_names_answer(transcript: &Path, id: &str) -> Option<bool> {
    use std::io::BufRead;
    let file = std::fs::File::open(transcript).ok()?;
    // A transcript line is JSON, so the marker's quotes arrive escaped.
    let escaped = format!("auq-answer id=\\\"{id}\\\"");
    let plain = format!("auq-answer id=\"{id}\"");
    Some(std::io::BufReader::new(file).lines().map_while(Result::ok).any(|line| line.contains(&escaped) || line.contains(&plain)))
}

/// Puts the card back as it was asked: the open record (persisted, being durable),
/// Input Needed on the chat, the card frame for every window and a push.
pub(crate) async fn reraise(state: &Arc<DaemonState>, record: Value) {
    let (Some(id), Some(sid)) = (record["id"].as_str(), record["payload"]["session_id"].as_str()) else { return };
    let (id, sid) = (id.to_string(), sid.to_string());
    log::warn!("question card {id} of {sid}: its answer never reached the chat, so the card is shown again");
    let payload = record["payload"].clone();
    let tiny = crate::daemon::hooks_server::tiny_question::payload_is_tiny(&payload);
    state.add_prompt(&id, "question-requested", payload.clone(), true).await;
    state.registry.set_awaiting(&sid, Some("question".into()));
    crate::daemon::machines::publish_instances_changed(state);
    if !tiny {
        crate::daemon::notify_gate::push_blocked(state, Some(&sid), &id);
        state.notifier.publish("question_request", payload);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::daemon::methods::permission::respond_question_inner;
    use crate::daemon::session::new_session_map;
    use crate::daemon::settings_cache::SettingsCache;
    use crate::types::Settings;
    use serde_json::json;

    fn sub_state(main: &str, sub: &str) -> Arc<DaemonState> {
        let state = DaemonState::new(new_session_map(), SettingsCache::new(Settings::default()));
        for id in [main, sub] {
            state.registry.upsert_interactive(id, Path::new("/tmp/x"), "proj", "2026-12-25T03:00:00Z");
        }
        state.registry.set_subchat_of(sub, Some(main.into()));
        state
    }

    fn card(sub: &str) -> Value {
        json!({
            "session_id": sub,
            "seq": 1,
            "questions": [{"question": "Is this the Projects card to build?", "options": [{"label": "Yes"}, {"label": "No"}]}],
        })
    }

    fn transcript(dir: &Path, lines: &[Value]) -> PathBuf {
        let path = dir.join("sub.jsonl");
        let body: Vec<String> = lines.iter().map(Value::to_string).collect();
        std::fs::write(&path, body.join("\n")).unwrap();
        path
    }

    fn asked_line(id: &str) -> Value {
        json!({"type": "assistant", "message": {"content": [{"type": "tool_use", "id": id, "name": "ask_user_question"}]}})
    }

    async fn open_card_ids(state: &DaemonState) -> Vec<String> {
        state.list_prompts().await.iter().filter_map(|p| p["id"].as_str().map(str::to_string)).collect()
    }

    /// Joe answers a sub's card, the answer message never reaches the sub (the phone
    /// link dropped between the two requests): the card must come back, not vanish.
    #[tokio::test]
    async fn a_subs_answer_that_never_reaches_it_brings_its_card_back() {
        let _data = crate::daemon::subchats::TempDataDir::new();
        let dir = tempfile::tempdir().unwrap();
        let state = sub_state("lost-main", "lost-sub");
        state.registry.set_awaiting("lost-sub", Some("question".into()));
        state.add_prompt("lost-q", "question-requested", card("lost-sub"), true).await;
        let watch = TestWatch { window: Duration::from_millis(20), transcript: transcript(dir.path(), &[asked_line("lost-q")]) };

        let delivered = TEST_WATCH
            .scope(watch, respond_question_inner(&state, "lost-q", json!({"Is this the Projects card to build?": "No"}), false))
            .await;
        assert!(!delivered, "no waiter: the answer travels as a message");
        assert!(open_card_ids(&state).await.is_empty(), "the answer settles the card at once");

        let mut back = false;
        for _ in 0..250 {
            if open_card_ids(&state).await == ["lost-q"] {
                back = true;
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert!(back, "the card is shown again under its own id");
        assert_eq!(state.registry.get("lost-sub").unwrap().awaiting.as_deref(), Some("question"), "and the sub reads as asking");
    }

    #[tokio::test]
    async fn an_answer_in_the_transcript_leaves_the_card_settled() {
        let _data = crate::daemon::subchats::TempDataDir::new();
        let dir = tempfile::tempdir().unwrap();
        let state = sub_state("ok-main", "ok-sub");
        let answer = json!({"type": "user", "message": {"content": [{"type": "text", "text": "<auq-answer id=\"ok-q\"/>User answered the question(s):\nQ: x\nA: No"}]}});
        let path = transcript(dir.path(), &[asked_line("ok-q"), answer]);
        let record = json!({"id": "ok-q", "event": "question-requested", "payload": card("ok-sub"), "durable": true});

        assert_eq!(check(&state, &record, move |_| Some(path.clone())).await, Delivery::Landed);
    }

    #[tokio::test]
    async fn a_busy_chat_or_a_queued_answer_waits_and_a_newer_card_or_no_transcript_ends_the_watch() {
        let _data = crate::daemon::subchats::TempDataDir::new();
        let dir = tempfile::tempdir().unwrap();
        let state = sub_state("w-main", "w-sub");
        let path = transcript(dir.path(), &[asked_line("w-q")]);
        let record = json!({"id": "w-q", "event": "question-requested", "payload": card("w-sub"), "durable": true});
        let p = path.clone();
        assert_eq!(check(&state, &record, move |_| Some(p.clone())).await, Delivery::Lost, "idle, no answer");

        state.registry.set_busy("w-sub", true);
        let p = path.clone();
        assert_eq!(check(&state, &record, move |_| Some(p.clone())).await, Delivery::Pending, "a running turn may carry it");
        state.registry.set_busy("w-sub", false);

        let text = "<auq-answer id=\"w-q\"/>User answered the question(s):\nQ: x\nA: No".to_string();
        let (held, _) = state.draft_store.add_held("w-sub", vec![crate::types::chat::ContentBlock::Text { text }]);
        let p = path.clone();
        assert_eq!(check(&state, &record, move |_| Some(p.clone())).await, Delivery::Pending, "the answer waits in the queue");
        state.draft_store.remove_held("w-sub", held);

        assert_eq!(check(&state, &record, |_| None).await, Delivery::Moot, "no transcript says nothing");

        state.add_prompt("w-q2", "question-requested", json!({"session_id": "w-sub", "seq": 2}), true).await;
        let p = path.clone();
        assert_eq!(check(&state, &record, move |_| Some(p.clone())).await, Delivery::Moot, "the sub asked something newer");
    }

    /// A core chat's transcript is its driver journal, where the answer is a
    /// `_conductor/user_message` event: the check reads it, not the Claude transcript lookup.
    #[tokio::test]
    async fn a_core_chats_answer_is_looked_for_in_its_journal() {
        let _data = crate::daemon::subchats::TempDataDir::new();
        let dir = tempfile::tempdir().unwrap();
        let state = sub_state("j-main", "j-sub");
        std::fs::create_dir_all(dir.path().join("journal")).unwrap();
        let journal = dir.path().join("journal").join("j-sub.jsonl");
        let answer = crate::chat_core::drivers::acp::Recorder::user("<auq-answer id=\"j-q\"/>User answered the question(s):\nQ: x\nA: No", false, None, 1);
        let line = crate::chat_core::journal_fmt::encode(&crate::chat_core::journal_fmt::JournalLine { seq: 0, ts: 1, event: answer });
        std::fs::write(&journal, line + "\n").unwrap();
        state.registry.set_transcript_path("j-sub", &journal);
        let record = json!({"id": "j-q", "event": "question-requested", "payload": card("j-sub"), "durable": true});
        assert_eq!(check(&state, &record, |_| None).await, Delivery::Landed, "the journal holds the answer");

        std::fs::write(&journal, "").unwrap();
        assert_eq!(check(&state, &record, |_| None).await, Delivery::Lost, "idle, and its journal never got the answer");

        std::fs::remove_file(&journal).unwrap();
        assert_eq!(check(&state, &record, |_| None).await, Delivery::Moot, "a journal not on disk says nothing, so the card is not raised again");
    }

    #[test]
    fn the_marker_is_found_escaped_or_plain_and_only_for_its_own_card() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("t.jsonl");
        std::fs::write(&path, "{\"x\":\"<auq-answer id=\\\"a1\\\"/>\"}\nraw <auq-answer id=\"b2\"/>").unwrap();
        assert_eq!(transcript_names_answer(&path, "a1"), Some(true));
        assert_eq!(transcript_names_answer(&path, "b2"), Some(true));
        assert_eq!(transcript_names_answer(&path, "c3"), Some(false));
        assert_eq!(transcript_names_answer(&dir.path().join("missing.jsonl"), "a1"), None);
    }
}
