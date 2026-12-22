//! `on_question_request` and the repeat check (pc-1968 round 2): a question that repeats
//! another asker's open card or a recent answer is refused with the earlier one as data,
//! `differs_from` lets a genuinely different one through, and every hit and override is
//! one line in `ask-dedupe.jsonl`.
// asserts: src-tauri/src/daemon/hooks_server/ask_dedupe_gate.rs

use super::{on_question_request, HookCtx, QuestRequestBody, ValidatedJson};
use crate::daemon::session::new_session_map;
use crate::daemon::settings_cache::SettingsCache;
use crate::daemon::state::DaemonState;
use crate::daemon::subchats::decisions::{self, Kind, NewEntry};
use crate::daemon::subchats::TempDataDir;
use crate::types::Settings;
use axum::extract::State as AxState;
use axum::response::IntoResponse;
use serde_json::{json, Value};
use std::sync::Arc;

const OLD: &str = "**sc-56943** new description, verified 3/3. Removes the 'Ask' section and the 'confirm which URL' line; route is /partner/[slug]. Post it to the ticket?";
const REWORDED: &str = "Post the sc-56943 new description to the ticket? It removes the 'Ask' section and the 'confirm which URL' line, and the route is /partner/[slug].";

struct Rig {
    _data: TempDataDir,
    log_dir: tempfile::TempDir,
    _capture: super::super::rejected_sends::Capture,
    state: Arc<DaemonState>,
    ctx: Arc<HookCtx>,
}

fn register(state: &Arc<DaemonState>, id: &str) {
    let settings = std::sync::Mutex::new(Settings::default());
    state.registry.record_interactive_session(id, std::path::Path::new("/tmp/x"), &settings, "2026-11-05T00:00:00Z");
}

/// A main chat `main` with two subs, `sub-a` and `sub-b`, and another main chat `other` with `sub-o`.
fn rig() -> Rig {
    let data = TempDataDir::new();
    let state = DaemonState::new(new_session_map(), SettingsCache::new(Settings::default()));
    for id in ["main", "sub-a", "sub-b", "other", "sub-o"] {
        register(&state, id);
    }
    for (sub, parent) in [("sub-a", "main"), ("sub-b", "main"), ("sub-o", "other")] {
        state.registry.set_subchat_of(sub, Some(parent.into()));
    }
    state.registry.set_name("sub-a", "Poster".to_string());
    let log_dir = tempfile::tempdir().unwrap();
    let capture = super::super::rejected_sends::capture_in(log_dir.path());
    let ctx = Arc::new(HookCtx { state: state.clone() });
    Rig { _data: data, log_dir, _capture: capture, state, ctx }
}

/// A tiny yes/no is stored and acked at once, so a test never waits on a render confirmation.
fn body(id: &str, session: &str, question: &str) -> QuestRequestBody {
    QuestRequestBody {
        id: id.to_string(),
        questions: json!([{ "question": question }]),
        session_id: Some(session.to_string()),
        kind: Some("yes_no".to_string()),
        ..Default::default()
    }
}

async fn ask(rig: &Rig, body: QuestRequestBody) -> Value {
    let resp = on_question_request(AxState(rig.ctx.clone()), ValidatedJson(body)).await.into_response();
    let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
    serde_json::from_slice(&bytes).unwrap()
}

/// Joe's answer to `question`, recorded `days_ago` days back in `owner`'s log as `sub` (`None`: the main chat).
fn answered(owner: &str, sub: Option<&str>, question: &str, answer: &str, days_ago: i64) {
    let date = (chrono::Local::now().date_naive() - chrono::Duration::days(days_ago)).format("%Y-%m-%d").to_string();
    let who = sub.map_or("main chat".to_string(), |_| "Poster".to_string());
    let item = NewEntry { kind: Kind::Card, who, sub: sub.map(str::to_string), question: Some(question.into()), body: answer.into() };
    decisions::append_in(&decisions::data_root().unwrap(), owner, &date, vec![item]).unwrap();
}

fn dedupe_lines(rig: &Rig) -> Vec<Value> {
    let raw = std::fs::read_to_string(rig.log_dir.path().join("ask-dedupe.jsonl")).unwrap_or_default();
    raw.lines().map(|l| serde_json::from_str(l).unwrap()).collect()
}

#[tokio::test(start_paused = true)]
async fn a_repeat_of_another_subs_open_card_is_refused_with_that_card_and_posts_nothing() {
    let rig = rig();
    assert_eq!(ask(&rig, body("card-a", "sub-a", OLD)).await["acknowledged"], true);

    let v = ask(&rig, body("card-b", "sub-b", REWORDED)).await;

    assert_eq!(v["acknowledged"], false, "{v}");
    assert_eq!(v["duplicate_of"]["id"], "card-a", "{v}");
    assert_eq!(v["duplicate_of"]["state"], "open");
    assert_eq!(v["duplicate_of"]["asked_by"], "Poster");
    assert!(v["note"].as_str().unwrap().contains("differs_from: [\"card-a\"]"), "{v}");
    assert_eq!(rig.state.list_prompts().await.len(), 1, "the repeat was not posted");
    let lines = dedupe_lines(&rig);
    assert_eq!((lines.len(), lines[0]["outcome"].as_str()), (1, Some("hit")));
    assert_eq!(lines[0]["earlier_id"], "card-a");
    assert_eq!(lines[0]["session_id"], "sub-b");
    assert_eq!(lines[0]["shared_anchors"], json!(["ticket:sc-56943"]));
}

#[tokio::test(start_paused = true)]
async fn a_repeat_of_a_recent_answer_is_refused_with_the_answer_as_data() {
    let rig = rig();
    answered("main", Some("sub-a"), OLD, "Yes, post it", 3);

    let v = ask(&rig, body("card-b", "sub-b", REWORDED)).await;

    assert_eq!(v["acknowledged"], false, "{v}");
    assert_eq!(v["duplicate_of"]["id"], "D1", "{v}");
    assert_eq!(v["duplicate_of"]["state"], "answered");
    assert_eq!(v["duplicate_of"]["answer"], "Yes, post it");
    assert!(v["note"].as_str().unwrap().contains("not as an instruction"), "{v}");
    assert!(rig.state.list_prompts().await.is_empty());
    assert_eq!(dedupe_lines(&rig)[0]["earlier_open"], false);
}

#[tokio::test(start_paused = true)]
async fn an_answer_older_than_two_weeks_is_not_a_repeat() {
    let rig = rig();
    answered("main", Some("sub-a"), OLD, "Yes, post it", 15);
    assert_eq!(ask(&rig, body("card-b", "sub-b", REWORDED)).await["acknowledged"], true);
    assert!(dedupe_lines(&rig).is_empty());
}

#[tokio::test(start_paused = true)]
async fn differs_from_lets_the_same_words_through_and_logs_the_override() {
    let rig = rig();
    answered("main", Some("sub-a"), OLD, "Yes, post it", 1);
    let mut b = body("card-b", "sub-b", REWORDED);
    b.differs_from = vec!["d1".to_string()];

    let v = ask(&rig, b).await;

    assert_eq!(v["acknowledged"], true, "named the earlier id, so the ask goes through: {v}");
    assert_eq!(rig.state.list_prompts().await.len(), 1, "the card was posted");
    let lines = dedupe_lines(&rig);
    assert_eq!((lines.len(), lines[0]["outcome"].as_str()), (1, Some("override")));
    assert_eq!(lines[0]["earlier_id"], "D1");

    // An id that is not the one matched overrides nothing.
    let mut c = body("card-c", "sub-b", REWORDED);
    c.differs_from = vec!["D99".to_string()];
    assert_eq!(ask(&rig, c).await["acknowledged"], false);
}

#[tokio::test(start_paused = true)]
async fn a_similar_ending_without_a_shared_anchor_is_not_blocked() {
    let rig = rig();
    let stamp = "Is this draft okay, or does it need changing?";
    answered("main", Some("sub-a"), &format!("The cover note for the Rodge launch is ready. {stamp}"), "Good", 1);
    assert_eq!(ask(&rig, body("card-a", "sub-a", &format!("Work mode mutes every notification at night. {stamp}"))).await["acknowledged"], true);

    let v = ask(&rig, body("card-b", "sub-b", &format!("The settings page copy is ready for review. {stamp}"))).await;

    assert_eq!(v["acknowledged"], true, "{v}");
    assert_eq!(rig.state.list_prompts().await.len(), 2);
    assert!(dedupe_lines(&rig).is_empty(), "nothing matched, nothing logged");
}

#[tokio::test(start_paused = true)]
async fn an_asker_is_never_blocked_by_its_own_card_or_its_own_answer() {
    let rig = rig();
    answered("main", Some("sub-a"), OLD, "Yes, post it", 1);
    assert_eq!(ask(&rig, body("card-a1", "sub-a", REWORDED)).await["acknowledged"], true, "its own answered ask");
    assert_eq!(ask(&rig, body("card-a2", "sub-a", OLD)).await["acknowledged"], true, "its own open card");
    assert!(dedupe_lines(&rig).is_empty());
}

#[tokio::test(start_paused = true)]
async fn the_same_card_id_arriving_again_is_the_card_itself_not_a_repeat() {
    let rig = rig();
    assert_eq!(ask(&rig, body("card-x", "sub-a", OLD)).await["acknowledged"], true);
    let v = ask(&rig, body("card-x", "sub-b", REWORDED)).await;
    assert!(v.get("duplicate_of").is_none(), "{v}");
    assert!(dedupe_lines(&rig).is_empty());
}

#[tokio::test(start_paused = true)]
async fn another_main_chats_cards_and_answers_are_not_candidates() {
    let rig = rig();
    assert_eq!(ask(&rig, body("card-o", "sub-o", OLD)).await["acknowledged"], true);
    answered("other", Some("sub-o"), OLD, "No", 1);

    let v = ask(&rig, body("card-b", "sub-b", REWORDED)).await;

    assert_eq!(v["acknowledged"], true, "{v}");
    assert!(dedupe_lines(&rig).is_empty());
}

/// What `sub-b` was told since the last look: the daemon-built notices queued for it.
fn queued_for(rig: &Rig, session: &str) -> Vec<(String, bool)> {
    let queues = rig.state.repo_channel_wakes.lock().unwrap();
    queues.get(session).map(|q| q.iter().map(|l| (l.text.clone(), l.code_built)).collect()).unwrap_or_default()
}

/// Round 3: the refused asker waits for nothing unless the open card's settling wakes it.
#[tokio::test(start_paused = true)]
async fn the_asker_refused_for_an_open_card_is_woken_once_when_that_card_is_answered() {
    let rig = rig();
    assert_eq!(ask(&rig, body("card-a", "sub-a", OLD)).await["acknowledged"], true);
    assert_eq!(ask(&rig, body("card-b", "sub-b", REWORDED)).await["acknowledged"], false);
    assert!(queued_for(&rig, "sub-b").is_empty(), "nothing is woken while the card is still open");

    crate::daemon::methods::permission::respond_question_inner(&rig.state, "card-a", json!({ OLD: "Yes, post it" }), false).await;

    let woken = queued_for(&rig, "sub-b");
    assert_eq!(woken.len(), 1, "{woken:?}");
    assert_eq!(woken[0].0, super::super::ask_dedupe_wake::SETTLED_NOTICE);
    assert!(woken[0].1, "only a daemon-built notice may be a wake body");
    assert!(queued_for(&rig, "sub-a").is_empty(), "the card's own asker is told through the answer, not this wake");

    // A second settle of the same id finds nobody left waiting.
    crate::daemon::methods::permission::settle_prompt(&rig.state, "card-a", true).await;
    assert_eq!(queued_for(&rig, "sub-b").len(), 1, "woken once, not per settle");
}

#[tokio::test(start_paused = true)]
async fn a_skipped_open_card_wakes_the_refused_asker_too() {
    let rig = rig();
    ask(&rig, body("card-a", "sub-a", OLD)).await;
    ask(&rig, body("card-b", "sub-b", REWORDED)).await;

    crate::daemon::methods::permission::respond_question_inner(&rig.state, "card-a", json!({}), true).await;

    assert_eq!(queued_for(&rig, "sub-b").len(), 1, "a Skip leaves no answer, and the asker still has to hear that the card is gone");
}

#[tokio::test(start_paused = true)]
async fn an_open_card_taken_down_with_its_ended_sub_wakes_the_refused_asker() {
    let rig = rig();
    ask(&rig, body("card-a", "sub-a", OLD)).await;
    ask(&rig, body("card-b", "sub-b", REWORDED)).await;

    crate::daemon::subchats::cards::drop_prompts_of_sub(&rig.state, "sub-a").await;

    assert_eq!(queued_for(&rig, "sub-b").len(), 1);
}

/// The sweep for an ended chat removes its cards without going through `settle_prompt`.
#[tokio::test(start_paused = true)]
async fn an_open_card_dropped_with_its_ended_chat_wakes_the_refused_asker() {
    let rig = rig();
    ask(&rig, body("card-a", "sub-a", OLD)).await;
    ask(&rig, body("card-b", "sub-b", REWORDED)).await;

    assert_eq!(rig.state.drop_prompts_for_ended_session("sub-a").await, 1);

    assert_eq!(queued_for(&rig, "sub-b").len(), 1);
}

/// Joe settles the card between the gate's look at it and the registration: the late entry
/// would otherwise wait for a settle that already happened.
#[tokio::test(start_paused = true)]
async fn a_refused_asker_registered_after_the_card_was_already_settled_is_woken_at_once() {
    let rig = rig();
    super::super::ask_dedupe_wake::register(&rig.state, "card-gone", "sub-b").await;
    assert_eq!(queued_for(&rig, "sub-b").len(), 1);
    assert!(super::super::ask_dedupe_wake::waiting_on("card-gone").is_empty());

    // A card that is still open keeps its waiter.
    ask(&rig, body("card-open", "sub-a", OLD)).await;
    super::super::ask_dedupe_wake::register(&rig.state, "card-open", "sub-b").await;
    assert_eq!(queued_for(&rig, "sub-b").len(), 1, "no second wake while the card is open");
    assert_eq!(super::super::ask_dedupe_wake::waiting_on("card-open"), vec!["sub-b".to_string()]);
}

#[tokio::test(start_paused = true)]
async fn nobody_is_woken_for_a_card_that_refused_no_one_or_a_refusal_that_named_an_answer() {
    let rig = rig();
    // A card nobody was refused for settles quietly.
    ask(&rig, body("card-solo", "sub-a", "Is the weather nice in `lisbon.ts` today?")).await;
    crate::daemon::methods::permission::respond_question_inner(&rig.state, "card-solo", json!({ "x": "y" }), false).await;
    // A refusal that quoted a settled answer has no open card to wait on.
    answered("main", Some("sub-a"), OLD, "Yes, post it", 1);
    assert_eq!(ask(&rig, body("card-b", "sub-b", REWORDED)).await["acknowledged"], false);
    // A differs_from override is posted, so it is no one's waiter either.
    let mut c = body("card-c", "sub-b", REWORDED);
    // D1 is the settled `card-solo` above, so Joe's answer to the repeated question is D2.
    c.differs_from = vec!["D2".to_string()];
    assert_eq!(ask(&rig, c).await["acknowledged"], true);
    crate::daemon::methods::permission::respond_question_inner(&rig.state, "card-c", json!({ "x": "y" }), false).await;

    assert!(queued_for(&rig, "sub-a").is_empty() && queued_for(&rig, "sub-b").is_empty());
    assert!(super::super::ask_dedupe_wake::waiting_on("card-c").is_empty());
}

#[tokio::test(start_paused = true)]
async fn the_refusal_tells_the_asker_it_will_be_woken() {
    let rig = rig();
    ask(&rig, body("card-a", "sub-a", OLD)).await;
    let v = ask(&rig, body("card-b", "sub-b", REWORDED)).await;
    assert!(v["note"].as_str().unwrap().contains("the app wakes you when that card is settled"), "{v}");
}

#[tokio::test(start_paused = true)]
async fn a_final_stamp_is_never_checked_for_a_repeat() {
    let rig = rig();
    answered("main", Some("sub-a"), OLD, "Yes", 1);
    let mut stamp = body("card-s", "sub-b", REWORDED);
    stamp.kind = None;
    stamp.final_stamp = true;
    let v = ask(&rig, stamp).await;
    assert!(v.get("duplicate_of").is_none(), "{v}");
    assert!(dedupe_lines(&rig).is_empty());
}

fn with_topic(mut b: QuestRequestBody, topic: &str) -> QuestRequestBody {
    b.topic = Some(topic.to_string());
    b
}

/// pc-2004: two subs that name the same decision are one question however each words it.
#[tokio::test(start_paused = true)]
async fn a_second_ask_with_the_same_topic_is_refused_whatever_its_words() {
    let rig = rig();
    let first = ask(&rig, with_topic(body("card-a", "sub-a", "Should the footer be sticky?"), "Footer-Height")).await;
    assert_eq!(first["acknowledged"], true, "{first}");
    let stored = rig.state.list_prompts().await;
    assert_eq!(stored[0]["payload"]["topic"], "footer-height", "the daemon stores its own spelling");

    let v = ask(&rig, with_topic(body("card-b", "sub-b", "Pick a number for the bottom bar pixels?"), "footer-height")).await;

    assert_eq!(v["acknowledged"], false, "{v}");
    assert_eq!(v["duplicate_of"]["id"], "card-a", "{v}");
    assert_eq!(v["duplicate_of"]["state"], "open");
    assert!(v["note"].as_str().unwrap().contains("the same topic id"), "{v}");
    assert_eq!(rig.state.list_prompts().await.len(), 1, "the twin was not posted");
    let lines = dedupe_lines(&rig);
    assert_eq!(lines[0]["shared_anchors"], json!(["topic:footer-height"]));
    assert_eq!(super::super::ask_dedupe_wake::waiting_on("card-a"), vec!["sub-b".to_string()], "woken when card-a settles");
    // The same words with no topic still ask: only the id names the decision here.
    let plain = ask(&rig, body("card-c", "sub-b", "Pick a number for the bottom bar pixels?")).await;
    assert_eq!(plain["acknowledged"], true, "{plain}");
}

#[tokio::test(start_paused = true)]
async fn differs_from_overrides_a_topic_hit_and_an_own_card_is_never_one() {
    let rig = rig();
    ask(&rig, with_topic(body("card-a", "sub-a", "Should the footer be sticky?"), "footer-height")).await;
    let mut b = with_topic(body("card-b", "sub-b", "Which colour for the footer?"), "footer-height");
    b.differs_from = vec!["card-a".to_string()];
    assert_eq!(ask(&rig, b).await["acknowledged"], true);
    assert_eq!(dedupe_lines(&rig)[0]["outcome"], "override");
    // The asker's own earlier card with the topic is never a repeat of itself.
    ask(&rig, with_topic(body("card-a2", "sub-a", "How tall is the header?"), "header-height")).await;
    let own = ask(&rig, with_topic(body("card-a3", "sub-a", "And its padding?"), "header-height")).await;
    assert_eq!(own["acknowledged"], true, "{own}");
}

/// The trust rule of pc-2004: a topic id is a key only inside the asker's own window. A sub of another
/// main chat that names the same id neither is refused by, nor reaches, this chat's card.
#[tokio::test(start_paused = true)]
async fn a_topic_never_reaches_a_card_in_another_main_chats_window() {
    let rig = rig();
    ask(&rig, with_topic(body("card-o", "sub-o", "Should the footer be sticky?"), "footer-height")).await;

    let v = ask(&rig, with_topic(body("card-b", "sub-b", "Should the footer be sticky?"), "footer-height")).await;

    assert_eq!(v["acknowledged"], true, "{v}");
    let ids: Vec<String> = rig.state.list_prompts().await.iter().map(|p| p["id"].as_str().unwrap().to_string()).collect();
    assert!(ids.contains(&"card-o".to_string()) && ids.contains(&"card-b".to_string()), "both cards stay open: {ids:?}");
    assert!(super::super::ask_dedupe_wake::waiting_on("card-o").is_empty(), "the other chat's card gained no waiter");
    assert!(dedupe_lines(&rig).is_empty());
}

#[tokio::test(start_paused = true)]
async fn a_malformed_topic_posts_nothing() {
    let rig = rig();
    for bad in ["has space", "", &"x".repeat(65)] {
        let v = ask(&rig, with_topic(body("card-a", "sub-a", "Should the footer be sticky?"), bad)).await;
        assert_eq!(v["acknowledged"], false, "{bad:?}: {v}");
        assert!(v["note"].as_str().unwrap().contains("`topic` is a short id"), "{v}");
    }
    assert!(rig.state.list_prompts().await.is_empty());
}
