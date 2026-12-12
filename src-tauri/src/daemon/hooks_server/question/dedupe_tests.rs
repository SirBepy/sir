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
