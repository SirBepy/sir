//! Jarvis's `job_defaults` tool: sets the default model and effort of the 11 job kinds for every
//! payment group, one group, or one project's overrides (docs/architecture/providers.md, "Job
//! defaults"). Joe's rule: only Jarvis may do this, so the daemon asks who the caller is here and
//! nowhere else. Not an RPC method, so no `TRANSPORT_TABLE` row and no phone or peer reach (the note
//! beside the table says why). The edit itself is `settings::job_defaults`, shared with the app
//! process, which persists the same patch when `job_defaults_set` arrives.

use super::jarvis_fleet::is_jarvis_caller;
use crate::daemon::state::DaemonState;
use crate::settings::job_defaults::{self, Request};
use serde_json::{json, Value};
use std::sync::Arc;

/// True only for the Jarvis singleton's own session. A sub is never Jarvis, whatever flag it
/// carries (`subchats::is_sub`), and a main chat or any other chat has no `jarvis` flag. The id
/// is the MCP child's own `CC_SESSION_ID`, the same claim every `/jarvis/*` route checks.
pub(super) fn caller_is_jarvis(state: &Arc<DaemonState>, session_id: &str) -> bool {
    is_jarvis_caller(state, session_id) && state.registry.get(session_id).is_some_and(|i| !crate::daemon::subchats::is_sub(&i))
}

fn accounts() -> Vec<crate::accounts::model::Account> {
    crate::settings::paths::accounts_file().map(|p| crate::accounts::store::load(&p)).unwrap_or_default()
}

pub(crate) fn set_job_defaults(state: &Arc<DaemonState>, jarvis_session_id: &str, req: Request) -> Result<Value, String> {
    if !caller_is_jarvis(state, jarvis_session_id) {
        return Err("caller is not the Jarvis session: only Jarvis sets the job defaults".to_string());
    }
    set_job_defaults_with(state, req, &accounts())
}

/// The phone's single-row edit (`phone_settings::set_route_rule`): no Jarvis check, because the
/// caller only ever names one job kind in one group and the transport table gates who may ask.
pub(super) fn set_rule_from_phone(state: &Arc<DaemonState>, req: Request) -> Result<Value, String> {
    set_job_defaults_with(state, req, &accounts())
}

/// The write itself, with the accounts passed in so a test never reads this machine's registry.
fn set_job_defaults_with(state: &Arc<DaemonState>, req: Request, accounts: &[crate::accounts::model::Account]) -> Result<Value, String> {
    let outcome = state.settings.edit(|s| {
        let outcome = job_defaults::plan(s, accounts, &req)?;
        job_defaults::apply_patch(s, &outcome.patch);
        Ok(outcome)
    })?;
    if !outcome.patch.is_empty() {
        state.notifier.publish("job_defaults_set", json!({ "patch": outcome.patch }));
    }
    let skipped: Vec<Value> = outcome.skipped.iter().map(|(rule, why)| json!({"rule": rule, "reason": why})).collect();
    let mut result = json!({
        "ok": true,
        "scope": outcome.scope,
        "reset": req.reset,
        "applied": outcome.applied,
        "skipped": skipped,
    });
    if let Some(p) = &outcome.project {
        result["project"] = json!(p);
    }
    if outcome.scope == "global" {
        result["groups"] = json!(outcome.groups);
    }
    if !outcome.range_kept.is_empty() {
        result["range_kept"] = json!(outcome.range_kept);
        result["range_note"] = json!("a rule with a range does not bind a sub: the main chat's own pick still stands there, clamped into the range");
    }
    if !outcome.project_overrides_win.is_empty() {
        result["project_overrides_win"] = json!(outcome.project_overrides_win);
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::daemon::session::new_session_map;
    use crate::daemon::settings_cache::SettingsCache;
    use crate::types::Settings;

    fn state() -> Arc<DaemonState> {
        let mut s = Settings::default();
        s.projects.push(
            serde_json::from_value(json!({"id": "p1", "path": "C:/proj/p1", "name": "Zirtue App", "created_at": "2026-11-23T00:00:00Z"})).unwrap(),
        );
        DaemonState::new(new_session_map(), SettingsCache::new(s))
    }

    fn chat(state: &Arc<DaemonState>, id: &str) {
        state.registry.upsert_interactive(id, std::path::Path::new("."), "proj-x", "2026-12-23T00:00:00Z");
    }

    fn opus_high() -> Request {
        Request { model: Some("opus".into()), effort: Some("high".into()), ..Default::default() }
    }

    #[test]
    fn only_the_jarvis_session_may_set_job_defaults() {
        let state = state();
        chat(&state, "jarvis");
        state.registry.set_jarvis("jarvis", true);
        chat(&state, "main-chat");
        chat(&state, "a-sub");
        state.registry.set_subchat_of("a-sub", Some("main-chat".into()));
        // A sub that somehow carries the Jarvis flag is still a sub.
        chat(&state, "flagged-sub");
        state.registry.set_jarvis("flagged-sub", true);
        state.registry.set_subchat_of("flagged-sub", Some("main-chat".into()));

        for who in ["main-chat", "a-sub", "flagged-sub", "unknown-session", ""] {
            let err = set_job_defaults(&state, who, opus_high()).expect_err(who);
            assert!(err.contains("not the Jarvis session"), "{who}: {err}");
        }
        assert!(state.settings.snapshot().routing.groups.is_empty(), "a refused call writes nothing");
    }

    #[test]
    fn jarvis_sets_every_group_and_the_app_is_told_to_persist_the_same_patch() {
        let state = state();
        chat(&state, "jarvis");
        state.registry.set_jarvis("jarvis", true);
        let mut rx = state.notifier.subscribe();
        let out = set_job_defaults_with(&state, opus_high(), &[]).expect("jarvis may");
        assert_eq!(out["scope"], "global");
        assert_eq!(out["applied"].as_array().unwrap().len(), 11);
        let stored = state.settings.snapshot().routing.groups["personal"].clone();
        assert_eq!(stored.len(), 11);
        assert!(stored.values().all(|r| r.model.as_deref() == Some("opus") && r.effort.as_deref() == Some("high")));
        let frame = rx.try_recv().expect("job_defaults_set published");
        assert_eq!(frame["method"], "job_defaults_set");
        let patch: job_defaults::Patch = serde_json::from_value(frame["params"]["patch"].clone()).expect("the app can read the patch");
        let mut app_side = Settings::default();
        assert!(job_defaults::apply_patch(&mut app_side, &patch));
        assert_eq!(app_side.routing.groups["personal"], stored, "the app process ends with the daemon's rules");
    }

    #[test]
    fn jarvis_sets_one_project_only_and_a_refused_ask_publishes_nothing() {
        let state = state();
        chat(&state, "jarvis");
        state.registry.set_jarvis("jarvis", true);
        let mut rx = state.notifier.subscribe();
        let req = Request { project: Some("Zirtue App".into()), kinds: Some(vec!["build".into()]), ..opus_high() };
        let out = set_job_defaults(&state, "jarvis", req).expect("jarvis may");
        assert_eq!(out["scope"], "project");
        let s = state.settings.snapshot();
        assert!(s.routing.groups.is_empty(), "no group rule is written");
        assert_eq!(s.projects[0].routing_overrides["build"].model.as_deref(), Some("opus"));
        assert!(rx.try_recv().is_ok());

        let err = set_job_defaults(&state, "jarvis", Request { project: Some("nope".into()), ..opus_high() }).unwrap_err();
        assert!(err.contains("no project"), "{err}");
        assert!(rx.try_recv().is_err(), "a refused ask tells nobody");
    }
}
