//! The fixed Plan card line of a sub: the rules of `compute` (cases copied from
//! `tests/features-model.test.mjs`), the stamp at spawn, the row, the restart and the old shapes.

use super::*;
use crate::daemon::session::new_session_map;
use crate::daemon::settings_cache::SettingsCache;
use crate::daemon::state::DaemonState;
use crate::daemon::subchats::brief::SubchatArgs;
use crate::daemon::subchats::{spawn, TempDataDir};
use crate::sessions::chat_config::ChatConfig;
use crate::types::Settings;
use std::sync::Arc;

fn line(key: &str, title: &str) -> PlanLine {
    PlanLine { key: key.into(), title: title.into() }
}

#[test]
fn a_named_feature_is_the_line_whatever_the_sub_is_called() {
    assert_eq!(compute(Some("s1c1-shim-tools"), Some("Gemini Slice 1"), "id"), line("feature:gemini slice 1", "Gemini Slice 1"));
    // Case and blanks do not split a feature in two; the title keeps the words as the main chat wrote them.
    assert_eq!(compute(Some("a"), Some("  gemini   SLICE 1 "), "id").key, "feature:gemini slice 1");
    assert_eq!(compute(Some("a"), Some("  gemini   SLICE 1 "), "id").title, "gemini SLICE 1");
    // An id in the name does not pull a featured sub off its feature (Joe, 2026-12-05).
    assert_eq!(compute(Some("pc-1234 header"), Some("Header"), "id").key, "feature:header");
    assert_eq!(compute(Some("a"), Some("   "), "id").key, "chat:id", "a blank feature names none");
}

#[test]
fn a_sub_with_no_feature_shares_the_phrase_before_its_numbering_marker() {
    for name in ["bridge-sub-1-repro", "Bridge sub 2", "bridge: step 3 detector", "bridge part 4", "bridge round 5", "bridge 6 of 6"] {
        assert_eq!(compute(Some(name), None, "id"), line("task:bridge", "Bridge"), "{name}");
    }
    assert_eq!(compute(Some("header sub 1"), None, "id").key, "task:header");
}

#[test]
fn the_leading_phrase_cases_of_the_client_hold() {
    assert_eq!(leading_phrase("step 3 of 5 bridge"), None);
    assert_eq!(leading_phrase("sub 2 bridge"), None);
    assert_eq!(leading_phrase("bridge"), None);
    assert_eq!(leading_phrase("substep thing"), None);
    assert_eq!(leading_phrase("bridge-sub-3-blocked-on-joe").as_deref(), Some("Bridge"));
    assert_eq!(leading_phrase("review round 2"), None);
    assert_eq!(leading_phrase("fix sub 3"), None);
    assert_eq!(leading_phrase("update 11/26 notes"), None);
    assert_eq!(leading_phrase("Fix 1 of 3 bugs"), None);
    assert_eq!(leading_phrase("Gemini s1c1 shim tools"), None, "the case the Mac drew as one line each");
}

#[test]
fn a_todo_or_ticket_id_in_the_name_is_the_line_and_the_name_without_it_the_title() {
    assert_eq!(compute(Some("pc-1999-fix-header"), None, "id"), line("todo:pc-1999", "Fix header"));
    assert_eq!(compute(Some("PC-1999 header sub 2"), None, "id"), line("todo:pc-1999", "Header"));
    assert_eq!(compute(Some("mac2-0042 icons"), None, "id").key, "todo:mac2-0042");
    assert_eq!(compute(Some("Invite modal sc-56709"), None, "id"), line("ticket:sc-56709", "Invite modal"));
    assert_eq!(compute(Some("ENG-1234 api"), None, "id"), line("ticket:eng-1234", "Api"));
    // Not ids: a prose number, a known non-team key, a number too short to be a todo.
    assert_eq!(compute(Some("ISO-8601 dates"), None, "id").key, "chat:id");
    assert_eq!(compute(Some("pc-12 thing"), None, "id").key, "chat:id");
    assert_eq!(compute(Some("xpc-1999 thing"), None, "id").key, "chat:id");
    // A bare id names the line after itself.
    assert_eq!(compute(Some("pc-1999"), None, "id"), line("todo:pc-1999", "pc-1999"));
}

#[test]
fn a_sub_with_nothing_to_group_by_stands_on_a_line_of_its_own() {
    assert_eq!(compute(Some("build-header"), None, "abc"), line("chat:abc", "Build header"));
    assert_eq!(compute(None, None, "abc"), line("chat:abc", "New chat"));
    assert_ne!(compute(Some("build-header"), None, "abc").key, compute(Some("build-header"), None, "xyz").key);
}

fn state() -> Arc<DaemonState> {
    DaemonState::new(new_session_map(), SettingsCache::new(Settings::default()))
}

fn complete() -> SubchatArgs {
    SubchatArgs { task: Some("t".into()), goal: Some("g".into()), done_when: Some("d".into()), writes: Some(false), ..Default::default() }
}

/// Plans a sub of `main` under `name` with `feature` and registers its row the way a spawn does.
fn spawned(st: &DaemonState, main: &str, sid: &str, name: &str, feature: Option<&str>) {
    let cwd = std::env::current_dir().unwrap();
    st.registry.upsert_interactive(main, &cwd, "proj", "2026-12-17T00:00:00Z");
    st.registry.upsert_interactive(sid, &cwd, "proj", "2026-12-17T00:00:00Z");
    st.registry.set_name(sid, name.to_string());
    let cfg = ChatConfig { subchats_on: true, ..Default::default() };
    let args = SubchatArgs { feature: feature.map(str::to_string), ..complete() };
    let mut plan = spawn::plan(st, main, &cfg, &cwd.to_string_lossy(), None, None, None, Some(name), &args, &[]).unwrap().expect("a sub");
    spawn::mark_as_sub(st, sid, &mut plan);
}

#[test]
fn a_spawned_sub_is_listed_with_the_line_of_its_feature_and_its_kind() {
    let _data = TempDataDir::new();
    let st = state();
    spawned(&st, "pl-main", "pl-sub", "gemini-s1c1-shim-tools", Some("Gemini Slice 1"));
    let row = st.registry.list().into_iter().find(|i| i.session_id == "pl-sub").unwrap();
    assert_eq!(row.plan_line, Some(line("feature:gemini slice 1", "Gemini Slice 1")));
    assert_eq!(row.sub_kind.as_deref(), Some("research"), "a read-only sub with no kind word researches");
    let stored = crate::sessions::chat_config::get("pl-sub").unwrap().subchat.unwrap();
    assert_eq!(stored.plan_line, row.plan_line, "the brief keeps the line, so a done record and a restart read it");
    // The row on the wire carries the fields under their own names.
    let wire = serde_json::to_value(&row).unwrap();
    assert_eq!(wire["plan_line"], serde_json::json!({"key": "feature:gemini slice 1", "title": "Gemini Slice 1"}));
    assert_eq!(wire["sub_kind"], "research");
}

#[test]
fn a_spawned_sub_with_no_feature_gets_its_phrase_or_id_key() {
    let _data = TempDataDir::new();
    let st = state();
    spawned(&st, "pk-main", "pk-a", "bridge-sub-3-detector", None);
    spawned(&st, "pk-main", "pk-b", "pc-2012-shim", None);
    let key = |id: &str| st.registry.get(id).unwrap().plan_line.unwrap().key;
    assert_eq!((key("pk-a").as_str(), key("pk-b").as_str()), ("task:bridge", "todo:pc-2012"));
}

#[test]
fn the_line_stays_where_the_spawn_put_it_when_the_name_or_a_stamp_again_changes() {
    let _data = TempDataDir::new();
    let st = state();
    spawned(&st, "fx-main", "fx-sub", "bridge-sub-1", None);
    st.registry.set_name("fx-sub", "pc-9999 something else".to_string());
    let mut brief = crate::sessions::chat_config::get("fx-sub").unwrap().subchat.unwrap();
    stamp(&mut brief, Some("pc-9999 something else"), "fx-sub");
    assert_eq!(brief.plan_line.unwrap().key, "task:bridge", "a stamped brief keeps its line");
    restore(&st.registry, "fx-sub");
    assert_eq!(st.registry.get("fx-sub").unwrap().plan_line.unwrap().key, "task:bridge", "a restart reads the stored line, not the new name");
}

#[test]
fn a_brief_stored_before_lines_existed_computes_its_line_when_the_row_is_restored() {
    let _data = TempDataDir::new();
    let st = state();
    let cwd = std::env::current_dir().unwrap();
    st.registry.upsert_interactive("old-sub", &cwd, "proj", "2026-12-17T00:00:00Z");
    st.registry.set_name("old-sub", "bridge sub 4".to_string());
    st.registry.set_subchat_of("old-sub", Some("old-main".into()));
    let old: SubchatBrief = serde_json::from_str(r#"{"parent":"old-main","task":"t","feature":"Old feature"}"#).unwrap();
    assert!(old.plan_line.is_none(), "the field is optional on disk");
    crate::sessions::chat_config::set_subchat("old-sub", Some(old));
    restore(&st.registry, "old-sub");
    let row = st.registry.get("old-sub").unwrap();
    assert_eq!(row.plan_line, Some(line("feature:old feature", "Old feature")));
    assert_eq!(row.sub_kind.as_deref(), Some("research"));
}

#[test]
fn a_row_that_leaves_the_sub_role_loses_its_line() {
    let _data = TempDataDir::new();
    let st = state();
    spawned(&st, "lv-main", "lv-sub", "bridge-sub-1", None);
    st.registry.set_subchat_of("lv-sub", None);
    let row = st.registry.get("lv-sub").unwrap();
    assert!(row.plan_line.is_none() && row.sub_kind.is_none());
}

#[test]
fn a_row_that_leaves_the_sub_role_loses_its_planned_steps() {
    let _data = TempDataDir::new();
    let st = state();
    spawned_with_steps(&st, "ls-main", "ls-sub", Some(vec!["Read the brief".to_string()]));
    assert!(st.registry.get("ls-sub").unwrap().progress.planned_steps.is_some(), "the sub carries its plan while it is a sub");
    st.registry.set_subchat_of("ls-sub", None);
    assert!(st.registry.get("ls-sub").unwrap().progress.planned_steps.is_none(), "a plain chat draws no plan the main chat wrote");
}

/// Plans a sub that carries `steps`, registered the way a spawn does.
fn spawned_with_steps(st: &DaemonState, main: &str, sid: &str, steps: Option<Vec<String>>) {
    let cwd = std::env::current_dir().unwrap();
    st.registry.upsert_interactive(main, &cwd, "proj", "2026-12-17T00:00:00Z");
    st.registry.upsert_interactive(sid, &cwd, "proj", "2026-12-17T00:00:00Z");
    st.registry.set_name(sid, "steps-sub".to_string());
    let cfg = ChatConfig { subchats_on: true, ..Default::default() };
    let args = SubchatArgs { planned_steps: steps, ..complete() };
    let mut plan = spawn::plan(st, main, &cfg, &cwd.to_string_lossy(), None, None, None, Some("steps-sub"), &args, &[]).unwrap().expect("a sub");
    spawn::mark_as_sub(st, sid, &mut plan);
}

#[test]
fn the_planned_steps_a_spawn_carries_reach_the_stored_brief_and_the_row_and_a_restart_restamps_them() {
    let _data = TempDataDir::new();
    let st = state();
    let steps = vec!["Read the brief".to_string(), "Build it".to_string()];
    spawned_with_steps(&st, "ps-main", "ps-sub", Some(steps.clone()));
    let stored = crate::sessions::chat_config::get("ps-sub").unwrap().subchat.unwrap();
    assert_eq!(stored.planned_steps, Some(steps.clone()), "the brief keeps what the main chat wrote");
    let row = st.registry.get("ps-sub").unwrap();
    assert_eq!(row.progress.planned_steps, Some(steps.clone()), "the row carries it for a client that may not read the brief");
    let wire = serde_json::to_value(&row).unwrap();
    assert_eq!(wire["progress"]["planned_steps"], serde_json::json!(["Read the brief", "Build it"]));
    // The row is a cache of the brief: a restart (the snapshot carries no such row field) stamps it again.
    st.registry.set_planned_steps("ps-sub", None);
    restore(&st.registry, "ps-sub");
    assert_eq!(st.registry.get("ps-sub").unwrap().progress.planned_steps, Some(steps));
}

#[test]
fn a_sub_spawned_without_planned_steps_carries_none_on_its_row() {
    let _data = TempDataDir::new();
    let st = state();
    spawned_with_steps(&st, "pn-main", "pn-sub", None);
    assert_eq!(st.registry.get("pn-sub").unwrap().progress.planned_steps, None);
    let wire = serde_json::to_value(st.registry.get("pn-sub").unwrap()).unwrap();
    assert!(wire["progress"]["planned_steps"].is_null(), "an absent plan is null on the wire, never an empty list");
}

#[test]
fn an_instance_json_without_the_new_fields_still_parses() {
    let _data = TempDataDir::new();
    let st = state();
    spawned(&st, "js-main", "js-sub", "x", Some("F"));
    let mut wire = serde_json::to_value(st.registry.get("js-sub").unwrap()).unwrap();
    wire.as_object_mut().unwrap().remove("plan_line");
    wire.as_object_mut().unwrap().remove("sub_kind");
    let back: crate::types::Instance = serde_json::from_value(wire).unwrap();
    assert!(back.plan_line.is_none() && back.sub_kind.is_none());
}
