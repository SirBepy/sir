//! K8a2's pin: the S1c1 fixtures (and a few whole turns) run through the in-process decoder
//! project to the `ChatEvent`s the retired `--acp-shim` wrote for them, so a card, the history and
//! the pump cannot tell a core chat from a shim-made one. The shim's side was its `run` over the
//! scenario fake agent, read back through `ParserContext` as the pump read it; its last run froze
//! those events in `tests/fixtures/acp/parity/` when it was deleted (K9). The core's side is
//! `open`, one prompt, and `AcpDecoder` over the same scenario. Only what legitimately differs is
//! normalised: timestamps, the turn's measured duration, the generated tool ids (by order of
//! appearance) and a quota reset's epoch (two clocks).

use std::collections::HashMap;
use std::path::Path;

use serde_json::{json, Value};

use super::decode::AcpDecoder;
use super::inputs::{mcp_setup, own_env, system_prompt};
use super::open::{open, refuse_all_permissions};
use super::open_tests::{config_options, init_steps, set_steps, Rig};
use crate::chat_core::event::CcpEvent;
use crate::chat_core::project::project_all;
use crate::harness::acp::wire::{ConfigOption, ContentBlock, PromptResult, SessionUpdate, StopReason as AcpStop, ToolCall, Update};
use crate::harness::acp::{AcpError, AcpErrorKind};
use crate::harness::shim::system_append;
use crate::types::chat::ChatEvent;

pub(super) const EXECUTE: &str = include_str!("../../../../tests/fixtures/acp/execute-run_command.jsonl");
const EXECUTE_DENIED: &str = include_str!("../../../../tests/fixtures/acp/execute-run_command-denied.jsonl");
const WRITE: &str = include_str!("../../../../tests/fixtures/acp/edit-write_file.jsonl");
const EDIT: &str = include_str!("../../../../tests/fixtures/acp/edit-edit_file.jsonl");
pub(super) const READ: &str = include_str!("../../../../tests/fixtures/acp/read-read_file-in-workspace.jsonl");
const SEARCH: &str = include_str!("../../../../tests/fixtures/acp/search-search_web.jsonl");
const MCP: &str = include_str!("../../../../tests/fixtures/acp/mcp-mcp_probe_probe_echo.jsonl");
const ASK: &str = include_str!("../../../../tests/fixtures/acp/other-ask_question.jsonl");

/// The agent's `session/update` lines of a fixture, as fake-agent ops.
pub(super) fn ops(fixture: &str) -> Vec<Value> {
    fixture
        .lines()
        .map(|l| serde_json::from_str::<Value>(l).unwrap())
        .filter(|l| l["dir"] == "in" && l["msg"]["method"] == "session/update")
        .map(|l| update(l["msg"]["params"]["update"].clone()))
        .collect()
}

pub(super) fn update(v: Value) -> Value {
    json!({"op": "update", "update": v})
}

pub(super) fn chunk(text: &str) -> Value {
    update(json!({"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": text}}))
}

pub(super) fn end_turn() -> Value {
    json!({"stopReason": "end_turn", "usage": {"inputTokens": 11, "outputTokens": 3, "cachedReadTokens": 5, "cachedWriteTokens": 2}})
}

/// A session open (no `_meta` expectation: the shim's append text differs from the core's here,
/// and that is not what this pins) followed by `tail`.
pub(super) fn session(tail: Vec<Value>) -> Vec<Value> {
    let mut s = init_steps();
    s.push(json!({"expect": "session/new", "expect_params": {"mcpServers": []},
        "reply": {"sessionId": "agy-1", "configOptions": config_options()}}));
    s.extend(set_steps());
    s.extend(tail);
    s
}

fn prompt_ok(ops: Vec<Value>) -> Vec<Value> {
    session(vec![json!({"expect": "session/prompt", "ops": ops, "reply": end_turn()})])
}

fn prompt_err(code: i64, message: &str) -> Vec<Value> {
    session(vec![json!({"expect": "session/prompt", "error": {"code": code, "message": message}})])
}

/// What the shim's last run wrote for the case `name`, normalised as below.
fn golden(name: &str) -> Vec<Value> {
    let slug: String = name.chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect();
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/acp/parity").join(format!("{slug}.json"));
    let text = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
    serde_json::from_str(&text).unwrap()
}

/// The turn through the core's open and the decoder, projected.
async fn core_events(steps: Vec<Value>) -> Vec<ChatEvent> {
    let rig = Rig::new();
    let env = rig.env(steps);
    let mut o = open(&env, rig.params(false, "append"), refuse_all_permissions()).await.map_err(|e| e.text).unwrap();
    let mut dec = AcpDecoder::new(vec!["cc_conductor".to_string()]);
    let mut events = dec.begin_turn();
    let reply = {
        let fut = o.client.prompt_blocks(&o.agy_session_id, vec![json!({"type": "text", "text": "go"})]);
        tokio::pin!(fut);
        loop {
            tokio::select! {
                biased;
                r = &mut fut => break r,
                Some(u) = o.updates.recv() => events.extend(dec.update(u)),
            }
        }
    };
    while let Ok(u) = o.updates.try_recv() {
        events.extend(dec.update(u));
    }
    events.extend(dec.finish_turn(reply, 0));
    o.client.kill().await;
    project_all(&events)
}

/// The events as comparable JSON: nothing the two drivers legitimately differ in.
fn norm(events: &[ChatEvent]) -> Vec<Value> {
    let mut ids: HashMap<String, String> = HashMap::new();
    events
        .iter()
        .filter(|e| !matches!(e, ChatEvent::SessionStarted { .. }))
        // A Claude stream-json tool result travels in a user line, which the parser also reports as
        // a blank user message (`dashboard_digest::is_blank_user` skips it). ACP has no such line,
        // so only the shim's side had the blank one (the goldens were frozen without it); a user
        // message with content still counts.
        .filter(|e| !matches!(e, ChatEvent::UserMessage { content, .. } if content.is_empty()))
        .map(|e| {
            let mut v = serde_json::to_value(e).unwrap();
            walk(&mut v, &mut ids);
            v
        })
        .collect()
}

fn walk(v: &mut Value, ids: &mut HashMap<String, String>) {
    match v {
        Value::Object(m) => {
            for (k, x) in m.iter_mut() {
                let lower = k.to_lowercase();
                if lower.contains("timestamp") || lower == "durationms" || lower == "duration_ms" {
                    *x = json!(0);
                } else if matches!(lower.as_str(), "id" | "toolu" | "tooluseid" | "tool_use_id") && x.as_str().is_some_and(|s| s.starts_with("toolu_")) {
                    let key = x.as_str().unwrap().to_string();
                    let n = ids.len();
                    *x = json!(ids.entry(key).or_insert_with(|| format!("T{n}")).clone());
                } else if k == "body" && x.as_str().is_some_and(|s| s.contains("resetsAt")) {
                    let mut info: Value = serde_json::from_str(x.as_str().unwrap()).unwrap();
                    info["resetsAt"] = json!(0);
                    *x = json!(info.to_string());
                } else {
                    walk(x, ids);
                }
            }
        }
        Value::Array(a) => a.iter_mut().for_each(|x| walk(x, ids)),
        _ => {}
    }
}

async fn assert_same(name: &str, steps: Vec<Value>) -> Vec<Value> {
    let shim = golden(name);
    let core = norm(&core_events(steps).await);
    assert!(!shim.is_empty(), "{name}: the shim's frozen events are empty, the pin is vacuous");
    assert_eq!(core, shim, "{name}: the core's events differ from the shim's");
    core
}

fn kinds(events: &[Value]) -> Vec<String> {
    events.iter().map(|e| e["type"].as_str().unwrap_or("?").to_string()).collect()
}

// ---- the S1c1 fixtures --------------------------------------------------------------

#[tokio::test]
async fn every_s1c1_fixture_projects_to_the_events_the_shim_wrote() {
    let cases = [
        ("execute", EXECUTE, "Bash"),
        ("execute denied", EXECUTE_DENIED, "Bash"),
        ("write", WRITE, "Write"),
        ("edit", EDIT, "Edit"),
        ("read", READ, "Read"),
        ("search", SEARCH, "WebSearch"),
        ("mcp", MCP, "mcp__probe__probe_echo"),
        // agy's own ask tool is not mapped to a card (S1-0 check 5): it keeps its title.
        ("ask_question", ASK, "Run ask_question"),
    ];
    for (name, fixture, tool) in cases {
        let events = assert_same(name, prompt_ok(ops(fixture))).await;
        let uses: Vec<&str> = events.iter().filter(|e| e["type"] == "tool_use").map(|e| e["tool_name"].as_str().unwrap()).collect();
        assert_eq!(uses, [tool], "{name}: {events:?}");
        let k = kinds(&events);
        assert!(k.iter().any(|t| t == "tool_result"), "{name}: a result pairs the call: {k:?}");
    }
}

#[tokio::test]
async fn a_turn_that_says_something_before_and_after_a_tool_matches_too() {
    let mut turn = vec![chunk("Let me check. "), update(json!({"sessionUpdate": "usage_update", "used": 1234, "size": 1048576}))];
    turn.extend(ops(EXECUTE));
    turn.push(chunk("All "));
    turn.push(chunk("done."));
    let events = assert_same("text, tool, text", prompt_ok(turn)).await;
    // Two text blocks (the ordinal moved at the tool), then the turn's closing text.
    let blocks: Vec<u64> = events.iter().filter_map(|e| e["block"].as_u64()).collect();
    assert!(blocks.windows(2).any(|w| w[1] > w[0]), "the block ordinal moves at the tool call: {blocks:?}");
}

#[tokio::test]
async fn text_commands_thought_title_and_plan_updates_match() {
    let turn = vec![
        update(json!({"sessionUpdate": "available_commands_update", "availableCommands": [
            {"name": "/boost", "description": "Go faster", "input": {"hint": "what to speed up"}}, {"name": "goal"}, {"description": "no name"}]})),
        update(json!({"sessionUpdate": "agent_thought_chunk", "content": {"type": "text", "text": "thinking"}})),
        update(json!({"sessionUpdate": "session_info_update", "title": "A title"})),
        update(json!({"sessionUpdate": "plan", "entries": [{"content": "step", "priority": "high", "status": "pending"}]})),
        chunk("Hel"),
        chunk("lo"),
    ];
    assert_same("text and commands", prompt_ok(turn)).await;
}

#[tokio::test]
async fn a_call_that_never_ends_is_closed_with_an_error_result() {
    let first = ops(EXECUTE).into_iter().take(1).collect::<Vec<_>>();
    let events = assert_same("unended call", prompt_ok(first)).await;
    let text = serde_json::to_string(&events).unwrap();
    assert!(text.contains("No result was reported for this tool call."), "{text}");
}

#[tokio::test]
async fn failed_turns_end_in_the_same_error_text_and_block() {
    assert_same("transient", prompt_err(-32603, "Service unavailable, try again")).await;
    assert_same("other", prompt_err(-32603, "Something odd happened")).await;
    assert_same("signed out", prompt_err(-32000, "Authentication required")).await;
    let limit = assert_same("usage limit", prompt_err(-32603, "Quota exceeded, resets in 3h 20m")).await;
    let text = serde_json::to_string(&limit).unwrap();
    assert!(text.contains("rate_limit") && text.contains("Usage limit"), "the account block and the error text both arrive: {text}");
}

// ---- the decoder alone --------------------------------------------------------------

fn su(update: Update) -> SessionUpdate {
    SessionUpdate { session_id: "agy-1".into(), update }
}

fn call(id: &str, kind: &str, raw: Value) -> ToolCall {
    ToolCall {
        tool_call_id: id.into(),
        name: Some("run_command".into()),
        title: Some("echo".into()),
        kind: Some(kind.into()),
        status: None,
        raw_input: Some(raw),
        ..Default::default()
    }
}

#[test]
fn a_tool_call_keeps_claudes_name_and_input_and_a_fresh_id_per_turn() {
    let mut d = AcpDecoder::new(vec!["cc_conductor".into()]);
    let mut ids = Vec::new();
    for _ in 0..2 {
        d.begin_turn();
        let events = d.update(su(Update::ToolCall(call("call_1", "execute", json!({"CommandLine": "ls", "toolSummary": "List"})))));
        let CcpEvent::ToolCall(t) = &events[0] else { panic!("{events:?}") };
        assert_eq!(t.meta.conductor.tool_name, "Bash");
        assert_eq!(t.raw_input, json!({"command": "ls", "description": "List"}));
        assert_eq!(t.kind, crate::chat_core::event::ToolKind::Execute);
        ids.push(t.tool_call_id.clone());
        // agy's own id repeats in every turn; the result pairs with this turn's call.
        let mut done = call("call_1", "execute", Value::Null);
        done.status = Some(crate::harness::acp::wire::ToolStatus::Completed);
        let events = d.update(su(Update::ToolCallUpdate(done)));
        let CcpEvent::ToolCallUpdate(r) = &events[0] else { panic!("{events:?}") };
        assert_eq!(r.tool_call_id, *ids.last().unwrap());
    }
    assert_ne!(ids[0], ids[1], "a repeated agy id must not collide across turns");
}

#[test]
fn a_mode_other_than_default_is_remembered_once() {
    let mut d = AcpDecoder::new(vec![]);
    d.update(su(Update::CurrentModeUpdate { mode_id: "default".into() }));
    assert_eq!(d.take_mode_drift(), None);
    d.update(su(Update::CurrentModeUpdate { mode_id: "accept-edits".into() }));
    d.update(su(Update::CurrentModeUpdate { mode_id: "plan".into() }));
    // The latest one wins, as the shim's `mode_drift` does.
    assert_eq!(d.take_mode_drift().as_deref(), Some("plan"));
    assert_eq!(d.take_mode_drift(), None);
    // A mode option with no readable value is not `default` either.
    let unreadable: ConfigOption = serde_json::from_value(json!({"id": "mode"})).unwrap();
    let events = d.update(su(Update::ConfigOptionUpdate { config_options: vec![unreadable] }));
    assert!(matches!(events[0], CcpEvent::ConfigOptionUpdate { .. }));
    assert_eq!(d.take_mode_drift().as_deref(), Some("unknown"));
    let fine: ConfigOption = serde_json::from_value(json!({"id": "mode", "currentValue": "default"})).unwrap();
    d.update(su(Update::ConfigOptionUpdate { config_options: vec![fine] }));
    assert_eq!(d.take_mode_drift(), None);
}

#[test]
fn the_command_list_equals_the_shims_cut() {
    let raw = vec![
        json!({"name": "/boost", "description": "Go faster", "input": {"hint": "what to speed up"}}),
        json!({"name": "goal"}),
        json!({"description": "no name"}),
    ];
    let mut d = AcpDecoder::new(vec![]);
    let events = d.update(su(Update::AvailableCommands { commands: raw.clone() }));
    let CcpEvent::AvailableCommandsUpdate { available_commands } = &events[0] else { panic!("{events:?}") };
    // What the shim's `commands_line` wrote for the same list.
    let shims = json!([
        {"name": "boost", "description": "Go faster", "args": "what to speed up"},
        {"name": "goal", "description": "", "args": null},
    ]);
    assert_eq!(available_commands, &shims);
}

/// The fixture's op that ends its call (completed or failed).
fn ended_op(ops: &[Value]) -> Value {
    ops.iter().rev().find(|o| matches!(o["update"]["status"].as_str(), Some("completed" | "failed"))).expect("the fixture ends its call").clone()
}

/// agy may still report on a call after its turn ended (a late result). That turn's calls are
/// closed, so the update draws nothing in the next one.
#[test]
fn a_late_update_for_a_call_of_an_earlier_turn_draws_nothing() {
    let ask = ops(ASK);
    let first = Update::from_value(&ask.iter().find(|o| o["update"]["sessionUpdate"] == "tool_call").unwrap()["update"]);
    let last = Update::from_value(&ended_op(&ask)["update"]);
    let mut d = AcpDecoder::new(vec![]);
    d.begin_turn();
    assert!(!d.update(su(first)).is_empty());
    d.finish_turn(Ok(PromptResult { stop_reason: AcpStop::EndTurn, usage: None }), 1);
    d.begin_turn();
    let late = d.update(su(last));
    assert!(late.is_empty(), "{late:?}");
}

/// Only the first end of a call is its result: a repeated completion is not a second card.
#[test]
fn only_the_first_end_of_a_call_is_a_result() {
    let mut steps = ops(EXECUTE);
    steps.push(ended_op(&steps));
    let mut d = AcpDecoder::new(vec![]);
    d.begin_turn();
    let events: Vec<CcpEvent> = steps.iter().flat_map(|op| d.update(su(Update::from_value(&op["update"])))).collect();
    let calls = events.iter().filter(|e| matches!(e, CcpEvent::ToolCall(_))).count();
    let ends = events
        .iter()
        .filter(|e| matches!(e, CcpEvent::ToolCallUpdate(u) if matches!(u.status, crate::chat_core::event::ToolStatus::Completed | crate::chat_core::event::ToolStatus::Failed)))
        .count();
    assert_eq!((calls, ends), (1, 1), "{events:?}");
}

#[test]
fn a_usage_limit_on_a_claude_or_gpt_model_blocks_no_account() {
    const NOW: i64 = 1_800_000_000;
    let e = AcpError::new(AcpErrorKind::UsageLimit { reset: Some("in 3h 20m".into()) }, "quota");
    let events = AcpDecoder::new(vec![]).for_model(Some("claude-sonnet-4-5")).finish_turn_at(Err(e.clone()), 5, NOW * 1000);
    assert!(!events.iter().any(|ev| matches!(ev, CcpEvent::RateLimit { .. })), "{events:?}");
    assert!(matches!(&events[0], CcpEvent::TurnEnd(end) if end.is_error), "{events:?}");
    let gemini = AcpDecoder::new(vec![]).for_model(Some("gemini-4-hydrogen")).finish_turn_at(Err(e), 5, NOW * 1000);
    assert!(matches!(&gemini[0], CcpEvent::RateLimit { .. }), "{gemini:?}");
}

#[test]
fn a_usage_limit_with_a_readable_reset_blocks_the_account_like_the_shims_event() {
    const NOW: i64 = 1_800_000_000;
    let e = AcpError::new(AcpErrorKind::UsageLimit { reset: Some("in 3h 20m".into()) }, "quota");
    let events = AcpDecoder::new(vec![]).finish_turn_at(Err(e.clone()), 5, NOW * 1000);
    let CcpEvent::RateLimit { info, resets_at } = &events[0] else { panic!("{events:?}") };
    assert_eq!(*resets_at, Some(NOW + 3 * 3600 + 20 * 60));
    // The `rate_limit_info` the shim's `quota_event` wrote for the same error.
    assert_eq!(info, &json!({"status": "rejected", "rateLimitType": "five_hour", "resetsAt": NOW + 3 * 3600 + 20 * 60}));
    let weekly = AcpError::new(AcpErrorKind::UsageLimit { reset: Some("in 4 days, 7 hours".into()) }, "quota");
    let CcpEvent::RateLimit { info, .. } = &AcpDecoder::new(vec![]).finish_turn_at(Err(weekly), 5, NOW * 1000)[0] else { panic!() };
    assert_eq!(info["rateLimitType"], "seven_day");
    let CcpEvent::TurnEnd(end) = &events[1] else { panic!("{events:?}") };
    assert!(end.is_error && !end.ok_stated);
    assert!(end.result_text.contains("Usage limit"), "{}", end.result_text);
    // A reset that does not read, or any other error, blocks nothing.
    for kind in [
        AcpErrorKind::UsageLimit { reset: Some("soon".into()) },
        AcpErrorKind::UsageLimit { reset: Some("at 14:00".into()) },
        AcpErrorKind::UsageLimit { reset: Some("2001-01-01T00:00:00Z".into()) },
        AcpErrorKind::UsageLimit { reset: None },
        AcpErrorKind::Other,
    ] {
        let events = AcpDecoder::new(vec![]).finish_turn_at(Err(AcpError::new(kind, "x")), 5, NOW * 1000);
        assert!(matches!(events.as_slice(), [CcpEvent::TurnEnd(_)]), "{events:?}");
    }
}

#[test]
fn a_turn_end_carries_the_usage_split_the_stop_reason_and_the_text_after_the_last_call() {
    let mut d = AcpDecoder::new(vec![]);
    d.begin_turn();
    d.update(su(Update::AgentMessageChunk(ContentBlock::Text("before".into()))));
    d.update(su(Update::ToolCall(call("c", "execute", json!({"CommandLine": "ls"})))));
    d.update(su(Update::AgentMessageChunk(ContentBlock::Text("after".into()))));
    let usage = crate::harness::acp::wire::Usage {
        input_tokens: Some(7),
        output_tokens: Some(3),
        cached_read_tokens: Some(5),
        cached_write_tokens: Some(2),
        ..Default::default()
    };
    let events = d.finish_turn(Ok(PromptResult { stop_reason: AcpStop::Cancelled, usage: Some(usage) }), 40);
    // The open call is closed first, then the end.
    let [CcpEvent::ToolCallUpdate(closed), CcpEvent::TurnEnd(end)] = events.as_slice() else { panic!("{events:?}") };
    assert_eq!(closed.status, crate::chat_core::event::ToolStatus::Failed);
    assert_eq!(end.result_text, "after");
    assert_eq!(end.stop_reason, crate::chat_core::ext::StopReason::Cancelled);
    assert_eq!((end.usage.input, end.usage.output, end.usage.cache_creation, end.usage.cache_read), (7, 3, 2, 5));
    assert!(!end.is_error && end.ok_stated && end.error_kind.is_none() && !end.has_thinking);
    assert_eq!(end.duration_ms, 40);
}

#[test]
fn an_error_end_reads_its_kind_from_its_text_like_a_claude_result_line() {
    use crate::chat_core::ext::ErrorKind;
    let kind = |k: AcpErrorKind, m: &str| match &AcpDecoder::new(vec![]).finish_turn(Err(AcpError::new(k, m)), 1)[0] {
        CcpEvent::TurnEnd(e) => e.error_kind.clone(),
        other => panic!("{other:?}"),
    };
    assert_eq!(kind(AcpErrorKind::Transient, "service unavailable"), Some(ErrorKind::Transient));
    assert_eq!(kind(AcpErrorKind::AuthRequired, "x"), Some(ErrorKind::Auth));
    assert_eq!(kind(AcpErrorKind::Other, "boom"), Some(ErrorKind::Other));
}

// ---- MCP servers and the system prompt ----------------------------------------------

#[test]
fn the_mcp_setup_hands_agy_stdio_servers_and_names_every_server_for_the_split() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("mcp.json");
    std::fs::write(
        &path,
        json!({"mcpServers": {
            "cc_conductor": {"command": "C:/app.exe", "args": ["--mcp-permission"], "env": {"CC_SESSION_ID": "s1"}},
            "claude_ai_Drive": {"type": "claudeai-proxy", "url": "https://d.example"},
            "mine": {"command": "node", "args": ["srv.js"]},
        }})
        .to_string(),
    )
    .unwrap();
    let own = own_env(|k| match k {
        "CC_DATA_DIR" => Some("D:/data".into()),
        "CC_DAEMON_INSTANCE" => Some(String::new()),
        _ => Some("ignored".into()),
    });
    assert_eq!(own, [("CC_DATA_DIR".to_string(), "D:/data".to_string())], "an empty value is not passed on");
    let setup = mcp_setup(Some(&path), &own);
    let mut servers: Vec<&str> = setup.servers.iter().map(|s| s.name.as_str()).collect();
    servers.sort();
    assert_eq!(servers, ["cc_conductor", "mine"], "a connector with no command is not a stdio server");
    let cc = setup.servers.iter().find(|s| s.name == "cc_conductor").unwrap();
    assert!(cc.env.iter().any(|e| e.name == "CC_DATA_DIR"), "only cc_conductor gets the daemon's own env");
    assert!(setup.servers.iter().find(|s| s.name == "mine").unwrap().env.is_empty());
    for n in ["cc_conductor", "mine", "claude_ai_Drive"] {
        assert!(setup.names.iter().any(|x| x == n), "{n} in {:?}", setup.names);
    }
    let none = mcp_setup(None, &[]);
    assert!(none.servers.is_empty() && none.names == ["cc_conductor"]);
}

#[test]
fn the_system_prompt_is_the_shims_rules_then_the_daemons_text_then_the_harness_note() {
    let home = tempfile::tempdir().unwrap();
    let cfg = tempfile::tempdir().unwrap();
    let cwd = tempfile::tempdir().unwrap();
    std::fs::write(cfg.path().join("CLAUDE.md"), "Be terse.").unwrap();
    std::fs::write(cwd.path().join("CLAUDE.md"), "Project rule.").unwrap();
    let got = system_prompt(home.path(), cfg.path(), cwd.path(), Some("The daemon says hi."), "Hooks refuse X.");
    let rules = [crate::harness::shim::rules_text::build(home.path(), cfg.path(), cwd.path()), "Hooks refuse X.".to_string()].join("\n\n");
    assert_eq!(got, system_append(&rules, Some("The daemon says hi.")));
    let at = |needle: &str| got.find(needle).unwrap_or_else(|| panic!("{needle} missing in {got}"));
    assert!(at("Be terse.") < at("Project rule.") && at("Project rule.") < at("Hooks refuse X.") && at("Hooks refuse X.") < at("The daemon says hi.") && at("The daemon says hi.") < at("ask_user_question"));
    // Nothing to say leaves the harness note alone.
    let plain = system_prompt(home.path(), tempfile::tempdir().unwrap().path(), tempfile::tempdir().unwrap().path(), None, "");
    assert_eq!(plain, system_append("", None));
}
