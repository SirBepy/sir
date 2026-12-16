//! `set_feed_kind`: the phone's write path for Settings > Feed. The phone is refused
//! `save_settings`, so this changes one entry of `Settings.feed_kinds` (kind to where its
//! cards sit) and nothing else. Kind and place are checked against the contract
//! (`src/shared/chat/dashboard/feed-contract.ts`): a needs-Joe kind has no entry to set.

use crate::daemon::rpc::{Router, RpcError};
use crate::daemon::state::DaemonState;
use serde_json::{json, Value};
use std::sync::Arc;

/// The kinds Joe may place, each with the places the page offers it (`choicesOf`).
const CHOICES: &[(&str, &[&str])] = &[
    ("sub_clean", &["history", "hidden"]),
    ("release_shipped", &["feed", "history", "hidden"]),
    ("update", &["feed", "history", "hidden"]),
    ("page", &["feed", "history", "hidden"]),
    ("self_fixed", &["feed", "history", "hidden"]),
    ("voice_filed", &["feed", "history", "hidden"]),
];

/// The kind and place to store, or why the params are not one.
fn validated(params: Option<&Value>) -> Result<(&'static str, String), RpcError> {
    let text = |key: &str| params.and_then(|p| p.get(key)).and_then(Value::as_str);
    let kind = text("kind").unwrap_or("");
    let value = text("value").unwrap_or("");
    let Some((name, places)) = CHOICES.iter().find(|(k, _)| *k == kind) else {
        return Err(RpcError::invalid_params("kind must be one of the Feed kinds Joe can place"));
    };
    if !places.contains(&value) {
        return Err(RpcError::invalid_params("value is not a place that kind can sit in"));
    }
    Ok((name, value.to_string()))
}

pub fn register_feed_kind(router: &mut Router, state: Arc<DaemonState>) {
    router.register("set_feed_kind", move |params, _ctx| {
        let state = state.clone();
        async move {
            let (kind, value) = validated(params.as_ref())?;
            state.settings.set_feed_kind(kind, &value);
            // The app process owns settings.json: it merges and persists on this event.
            state.notifier.publish("feed_kind_set", json!({ "kind": kind, "value": value }));
            Ok(json!({ "ok": true }))
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::daemon::rpc::{ConnectionContext, Request};
    use crate::daemon::session::new_session_map;
    use crate::daemon::settings_cache::SettingsCache;
    use crate::types::Settings;

    async fn call(router: &Router, params: Value) -> crate::daemon::rpc::Response {
        let (tx, _rx) = tokio::sync::mpsc::channel(16);
        router
            .dispatch(
                Request { jsonrpc: "2.0".into(), id: json!(1), method: "set_feed_kind".into(), params: Some(params) },
                ConnectionContext::new(tx),
            )
            .await
    }

    fn setup() -> (Arc<DaemonState>, Router) {
        let mut s = Settings::default();
        s.hook_port = Some(4242);
        s.feed_kinds.insert("page".into(), "history".into());
        let state = DaemonState::new(new_session_map(), SettingsCache::new(s));
        let mut r = Router::new();
        register_feed_kind(&mut r, state.clone());
        (state, r)
    }

    #[tokio::test]
    async fn sets_one_kind_and_keeps_every_other_entry_and_field() {
        let (state, r) = setup();
        let resp = call(&r, json!({ "kind": "update", "value": "hidden" })).await;
        assert_eq!(resp.result.unwrap(), json!({ "ok": true }));
        let snap = state.settings.snapshot();
        assert_eq!(snap.feed_kinds.get("update").map(String::as_str), Some("hidden"));
        assert_eq!(snap.feed_kinds.get("page").map(String::as_str), Some("history"));
        assert_eq!(snap.hook_port, Some(4242));
    }

    #[tokio::test]
    async fn a_locked_kind_an_unknown_kind_or_a_place_it_cannot_sit_in_is_refused() {
        let (state, r) = setup();
        for bad in [
            json!({}),
            json!({ "kind": "question", "value": "hidden" }),
            json!({ "kind": "zzz", "value": "feed" }),
            json!({ "kind": "sub_clean", "value": "feed" }),
            json!({ "kind": "page", "value": "nowhere" }),
            json!({ "kind": "page", "value": 3 }),
        ] {
            let resp = call(&r, bad.clone()).await;
            assert!(resp.error.is_some(), "{bad} must be refused");
        }
        assert_eq!(state.settings.snapshot().feed_kinds.len(), 1);
    }

    #[tokio::test]
    async fn the_app_process_is_told_to_persist_the_same_entry() {
        let (state, r) = setup();
        let mut rx = state.notifier.subscribe();
        call(&r, json!({ "kind": "voice_filed", "value": "feed" })).await;
        let frame = rx.try_recv().expect("the app process is told");
        assert_eq!(frame["method"], "feed_kind_set");
        assert_eq!(frame["params"], json!({ "kind": "voice_filed", "value": "feed" }));
    }
}
