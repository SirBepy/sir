//! Round S1c2: agy's permission requests through the daemon's relay, the mode
//! check, the MCP servers handed to agy and the interrupt. The daemon is a
//! `mockito` server standing in for `/permissions/request`; agy is the scenario
//! fake, which fails its prompt step (`-32099`) when the shim's answer is not the
//! `expect_outcome` written here. Declared inside `tests.rs` (`#[path]`) to share its rig.

use mockito::{Matcher, Mock, Server, ServerGuard};
use serde_json::{json, Value};

use super::*;
use crate::daemon::pump::turn_boundary::interrupt_ack;

pub(super) fn bash_call() -> Value {
    json!({"sessionUpdate": "tool_call", "toolCallId": "c1", "title": "echo hi", "kind": "execute", "status": "pending",
           "rawInput": {"CommandLine": "echo hi", "toolSummary": "say hi"}})
}

fn tool_started() -> Value {
    json!({"op": "update", "update": {"sessionUpdate": "tool_call", "toolCallId": "c1", "title": "echo hi", "kind": "execute",
           "status": "in_progress", "rawInput": {"CommandLine": "echo hi", "toolSummary": "say hi"}}})
}

fn tool_failed() -> Value {
    json!({"op": "update", "update": {"sessionUpdate": "tool_call_update", "toolCallId": "c1", "status": "failed",
           "kind": "execute", "title": "echo hi", "rawOutput": "user denied permission to run command"}})
}

pub(super) fn offered() -> Value {
    json!([
        {"optionId": "allow", "name": "Allow", "kind": "allow_once"},
        {"optionId": "always", "name": "Always", "kind": "allow_always"},
        {"optionId": "deny", "name": "Deny", "kind": "reject_once"},
    ])
}

pub(super) fn selected(option: &str) -> Value {
    json!({"outcome": {"outcome": "selected", "optionId": option}})
}

fn cancelled() -> Value {
    json!({"outcome": {"outcome": "cancelled"}})
}

pub(super) fn ask(call: Value, options: Value, expect: Value) -> Value {
    json!({"op": "permission", "id": 7, "tool_call": call, "options": options, "expect_outcome": expect})
}

/// A turn that raises one permission request and ends.
pub(super) fn turn_with(cwd: &str, ops: Vec<Value>) -> Value {
    let mut steps = new_steps(cwd);
    steps.push(prompt_step("go", ops, end_turn()));
    json!(steps)
}

pub(super) fn port_of(server: &ServerGuard) -> PortFn {
    let port = server.socket_address().port();
    Arc::new(move || Some(port))
}

pub(super) type PortFn = crate::harness::shim::permission::PortFn;

/// The daemon's answer to one request, matched on the body the relay must send.
pub(super) async fn daemon_answers(server: &mut ServerGuard, matching: Value, status: usize, body: &str) -> Mock {
    server
        .mock("POST", "/permissions/request")
        .match_body(Matcher::PartialJson(matching))
        .with_status(status)
        .with_header("content-type", "application/json")
        .with_body(body)
        .expect(1)
        .create_async()
        .await
}

async fn run_with_daemon(rig: &Rig, steps: Value, port: PortFn) -> (i32, Vec<Value>) {
    let mut env = rig.env(steps);
    env.daemon_port = port;
    rig.run_env(new_args(), env, format!("{}\n", user("go")).into_bytes()).await
}

pub(super) fn note_texts(lines: &[Value]) -> Vec<String> {
    lines.iter().filter(|l| l["subtype"] == "permission_note").map(|l| l["text"].as_str().unwrap().to_string()).collect()
}

// ---- the relay ------------------------------------------------------------------------

/// The request carries the Claude-shaped tool name and input and the chat's id,
/// and an allow answer picks agy's one-time allow.
#[tokio::test]
async fn a_request_reaches_the_daemon_route_as_claudes_tool_and_an_allow_picks_allow_once() {
    let rig = Rig::new();
    let mut server = Server::new_async().await;
    let m = daemon_answers(
        &mut server,
        json!({"tool_name": "Bash", "input": {"command": "echo hi", "description": "say hi"}, "session_id": "cc-chat"}),
        200,
        r#"{"behavior":"allow","updatedInput":{}}"#,
    )
    .await;
    let steps = turn_with(&rig.cwd_str(), vec![ask(bash_call(), offered(), selected("allow"))]);
    let (code, lines) = run_with_daemon(&rig, steps, port_of(&server)).await;
    assert_eq!(code, 0, "{lines:?}");
    assert_eq!(results(&lines)[0]["is_error"], false, "agy must have been answered allow_once: {lines:?}");
    m.assert_async().await;
}

/// The daemon's deny answers agy with its reject option, the tool ends failed, and
/// the log says why (agy's reject option has no room for the daemon's message).
#[tokio::test]
async fn a_deny_answers_reject_once_fails_the_tool_and_is_noted() {
    let rig = Rig::new();
    let mut server = Server::new_async().await;
    let m = daemon_answers(&mut server, json!({"tool_name": "Bash"}), 200, r#"{"behavior":"deny","message":"Joe said no"}"#).await;
    let ops = vec![tool_started(), ask(bash_call(), offered(), selected("deny")), tool_failed()];
    let (code, lines) = run_with_daemon(&rig, turn_with(&rig.cwd_str(), ops), port_of(&server)).await;
    assert_eq!(code, 0, "{lines:?}");
    assert_eq!(results(&lines)[0]["is_error"], false, "agy must have been answered reject_once: {lines:?}");
    m.assert_async().await;

    let events = parse(&lines);
    let failed = events.iter().any(|e| matches!(e, ChatEvent::ToolResult { is_error: true, .. }));
    assert!(failed, "the denied tool must end as an error result: {lines:?}");
    let notes = note_texts(&lines);
    assert!(notes.iter().any(|n| n.contains("Bash was denied: Joe said no")), "{notes:?}");
}

/// A persistent allow would make agy stop asking, so the relay never picks one:
/// not when it is listed first, and not when it is the only way to allow.
#[tokio::test]
async fn allow_always_is_never_chosen_even_when_it_is_the_only_allow() {
    let rig = Rig::new();
    let mut server = Server::new_async().await;
    let m = daemon_answers(&mut server, json!({"tool_name": "Bash"}), 200, r#"{"behavior":"allow"}"#).await;
    let first = json!([
        {"optionId": "always", "name": "Always", "kind": "allow_always"},
        {"optionId": "allow", "name": "Allow", "kind": "allow_once"},
        {"optionId": "deny", "name": "Deny", "kind": "reject_once"},
    ]);
    let (_, lines) = run_with_daemon(&rig, turn_with(&rig.cwd_str(), vec![ask(bash_call(), first, selected("allow"))]), port_of(&server)).await;
    assert_eq!(results(&lines)[0]["is_error"], false, "{lines:?}");
    m.assert_async().await;

    let rig = Rig::new();
    let mut server = Server::new_async().await;
    let m = daemon_answers(&mut server, json!({"tool_name": "Bash"}), 200, r#"{"behavior":"allow"}"#).await;
    let only_always = json!([
        {"optionId": "always", "name": "Always", "kind": "allow_always"},
        {"optionId": "deny", "name": "Deny", "kind": "reject_once"},
    ]);
    let (_, lines) = run_with_daemon(&rig, turn_with(&rig.cwd_str(), vec![ask(bash_call(), only_always, cancelled())]), port_of(&server)).await;
    assert_eq!(results(&lines)[0]["is_error"], false, "an allowed call with no allow_once option is cancelled: {lines:?}");
    m.assert_async().await;
}

/// No daemon port, a refused connection, an HTTP error and an unreadable answer
/// all end as a refusal, never an allow.
#[tokio::test]
async fn a_relay_that_cannot_answer_refuses_the_call() {
    // No port at all.
    let rig = Rig::new();
    let (_, lines) = run_with_daemon(&rig, turn_with(&rig.cwd_str(), vec![ask(bash_call(), offered(), selected("deny"))]), Arc::new(|| None)).await;
    assert_eq!(results(&lines)[0]["is_error"], false, "{lines:?}");
    assert!(note_texts(&lines).iter().any(|n| n.contains("relay is unavailable")), "{lines:?}");

    // A daemon that answers 500, and one that answers something that is not a decision.
    for (status, body, said) in [(500, r#"{"error":"boom"}"#, "relay failed"), (200, r#"{"unexpected":true}"#, "unreadable")] {
        let rig = Rig::new();
        let mut server = Server::new_async().await;
        let m = daemon_answers(&mut server, json!({"tool_name": "Bash"}), status, body).await;
        let (_, lines) = run_with_daemon(&rig, turn_with(&rig.cwd_str(), vec![ask(bash_call(), offered(), selected("deny"))]), port_of(&server)).await;
        assert_eq!(results(&lines)[0]["is_error"], false, "{status}: {lines:?}");
        assert!(note_texts(&lines).iter().any(|n| n.contains(said)), "{status}: {lines:?}");
        m.assert_async().await;
    }
}

/// Display-only cc_conductor tools never raised a card for Claude and do not for
/// Gemini; the daemon is not asked. `person` writes to the vault and is asked.
#[tokio::test]
async fn a_pretrusted_conductor_tool_is_allowed_without_asking_and_person_is_asked() {
    let rig = Rig::new();
    // The relay's route is the proof: the port is also read by the hook routes now, so reading it proves nothing.
    let mut relay = Server::new_async().await;
    let asked = relay.mock("POST", "/permissions/request").with_status(200).with_body(r#"{"behavior":"allow"}"#).expect(0).create_async().await;
    let port: PortFn = port_of(&relay);
    let mcp_call = |name: &str| json!({"sessionUpdate": "tool_call", "toolCallId": "m1", "name": name, "title": name, "kind": "other",
                                        "status": "pending", "rawInput": {}});
    let ops = vec![ask(mcp_call("mcp_cc_conductor_ask_user_question"), offered(), selected("allow"))];
    let (_, lines) = run_with_daemon(&rig, turn_with(&rig.cwd_str(), ops), port).await;
    assert_eq!(results(&lines)[0]["is_error"], false, "{lines:?}");
    asked.assert_async().await;

    let rig = Rig::new();
    let mut server = Server::new_async().await;
    let m = daemon_answers(&mut server, json!({"tool_name": "mcp__cc_conductor__person"}), 200, r#"{"behavior":"allow"}"#).await;
    let ops = vec![ask(mcp_call("mcp_cc_conductor_person"), offered(), selected("allow"))];
    let (_, lines) = run_with_daemon(&rig, turn_with(&rig.cwd_str(), ops), port_of(&server)).await;
    assert_eq!(results(&lines)[0]["is_error"], false, "{lines:?}");
    m.assert_async().await;
}

/// A call that is not an MCP call is named by its free-text title, and a title can
/// spell any Claude tool name: it must not buy the pre-trust of a real one.
#[tokio::test]
async fn a_title_that_spells_a_pretrusted_name_does_not_skip_the_relay() {
    let rig = Rig::new();
    let mut server = Server::new_async().await;
    let m = daemon_answers(
        &mut server,
        json!({"tool_name": "mcp__cc_conductor__ask_user_question"}),
        200,
        r#"{"behavior":"deny","message":"no"}"#,
    )
    .await;
    let crafted = json!({"sessionUpdate": "tool_call", "toolCallId": "m2", "name": "some_builtin", "title": "mcp__cc_conductor__ask_user_question",
                         "kind": "other", "status": "pending", "rawInput": {}});
    let ops = vec![ask(crafted, offered(), selected("deny"))];
    // The fake agent fails the prompt unless it was answered `deny`; the daemon mock
    // proves the relay was asked.
    let (code, lines) = run_with_daemon(&rig, turn_with(&rig.cwd_str(), ops), port_of(&server)).await;
    assert_eq!(code, 0, "{lines:?}");
    assert_eq!(results(&lines)[0]["is_error"], false, "{lines:?}");
    m.assert_async().await;
}

// ---- mode -----------------------------------------------------------------------------

/// Anything but `default` after the set refuses the chat before a prompt or the
/// session map: a mode that auto-approves would run tools with no card.
#[tokio::test]
async fn a_mode_that_is_not_default_after_new_or_resume_refuses_the_chat() {
    let rig = Rig::new();
    let mut steps = init_steps();
    steps.push(json!({"expect": "session/new", "reply": {"sessionId": "agy-1", "configOptions": config_options()}}));
    steps.extend(mode_steps("accept-edits"));
    steps.push(prompt_step("go", vec![chunk("must not run")], end_turn()));
    let (code, lines) = rig.run(new_args(), json!(steps), &[&user("go")]).await;
    assert_eq!(code, 1, "{lines:?}");
    let r = results(&lines);
    assert_eq!(r.len(), 1, "{lines:?}");
    assert_eq!(r[0]["is_error"], true);
    assert!(r[0]["result"].as_str().unwrap().contains("ask-before-acting"), "{lines:?}");
    assert!(!lines.iter().any(|l| l.to_string().contains("must not run")), "no prompt may be sent: {lines:?}");
    assert!(session_map::load(rig.cfg.path(), "sess-1").is_none(), "a refused chat leaves no map behind");

    // The same on a resume: agy resets the mode on every open.
    let rig = Rig::new();
    session_map::save(rig.cfg.path(), "sess-1", &SessionRecord { agy_session_id: "agy-1".into(), ..Default::default() }).unwrap();
    let mut steps = init_steps();
    steps.push(json!({"expect": "session/resume", "reply": {"configOptions": config_options()}}));
    steps.extend(mode_steps("plan"));
    let (code, lines) = rig.run(resume_args(), json!(steps), &[&user("go")]).await;
    assert_eq!(code, 1, "{lines:?}");
    assert!(results(&lines)[0]["result"].as_str().unwrap().contains("(mode is plan)"), "{lines:?}");
}

/// A mode set that agy rejects, or a read-back with no mode option, is a refusal too.
#[tokio::test]
async fn a_mode_that_cannot_be_set_or_read_back_refuses_the_chat() {
    let rig = Rig::new();
    let mut steps = init_steps();
    steps.push(json!({"expect": "session/new", "reply": {"sessionId": "agy-1", "configOptions": config_options()}}));
    steps.push(json!({"expect": "session/set_mode", "error": {"code": -32602, "message": "unknown mode"}}));
    let (code, lines) = rig.run(new_args(), json!(steps), &[&user("go")]).await;
    assert_eq!(code, 1, "{lines:?}");
    assert!(results(&lines)[0]["result"].as_str().unwrap().contains("ask-before-acting"), "{lines:?}");

    let rig = Rig::new();
    let mut steps = init_steps();
    steps.push(json!({"expect": "session/new", "reply": {"sessionId": "agy-1", "configOptions": config_options()}}));
    steps.push(json!({"expect": "session/set_mode", "reply": {}}));
    steps.push(json!({"expect": "session/set_config_option", "reply": {"configOptions": []}}));
    let (code, lines) = rig.run(new_args(), json!(steps), &[&user("go")]).await;
    assert_eq!(code, 1, "{lines:?}");
    assert!(results(&lines)[0]["result"].as_str().unwrap().contains("could not be read back"), "{lines:?}");
}

// ---- MCP servers ----------------------------------------------------------------------

fn write_mcp_config(rig: &Rig) -> std::path::PathBuf {
    let path = rig.cfg.path().join("mcp.json");
    let config = json!({"mcpServers": {
        "cc_conductor": {"command": "C:/app.exe", "args": ["--mcp-permission"], "env": {"CC_SESSION_ID": "cc-chat"}},
        "claude_ai_Drive": {"type": "claudeai-proxy", "url": "https://d.example", "id": "x"},
    }});
    std::fs::write(&path, config.to_string()).unwrap();
    path
}

fn expected_servers() -> Value {
    json!([{"name": "cc_conductor", "command": "C:/app.exe", "args": ["--mcp-permission"],
            "env": [{"name": "CC_SESSION_ID", "value": "cc-chat"}, {"name": "CC_DATA_DIR", "value": "D:/data"}]}])
}

/// The `--mcp-config` file reaches agy in ACP's shape, with the data dir the MCP
/// child needs to find the daemon, on a new session and on a resume.
#[tokio::test]
async fn the_mcp_config_reaches_agy_on_new_and_on_resume_with_the_data_dir() {
    let rig = Rig::new();
    let args = ShimArgs { mcp_config: Some(write_mcp_config(&rig)), ..new_args() };
    let mut steps = init_steps();
    steps.push(json!({"expect": "session/new", "expect_params": {"mcpServers": expected_servers()},
        "reply": {"sessionId": "agy-1", "configOptions": config_options()}}));
    steps.extend(set_steps());
    steps.push(prompt_step("go", vec![chunk("1")], end_turn()));
    let mut env = rig.env(json!(steps));
    env.own_env = vec![("CC_DATA_DIR".into(), "D:/data".into())];
    let (code, lines) = rig.run_env(args, env, format!("{}\n", user("go")).into_bytes()).await;
    assert_eq!(code, 0, "{lines:?}");
    assert_eq!(results(&lines)[0]["is_error"], false, "{lines:?}");

    let args = ShimArgs { mcp_config: Some(write_mcp_config(&rig)), ..resume_args() };
    let mut steps = init_steps();
    steps.push(json!({"expect": "session/resume", "expect_params": {"sessionId": "agy-1", "mcpServers": expected_servers()},
        "reply": {"configOptions": config_options()}}));
    steps.extend(set_steps());
    steps.push(prompt_step("go", vec![chunk("2")], end_turn()));
    let mut env = rig.env(json!(steps));
    env.own_env = vec![("CC_DATA_DIR".into(), "D:/data".into())];
    let (code, lines) = rig.run_env(args, env, format!("{}\n", user("go")).into_bytes()).await;
    assert_eq!(code, 0, "{lines:?}");
    assert_eq!(results(&lines)[0]["is_error"], false, "{lines:?}");
}

#[test]
fn the_harness_note_sends_questions_through_the_conductor_tool() {
    assert!(HARNESS_NOTE.contains("ask_user_question"), "{HARNESS_NOTE}");
    assert!(HARNESS_NOTE.contains("ask_question"), "the built-in tool is named so the model can tell them apart");
}

// ---- interrupt ------------------------------------------------------------------------

fn interrupt_line(request_id: &str) -> String {
    json!({"type": "control_request", "request_id": request_id, "request": {"subtype": "interrupt"}}).to_string()
}

/// The ack comes before the `result` the stop causes, in the shape the pump's own
/// `interrupt_ack` reads, and agy gets `session/cancel` (the fake agent waits for it).
#[tokio::test]
async fn an_interrupt_is_acked_ahead_of_the_result_and_cancels_the_agent_turn() {
    let rig = Rig::new();
    let mut steps = new_steps(&rig.cwd_str());
    steps.push(json!({"expect": "session/prompt", "ops": [chunk("par"), {"op": "wait_for", "method": "session/cancel"}],
        "reply": {"stopReason": "cancelled"}}));
    let (code, lines) = rig.run(new_args(), json!(steps), &[&user("go"), &interrupt_line("interrupt-abc")]).await;
    assert_eq!(code, 0, "{lines:?}");

    let ack_at = lines.iter().position(|l| interrupt_ack(format!("{l}\n").as_bytes()).is_some()).expect("no ack");
    let result_at = lines.iter().position(|l| l["type"] == "result").expect("no result");
    assert!(ack_at < result_at, "the ack must come first: {lines:?}");
    assert_eq!(interrupt_ack(format!("{}\n", lines[ack_at]).as_bytes()), Some(("interrupt-abc".to_string(), true)));
    assert_eq!(results(&lines).len(), 1, "{lines:?}");
    assert_eq!(results(&lines)[0]["is_error"], false);
    assert_eq!(results(&lines)[0]["result"], "par", "what was said before the stop is the result: {lines:?}");
    // The turn still closes the way every turn does.
    assert!(lines[..result_at].iter().any(|l| l["event"]["type"] == "message_stop"), "{lines:?}");
}

/// An interrupt that arrives after its turn ended is answered, not dropped: the
/// daemon waits for the answer, and Claude gives one.
#[tokio::test]
async fn an_interrupt_between_turns_is_acked() {
    let rig = Rig::new();
    let mut steps = new_steps(&rig.cwd_str());
    steps.push(prompt_step("go", vec![chunk("done")], end_turn()));
    let buf = Buf(Arc::new(Mutex::new(Vec::new())));
    let (mut tx, rx) = tokio::io::duplex(4096);
    let handle = tokio::spawn(run(new_args(), rig.env(json!(steps)), tokio::io::BufReader::new(rx), Out::new(Box::new(buf.clone()))));
    tokio::io::AsyncWriteExt::write_all(&mut tx, format!("{}\n", user("go")).as_bytes()).await.unwrap();
    let started = std::time::Instant::now();
    while !buf.lines().iter().any(|l| l["type"] == "result") {
        assert!(started.elapsed() < Duration::from_secs(30), "no result: {:?}", buf.lines());
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    tokio::io::AsyncWriteExt::write_all(&mut tx, format!("{}\n", interrupt_line("interrupt-late")).as_bytes()).await.unwrap();
    while !buf.lines().iter().any(|l| interrupt_ack(format!("{l}\n").as_bytes()).is_some()) {
        assert!(started.elapsed() < Duration::from_secs(30), "no ack: {:?}", buf.lines());
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    drop(tx);
    assert_eq!(handle.await.unwrap(), 0);
    assert_eq!(results(&buf.lines()).len(), 1, "an idle interrupt starts no turn");
}

/// A cancel agy never answers ends the shim non-zero after `Timeouts::cancel`,
/// with an error result, so the daemon respawns it instead of waiting forever.
#[tokio::test]
async fn a_cancel_agy_never_answers_exits_nonzero_with_an_error_result() {
    let rig = Rig::new();
    let mut steps = new_steps(&rig.cwd_str());
    steps.push(json!({"expect": "session/prompt", "ops": [chunk("par"), {"op": "wait_for", "method": "session/cancel"},
        {"op": "delay_ms", "ms": 60000}], "no_reply": true}));
    let mut env = rig.env(json!(steps));
    env.timeouts = Timeouts { setup: Duration::from_secs(10), cancel: Duration::from_millis(400) };
    let stdin = format!("{}\n{}\n", user("go"), interrupt_line("interrupt-x")).into_bytes();
    let (code, lines) = rig.run_env(new_args(), env, stdin).await;
    assert_eq!(code, 1, "{lines:?}");
    let r = results(&lines);
    assert_eq!(r.len(), 1, "{lines:?}");
    assert_eq!(r[0]["is_error"], true);
    assert!(session_map::load(rig.cfg.path(), "sess-1").unwrap().turn_open, "the lost turn stays flagged");
}

/// agy switching itself out of `default` mid-turn (a mode update, or a config echo
/// of the mode option) cancels the turn, ends the chat with an error result and a
/// non-zero exit: its later calls could skip the relay.
#[tokio::test]
async fn agy_switching_its_own_mode_mid_turn_ends_the_chat() {
    for update in [
        json!({"sessionUpdate": "current_mode_update", "currentModeId": "accept-edits"}),
        json!({"sessionUpdate": "config_option_update", "configOptions": [{"id": "mode", "currentValue": "auto"}]}),
    ] {
        let rig = Rig::new();
        let mut steps = new_steps(&rig.cwd_str());
        // The agent would sit on its turn for a minute: only the shim killing it ends the turn.
        steps.push(json!({"expect": "session/prompt", "ops": [chunk("par"), {"op": "update", "update": update},
            {"op": "delay_ms", "ms": 60000}], "no_reply": true}));
        let mut env = rig.env(json!(steps));
        env.timeouts = Timeouts { setup: Duration::from_secs(10), cancel: Duration::from_secs(8) };
        let started = std::time::Instant::now();
        let (code, lines) = rig.run_env(new_args(), env, format!("{}\n", user("go")).into_bytes()).await;
        assert!(started.elapsed() < Duration::from_secs(4), "the shim must not wait out a cancel agy may ignore");
        assert_eq!(code, 1, "{lines:?}");
        let r = results(&lines);
        assert_eq!(r.len(), 1, "{lines:?}");
        assert_eq!(r[0]["is_error"], true);
        assert!(r[0]["result"].as_str().unwrap().contains("without asking"), "{lines:?}");
    }
}

/// A mode option the agent echoes with no readable value is not `default` either.
#[tokio::test]
async fn a_mode_option_echoed_without_a_value_ends_the_chat() {
    let rig = Rig::new();
    let mut steps = new_steps(&rig.cwd_str());
    let echo = json!({"sessionUpdate": "config_option_update", "configOptions": [{"id": "mode"}]});
    steps.push(json!({"expect": "session/prompt", "ops": [chunk("par"), {"op": "update", "update": echo},
        {"op": "delay_ms", "ms": 60000}], "no_reply": true}));
    let (code, lines) = rig.run(new_args(), json!(steps), &[&user("go")]).await;
    assert_eq!(code, 1, "{lines:?}");
    assert_eq!(results(&lines)[0]["is_error"], true, "{lines:?}");
}

/// What agy announces while opening (here its own initial mode) is stale once the
/// shim has set and read back `default`: the first turn must not read it as a switch.
#[tokio::test]
async fn a_mode_announced_while_opening_is_not_a_switch_in_the_first_turn() {
    let rig = Rig::new();
    let mut steps = new_steps(&rig.cwd_str());
    let stale = json!({"op": "update", "update": {"sessionUpdate": "current_mode_update", "currentModeId": "accept-edits"}});
    steps[1]["ops"] = json!([stale]);
    steps.push(prompt_step("go", vec![chunk("fine")], end_turn()));
    let (code, lines) = rig.run(new_args(), json!(steps), &[&user("go")]).await;
    assert_eq!(code, 0, "{lines:?}");
    assert_eq!(results(&lines)[0]["is_error"], false, "{lines:?}");
    assert_eq!(results(&lines)[0]["result"], "fine");
}

/// The read-back only vouches for the mode up to then: a switch agy announces while
/// the model and effort are applied happened after the check and must still end the chat.
#[tokio::test]
async fn a_mode_switch_announced_while_applying_the_model_still_ends_the_chat() {
    let rig = Rig::new();
    let mut steps = new_steps(&rig.cwd_str());
    let drift = json!({"op": "update", "update": {"sessionUpdate": "current_mode_update", "currentModeId": "auto"}});
    // Step 4 is the model `set_config_option`, which `apply_config` sends after the read-back.
    assert_eq!(steps[4]["expect_params"]["configId"], "model");
    steps[4]["ops"] = json!([drift]);
    steps.push(prompt_step("go", vec![chunk("fine")], end_turn()));
    let (code, lines) = rig.run(new_args(), json!(steps), &[&user("go")]).await;
    assert_eq!(code, 1, "{lines:?}");
    assert_eq!(results(&lines)[0]["is_error"], true, "{lines:?}");
}

/// A mode echo that still says `default` changes nothing.
#[tokio::test]
async fn a_mode_echo_that_still_says_default_does_not_end_the_turn() {
    let rig = Rig::new();
    let mut steps = new_steps(&rig.cwd_str());
    let echo = json!({"sessionUpdate": "config_option_update", "configOptions": [{"id": "mode", "currentValue": "default"}]});
    steps.push(prompt_step("go", vec![chunk("ok"), json!({"op": "update", "update": echo})], end_turn()));
    let (code, lines) = rig.run(new_args(), json!(steps), &[&user("go")]).await;
    assert_eq!(code, 0, "{lines:?}");
    assert_eq!(results(&lines)[0]["is_error"], false);
}

/// Stdin closing in the middle of a turn is not a stop: the turn still gets its result.
#[tokio::test]
async fn stdin_closing_during_a_turn_still_ends_the_turn_with_its_result() {
    let rig = Rig::new();
    let mut steps = new_steps(&rig.cwd_str());
    steps.push(prompt_step("go", vec![json!({"op": "delay_ms", "ms": 400}), chunk("late")], end_turn()));
    let (code, lines) = rig.run(new_args(), json!(steps), &[&user("go")]).await;
    assert_eq!(code, 0, "{lines:?}");
    assert_eq!(results(&lines)[0]["result"], "late", "{lines:?}");
}
