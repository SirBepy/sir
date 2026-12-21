//! A question that rewords an open card of the same asker (`replaces`, `clarify_reply`): the
//! new card takes the old one's place and thread, the old one goes, and nothing but the asker's
//! own open card can be taken down.
// asserts: src-tauri/src/daemon/methods/clarify_question.rs

use super::{on_question_request, HookCtx, QuestRequestBody, ValidatedJson};
use crate::daemon::methods::clarify_question::clarify_question;
use crate::daemon::session::new_session_map;
use crate::daemon::settings_cache::SettingsCache;
use crate::daemon::state::DaemonState;
use crate::types::Settings;
use axum::extract::State as AxState;
use axum::response::IntoResponse;
use serde_json::{json, Value};
use std::sync::Arc;

fn rig() -> (Arc<DaemonState>, Arc<HookCtx>, crate::daemon::subchats::TempDataDir) {
    let data = crate::daemon::subchats::TempDataDir::new();
    let state = DaemonState::new(new_session_map(), SettingsCache::new(Settings::default()));
    let settings = std::sync::Mutex::new(Settings::default());
    for id in ["asker", "stranger"] {
        state.registry.record_interactive_session(id, std::path::Path::new("/tmp/x"), &settings, "2026-12-21T00:00:00Z");
    }
    let ctx = Arc::new(HookCtx { state: state.clone() });
    (state, ctx, data)
}

fn ask(id: &str, session: &str, question: &str) -> QuestRequestBody {
    QuestRequestBody {
        id: id.to_string(),
        questions: json!([{ "question": question, "options": [{"label": "A"}, {"label": "B"}] }]),
        session_id: Some(session.to_string()),
        ..Default::default()
    }
}

async fn post(ctx: &Arc<HookCtx>, body: QuestRequestBody) -> Value {
    let resp = on_question_request(AxState(ctx.clone()), ValidatedJson(body)).await.into_response();
    let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
    serde_json::from_slice(&bytes).unwrap()
}

#[tokio::test(start_paused = true)]
async fn a_reworded_card_replaces_the_old_one_keeps_the_thread_and_adds_the_askers_reply() {
    let (state, ctx, _data) = rig();
    post(&ctx, ask("old", "asker", "Take lane 2?")).await;
    clarify_question(&state, "old", Some("asker"), Some("what is a lane?")).await;
    let mut rx = state.notifier.subscribe();

    let mut reworded = ask("new", "asker", "Take the second branch of work (lane 2)?");
    reworded.replaces = Some("old".into());
    reworded.clarify_reply = Some("A lane is one branch of work.".into());
    post(&ctx, reworded).await;

    let cards = state.list_prompts().await;
    assert_eq!(cards.len(), 1, "one card on screen, the reworded one: {cards:?}");
    let payload = &cards[0]["payload"];
    assert_eq!(cards[0]["id"], "new");
    assert_eq!(payload["replaces"], "old");
    assert_eq!(
        payload["clarify_thread"],
        json!([{"from": "joe", "text": "what is a lane?"}, {"from": "claude", "text": "A lane is one branch of work."}])
    );
    assert!(payload.get("has_older_pending").is_none(), "the old card was taken down first, so the new one is not a second pending question");
    let mut methods = Vec::new();
    while let Ok(frame) = rx.try_recv() {
        methods.push(format!("{}:{}", frame["method"].as_str().unwrap_or(""), frame["params"]["id"].as_str().unwrap_or("")));
    }
    assert!(methods.contains(&"question_expired:old".to_string()), "windows take the old card down: {methods:?}");
    assert!(methods.contains(&"question_request:new".to_string()), "and draw the new one: {methods:?}");
}

#[tokio::test(start_paused = true)]
async fn replaces_naming_another_chats_card_or_a_gone_one_posts_an_ordinary_card_and_takes_nothing_down() {
    let (state, ctx, _data) = rig();
    post(&ctx, ask("theirs", "stranger", "Which?")).await;

    for (id, target) in [("n1", "theirs"), ("n2", "answered-long-ago")] {
        let mut body = ask(id, "asker", "Which one?");
        body.replaces = Some(target.into());
        body.clarify_reply = Some("explanation".into());
        post(&ctx, body).await;
    }

    let ids: Vec<String> = state.list_prompts().await.iter().filter_map(|c| c["id"].as_str().map(str::to_string)).collect();
    assert!(ids.contains(&"theirs".to_string()), "the other chat's card stays: {ids:?}");
    assert!(ids.contains(&"n1".to_string()) && ids.contains(&"n2".to_string()), "both new cards are ordinary cards: {ids:?}");
    let n1 = state.prompt_payload("n1").await.unwrap();
    assert!(n1.get("replaces").is_none() && n1.get("clarify_thread").is_none(), "{n1}");
}

#[tokio::test]
async fn an_old_stored_card_without_a_thread_still_reads_and_a_body_without_the_new_fields_still_decodes() {
    let (state, _ctx, _data) = rig();
    state
        .add_prompt("legacy", "question-requested", json!({"id": "legacy", "session_id": "asker", "questions": [{"question": "Q?"}]}), true)
        .await;
    let look = clarify_question(&state, "legacy", Some("asker"), None).await;
    assert_eq!(look["thread"], json!([]), "a card stored before the thread existed has an empty one");
    let body: QuestRequestBody = serde_json::from_value(json!({"id": "x", "questions": []})).unwrap();
    assert!(body.replaces.is_none() && body.clarify_reply.is_none());
}
