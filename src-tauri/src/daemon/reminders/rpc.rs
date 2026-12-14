//! The reminders' two doors: the `remind_me` MCP tool (a chat creates one) and the Feed's RPCs (it reads
//! its chat's cards and Joe clears, snoozes or takes one back). Nothing else creates a reminder.
//!
//! Every refusal is `{ok:false, error}` naming the fix, never a decode error.

use super::book::Book;
use super::timer::now_ms;
use super::{store, Reminder};
use crate::daemon::methods::schedule_mcp::when::resolve_fire_at;
use crate::daemon::rpc::{RpcError, Router};
use crate::daemon::state::DaemonState;
use chrono::{DateTime, Local, TimeZone, Utc};
use serde_json::{json, Value};
use std::sync::Arc;

/// The snooze the Feed's button asks for when it names no length.
const DEFAULT_SNOOZE_MINUTES: i64 = 60;

fn refused(error: impl Into<String>) -> Value {
    json!({ "ok": false, "error": error.into() })
}

/// What the Feed reads: every card and cleared card of one chat, oldest due first.
pub(super) fn listing(book: &Book, session_id: &str) -> Value {
    let mut list = book.for_chat(session_id);
    list.sort_by_key(|r| (r.due_ms, r.created_ms));
    json!({ "ok": true, "reminders": list })
}

fn local_words(ms: i64) -> String {
    Utc.timestamp_millis_opt(ms)
        .single()
        .map(|dt: DateTime<Utc>| dt.with_timezone(&Local).format("%Y-%m-%d %H:%M").to_string())
        .unwrap_or_default()
}

/// The `remind_me` tool. `session_id` is the caller's own and is checked against the registry; the card
/// shows in the chat Joe is looking at (a sub's main chat). Returns `{ok, id, due}` or `{ok:false, error}`.
pub(crate) fn create_from_tool(
    state: &DaemonState,
    session_id: &str,
    text: &str,
    topic: &str,
    in_minutes: Option<i64>,
    at: Option<&str>,
) -> Value {
    if state.registry.get(session_id).is_none() {
        return refused(format!("unknown session {session_id:?}: remind_me only works from a live chat"));
    }
    let now = now_ms();
    let now_dt = Utc.timestamp_millis_opt(now).single().unwrap_or_else(Utc::now);
    let due = match resolve_fire_at(in_minutes, at, now_dt) {
        Ok(dt) => dt.timestamp_millis(),
        Err(e) => return refused(e),
    };
    let shown_in = crate::daemon::subchats::display_session_id(state, session_id);
    let id = format!("rem-{}", uuid::Uuid::new_v4().simple());
    match store::update(|book| match book.add(id.clone(), &shown_in, text, topic, due, now) {
        Ok(r) => (Ok(r), true),
        Err(e) => (Err(e), false),
    }) {
        Ok(Ok(r)) => json!({ "ok": true, "id": r.id, "due": local_words(r.due_ms) }),
        Ok(Err(e)) => refused(e),
        Err(e) => refused(format!("could not save the reminder: {e}")),
    }
}

/// Runs one Feed action on the store and, on success, tells every window the chat's cards changed.
fn act(state: &DaemonState, f: impl FnOnce(&mut Book) -> Result<Reminder, String>) -> Value {
    let done = store::update(|book| match f(book) {
        Ok(r) => (Ok(r), true),
        Err(e) => (Err(e), false),
    });
    match done {
        Ok(Ok(r)) => {
            state.notifier.publish("reminders_changed", json!({ "session_ids": [r.session_id] }));
            json!({ "ok": true, "reminder": r })
        }
        Ok(Err(e)) => refused(e),
        Err(e) => refused(format!("could not save: {e}")),
    }
}

#[derive(serde::Deserialize)]
struct ListBody {
    session_id: String,
}

#[derive(serde::Deserialize)]
struct IdBody {
    id: String,
}

#[derive(serde::Deserialize)]
struct SnoozeBody {
    id: String,
    #[serde(default)]
    minutes: Option<i64>,
}

fn params<T: serde::de::DeserializeOwned>(p: Option<Value>) -> Result<T, RpcError> {
    serde_json::from_value(p.unwrap_or(Value::Null)).map_err(|e| RpcError::invalid_params(e.to_string()))
}

pub(crate) fn register_reminders(router: &mut Router, state: Arc<DaemonState>) {
    router.register("reminders_list", move |p, _ctx| async move {
        let b: ListBody = params(p)?;
        Ok(listing(&store::read(), &b.session_id))
    });
    let s = state.clone();
    router.register("reminder_done", move |p, _ctx| {
        let state = s.clone();
        async move {
            let b: IdBody = params(p)?;
            Ok(act(&state, |book| book.done(&b.id, now_ms())))
        }
    });
    let s = state.clone();
    router.register("reminder_snooze", move |p, _ctx| {
        let state = s.clone();
        async move {
            let b: SnoozeBody = params(p)?;
            let minutes = b.minutes.unwrap_or(DEFAULT_SNOOZE_MINUTES);
            if minutes < 1 {
                return Ok(refused("snooze needs minutes of at least 1"));
            }
            let now = now_ms();
            Ok(act(&state, |book| book.snooze(&b.id, now.saturating_add(minutes.saturating_mul(60_000)), now)))
        }
    });
    router.register("reminder_undo", move |p, _ctx| {
        let state = state.clone();
        async move {
            let b: IdBody = params(p)?;
            Ok(act(&state, |book| book.undo(&b.id)))
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::daemon::reminders::ReminderState;
    use crate::daemon::rpc::{ConnectionContext, Request};
    use crate::daemon::session::new_session_map;
    use crate::daemon::settings_cache::SettingsCache;
    use crate::daemon::subchats::TempDataDir;
    use crate::types::Settings;
    use std::path::Path;

    fn world() -> Arc<DaemonState> {
        let st = DaemonState::new(new_session_map(), SettingsCache::new(Settings::default()));
        st.registry.upsert_interactive("rr-main", Path::new("."), "proj", "2026-12-14T00:00:00Z");
        st.registry.upsert_interactive("rr-sub", Path::new("."), "proj", "2026-12-14T00:00:00Z");
        st.registry.set_subchat_of("rr-sub", Some("rr-main".into()));
        st
    }

    async fn dispatch(router: &Router, method: &str, params: Value) -> crate::daemon::rpc::Response {
        let (tx, _rx) = tokio::sync::mpsc::channel(16);
        router.dispatch(Request { jsonrpc: "2.0".into(), id: json!(1), method: method.into(), params: Some(params) }, ConnectionContext::new(tx)).await
    }

    async fn call(router: &Router, method: &str, params: Value) -> Value {
        let r = dispatch(router, method, params).await;
        assert!(r.error.is_none(), "{:?}", r.error);
        r.result.unwrap()
    }

    fn first(v: &Value) -> Value {
        v["reminders"][0].clone()
    }

    /// Done and Snooze each clear the card at once, and Ctrl+Z (`reminder_undo`) puts back exactly what was there.
    #[tokio::test]
    async fn done_and_snooze_each_come_back_through_undo() {
        let _data = TempDataDir::new();
        let st = world();
        let mut router = Router::new();
        register_reminders(&mut router, st.clone());
        let made = create_from_tool(&st, "rr-main", "Send Bruno the estimate", "", Some(1), None);
        assert_eq!(made["ok"], true, "{made}");
        let id = made["id"].as_str().unwrap().to_string();
        crate::daemon::reminders::timer::tick(&st, now_ms() + 2 * 60_000);

        let listed = call(&router, "reminders_list", json!({"session_id": "rr-main"})).await;
        assert_eq!((first(&listed)["state"].as_str(), first(&listed)["id"].as_str()), (Some("fired"), Some(id.as_str())));
        let due_before = first(&listed)["due_ms"].as_i64().unwrap();

        // Done, then undo: the card is showing again, with its own due time.
        let done = call(&router, "reminder_done", json!({"id": id})).await;
        assert_eq!((done["ok"].clone(), done["reminder"]["state"].as_str()), (json!(true), Some("done")));
        assert_eq!(first(&call(&router, "reminders_list", json!({"session_id": "rr-main"})).await)["state"], "done", "kept for History");
        let undone = call(&router, "reminder_undo", json!({"id": id})).await;
        assert_eq!((undone["reminder"]["state"].as_str(), undone["reminder"]["due_ms"].as_i64()), (Some("fired"), Some(due_before)));

        // Snooze, then undo.
        let snoozed = call(&router, "reminder_snooze", json!({"id": id, "minutes": 90})).await;
        assert_eq!(snoozed["reminder"]["state"], "pending");
        assert!(snoozed["reminder"]["due_ms"].as_i64().unwrap() >= now_ms() + 89 * 60_000, "moved ahead by the minutes asked for");
        assert!(call(&router, "reminders_list", json!({"session_id": "rr-main"})).await["reminders"].as_array().unwrap().is_empty(), "snoozed: no card");
        let back = call(&router, "reminder_undo", json!({"id": id})).await;
        assert_eq!((back["reminder"]["state"].as_str(), back["reminder"]["due_ms"].as_i64()), (Some("fired"), Some(due_before)));
        assert_eq!(call(&router, "reminder_undo", json!({"id": id})).await["ok"], false, "one step back, not two");
        assert_eq!(st.sessions.len(), 0, "clearing a card starts nothing");
    }

    #[tokio::test]
    async fn refusals_are_ok_false_naming_the_fix_and_missing_params_are_the_only_rpc_error() {
        let _data = TempDataDir::new();
        let st = world();
        let mut router = Router::new();
        register_reminders(&mut router, st.clone());
        let nope = call(&router, "reminder_done", json!({"id": "rem-ghost"})).await;
        assert_eq!(nope["ok"], false);
        assert!(nope["error"].as_str().unwrap().contains("Take the id from the card"), "{nope}");
        assert_eq!(call(&router, "reminder_snooze", json!({"id": "x", "minutes": 0})).await["ok"], false);
        let r = dispatch(&router, "reminder_done", json!({})).await;
        assert_eq!(r.error.expect("missing id").code, -32602);
    }

    /// The tool refuses what cannot become a card, and a sub's reminder shows where Joe looks: its main chat.
    #[test]
    fn the_tool_refuses_a_bad_request_and_a_subs_reminder_shows_in_its_main_chat() {
        let _data = TempDataDir::new();
        let st = world();
        for (text, mins, at, want) in [
            ("", Some(5), None, "text is empty"),
            ("x", None, None, "needs in_minutes or at"),
            ("x", Some(5), Some("2099-01-01T09:00"), "either in_minutes or at"),
            ("x", None, Some("2001-01-01T09:00"), "in the past"),
            ("x", Some(0), None, "at least 1"),
            ("x", Some(60 * 24 * 400), None, "more than a year"),
        ] {
            let out = create_from_tool(&st, "rr-main", text, "", mins, at);
            assert_eq!(out["ok"], false, "{text:?} {mins:?} {at:?}");
            assert!(out["error"].as_str().unwrap().contains(want), "{out}");
        }
        assert_eq!(create_from_tool(&st, "ghost", "x", "", Some(5), None)["ok"], false, "an unknown chat");

        let at = (Local::now() + chrono::Duration::days(3)).format("%Y-%m-%dT%H:%M").to_string();
        let made = create_from_tool(&st, "rr-sub", "Ask Lenar about staging", "", None, Some(&at));
        assert_eq!(made["ok"], true, "{made}");
        assert_eq!(made["due"].as_str(), Some(at.replace('T', " ").as_str()));
        crate::daemon::reminders::timer::tick(&st, now_ms() + 4 * 24 * 3600 * 1000);
        let book = store::read();
        assert_eq!(book.for_chat("rr-main").len(), 1, "shown in the main chat");
        assert!(book.for_chat("rr-sub").is_empty(), "not in the hidden sub");
        assert_eq!(book.for_chat("rr-main")[0].state, ReminderState::Fired);
    }
}
