//! Tests for the ACP client against the scenario fake agent.
//!
//! The fake runs as a real child process: the lib test binary is re-run into
//! `fake_agent_child` below (no `agy`, Node or network needed, so CI on
//! Windows and macOS runs it). libtest prints a header line before the test
//! body; the client skips non-JSON lines, which these tests rely on.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tempfile::TempDir;
use tokio::process::Command;
use tokio::sync::mpsc::UnboundedReceiver;

use super::client::{system_prompt_meta, AcpClient, PermissionHandler, Timeouts};
use super::errors::{classify, AcpError, AcpErrorKind};
use super::wire::{
    normalize_path, McpServer, EnvVar, PermissionKind, PermissionOutcome, PermissionRequest, SessionUpdate,
    StopReason, ToolContent, ToolStatus, Update,
};
use crate::harness::entry::{fake_agent_scenario, FAKE_SCENARIO_ENV};
use crate::harness::fake_agent;

const EXECUTE_FIXTURE: &str = include_str!("../../../tests/fixtures/acp/execute-run_command.jsonl");
const EDIT_FIXTURE: &str = include_str!("../../../tests/fixtures/acp/edit-edit_file.jsonl");

/// Not a test of its own: when the scenario env var is set, the lib test
/// binary spawned by `spawn_fake` runs the fake agent here and exits.
#[test]
fn fake_agent_child() {
    // The orphan op re-runs this binary as a grandchild that only sleeps.
    if let Ok(secs) = std::env::var("CC_FAKE_ACP_SLEEP_SECS") {
        std::thread::sleep(Duration::from_secs(secs.parse().unwrap_or(1)));
        return;
    }
    if let Ok(path) = std::env::var(FAKE_SCENARIO_ENV) {
        // Ends libtest's "test ... " prefix line so our first JSON line starts clean.
        println!();
        std::process::exit(fake_agent::run(&path));
    }
}

struct Rig {
    client: Arc<AcpClient>,
    updates: UnboundedReceiver<SessionUpdate>,
    _dir: TempDir,
}

fn timeouts_fast() -> Timeouts {
    Timeouts { setup: Duration::from_millis(400), cancel: Duration::from_millis(400) }
}

fn write_scenario(dir: &Path, steps: Value) -> PathBuf {
    let p = dir.join("scenario.json");
    std::fs::write(&p, json!({"steps": steps}).to_string()).unwrap();
    p
}

fn spawn_fake(steps: Value, handler: PermissionHandler, timeouts: Timeouts) -> Rig {
    let dir = tempfile::tempdir().unwrap();
    let scenario = write_scenario(dir.path(), steps);
    let mut cmd = Command::new(std::env::current_exe().unwrap());
    cmd.args(["--exact", "harness::acp::tests::fake_agent_child", "--nocapture", "--test-threads=1"])
        .env(FAKE_SCENARIO_ENV, &scenario);
    let (client, updates) = AcpClient::spawn(cmd, handler, timeouts).unwrap();
    Rig { client: Arc::new(client), updates, _dir: dir }
}

/// Picks `allow_once` for every request and records what it was asked.
fn allow_all(seen: Arc<Mutex<Vec<PermissionRequest>>>) -> PermissionHandler {
    Arc::new(move |req| {
        let seen = seen.clone();
        Box::pin(async move {
            let pick = req.option_of(PermissionKind::AllowOnce).map(|o| o.option_id.clone());
            seen.lock().unwrap().push(req);
            pick.map_or(PermissionOutcome::Cancelled, PermissionOutcome::Selected)
        })
    })
}

fn no_permissions() -> PermissionHandler {
    Arc::new(|_| Box::pin(async { PermissionOutcome::Cancelled }))
}

fn drain(rx: &mut UnboundedReceiver<SessionUpdate>) -> Vec<Update> {
    let mut out = Vec::new();
    while let Ok(u) = rx.try_recv() {
        out.push(u.update);
    }
    out
}

fn text_chunk(text: &str) -> Value {
    json!({"op": "update", "update": {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": text}}})
}

/// The agent-sent lines of an S1-0 fixture as scenario ops: updates replayed,
/// each permission request asked with its recorded id, answer expected `allow`.
fn fixture_ops(fixture: &str) -> Vec<Value> {
    let mut ops = Vec::new();
    for line in fixture.lines() {
        let rec: Value = serde_json::from_str(line).unwrap();
        if rec["dir"] != "in" {
            continue;
        }
        let msg = &rec["msg"];
        match msg["method"].as_str() {
            Some("session/update") => ops.push(json!({"op": "update", "update": msg["params"]["update"]})),
            Some("session/request_permission") => ops.push(json!({
                "op": "permission",
                "id": msg["id"],
                "tool_call": msg["params"]["toolCall"],
                "options": msg["params"]["options"],
                "expect_outcome": {"outcome": {"outcome": "selected", "optionId": "allow"}},
            })),
            _ => {}
        }
    }
    ops
}

fn session_steps(prompt_ops: Vec<Value>, prompt_reply: Value) -> Value {
    json!([
        {"expect": "initialize", "reply": {"protocolVersion": 1}},
        {"expect": "session/new", "reply": {"sessionId": "s1"}},
        {"expect": "session/prompt", "ops": prompt_ops, "reply": prompt_reply},
    ])
}

impl Rig {
    /// A prompt that must end by itself; a hang is a failure, not a stuck test run.
    async fn prompt(&self, sid: &str, text: &str) -> Result<super::wire::PromptResult, AcpError> {
        tokio::time::timeout(Duration::from_secs(20), self.client.prompt(sid, text)).await.expect("prompt hung")
    }
}

async fn open_session(rig: &Rig) -> String {
    rig.client.initialize().await.unwrap();
    rig.client.new_session("C:/proj", &[], None).await.unwrap().session_id
}

// ---- the happy path ---------------------------------------------------------

#[tokio::test]
async fn initialize_new_session_and_a_streamed_prompt_end_turn() {
    let steps = json!([
        {"expect": "initialize", "expect_params": {"protocolVersion": 1, "clientCapabilities": {"terminal": false}},
         "reply": {"protocolVersion": 1,
                   "agentInfo": {"name": "Antigravity ACP Server", "version": "1.5.18", "extra": 1},
                   "authMethods": [{"id": "oauth-personal", "name": "Google"}, {"id": "gemini-api-key", "name": "Key"}],
                   "agentCapabilities": {"loadSession": true, "_meta": {"antigravity": {"tier": "free-tier"}}}}},
        {"expect": "session/new", "expect_params": {"cwd": "C:/proj", "mcpServers": []},
         "reply": {"sessionId": "s1", "models": {}, "modes": {"currentModeId": "default"},
                   "configOptions": [{"id": "model", "name": "Model", "category": "model", "type": "select",
                                      "currentValue": "gemini-4-hydrogen",
                                      "options": [{"value": "gemini-4-hydrogen", "name": "Hydrogen"}]}],
                   "_meta": {"antigravity": {"tier": "free-tier"}}}},
        {"expect": "session/prompt", "expect_params": {"sessionId": "s1", "prompt": [{"type": "text", "text": "hi"}]},
         "ops": [
            {"op": "update", "update": {"sessionUpdate": "agent_thought_chunk", "content": {"type": "text", "text": "hmm"}}},
            text_chunk("Hel"),
            text_chunk("lo"),
            {"op": "update", "update": {"sessionUpdate": "tool_call", "toolCallId": "c1", "title": "echo", "kind": "execute", "status": "in_progress"}},
            {"op": "update", "update": {"sessionUpdate": "plan", "entries": [{"content": "a"}]}},
            {"op": "update", "update": {"sessionUpdate": "available_commands_update", "availableCommands": [{"name": "goal"}]}},
            {"op": "update", "update": {"sessionUpdate": "config_option_update", "configOptions": [{"id": "mode", "currentValue": "default"}]}},
            {"op": "update", "update": {"sessionUpdate": "usage_update", "used": 12, "size": 1048576}},
            {"op": "update", "update": {"sessionUpdate": "session_info_update", "title": "Greeting"}},
         ],
         "reply": {"stopReason": "end_turn", "usage": {"inputTokens": 5, "outputTokens": 2, "totalTokens": 7}}},
    ]);
    let mut rig = spawn_fake(steps, no_permissions(), Timeouts::default());

    let init = rig.client.initialize().await.unwrap();
    assert_eq!(init.agent_info.version, "1.5.18");
    assert!(init.auth_methods.iter().any(|m| m.id == "oauth-personal"));
    let setup = rig.client.new_session("C:/proj", &[], None).await.unwrap();
    assert_eq!(setup.session_id, "s1");
    let model = setup.config_option("model").unwrap();
    assert_eq!(model.current_value.as_deref(), Some("gemini-4-hydrogen"));
    assert_eq!(model.choices()[0].name, "Hydrogen");

    let result = rig.client.prompt("s1", "hi").await.unwrap();
    assert_eq!(result.stop_reason, StopReason::EndTurn);
    assert_eq!(result.usage.unwrap().total_tokens, Some(7));

    let updates = drain(&mut rig.updates);
    let kinds: Vec<&str> = updates
        .iter()
        .map(|u| match u {
            Update::AgentThoughtChunk(_) => "thought",
            Update::AgentMessageChunk(_) => "message",
            Update::ToolCall(_) => "tool_call",
            Update::Plan { .. } => "plan",
            Update::AvailableCommands { .. } => "commands",
            Update::ConfigOptionUpdate { .. } => "config",
            Update::UsageUpdate { .. } => "usage",
            Update::SessionInfo { .. } => "info",
            _ => "other",
        })
        .collect();
    assert_eq!(kinds, ["thought", "message", "message", "tool_call", "plan", "commands", "config", "usage", "info"]);
    assert!(matches!(&updates[6], Update::ConfigOptionUpdate { config_options } if config_options[0].id == "mode"));
    assert_eq!(updates[7], Update::UsageUpdate { used: 12, size: 1_048_576 });
    assert_eq!(updates[8], Update::SessionInfo { title: Some("Greeting".into()) });
}

#[tokio::test]
async fn requests_carry_the_session_params_the_agent_needs() {
    let steps = json!([
        {"expect": "session/resume",
         "expect_params": {"sessionId": "abc", "cwd": "C:/proj",
            "mcpServers": [{"name": "cc", "command": "conductor.exe", "args": ["--mcp-permission"], "env": [{"name": "CC_SESSION_ID", "value": "9"}]}],
            "_meta": {"antigravity": {"systemPrompt": {"append": "be brief"}}}},
         "reply": {"configOptions": []}},
        {"expect": "session/set_config_option", "expect_params": {"sessionId": "abc", "configId": "thought_level", "value": "low"},
         "reply": {"configOptions": [{"id": "thought_level", "currentValue": "low",
                                      "options": [{"value": "low", "name": "Low"}, {"value": "high", "name": "High"}]}]}},
        {"expect": "session/set_mode", "expect_params": {"sessionId": "abc", "modeId": "default"}, "reply": {}},
        {"expect": "session/close", "expect_params": {"sessionId": "abc"}},
    ]);
    let rig = spawn_fake(steps, no_permissions(), Timeouts::default());
    let mcp = [McpServer {
        name: "cc".into(),
        command: "conductor.exe".into(),
        args: vec!["--mcp-permission".into()],
        env: vec![EnvVar { name: "CC_SESSION_ID".into(), value: "9".into() }],
    }];
    let setup = rig.client.resume_session("abc", "C:/proj", &mcp, Some(system_prompt_meta("be brief"))).await.unwrap();
    assert_eq!(setup.session_id, "abc", "a resume that omits the id keeps the one we asked for");
    let opts = rig.client.set_config_option("abc", "thought_level", "low").await.unwrap();
    assert_eq!(opts[0].current_value.as_deref(), Some("low"));
    assert_eq!(opts[0].choices().len(), 2);
    rig.client.set_mode("abc", "default").await.unwrap();
    rig.client.close_session("abc").await.unwrap();
}

// ---- permissions ------------------------------------------------------------

#[tokio::test]
async fn permission_round_trip_with_a_string_id_from_a_real_fixture() {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let steps = session_steps(fixture_ops(EXECUTE_FIXTURE), json!({"stopReason": "end_turn"}));
    let mut rig = spawn_fake(steps, allow_all(seen.clone()), Timeouts::default());
    let sid = open_session(&rig).await;

    // The fake fails the prompt with -32099 unless the answer was
    // `selected` `allow` AND its id matched the recorded string id.
    let result = rig.prompt(&sid, "run it").await.unwrap();
    assert_eq!(result.stop_reason, StopReason::EndTurn);

    let asked = seen.lock().unwrap();
    assert_eq!(asked.len(), 1);
    assert_eq!(asked[0].rpc_id, json!("1"), "the server's string id arrives as it was sent");
    assert_eq!(asked[0].tool_call.kind.as_deref(), Some("execute"));
    assert_eq!(asked[0].tool_call.name.as_deref(), Some("run_command"));
    assert_eq!(asked[0].options.len(), 2);
    assert!(asked[0].option_of(PermissionKind::AllowAlways).is_none());

    let updates = drain(&mut rig.updates);
    assert!(matches!(&updates[0], Update::ToolCall(c) if c.status == Some(ToolStatus::InProgress)));
    let last = updates.iter().rev().find_map(|u| if let Update::ToolCallUpdate(c) = u { Some(c) } else { None }).unwrap();
    assert_eq!(last.status, Some(ToolStatus::Completed));
    assert!(last.raw_output.as_ref().unwrap()["output"].as_str().unwrap().contains("hello-s10"));
}

#[tokio::test]
async fn numeric_server_ids_are_echoed_as_numbers_and_cancel_is_honoured() {
    let handler: PermissionHandler = Arc::new(|req| {
        Box::pin(async move {
            match req.tool_call.tool_call_id.as_str() {
                "deny-me" => req.option_of(PermissionKind::RejectOnce).map_or(PermissionOutcome::Cancelled, |o| PermissionOutcome::Selected(o.option_id.clone())),
                _ => PermissionOutcome::Cancelled,
            }
        })
    });
    let options = json!([{"optionId": "allow", "name": "Allow", "kind": "allow_once"}, {"optionId": "deny", "name": "Deny", "kind": "reject_once"}]);
    let ops = vec![
        json!({"op": "permission", "id": 7, "tool_call": {"toolCallId": "deny-me"}, "options": options,
               "expect_outcome": {"outcome": {"outcome": "selected", "optionId": "deny"}}}),
        json!({"op": "permission", "id": "s-8", "tool_call": {"toolCallId": "skip-me"}, "options": options,
               "expect_outcome": {"outcome": {"outcome": "cancelled"}}}),
    ];
    let rig = spawn_fake(session_steps(ops, json!({"stopReason": "end_turn"})), handler, Timeouts::default());
    let sid = open_session(&rig).await;
    rig.prompt(&sid, "go").await.unwrap();
}

fn two_options() -> Value {
    json!([
        {"optionId": "allow", "name": "Allow", "kind": "allow_once"},
        {"optionId": "always", "name": "Always", "kind": "allow_always"},
        {"optionId": "deny", "name": "Deny", "kind": "reject_once"},
    ])
}

fn answer_with(outcome: PermissionOutcome) -> PermissionHandler {
    Arc::new(move |_| {
        let outcome = outcome.clone();
        Box::pin(async move { outcome })
    })
}

#[tokio::test]
async fn an_answer_the_agent_never_offered_or_an_allow_always_is_sent_as_cancelled() {
    let cancelled = json!({"outcome": {"outcome": "cancelled"}});
    let ask = |id: i64| json!({"op": "permission", "id": id, "tool_call": {"toolCallId": "c"}, "options": two_options(), "expect_outcome": cancelled});
    for pick in ["always", "no-such-option"] {
        let rig = spawn_fake(session_steps(vec![ask(1)], json!({"stopReason": "end_turn"})), answer_with(PermissionOutcome::Selected(pick.into())), Timeouts::default());
        let sid = open_session(&rig).await;
        rig.prompt(&sid, "go").await.unwrap_or_else(|e| panic!("{pick} reached the agent as an answer: {e}"));
    }
}

#[tokio::test]
async fn a_handler_that_panics_still_answers_the_agent_cancelled() {
    // One panics inside its future, the other before it returns one.
    let in_future: PermissionHandler = Arc::new(|_| Box::pin(async { panic!("card crashed") }));
    let before_future: PermissionHandler = Arc::new(|_| panic!("card crashed early"));
    for handler in [in_future, before_future] {
        let ops = vec![json!({"op": "permission", "id": 1, "tool_call": {"toolCallId": "c"}, "options": two_options(),
                              "expect_outcome": {"outcome": {"outcome": "cancelled"}}})];
        let rig = spawn_fake(session_steps(ops, json!({"stopReason": "end_turn"})), handler, Timeouts::default());
        let sid = open_session(&rig).await;
        rig.prompt(&sid, "go").await.unwrap();
    }
}

#[tokio::test]
async fn cancelling_the_turn_answers_a_waiting_permission_request_cancelled() {
    let (asked_tx, mut asked_rx) = tokio::sync::mpsc::unbounded_channel();
    let handler: PermissionHandler = Arc::new(move |_| {
        let asked_tx = asked_tx.clone();
        Box::pin(async move {
            let _ = asked_tx.send(());
            std::future::pending::<PermissionOutcome>().await
        })
    });
    let ops = vec![json!({"op": "permission", "id": "9", "tool_call": {"toolCallId": "c"}, "options": two_options(),
                          "expect_outcome": {"outcome": {"outcome": "cancelled"}}})];
    let rig = spawn_fake(session_steps(ops, json!({"stopReason": "cancelled"})), handler, Timeouts::default());
    let sid = open_session(&rig).await;

    let client = rig.client.clone();
    let sid2 = sid.clone();
    let turn = tokio::spawn(async move { client.prompt(&sid2, "go").await });
    tokio::time::timeout(Duration::from_secs(20), asked_rx.recv()).await.expect("the card was never asked").unwrap();
    rig.client.cancel(&sid);
    let result = tokio::time::timeout(Duration::from_secs(20), turn).await.expect("prompt hung").unwrap().unwrap();
    assert_eq!(result.stop_reason, StopReason::Cancelled);
}

#[tokio::test]
async fn an_agent_that_exits_while_a_grandchild_holds_its_stdout_is_still_died() {
    let exe = std::env::current_exe().unwrap().to_string_lossy().into_owned();
    let ops = vec![
        json!({"op": "orphan", "command": [exe, "--exact", "harness::acp::tests::fake_agent_child", "--nocapture"],
               "env": {"CC_FAKE_ACP_SLEEP_SECS": "12"}}),
        json!({"op": "die", "code": 1}),
    ];
    let rig = spawn_fake(session_steps(ops, json!({"stopReason": "end_turn"})), no_permissions(), Timeouts::default());
    let sid = open_session(&rig).await;
    let started = std::time::Instant::now();
    let err = rig.prompt(&sid, "go").await.unwrap_err();
    assert_eq!(err.kind, AcpErrorKind::Died, "{err:?}");
    // The grandchild holds the pipe for 12 s: only the exit watcher is faster.
    assert!(started.elapsed() < Duration::from_secs(6), "noticed the exit only after {:?}", started.elapsed());
}

#[tokio::test]
async fn edit_fixture_paths_are_normalised_in_requests_and_updates() {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let steps = session_steps(fixture_ops(EDIT_FIXTURE), json!({"stopReason": "end_turn"}));
    let mut rig = spawn_fake(steps, allow_all(seen.clone()), Timeouts::default());
    let sid = open_session(&rig).await;
    rig.prompt(&sid, "edit").await.unwrap();

    let asked = seen.lock().unwrap();
    let ToolContent::Diff { path, new_text, old_text } = &asked[0].tool_call.content[0] else { panic!("a diff") };
    assert_eq!((path.as_str(), new_text.as_str(), old_text.as_deref()), ("C:/proj/made.txt", "bye", Some("hi")));
    let done = drain(&mut rig.updates).into_iter().rev().find_map(|u| if let Update::ToolCallUpdate(c) = u { Some(c) } else { None }).unwrap();
    assert_eq!(done.locations[0].path, "C:/proj/made.txt", "the `/C:/...` spelling of the completed update");
    assert!(matches!(&done.content[0], ToolContent::Diff { path, .. } if path == "C:/proj/made.txt"));
}

#[tokio::test]
async fn a_server_request_the_client_does_not_implement_gets_method_not_found() {
    let ops = vec![json!({"op": "request", "id": 5, "method": "fs/read_text_file", "params": {"path": "x"}, "expect_error_code": -32601})];
    let rig = spawn_fake(session_steps(ops, json!({"stopReason": "end_turn"})), no_permissions(), Timeouts::default());
    let sid = open_session(&rig).await;
    rig.prompt(&sid, "go").await.unwrap();
}

#[tokio::test]
async fn lines_that_are_not_json_rpc_are_skipped() {
    let ops = vec![json!({"op": "raw", "line": "agy: starting up (not json)"}), json!({"op": "raw", "line": "{\"half\": "}), text_chunk("ok")];
    let mut rig = spawn_fake(session_steps(ops, json!({"stopReason": "end_turn"})), no_permissions(), Timeouts::default());
    let sid = open_session(&rig).await;
    rig.prompt(&sid, "go").await.unwrap();
    assert_eq!(drain(&mut rig.updates).len(), 1);
}

// ---- cancel, timeouts, death -----------------------------------------------

#[tokio::test]
async fn cancel_ends_the_prompt_cancelled() {
    let ops = vec![text_chunk("once upon"), json!({"op": "wait_for", "method": "session/cancel"})];
    let mut rig = spawn_fake(session_steps(ops, json!({"stopReason": "cancelled"})), no_permissions(), Timeouts::default());
    let sid = open_session(&rig).await;

    let client = rig.client.clone();
    let sid2 = sid.clone();
    let turn = tokio::spawn(async move { client.prompt(&sid2, "tell a story").await });
    let first = tokio::time::timeout(Duration::from_secs(20), rig.updates.recv()).await.unwrap().unwrap();
    assert!(matches!(first.update, Update::AgentMessageChunk(_)));
    rig.client.cancel(&sid);

    let result = tokio::time::timeout(Duration::from_secs(20), turn).await.unwrap().unwrap().unwrap();
    assert_eq!(result.stop_reason, StopReason::Cancelled);
}

#[tokio::test]
async fn a_cancel_the_agent_never_answers_fails_as_timed_out_instead_of_hanging() {
    let ops = vec![json!({"op": "wait_for", "method": "session/cancel"}), json!({"op": "delay_ms", "ms": 30_000})];
    let rig = spawn_fake(session_steps(ops, json!({"stopReason": "cancelled"})), no_permissions(), timeouts_fast());
    let sid = open_session(&rig).await;

    let client = rig.client.clone();
    let sid2 = sid.clone();
    let turn = tokio::spawn(async move { client.prompt(&sid2, "go").await });
    tokio::time::sleep(Duration::from_millis(300)).await;
    let started = Instant::now();
    rig.client.cancel(&sid);
    let err = tokio::time::timeout(Duration::from_secs(20), turn).await.unwrap().unwrap().unwrap_err();
    assert!(err.timed_out, "{err:?}");
    assert!(started.elapsed() < Duration::from_secs(10));
    rig.client.kill().await;
}

#[tokio::test]
async fn a_request_the_agent_never_answers_times_out() {
    let steps = json!([{"expect": "initialize", "no_reply": true}]);
    let rig = spawn_fake(steps, no_permissions(), timeouts_fast());
    let err = rig.client.initialize().await.unwrap_err();
    assert!(err.timed_out, "{err:?}");
    assert_eq!(err.kind, AcpErrorKind::Other);
}

#[tokio::test]
async fn the_process_dying_mid_prompt_is_an_error_never_a_hang() {
    let ops = vec![
        text_chunk("partial"),
        json!({"op": "stderr", "text": "fatal: out of memory"}),
        json!({"op": "die", "code": 3}),
    ];
    let mut rig = spawn_fake(session_steps(ops, json!({"stopReason": "end_turn"})), no_permissions(), Timeouts::default());
    let sid = open_session(&rig).await;

    let err = tokio::time::timeout(Duration::from_secs(20), rig.prompt(&sid, "go")).await.expect("prompt hung").unwrap_err();
    assert_eq!(err.kind, AcpErrorKind::Died);
    assert!(err.message.contains("out of memory"), "the agent's last words reach the caller: {}", err.message);
    assert_eq!(drain(&mut rig.updates).len(), 1, "text streamed before the death is not lost");

    assert!(rig.client.is_dead());
    let again = rig.client.new_session("C:/proj", &[], None).await.unwrap_err();
    assert_eq!(again.kind, AcpErrorKind::Died, "later requests fail at once instead of waiting");
}

// ---- errors -----------------------------------------------------------------

#[tokio::test]
async fn a_sign_in_error_from_session_new_is_auth_required() {
    let steps = json!([
        {"expect": "initialize", "reply": {"protocolVersion": 1}},
        {"expect": "session/new", "error": {"code": -32000, "message": "Authentication required"}},
    ]);
    let rig = spawn_fake(steps, no_permissions(), Timeouts::default());
    rig.client.initialize().await.unwrap();
    let err = rig.client.new_session("C:/proj", &[], None).await.unwrap_err();
    assert_eq!(err.kind, AcpErrorKind::AuthRequired);
    assert_eq!(err.code, Some(-32000));
}

#[test]
fn error_classes() {
    assert_eq!(classify(-32000, "Authentication required"), AcpErrorKind::AuthRequired);
    assert_eq!(classify(-32002, "conversation was created elsewhere"), AcpErrorKind::ForeignConversation);
    assert_eq!(classify(-32603, "503 Service Unavailable"), AcpErrorKind::Transient);
    assert_eq!(classify(-32603, "read tcp: connection reset by peer"), AcpErrorKind::Transient);
    assert_eq!(classify(-32603, "something odd"), AcpErrorKind::Other);
    assert_eq!(
        classify(-32603, "You have exhausted your quota. Your quota resets in 3h 20m. Upgrade for more."),
        AcpErrorKind::UsageLimit { reset: Some("in 3h 20m".into()) }
    );
    // A quota text wins over the sign-in code it may arrive with.
    assert!(matches!(classify(-32000, "rate limit reached"), AcpErrorKind::UsageLimit { reset: None }));
    let e = AcpError::died("gone");
    assert_eq!((e.kind.clone(), e.timed_out), (AcpErrorKind::Died, false));
}

// ---- wire -------------------------------------------------------------------

#[test]
fn unknown_fields_and_the_name_args_extras_are_ignored() {
    let raw = json!({
        "sessionUpdate": "tool_call", "toolCallId": "call_1", "name": "run_command",
        "args": {"CommandLine": "ls"}, "brandNewField": {"x": 1}, "kind": "execute", "status": "in_progress",
        "title": "ls", "rawInput": {"CommandLine": "ls"}, "locations": [{"path": "C:\\p\\f", "line": 3}],
        "content": [{"type": "terminal", "terminalId": "t"}, {"type": "content", "content": {"type": "text", "text": "x"}}]
    });
    let Update::ToolCall(call) = Update::from_value(&raw) else { panic!("tool call") };
    assert_eq!(call.tool_call_id, "call_1");
    assert_eq!(call.kind.as_deref(), Some("execute"));
    assert_eq!(call.locations[0].path, "C:/p/f");
    assert_eq!(call.content[0], ToolContent::Other);

    // A kind the client does not type is kept raw, never an error.
    let unknown = json!({"sessionUpdate": "something_new", "a": 1});
    assert!(matches!(Update::from_value(&unknown), Update::Other { kind, .. } if kind == "something_new"));
    // An unknown stop reason and a status the client has no name for.
    let r: super::wire::PromptResult = serde_json::from_value(json!({"stopReason": "weird", "usage": {"nope": 1}})).unwrap();
    assert_eq!(r.stop_reason, StopReason::Other);
}

#[test]
fn the_three_path_spellings_become_one() {
    for spelling in ["C:\\proj\\made.txt", "C:/proj/made.txt", "/C:/proj/made.txt", "c:\\proj\\made.txt"] {
        assert_eq!(normalize_path(spelling), "C:/proj/made.txt", "{spelling}");
    }
    assert_eq!(normalize_path("/home/joe/a.txt"), "/home/joe/a.txt", "a unix path keeps its root slash");
    assert_eq!(normalize_path("../outside/o.txt"), "../outside/o.txt");
}

#[test]
fn the_fake_agent_mode_needs_both_the_acp_argument_and_the_env_var() {
    let args = |a: &[&str]| a.iter().map(|s| s.to_string()).collect::<Vec<_>>();
    let set = |k: &str| (k == FAKE_SCENARIO_ENV).then(|| "s.json".to_string());
    let unset = |_: &str| None;
    let empty = |k: &str| (k == FAKE_SCENARIO_ENV).then(String::new);
    assert_eq!(fake_agent_scenario(&args(&["exe", "acp"]), &set), Some("s.json".into()));
    assert_eq!(fake_agent_scenario(&args(&["exe", "acp"]), &unset), None);
    assert_eq!(fake_agent_scenario(&args(&["exe", "acp"]), &empty), None);
    assert_eq!(fake_agent_scenario(&args(&["exe", "--daemon"]), &set), None);
    assert_eq!(fake_agent_scenario(&args(&["exe"]), &set), None);
}

#[test]
fn scenario_matching_is_a_subset_match() {
    assert!(fake_agent::subset(&json!({"a": {"b": 1}}), &json!({"a": {"b": 1, "c": 2}, "d": 3})));
    assert!(!fake_agent::subset(&json!({"a": 1}), &json!({"a": 2})));
    assert!(!fake_agent::subset(&json!({"a": [1]}), &json!({"a": [1, 2]})));
}
