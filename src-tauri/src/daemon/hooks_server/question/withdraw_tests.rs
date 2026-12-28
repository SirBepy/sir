//! `withdraw_question`: the asker takes down its own open card when Joe's typed reply made it
//! stale. Joe answered "Lovro's email" by typing, the card stayed held, and the dashboard counted
//! it as waiting on him for good (2026-12-28).
// asserts: src-tauri/src/daemon/methods/clarify_question.rs

use super::{on_question_request, on_question_withdraw, HookCtx, QuestRequestBody, QuestWithdrawBody, ValidatedJson};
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
        state.registry.record_interactive_session(id, std::path::Path::new("/tmp/x"), &settings, "2026-12-28T00:00:00Z");
    }
    let ctx = Arc::new(HookCtx { state: state.clone() });
    (state, ctx, data)
}

async fn ask(ctx: &Arc<HookCtx>, id: &str, session: &str) {
    let body = QuestRequestBody {
        id: id.to_string(),
        questions: json!([{ "question": format!("Question {id}?"), "options": [{"label": "A"}, {"label": "B"}] }]),
        session_id: Some(session.to_string()),
        ..Default::default()
    };
    let _ = on_question_request(AxState(ctx.clone()), ValidatedJson(body)).await.into_response();
}

async fn withdraw(ctx: &Arc<HookCtx>, id: &str, session: &str) -> Value {
    let body = QuestWithdrawBody { id: id.to_string(), session_id: Some(session.to_string()) };
    let resp = on_question_withdraw(AxState(ctx.clone()), ValidatedJson(body)).await.into_response();
    let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
    serde_json::from_slice(&bytes).unwrap()
}

fn awaiting(state: &DaemonState, sid: &str) -> Option<String> {
    state.registry.get(sid).and_then(|i| i.awaiting)
}

#[tokio::test(start_paused = true)]
async fn a_withdrawn_card_leaves_the_store_clears_the_chats_awaiting_and_windows_take_it_down() {
    let (state, ctx, _data) = rig();
    ask(&ctx, "stale", "asker").await;
    assert_eq!(awaiting(&state, "asker").as_deref(), Some("question"), "the open card is what the dashboard counts");
    let mut rx = state.notifier.subscribe();

    let reply = withdraw(&ctx, "stale", "asker").await;

    assert_eq!(reply["ok"], true, "{reply}");
    assert!(state.prompt_payload("stale").await.is_none(), "the card is gone from the daemon");
    assert_eq!(awaiting(&state, "asker"), None, "nothing waits on Joe any more, so the count drops");
    let mut frames = Vec::new();
    while let Ok(frame) = rx.try_recv() {
        frames.push(format!("{}:{}", frame["method"].as_str().unwrap_or(""), frame["params"]["id"].as_str().unwrap_or("")));
    }
    assert!(frames.contains(&"question_expired:stale".to_string()), "every window takes the card down: {frames:?}");
}

#[tokio::test(start_paused = true)]
async fn withdrawing_one_of_two_open_cards_keeps_the_chat_asking_for_the_other() {
    let (state, ctx, _data) = rig();
    ask(&ctx, "old", "asker").await;
    ask(&ctx, "live", "asker").await;

    assert_eq!(withdraw(&ctx, "old", "asker").await["ok"], true);

    assert!(state.prompt_payload("live").await.is_some());
    assert_eq!(awaiting(&state, "asker").as_deref(), Some("question"), "a sibling card still waits on Joe");
}

#[tokio::test(start_paused = true)]
async fn a_chat_cannot_withdraw_another_chats_card_or_one_that_is_already_gone() {
    let (state, ctx, _data) = rig();
    ask(&ctx, "theirs", "stranger").await;

    let other = withdraw(&ctx, "theirs", "asker").await;
    let gone = withdraw(&ctx, "answered-long-ago", "asker").await;

    assert_eq!(other["ok"], false, "{other}");
    assert_eq!(gone["ok"], false, "{gone}");
    assert!(state.prompt_payload("theirs").await.is_some(), "the other chat's card stays");
    assert_eq!(awaiting(&state, "stranger").as_deref(), Some("question"));
}

#[tokio::test(start_paused = true)]
async fn a_chat_less_withdraw_takes_nothing_down() {
    let (state, ctx, _data) = rig();
    ask(&ctx, "stale", "asker").await;
    let body = QuestWithdrawBody { id: "stale".into(), session_id: None };
    let resp = on_question_withdraw(AxState(ctx.clone()), ValidatedJson(body)).await.into_response();
    let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
    let reply: Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(reply["ok"], false);
    assert!(state.prompt_payload("stale").await.is_some());
}
