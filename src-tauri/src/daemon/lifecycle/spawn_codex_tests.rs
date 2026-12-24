//! A Codex chat (`HarnessProvider::Codex`) through `spawn_session`: `CodexChat` runs in this
//! process against the scenario fake app-server, so no `codex`, Node or network is needed. What
//! these pin: the account never reaches the agy shim, the chat has no child, a turn streams a tool
//! card and writes the journal, and an open that fails starts nothing.

use std::path::Path;
use std::time::Duration;

use serde_json::{json, Value};

use super::spawn_codex::test_env::TEST_ENV;
use super::spawn_harness_tests::{google_account, Rig};
use super::*;
use crate::accounts::model::{HarnessConfig, HarnessProvider};
use crate::chat_core::drivers::codex::rig_tests::{notify, open_steps, scenario_env, text_delta, turn_completed, turn_steps};
use crate::chat_core::event::CcpEvent;
use crate::chat_core::journal_fmt::{decode, journal_path};
use crate::types::chat::ChatEvent;

/// A rig whose account is a Codex one, with the daemon's `codex` swapped for the fake server. The
/// swap is cleared on drop, before the rig's data dir lock is released.
struct CodexRig {
    rig: Rig,
}

impl CodexRig {
    fn new() -> CodexRig {
        let rig = Rig::new();
        let mut account = google_account(rig.config.path());
        account.harness = Some(HarnessConfig { provider: HarnessProvider::Codex, ..Default::default() });
        crate::accounts::store::save(&crate::settings::paths::accounts_file().unwrap(), &[account]).unwrap();
        CodexRig { rig }
    }

    /// The fake server plays an open and then `turns`, one step per `turn/start`.
    fn scenario(&self, turns: Vec<Value>) {
        let mut steps = open_steps("thr-1");
        steps.extend(turns);
        let dir = self.rig.scenarios.path().to_path_buf();
        let make = move |config: &Path, cwd: &Path| Ok(scenario_env(&dir, steps.clone(), config.to_path_buf(), cwd.to_path_buf()));
        *TEST_ENV.lock().unwrap_or_else(|e| e.into_inner()) = Some(Box::new(make));
    }

    fn journal(&self, id: &str) -> std::path::PathBuf {
        journal_path(&crate::settings::paths::data_dir().unwrap(), id).unwrap()
    }
}

impl Drop for CodexRig {
    fn drop(&mut self) {
        *TEST_ENV.lock().unwrap_or_else(|e| e.into_inner()) = None;
    }
}

fn journal_events(path: &Path) -> Vec<CcpEvent> {
    std::fs::read_to_string(path).unwrap_or_default().lines().filter_map(decode).map(|l| l.event).collect()
}

fn command_item(status: &str, output: &str) -> Value {
    json!({"threadId": "thr-1", "turnId": "t1", "item": {"type": "commandExecution", "id": "c1", "command": "git status", "cwd": "/w",
        "aggregatedOutput": output, "exitCode": if status == "completed" { json!(0) } else { Value::Null }, "status": status, "commandActions": [], "source": "agent"}})
}

fn one_turn(id: &str) -> Value {
    turn_steps(
        id,
        vec![
            notify("item/started", command_item("inProgress", "")),
            notify("item/completed", command_item("completed", "clean")),
            text_delta("m1", "Hello"),
            turn_completed(id, "completed"),
        ],
    )
}

/// A follow-up the in-process Stop check may add, answered with a plain end and unused when it
/// does not block.
fn follow_up() -> Value {
    turn_steps("t9", vec![turn_completed("t9", "completed")])
}

#[tokio::test]
async fn a_codex_account_starts_a_chat_without_a_child_and_never_reaches_the_shim() {
    let codex = CodexRig::new();
    codex.scenario(vec![]);
    let session = spawn_session(&codex.rig.state, codex.rig.params("codex-start")).await.expect("the Codex chat starts");
    assert_eq!(session.account_id, "g-1");
    assert_eq!(session.pid, None, "no child process");
    assert!(session.stdin().is_none(), "no stdin to write to");
    let row = codex.rig.state.registry.get("codex-start").expect("a registry row");
    assert_eq!(row.pid, 0, "pid 0 is skipped by every pid consumer");
    assert_eq!(row.transcript_path.as_deref(), Some(codex.journal("codex-start").as_path()), "the journal is the transcript");
    crate::daemon::lifecycle::kill_and_wait_for_teardown(&codex.rig.state, "codex-start").await;
}

#[tokio::test]
async fn a_codex_chat_streams_a_tool_card_ends_its_turn_and_writes_the_journal() {
    let codex = CodexRig::new();
    codex.scenario(vec![one_turn("t1"), follow_up()]);
    let session = spawn_session(&codex.rig.state, codex.rig.params("codex-turn")).await.expect("the Codex chat starts");
    let events = codex.rig.turn(&session, "hello").await;
    let deltas: String = events
        .iter()
        .filter_map(|e| if let ChatEvent::AssistantDelta { text, .. } = e { Some(text.as_str()) } else { None })
        .collect();
    assert_eq!(deltas, "Hello");
    assert!(events.iter().any(|e| matches!(e, ChatEvent::ToolUse { .. })), "a tool card: {events:?}");
    assert!(events.iter().any(|e| matches!(e, ChatEvent::ToolResult { .. })), "its result: {events:?}");

    codex.rig.idle("codex-turn").await;
    assert!(codex.rig.state.sessions.contains_key("codex-turn"), "the chat outlives its turn");
    let journal = journal_events(&codex.journal("codex-turn"));
    assert!(journal.iter().any(|e| matches!(e, CcpEvent::TurnEnd(_))), "the turn end is journaled: {journal:?}");
    assert!(journal.iter().any(|e| matches!(e, CcpEvent::UserMessage { .. })), "so is the user's message");
    crate::daemon::lifecycle::kill_and_wait_for_teardown(&codex.rig.state, "codex-turn").await;
}

#[tokio::test]
async fn ending_a_codex_chat_closes_it_and_clears_the_map() {
    let codex = CodexRig::new();
    codex.scenario(vec![]);
    spawn_session(&codex.rig.state, codex.rig.params("codex-end")).await.expect("the Codex chat starts");
    end_session(&codex.rig.state.sessions, "codex-end").await.unwrap();
    for _ in 0..200 {
        if !codex.rig.state.sessions.contains_key("codex-end") {
            return;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("codex-end never left the session map");
}

#[tokio::test]
async fn a_codex_chat_that_cannot_open_is_refused_and_leaves_nothing() {
    let codex = CodexRig::new();
    *TEST_ENV.lock().unwrap_or_else(|e| e.into_inner()) = Some(Box::new(|_, _| Err("no codex here".into())));
    let before = mcp_files();
    match spawn_session(&codex.rig.state, codex.rig.params("codex-fail")).await {
        Err(LifecycleError::ProviderRefused(text)) => assert!(text.contains("no codex here"), "{text}"),
        Err(other) => panic!("wrong error: {other}"),
        Ok(_) => panic!("a chat that could not open started"),
    }
    assert_eq!(codex.rig.state.sessions.len(), 0);
    assert_eq!(mcp_files(), before, "the MCP config the spawn wrote is removed");
}

fn mcp_files() -> Vec<std::path::PathBuf> {
    let dir = crate::settings::paths::mcp_temp_dir().unwrap();
    let mut found: Vec<_> = std::fs::read_dir(dir).into_iter().flatten().flatten().map(|e| e.path()).collect();
    found.sort();
    found
}
