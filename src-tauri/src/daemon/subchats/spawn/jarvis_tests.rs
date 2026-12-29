//! Jarvis is the one main chat for every project: its subs land in any registered repo,
//! and the cap of ten started subs counts per repo, not across all of them.

use super::*;
use crate::daemon::session::new_session_map;
use crate::daemon::settings_cache::SettingsCache;
use crate::types::Settings;
use std::path::Path;
use std::sync::Arc;

fn state_knowing(dirs: &[&Path]) -> Arc<DaemonState> {
    let mut settings = Settings::default();
    for (n, dir) in dirs.iter().enumerate() {
        let raw = serde_json::json!({ "id": format!("repo-{n}"), "path": dir, "name": format!("repo-{n}"), "created_at": "2026-12-28T00:00:00Z" });
        settings.projects.push(serde_json::from_value::<crate::types::ProjectConfig>(raw).unwrap());
    }
    DaemonState::new(new_session_map(), SettingsCache::new(settings))
}

fn jarvis_row(st: &DaemonState, id: &str, home: &Path) {
    st.registry.upsert_interactive(id, home, "jarvis-home", "2026-12-28T00:00:00Z");
    st.registry.set_jarvis(id, true);
}

/// A started sub (busy, so the cap reads it as having a process) running in `dir`.
fn started_sub(st: &DaemonState, id: &str, parent: &str, name: &str, dir: &Path) {
    st.registry.upsert_interactive(id, dir, "repo", "2026-12-28T00:00:00Z");
    st.registry.set_subchat_of(id, Some(parent.into()));
    st.registry.set_name(id, name.into());
    st.registry.set_busy(id, true);
}

fn on() -> ChatConfig {
    ChatConfig { subchats_on: true, ..Default::default() }
}

fn complete() -> SubchatArgs {
    SubchatArgs { task: Some("t".into()), goal: Some("g".into()), done_when: Some("d".into()), writes: Some(false), ..Default::default() }
}

fn plan_in(st: &DaemonState, parent: &str, dir: &Path, name: &str) -> Result<Option<SubPlan>, String> {
    plan(st, parent, &on(), &dir.to_string_lossy(), None, None, None, Some(name), &complete(), &[])
}

#[test]
fn a_spawn_from_jarvis_is_a_sub_of_jarvis_in_any_registered_repo() {
    let _data = crate::daemon::subchats::TempDataDir::new();
    let (home, a, b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let st = state_knowing(&[a.path(), b.path()]);
    jarvis_row(&st, "jv-main", home.path());
    for (name, dir) in [("a-fix", a.path()), ("b-fix", b.path())] {
        let p = plan_in(&st, "jv-main", dir, name).unwrap().expect("a sub, not an ordinary chat");
        assert_eq!(p.parent, "jv-main");
    }
    let outside = tempfile::tempdir().unwrap();
    let err = plan_in(&st, "jv-main", outside.path(), "c-fix").err().expect("an unregistered folder is still refused");
    assert!(err.contains("already knows"), "{err}");
}

/// A plain chat from Jarvis has no parent: it never wakes Jarvis and sits in no queue,
/// so every chat Jarvis starts in a project is a sub (Joe, 2026-12-29: "subs only").
#[test]
fn jarvis_is_refused_a_plain_chat_in_any_project() {
    let _data = crate::daemon::subchats::TempDataDir::new();
    let (home, a) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let st = state_knowing(&[a.path()]);
    jarvis_row(&st, "jv-plain", home.path());
    let args = SubchatArgs { plain: Some(true), ..Default::default() };
    let err = plan(&st, "jv-plain", &on(), &a.path().to_string_lossy(), None, None, None, Some("p"), &args, &[])
        .err()
        .expect("Jarvis gets no plain chat");
    assert_eq!(err, JARVIS_PLAIN_REFUSAL);
    // The refusal for an unknown folder no longer offers a plain chat as the way out.
    let outside = tempfile::tempdir().unwrap();
    let err = plan_in(&st, "jv-plain", outside.path(), "q").err().unwrap();
    assert!(!err.contains("plain=true"), "{err}");
}

#[test]
fn jarvis_may_run_ten_started_subs_in_each_repo() {
    let _data = crate::daemon::subchats::TempDataDir::new();
    let (home, a, b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let st = state_knowing(&[a.path(), b.path()]);
    jarvis_row(&st, "jv-cap", home.path());
    for n in 0..MAX_RUNNING {
        started_sub(&st, &format!("a{n}"), "jv-cap", &format!("a-job-{n}"), a.path());
    }
    // Repo a is full; repo b still has every slot, so 11 subs across the 2 repos start.
    let first_b = plan_in(&st, "jv-cap", b.path(), "b-job-0").unwrap().expect("repo b is empty, so it has room");
    drop(first_b);
    let err = plan_in(&st, "jv-cap", a.path(), "a-over").err().expect("repo a is at its own cap");
    assert!(err.contains("At most 10") && err.contains("a-job-0"), "{err}");
    assert!(!err.contains("b-job"), "the other repo's subs are not named: {err}");
}

#[test]
fn another_main_chat_still_counts_every_sub_it_has_across_repos() {
    let _data = crate::daemon::subchats::TempDataDir::new();
    let (home, a, b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let st = state_knowing(&[a.path(), b.path()]);
    st.registry.upsert_interactive("pm-main", home.path(), "proj", "2026-12-28T00:00:00Z");
    for n in 0..MAX_RUNNING {
        started_sub(&st, &format!("a{n}"), "pm-main", &format!("a-job-{n}"), a.path());
    }
    assert!(plan_in(&st, "pm-main", b.path(), "b-job").is_err(), "a project's main chat keeps one cap across its subs");
}
