//! The phone's settings writes: `set_setting` (one allow-listed key of `Settings.extra`) and
//! `set_route_rule` (one job kind's model and effort in one payment group). The phone is refused
//! `save_settings` (a full replace of the whole file), so every setting it may change goes through
//! one of these two, each checking the key and the value against a fixed table and never a
//! free-form patch. Secrets, credentials, paths, commands, accounts and anything that reads or
//! writes local files have no entry here and stay on the PC's Settings page.

use crate::daemon::rpc::{Router, RpcError};
use crate::daemon::state::DaemonState;
use serde_json::{json, Map, Value};
use std::sync::Arc;

/// What a value for one key must look like.
enum Shape {
    Bool,
    /// One of these words.
    OneOf(&'static [&'static str]),
    /// A short identifier: letters, digits and `. _ : / - [ ]` (a palette id, a model id such as `opus[1m]`).
    Id,
    /// An object of bool values, merged into the stored one (the dashboard's card switches).
    BoolMap,
    /// `{ on?: bool, tokens?: whole number }`, merged into the stored object so a project's own
    /// entry under `projects` is kept (docs: `src/shared/auto-compact.ts`).
    AutoCompact,
}

/// Every key the phone may set, with the shape of its value. A key the daemon or the page reads
/// from `Settings.extra` and that cannot start a process, spend money or touch a file.
const KEYS: &[(&str, Shape)] = &[
    // Look
    ("theme", Shape::Id),
    // New chats open on this model and effort
    ("defaultModel", Shape::Id),
    ("defaultEffort", Shape::OneOf(&["low", "medium", "high", "xhigh", "max"])),
    // Chat behaviour
    ("chatView", Shape::OneOf(&["dashboard", "messages"])),
    ("chatDetail", Shape::OneOf(&["detailed", "normal"])),
    ("openSubAs", Shape::OneOf(&["window", "line"])),
    ("dashboardSections", Shape::BoolMap),
    ("autoCompact", Shape::AutoCompact),
    ("nextActionChips", Shape::Bool),
    ("autoHideIdleChats", Shape::Bool),
    ("openRelatedPreviewOnQuestion", Shape::Bool),
    // Notifications and voice: switches only, never a sound file or a device
    ("muteAll", Shape::Bool),
    ("muteSounds", Shape::Bool),
    ("muteSystemNotifications", Shape::Bool),
    ("pauseInMeeting", Shape::Bool),
    ("selectOnSessionClick", Shape::Bool),
    ("voiceDictationEnabled", Shape::Bool),
];

const MAX_MAP_KEYS: usize = 40;
const MAX_ID_LEN: usize = 80;
const MAX_COMPACT_TOKENS: u64 = 10_000_000_000;

fn is_id(s: &str) -> bool {
    // A leading letter or digit keeps a model id from ever reading as a command-line flag.
    s.chars().next().is_some_and(|c| c.is_ascii_alphanumeric()) && s.len() <= MAX_ID_LEN && s.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | ':' | '/' | '-' | '[' | ']'))
}

fn bad(msg: &str) -> String {
    msg.to_string()
}

/// The value to store for `key`, checked against its shape, or why it is refused.
fn checked(key: &str, value: &Value, stored: Option<&Value>) -> Result<Value, String> {
    let Some((_, shape)) = KEYS.iter().find(|(k, _)| *k == key) else {
        return Err(bad("key is not a setting the phone may change"));
    };
    match shape {
        Shape::Bool => value.as_bool().map(Value::Bool).ok_or_else(|| bad("value must be a boolean")),
        Shape::OneOf(words) => value
            .as_str()
            .filter(|v| words.contains(v))
            .map(|v| json!(v))
            .ok_or_else(|| bad("value is not one of the choices of that setting")),
        Shape::Id => value.as_str().filter(|v| is_id(v)).map(|v| json!(v)).ok_or_else(|| bad("value must be a short id")),
        Shape::BoolMap => {
            let Some(map) = value.as_object().filter(|m| m.len() <= MAX_MAP_KEYS) else {
                return Err(bad("value must be an object of switches"));
            };
            let mut out: Map<String, Value> = stored.and_then(Value::as_object).cloned().unwrap_or_default();
            for (k, v) in map {
                if !is_id(k) || !v.is_boolean() {
                    return Err(bad("every switch needs an id and a boolean"));
                }
                out.insert(k.clone(), v.clone());
            }
            // The cap holds for the stored map too, so repeated writes cannot grow it without end.
            if out.len() > MAX_MAP_KEYS {
                return Err(bad("too many switches"));
            }
            Ok(Value::Object(out))
        }
        Shape::AutoCompact => {
            let Some(map) = value.as_object() else { return Err(bad("value must be an object")) };
            let mut out: Map<String, Value> = stored.and_then(Value::as_object).cloned().unwrap_or_default();
            for (k, v) in map {
                match k.as_str() {
                    "on" if v.is_boolean() => { out.insert(k.clone(), v.clone()); }
                    "tokens" if v.as_u64().is_some_and(|n| (1..=MAX_COMPACT_TOKENS).contains(&n)) => { out.insert(k.clone(), v.clone()); }
                    _ => return Err(bad("only on (a boolean) and tokens (a positive whole number) can be set")),
                }
            }
            Ok(Value::Object(out))
        }
    }
}

pub fn register_phone_settings(router: &mut Router, state: Arc<DaemonState>) {
    let rule_state = state.clone();
    router.register("set_setting", move |params, _ctx| {
        let state = state.clone();
        async move {
            let key = params.as_ref().and_then(|p| p.get("key")).and_then(Value::as_str).unwrap_or("");
            let Some(raw) = params.as_ref().and_then(|p| p.get("value")) else { return Err(RpcError::invalid_params(bad("value is required"))) };
            // Read, merge and store under the cache's one lock: two quick writes of a merged key (the compaction
            // switch, then its size) cannot each merge into the same old copy and lose the other.
            let value = state.settings.edit(|s| {
                let value = checked(key, raw, s.extra.get(key))?;
                s.extra.insert(key.to_string(), value.clone());
                // The app process owns settings.json and persists the merged value from this event. Publishing
                // under the same lock keeps the events in the order the cache took the writes, so the file
                // cannot end on an older merge than the cache holds.
                state.notifier.publish("setting_set", json!({ "key": key, "value": value }));
                Ok(value)
            }).map_err(RpcError::invalid_params)?;
            Ok(json!({ "ok": true, "value": value }))
        }
    });

    // One job kind's model and effort in one payment group: the same single-row edit as a cell of
    // Settings > Models & effort. The account, fallback and range of a rule stay as they are, and
    // there is no bulk or reset form (the Every job strip is the PC's, and Jarvis's tool).
    router.register("set_route_rule", move |params, _ctx| {
        let state = rule_state.clone();
        async move {
            let text = |key: &str| params.as_ref().and_then(|p| p.get(key)).and_then(Value::as_str).map(str::to_string);
            let (Some(group), Some(kind)) = (text("group"), text("kind")) else {
                return Err(RpcError::invalid_params(bad("group and kind are required")));
            };
            let (model, effort) = (text("model"), text("effort"));
            if model.is_none() && effort.is_none() {
                return Err(RpcError::invalid_params(bad("name a model, an effort or both")));
            }
            let req = crate::settings::job_defaults::Request { model, effort, reset: false, kinds: Some(vec![kind]), project: None, group: Some(group), main_chat: true };
            super::jarvis_defaults::set_rule_from_phone(&state, req).map_err(RpcError::invalid_params)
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

    async fn call(router: &Router, method: &str, params: Value) -> crate::daemon::rpc::Response {
        let (tx, _rx) = tokio::sync::mpsc::channel(16);
        router
            .dispatch(Request { jsonrpc: "2.0".into(), id: json!(1), method: method.into(), params: Some(params) }, ConnectionContext::new(tx))
            .await
    }

    fn setup() -> (Arc<DaemonState>, Router) {
        let mut s = Settings::default();
        s.hook_port = Some(4242);
        let state = DaemonState::new(new_session_map(), SettingsCache::new(s));
        let mut r = Router::new();
        register_phone_settings(&mut r, state.clone());
        (state, r)
    }

    #[tokio::test]
    async fn a_listed_key_is_stored_and_the_app_process_is_told() {
        let (state, r) = setup();
        let mut rx = state.notifier.subscribe();
        let resp = call(&r, "set_setting", json!({ "key": "theme", "value": "ember-light" })).await;
        assert!(resp.error.is_none());
        let snap = state.settings.snapshot();
        assert_eq!(snap.extra.get("theme"), Some(&json!("ember-light")));
        assert_eq!(snap.hook_port, Some(4242));
        let frame = rx.try_recv().expect("the app process is told");
        assert_eq!(frame["method"], "setting_set");
        assert_eq!(frame["params"], json!({ "key": "theme", "value": "ember-light" }));
    }

    #[tokio::test]
    async fn model_and_effort_defaults_are_checked_against_their_shape() {
        let (state, r) = setup();
        assert!(call(&r, "set_setting", json!({ "key": "defaultModel", "value": "opus" })).await.error.is_none());
        assert!(call(&r, "set_setting", json!({ "key": "defaultEffort", "value": "xhigh" })).await.error.is_none());
        for bad in [
            json!({ "key": "defaultEffort", "value": "ludicrous" }),
            json!({ "key": "defaultModel", "value": "opus; rm -rf" }),
            json!({ "key": "defaultModel", "value": "" }),
            json!({ "key": "defaultModel", "value": "--dangerously-skip-permissions" }),
            json!({ "key": "defaultModel", "value": 3 }),
        ] {
            assert!(call(&r, "set_setting", bad.clone()).await.error.is_some(), "{bad} must be refused");
        }
        let snap = state.settings.snapshot();
        assert_eq!(snap.extra.get("defaultModel"), Some(&json!("opus")));
        assert_eq!(snap.extra.get("defaultEffort"), Some(&json!("xhigh")));
    }

    #[tokio::test]
    async fn a_key_off_the_list_is_refused_and_nothing_is_stored_or_published() {
        let (state, r) = setup();
        let mut rx = state.notifier.subscribe();
        // Typed fields, credentials, commands, files and a key nobody listed.
        for key in ["autostart", "hook_port", "routing", "projects", "brainEnabled", "offloadReadOnlySubs", "hideInMeeting", "audioOutputDevice", "claudeBrowserScriptTool", "anything"] {
            let resp = call(&r, "set_setting", json!({ "key": key, "value": true })).await;
            assert!(resp.error.is_some(), "{key} must be refused");
        }
        assert!(state.settings.snapshot().extra.is_empty());
        assert!(rx.try_recv().is_err());
    }

    #[tokio::test]
    async fn switches_and_choices_refuse_a_value_of_the_wrong_kind() {
        let (_state, r) = setup();
        for bad in [
            json!({ "key": "muteAll", "value": "yes" }),
            json!({ "key": "chatView", "value": "tiles" }),
            json!({ "key": "nextActionChips", "value": 1 }),
            json!({ "key": "muteAll" }),
            json!({ "value": true }),
        ] {
            assert!(call(&r, "set_setting", bad.clone()).await.error.is_some(), "{bad} must be refused");
        }
    }

    #[tokio::test]
    async fn the_dashboard_switches_merge_into_the_stored_ones() {
        let (state, r) = setup();
        call(&r, "set_setting", json!({ "key": "dashboardSections", "value": { "links": false } })).await;
        let resp = call(&r, "set_setting", json!({ "key": "dashboardSections", "value": { "tests": true } })).await;
        assert!(resp.error.is_none());
        assert_eq!(state.settings.snapshot().extra.get("dashboardSections"), Some(&json!({ "links": false, "tests": true })));
        for bad in [json!({ "links": "off" }), json!({ "bad key": true })] {
            assert!(call(&r, "set_setting", json!({ "key": "dashboardSections", "value": bad })).await.error.is_some());
        }
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn quick_writes_of_a_merged_key_do_not_lose_each_other() {
        let (state, r) = setup();
        let r = Arc::new(r);
        let mut tasks = Vec::new();
        for i in 0..30 {
            let r = r.clone();
            tasks.push(tokio::spawn(async move {
                let resp = call(&r, "set_setting", json!({ "key": "dashboardSections", "value": { format!("card{i}"): true } })).await;
                assert!(resp.error.is_none());
            }));
        }
        for t in tasks {
            t.await.unwrap();
        }
        let stored = state.settings.snapshot().extra.get("dashboardSections").cloned().unwrap();
        assert_eq!(stored.as_object().unwrap().len(), 30, "every write kept");
    }

    #[tokio::test]
    async fn the_merged_dashboard_map_stays_under_its_cap_and_a_model_id_may_carry_a_context_suffix() {
        let (state, r) = setup();
        for i in 0..40 {
            let resp = call(&r, "set_setting", json!({ "key": "dashboardSections", "value": { format!("card{i}"): true } })).await;
            assert!(resp.error.is_none());
        }
        let resp = call(&r, "set_setting", json!({ "key": "dashboardSections", "value": { "one-too-many": true } })).await;
        assert!(resp.error.is_some(), "the stored map counts toward the cap");
        assert_eq!(state.settings.snapshot().extra.get("dashboardSections").unwrap().as_object().unwrap().len(), 40);
        let resp = call(&r, "set_setting", json!({ "key": "defaultModel", "value": "claude-opus-5-5[1m]" })).await;
        assert!(resp.error.is_none(), "{:?}", resp.error);
    }

    #[tokio::test]
    async fn compaction_keeps_a_projects_own_entry_and_refuses_anything_but_on_and_tokens() {
        let (state, r) = setup();
        state.settings.set_extra_value("autoCompact", json!({ "on": true, "projects": { "p1": { "tokens": 5000 } } }));
        let resp = call(&r, "set_setting", json!({ "key": "autoCompact", "value": { "tokens": 200000 } })).await;
        assert!(resp.error.is_none());
        assert_eq!(
            state.settings.snapshot().extra.get("autoCompact"),
            Some(&json!({ "on": true, "tokens": 200000, "projects": { "p1": { "tokens": 5000 } } }))
        );
        for bad in [json!({ "tokens": 0 }), json!({ "tokens": -4 }), json!({ "projects": {} }), json!({ "on": "yes" })] {
            assert!(call(&r, "set_setting", json!({ "key": "autoCompact", "value": bad })).await.error.is_some());
        }
    }

    #[tokio::test]
    async fn a_route_rule_edit_sets_the_model_and_effort_of_one_row_and_tells_the_app_process() {
        let (state, r) = setup();
        let mut rx = state.notifier.subscribe();
        let resp = call(&r, "set_route_rule", json!({ "group": "personal", "kind": "review", "model": "opus", "effort": "high" })).await;
        assert!(resp.error.is_none(), "{:?}", resp.error);
        let rule = state.settings.snapshot().routing.groups["personal"]["review"].clone();
        assert_eq!((rule.model.as_deref(), rule.effort.as_deref()), (Some("opus"), Some("high")));
        assert_eq!(state.settings.snapshot().routing.groups["personal"].len(), 1, "only the named row is written");
        assert_eq!(rx.try_recv().expect("the app process is told")["method"], "job_defaults_set");
        let resp = call(&r, "set_route_rule", json!({ "group": "personal", "kind": "main_chat", "effort": "low" })).await;
        assert!(resp.error.is_none(), "the main chat row can be set from the phone");
    }

    #[tokio::test]
    async fn a_route_rule_needs_a_group_a_job_kind_and_a_model_or_an_effort() {
        let (_state, r) = setup();
        for bad in [
            json!({}),
            json!({ "group": "personal", "kind": "review" }),
            json!({ "group": "personal", "kind": "no_such_kind", "effort": "high" }),
            // A chat kind is never a job kind: only the job rows can be set here.
            json!({ "group": "personal", "kind": "new_chat", "effort": "high" }),
            json!({ "group": "personal", "kind": "review", "effort": "ludicrous" }),
            json!({ "group": "personal", "kind": "review", "model": "not a model" }),
        ] {
            assert!(call(&r, "set_route_rule", bad.clone()).await.error.is_some(), "{bad} must be refused");
        }
    }
}
