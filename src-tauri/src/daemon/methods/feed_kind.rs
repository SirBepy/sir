//! `set_feed_kind`: the phone's write path for Settings > Feed and the card menu's "Stop showing
//! cards like this". The phone is refused `save_settings`, so this changes one entry of
//! `Settings.feed_kinds` (kind to where its cards sit, every project) or, with a `project` id,
//! one entry of that project's own `ProjectConfig.feed_kinds` (the id may also ride on the value
//! as `<place>@<id>`: the phone's transport forwards only `kind` and `value`), and nothing else.
//! Both maps persist across restarts (settings.json): the card menu's "Stop showing cards like this"
//! is a rule Joe expects to still hold tomorrow. Kind and place
//! are checked against the contract (`src/shared/chat/dashboard/feed-contract.ts`): a needs-Joe
//! kind has no entry to set.

use crate::daemon::rpc::{Router, RpcError};
use crate::daemon::state::DaemonState;
use serde_json::{json, Value};
use std::sync::Arc;

/// The kinds Joe may place, each with the places the page offers it (`choicesOf`).
const CHOICES: &[(&str, &[&str])] = &[
    ("sub_clean", &["history", "hidden"]),
    ("finish_notes", &["feed", "history", "hidden"]),
    ("release_shipped", &["feed", "history", "hidden"]),
    ("report", &["feed", "history", "hidden"]),
    ("update", &["feed", "history", "hidden"]),
    ("page", &["feed", "history", "hidden"]),
    ("self_fixed", &["feed", "history", "hidden"]),
    ("voice_filed", &["feed", "history", "hidden"]),
];

/// What a project's entry is cleared with: the project then follows the all-projects value.
const INHERIT: &str = "inherit";

/// The kind and place to store (`None` place: clear a project's own entry), or why the params are not one.
fn validated(params: Option<&Value>) -> Result<(&'static str, Option<String>, Option<String>), RpcError> {
    let text = |key: &str| params.and_then(|p| p.get(key)).and_then(Value::as_str);
    let kind = text("kind").unwrap_or("");
    let mut project = match params.and_then(|p| p.get("project")) {
        None | Some(Value::Null) => None,
        Some(Value::String(id)) if !id.is_empty() => Some(id.clone()),
        Some(_) => return Err(RpcError::invalid_params("project must be a project id")),
    };
    // The phone's transport (src/shared/http-transport.ts, a phone-link file) forwards only `kind` and `value`, so a
    // project-scoped write from the phone rides on the value as `<place>@<project id>`. A place never holds an `@`.
    let value = match text("value").unwrap_or("").split_once('@') {
        Some((place, id)) => {
            if id.is_empty() || project.as_deref().is_some_and(|p| p != id) {
                return Err(RpcError::invalid_params("value names a different project than project"));
            }
            project = Some(id.to_string());
            place
        }
        None => text("value").unwrap_or(""),
    };
    let Some((name, places)) = CHOICES.iter().find(|(k, _)| *k == kind) else {
        return Err(RpcError::invalid_params("kind must be one of the Feed kinds Joe can place"));
    };
    if project.is_some() && value == INHERIT {
        return Ok((name, None, project));
    }
    if !places.contains(&value) {
        return Err(RpcError::invalid_params("value is not a place that kind can sit in"));
    }
    Ok((name, Some(value.to_string()), project))
}

pub fn register_feed_kind(router: &mut Router, state: Arc<DaemonState>) {
    router.register("set_feed_kind", move |params, _ctx| {
        let state = state.clone();
        async move {
            let (kind, value, project) = validated(params.as_ref())?;
            match &project {
                None => state.settings.set_feed_kind(kind, value.as_deref().unwrap_or_default()),
                Some(id) => {
                    if !state.settings.set_project_feed_kind(id, kind, value.as_deref()) {
                        return Err(RpcError::invalid_params("project is not one of this PC's projects"));
                    }
                }
            }
            // The app process owns settings.json: it merges and persists on this event.
            state.notifier.publish("feed_kind_set", json!({ "kind": kind, "value": value, "project": project }));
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

    fn project(id: &str) -> crate::types::ProjectConfig {
        let mut s = Settings::default();
        let (pid, _) = crate::settings::upsert_project_for_cwd(&mut s, std::path::Path::new(env!("CARGO_MANIFEST_DIR")), "2026-11-12T00:00:00Z");
        let mut p = s.projects.into_iter().find(|p| p.id == pid).unwrap();
        p.id = id.to_string();
        p
    }

    fn setup() -> (Arc<DaemonState>, Router) {
        let mut s = Settings::default();
        s.hook_port = Some(4242);
        s.feed_kinds.insert("page".into(), "history".into());
        s.projects.push(project("p1"));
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
    async fn the_two_new_kinds_can_be_placed() {
        let (state, r) = setup();
        for kind in ["finish_notes", "report"] {
            let resp = call(&r, json!({ "kind": kind, "value": "hidden" })).await;
            assert!(resp.error.is_none(), "{kind} must be placeable");
        }
        assert_eq!(state.settings.snapshot().feed_kinds.get("finish_notes").map(String::as_str), Some("hidden"));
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
            // `inherit` only means something for a project's own entry.
            json!({ "kind": "page", "value": "inherit" }),
            json!({ "kind": "page", "value": "hidden", "project": 7 }),
        ] {
            let resp = call(&r, bad.clone()).await;
            assert!(resp.error.is_some(), "{bad} must be refused");
        }
        assert_eq!(state.settings.snapshot().feed_kinds.len(), 1);
    }

    #[tokio::test]
    async fn a_project_value_lands_in_that_project_only_and_inherit_clears_it() {
        let (state, r) = setup();
        let resp = call(&r, json!({ "kind": "finish_notes", "value": "hidden", "project": "p1" })).await;
        assert!(resp.error.is_none());
        let snap = state.settings.snapshot();
        assert_eq!(snap.projects[0].feed_kinds.get("finish_notes").map(String::as_str), Some("hidden"));
        assert!(!snap.feed_kinds.contains_key("finish_notes"), "the all-projects map is untouched");
        call(&r, json!({ "kind": "finish_notes", "value": "inherit", "project": "p1" })).await;
        assert!(state.settings.snapshot().projects[0].feed_kinds.is_empty());
    }

    #[tokio::test]
    async fn the_phones_project_form_rides_on_the_value_and_lands_in_that_project() {
        let (state, r) = setup();
        let resp = call(&r, json!({ "kind": "finish_notes", "value": "hidden@p1" })).await;
        assert!(resp.error.is_none());
        let snap = state.settings.snapshot();
        assert_eq!(snap.projects[0].feed_kinds.get("finish_notes").map(String::as_str), Some("hidden"));
        assert!(!snap.feed_kinds.contains_key("finish_notes"));
        call(&r, json!({ "kind": "finish_notes", "value": "inherit@p1" })).await;
        assert!(state.settings.snapshot().projects[0].feed_kinds.is_empty());
        for bad in [
            json!({ "kind": "page", "value": "hidden@" }),
            json!({ "kind": "page", "value": "hidden@p1", "project": "p2" }),
            json!({ "kind": "page", "value": "hidden@nope" }),
        ] {
            assert!(call(&r, bad.clone()).await.error.is_some(), "{bad} must be refused");
        }
    }

    #[tokio::test]
    async fn a_project_this_pc_does_not_have_is_refused_and_nothing_is_published() {
        let (state, r) = setup();
        let mut rx = state.notifier.subscribe();
        let resp = call(&r, json!({ "kind": "page", "value": "hidden", "project": "nope" })).await;
        assert!(resp.error.is_some());
        assert!(rx.try_recv().is_err());
    }

    #[tokio::test]
    async fn the_app_process_is_told_to_persist_the_same_entry() {
        let (state, r) = setup();
        let mut rx = state.notifier.subscribe();
        call(&r, json!({ "kind": "voice_filed", "value": "feed" })).await;
        let frame = rx.try_recv().expect("the app process is told");
        assert_eq!(frame["method"], "feed_kind_set");
        assert_eq!(frame["params"], json!({ "kind": "voice_filed", "value": "feed", "project": null }));
        call(&r, json!({ "kind": "report", "value": "history", "project": "p1" })).await;
        let frame = rx.try_recv().expect("a project entry is told too");
        assert_eq!(frame["params"], json!({ "kind": "report", "value": "history", "project": "p1" }));
    }
}
