//! pc-1866: a chat the daemon counts as a sub (`is_sub`) must be launched with
//! `finish_subchat` in its tool list, and a chat it does not count must not be.
//!
//! The tool list is fixed when the child starts: `role_launch` decides it, the MCP
//! config carries it as `CC_SUBCHAT`, and `tool_list_response` reads that flag. The
//! stop hook, `close_session` and `post_message` instead read the registry row
//! (`is_sub`) at every call. A live child never gains the tool afterwards, so the
//! two can only agree if every way a row becomes a sub either launches the child
//! after the row is set or keeps `is_sub` false (`subchat_moving`) until the old
//! child is gone. Each case below is one such way, checked end to end from the row
//! to the tool list the next child gets.

use super::{is_sub, role_launch, spawn, store_sub_brief, TempDataDir, SUB_ENV};
use crate::daemon::session::new_session_map;
use crate::daemon::settings_cache::SettingsCache;
use crate::daemon::state::DaemonState;
use crate::types::Settings;
use std::sync::Arc;

fn state() -> Arc<DaemonState> {
    DaemonState::new(new_session_map(), SettingsCache::new(Settings::default()))
}

fn chat(st: &DaemonState, id: &str) {
    st.registry.upsert_interactive(id, std::path::Path::new("."), "proj", "2026-12-11T00:00:00Z");
}

fn main_chat(st: &DaemonState, id: &str) {
    chat(st, id);
    crate::sessions::chat_config::set_subchats_on(id, true);
}

/// Whether the child `role_launch` would start for `id` is offered `finish_subchat`:
/// the real chain from the launch role to the MCP config's env to the tool list.
fn child_gets_finish_tool(st: &DaemonState, id: &str, first_spawn_parent: Option<&str>) -> bool {
    let role = role_launch(st, id, first_spawn_parent);
    let path = crate::daemon::claude_config::write_mcp_config(
        &format!("{id}-turn"),
        id,
        false,
        false,
        false,
        role.is_sub(),
        false,
        Default::default(),
    )
    .expect("the mcp config is written");
    let config: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    let flagged = config["mcpServers"]["cc_conductor"]["env"].get(SUB_ENV).is_some();
    crate::mcp::listed_tool_names_for_test(flagged).iter().any(|n| n == "finish_subchat")
}

/// The row-side answer every daemon check reads.
fn counted_as_sub(st: &DaemonState, id: &str) -> bool {
    st.registry.get(id).is_some_and(|i| is_sub(&i))
}

fn agree(st: &DaemonState, id: &str, what: &str) {
    assert_eq!(
        child_gets_finish_tool(st, id, None),
        counted_as_sub(st, id),
        "{what}: the next child's tool list and the daemon's sub check must agree"
    );
}

fn brief(parent: &str) -> super::SubchatBrief {
    serde_json::from_str(&format!(r#"{{"parent":"{parent}","task":"t","goal":"g","done_when":"d"}}"#)).unwrap()
}

#[test]
fn a_plain_chat_is_not_counted_and_is_not_offered_the_tool() {
    let _data = TempDataDir::new();
    let st = state();
    chat(&st, "mx-plain");
    assert!(!counted_as_sub(&st, "mx-plain"));
    agree(&st, "mx-plain", "plain chat");
    assert!(!child_gets_finish_tool(&st, "mx-plain", None));
}

/// `spawn_chat`: the first launch names its parent before any row exists, and every
/// later launch (a model pick, a continue after finishing) reads the row that
/// `mark_as_sub` wrote.
#[test]
fn a_spawned_sub_gets_the_tool_on_its_first_launch_and_on_every_relaunch() {
    let _data = TempDataDir::new();
    let st = state();
    main_chat(&st, "mx-main");
    assert!(child_gets_finish_tool(&st, "mx-spawned", Some("mx-main")), "first launch: no row yet, parent named");

    chat(&st, "mx-spawned");
    let mut plan = spawn::SubPlan::visiting("mx-main".into(), brief("mx-main"), "go".into(), "sonnet".into(), "medium".into());
    spawn::mark_as_sub(&st, "mx-spawned", &mut plan);
    assert!(counted_as_sub(&st, "mx-spawned"));
    agree(&st, "mx-spawned", "relaunch after mark_as_sub");

    st.registry.set_subchat_finished("mx-spawned", true);
    agree(&st, "mx-spawned", "continue of a finished sub");
}

/// A queued sub has a row and no child; the child it gets when it starts is launched
/// from that row. (A held sub's `held.json` entry is not exercised here.)
#[test]
fn a_queued_or_held_sub_row_launches_with_the_tool() {
    let _data = TempDataDir::new();
    let st = state();
    main_chat(&st, "mx-qmain");
    chat(&st, "mx-queued");
    st.registry.set_subchat_of("mx-queued", Some("mx-qmain".into()));
    store_sub_brief("mx-queued", "mx-qmain");
    assert!(counted_as_sub(&st, "mx-queued"));
    agree(&st, "mx-queued", "queued or held row");
}

/// "Move into main chat" on an idle chat: the row flips and the plain child is
/// stopped, so the next message launches a sub.
#[tokio::test]
async fn a_chat_moved_in_while_idle_is_launched_as_a_sub() {
    let _data = TempDataDir::new();
    let st = state();
    main_chat(&st, "mx-amain");
    chat(&st, "mx-idle");
    super::adopt::move_into_main(&st, "mx-idle", "mx-amain").await.unwrap();
    assert!(counted_as_sub(&st, "mx-idle"));
    agree(&st, "mx-idle", "idle move into a main chat");
}

/// A move into a main chat during a turn: the running child was launched without
/// the tool, so `is_sub` stays false until that child is gone, and the child the
/// move leaves behind is launched with it.
#[test]
fn a_chat_moving_in_mid_turn_is_not_counted_until_its_plain_child_is_gone() {
    let _data = TempDataDir::new();
    let st = state();
    main_chat(&st, "mx-mmain");
    chat(&st, "mx-moving");
    st.registry.begin_subchat_move("mx-moving", "mx-mmain");
    assert!(!counted_as_sub(&st, "mx-moving"), "listed under the main chat, but the running turn is a plain chat's");
    agree(&st, "mx-moving", "while moving");
    assert!(!child_gets_finish_tool(&st, "mx-moving", None), "a relaunch inside the move is still plain");

    assert!(st.registry.take_subchat_moving("mx-moving"));
    assert!(counted_as_sub(&st, "mx-moving"));
    agree(&st, "mx-moving", "after the move completed");
}

/// "Move to sidebar" turns a sub back into a plain chat: its next child has no tool.
#[tokio::test]
async fn a_sub_moved_back_to_the_sidebar_is_launched_as_a_plain_chat() {
    let _data = TempDataDir::new();
    let st = state();
    main_chat(&st, "mx-bmain");
    chat(&st, "mx-back");
    super::adopt::move_into_main(&st, "mx-back", "mx-bmain").await.unwrap();
    assert!(child_gets_finish_tool(&st, "mx-back", None));
    super::move_to_sidebar(&st, "mx-back").await.unwrap();
    assert!(!counted_as_sub(&st, "mx-back"));
    agree(&st, "mx-back", "after Move to sidebar");
}

/// A schedule's `new_chat` is not made a sub by `schedule_fire.rs`: `fire_new_chat`
/// spawns a plain chat (at most one with "Use subchats" on, which becomes the
/// project's main chat), and `plain_kind` only names the routing rule's kind. The
/// todo's first guess was a scheduled chat routed as a sub of the project's main
/// chat. This is a source guard on that one file, not a behaviour test of its callees
/// (`spawn_session`, `prepare_new_main`); a sub marking added there would need a case
/// above. A fired chat that Joe later moves in goes through the cases above.
#[test]
fn the_scheduled_fire_path_never_marks_a_chat_as_a_sub() {
    let src = include_str!("../schedule_fire.rs");
    let production = src.split("#[cfg(test)]").next().unwrap();
    for needle in ["set_subchat_of", "begin_subchat_move", "mark_as_sub", "move_into_main", "sub_parent"] {
        assert!(!production.contains(needle), "schedule_fire.rs must not make a chat a sub ({needle}); then its child's tool list would need the same launch role");
    }
}
