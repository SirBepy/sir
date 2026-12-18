//! Round S1c1: agy's tool calls as Claude's tool lines. The ops of each test
//! are the real `session/update` lines of the S1-0 fixtures
//! (`src-tauri/tests/fixtures/acp/`), fed through the shim and read back
//! through the daemon's own parser and the history reader. Declared inside
//! `tests.rs` (`#[path]`) to share its rig.

use serde_json::{json, Value};

use super::*;
use crate::harness::acp::wire::ToolCall;
use crate::harness::shim::tools;
use crate::types::chat::ContentBlock as ChatBlock;

const EXECUTE: &str = include_str!("../../../tests/fixtures/acp/execute-run_command.jsonl");
const EXECUTE_DENIED: &str = include_str!("../../../tests/fixtures/acp/execute-run_command-denied.jsonl");
const WRITE: &str = include_str!("../../../tests/fixtures/acp/edit-write_file.jsonl");
const EDIT: &str = include_str!("../../../tests/fixtures/acp/edit-edit_file.jsonl");
const READ: &str = include_str!("../../../tests/fixtures/acp/read-read_file-in-workspace.jsonl");
const SEARCH: &str = include_str!("../../../tests/fixtures/acp/search-search_web.jsonl");
const MCP: &str = include_str!("../../../tests/fixtures/acp/mcp-mcp_probe_probe_echo.jsonl");
const ASK: &str = include_str!("../../../tests/fixtures/acp/other-ask_question.jsonl");

/// The agent's `session/update` lines of a fixture, as fake-agent ops.
fn ops(fixture: &str) -> Vec<Value> {
    fixture
        .lines()
        .map(|l| serde_json::from_str::<Value>(l).unwrap())
        .filter(|l| l["dir"] == "in" && l["msg"]["method"] == "session/update")
        .map(|l| json!({"op": "update", "update": l["msg"]["params"]["update"].clone()}))
        .collect()
}

fn update(v: Value) -> Value {
    json!({"op": "update", "update": v})
}

async fn run_ops(rig: &Rig, args: ShimArgs, ops: Vec<Value>) -> Vec<Value> {
    let mut steps = new_steps(&rig.cwd_str());
    steps.push(prompt_step("go", ops, end_turn()));
    let (code, lines) = rig.run(args, json!(steps), &[&user("go")]).await;
    assert_eq!(code, 0, "{lines:?}");
    lines
}

#[derive(Debug, PartialEq)]
struct Use {
    id: String,
    name: String,
    input: Value,
}

#[derive(Debug, PartialEq)]
struct Res {
    id: String,
    text: String,
    is_error: bool,
}

fn uses(events: &[ChatEvent]) -> Vec<Use> {
    events
        .iter()
        .filter_map(|e| match e {
            ChatEvent::ToolUse { id, tool_name, input, .. } => Some(Use { id: id.clone(), name: tool_name.clone(), input: input.clone() }),
            _ => None,
        })
        .collect()
}

fn tool_results(events: &[ChatEvent]) -> Vec<Res> {
    events
        .iter()
        .filter_map(|e| match e {
            ChatEvent::ToolResult { tool_use_id, output: ChatBlock::Text { text }, is_error, .. } => {
                Some(Res { id: tool_use_id.clone(), text: text.clone(), is_error: *is_error })
            }
            _ => None,
        })
        .collect()
}

// ---- each tool kind --------------------------------------------------------------

/// The fixtures' own calls come out with Claude's tool names and input shapes,
/// and the result is paired to its call by id.
#[tokio::test]
async fn each_tool_kind_parses_into_a_claude_tool_use_and_tool_result() {
    let cases: Vec<(&str, &str, Value, &str, bool)> = vec![
        (
            EXECUTE,
            "Bash",
            json!({"command": "echo hello-s10", "description": "Echo hello-s10 first time"}),
            "hello-s10",
            false,
        ),
        (EXECUTE_DENIED, "Bash", json!({"command": "echo denied-probe", "description": "Echo denied-probe test"}), "denied permission", true),
        (WRITE, "Write", json!({"file_path": "C:/proj/made.txt", "content": "hi"}), "has been written", false),
        (EDIT, "Edit", json!({"file_path": "C:/proj/made.txt", "old_string": "hi", "new_string": "bye"}), "has been updated", false),
        (READ, "Read", json!({"file_path": "C:/proj/notes.txt"}), "Read C:/proj/notes.txt", false),
        (SEARCH, "WebSearch", json!({"query": "agent client protocol zed"}), "Done.", false),
        (MCP, "mcp__probe__probe_echo", json!({"text": "hello"}), "Done.", false),
        // agy's own ask tool is not mapped to a card (S1-0 check 5): it keeps its title.
        (ASK, "Run ask_question", json!({"questions": [{"is_multi_select": false, "options": ["red", "blue"], "question": "Which colour do you prefer?"}]}), "Done.", false),
    ];
    for (fixture, name, input, result_has, is_error) in cases {
        let rig = Rig::new();
        let lines = run_ops(&rig, new_args(), ops(fixture)).await;
        let events = parse(&lines);
        let u = uses(&events);
        let r = tool_results(&events);
        assert_eq!(u.len(), 1, "{name}: {lines:?}");
        assert_eq!((u[0].name.as_str(), &u[0].input), (name, &input), "{lines:?}");
        assert_eq!(r.len(), 1, "{name}: one result per call: {r:?}");
        assert_eq!(r[0].id, u[0].id, "{name}: the result answers its own call");
        assert_eq!(r[0].is_error, is_error, "{name}: {r:?}");
        assert!(r[0].text.contains(result_has), "{name}: {:?}", r[0].text);
    }
}

/// A command's output text is the result text, as agy wrote it.
#[tokio::test]
async fn a_command_result_carries_agys_output_text() {
    let rig = Rig::new();
    let lines = run_ops(&rig, new_args(), ops(EXECUTE)).await;
    let r = tool_results(&parse(&lines));
    assert!(r[0].text.contains("Command exited with code 0") && r[0].text.contains("hello-s10"), "{r:?}");
}

/// A turn that opens with a tool call has no text delta: it still starts with
/// `message_start`, so the pump goes busy before the tool row arrives.
#[tokio::test]
async fn a_tool_first_turn_goes_busy_before_its_tool_row() {
    let rig = Rig::new();
    let lines = run_ops(&rig, new_args(), ops(EXECUTE)).await;
    assert_eq!(lines[1]["event"]["type"], "message_start", "{lines:?}");
    let mut ctx = ParserContext::new_live();
    // The pump goes busy on the first stream_event; that must already have been
    // fed when the ToolUse event comes out (the tool row rides an assistant line).
    let (mut busy, mut busy_at_tool) = (false, None);
    for l in &lines {
        let events = ctx.feed(format!("{l}\n").as_bytes());
        busy |= ctx.take_stream_event_seen();
        if events.iter().any(|e| matches!(e, ChatEvent::ToolUse { .. })) {
            busy_at_tool = Some(busy);
        }
    }
    assert_eq!(busy_at_tool, Some(true), "no stream_event before the tool row: {lines:?}");
}

// ---- transcript -------------------------------------------------------------------

/// The transcript holds the same rows, in order, as stdout, and history reads
/// them back as the same tool use and result.
#[tokio::test]
async fn the_transcript_holds_the_same_tool_rows_as_stdout() {
    let rig = Rig::new();
    let lines = run_ops(&rig, new_args(), ops(EDIT)).await;
    let text = std::fs::read_to_string(rig.transcript_path("sess-1")).unwrap();
    let rows: Vec<Value> = text.lines().map(|l| serde_json::from_str(l).unwrap()).collect();
    let kinds: Vec<String> = rows
        .iter()
        .map(|r| format!("{}:{}", r["type"].as_str().unwrap(), r["message"]["content"][0]["type"].as_str().unwrap_or("text")))
        .collect();
    assert_eq!(kinds, ["user:text", "assistant:tool_use", "user:tool_result"], "{text}");
    let stdout_use = lines.iter().find(|l| l["type"] == "assistant").unwrap();
    let stdout_res = lines.iter().find(|l| l["type"] == "user").unwrap();
    assert_eq!(rows[1]["message"], stdout_use["message"]);
    assert_eq!(rows[2]["message"], stdout_res["message"]);

    let page = read_page(&rig.transcript_path("sess-1"), None, 50).unwrap();
    let u = uses(&page.events);
    let r = tool_results(&page.events);
    assert_eq!((u.len(), r.len()), (1, 1), "{:?}", page.events);
    assert_eq!(u[0].name, "Edit");
    assert_eq!(r[0].id, u[0].id);
}

/// Text said before a tool call is its own assistant line, so the transcript
/// keeps the order the user saw; the result line carries only the text after
/// the last tool call.
#[tokio::test]
async fn text_before_and_after_a_tool_call_keeps_its_order() {
    let rig = Rig::new();
    let mut o = vec![chunk("Let me look. ")];
    o.extend(ops(READ));
    o.push(chunk("It says hi."));
    let lines = run_ops(&rig, new_args(), o).await;
    let order: Vec<String> = lines
        .iter()
        .skip(1)
        .map(|l| match l["type"].as_str().unwrap() {
            "result" => "result".to_string(),
            "stream_event" => format!("event:{}", l["event"]["type"].as_str().unwrap()),
            t => format!("{t}:{}", l["message"]["content"][0]["type"].as_str().unwrap()),
        })
        .collect();
    // A text block closes before its tool row, and the stream ends (message_stop)
    // before the last text's line and the result.
    assert_eq!(
        order,
        [
            "event:message_start",
            "event:content_block_start",
            "event:content_block_delta",
            "event:content_block_stop",
            "assistant:text",
            "assistant:tool_use",
            "user:tool_result",
            "event:content_block_start",
            "event:content_block_delta",
            "event:content_block_stop",
            "event:message_stop",
            "assistant:text",
            "result"
        ],
        "{lines:?}"
    );
    let texts: Vec<&str> = lines.iter().filter(|l| l["type"] == "assistant").filter_map(|l| l["message"]["content"][0]["text"].as_str()).collect();
    assert_eq!(texts, ["Let me look. ", "It says hi."]);
    assert_eq!(results(&lines)[0]["result"], "It says hi.");
    let transcript = std::fs::read_to_string(rig.transcript_path("sess-1")).unwrap();
    assert_eq!(transcript.lines().count(), 5, "user, text, tool_use, tool_result, text: {transcript}");
}

// ---- ids and lifetimes ---------------------------------------------------------------

/// agy's `toolCallId` repeats per process (`call_1` in every fixture); a
/// transcript pairs by id alone, so each call gets its own Claude-style id.
#[tokio::test]
async fn a_repeated_agy_call_id_gets_a_fresh_id_each_turn() {
    let rig = Rig::new();
    let mut steps = new_steps(&rig.cwd_str());
    steps.push(prompt_step("one", ops(READ), end_turn()));
    steps.push(prompt_step("two", ops(READ), end_turn()));
    let (code, lines) = rig.run(new_args(), json!(steps), &[&user("one"), &user("two")]).await;
    assert_eq!(code, 0, "{lines:?}");
    let events = parse(&lines);
    let (u, r) = (uses(&events), tool_results(&events));
    assert_eq!((u.len(), r.len()), (2, 2));
    assert_ne!(u[0].id, u[1].id, "call_1 twice must not be one id");
    assert!(u[0].id.starts_with("toolu_"), "{}", u[0].id);
    assert_eq!((&r[0].id, &r[1].id), (&u[0].id, &u[1].id));
}

/// A call that never ends in its turn (agy cancelled or died around it) gets an
/// error result at the turn's end, so no card spins forever.
#[tokio::test]
async fn a_call_that_never_ended_is_closed_with_an_error_result() {
    let rig = Rig::new();
    let first_only: Vec<Value> = ops(EXECUTE).into_iter().take(1).collect();
    let lines = run_ops(&rig, new_args(), first_only).await;
    let events = parse(&lines);
    let (u, r) = (uses(&events), tool_results(&events));
    assert_eq!(u.len(), 1);
    assert_eq!(r.len(), 1, "{lines:?}");
    assert!(r[0].is_error && r[0].id == u[0].id && r[0].text.contains("No result"), "{r:?}");
}

/// `ask_question` completes on the NEXT turn's first updates (S1-0 check 5):
/// that update names a call this turn never saw and must not draw a card.
#[tokio::test]
async fn a_late_update_for_a_call_of_an_earlier_turn_is_dropped() {
    let rig = Rig::new();
    let mut steps = new_steps(&rig.cwd_str());
    steps.push(prompt_step("one", ops(ASK).into_iter().take(1).collect(), end_turn()));
    let late = ops(ASK).into_iter().last().unwrap();
    steps.push(prompt_step("two", vec![late, chunk("ok")], end_turn()));
    let (code, lines) = rig.run(new_args(), json!(steps), &[&user("one"), &user("two")]).await;
    assert_eq!(code, 0, "{lines:?}");
    let events = parse(&lines);
    assert_eq!(uses(&events).len(), 1, "no second tool row");
    let r = tool_results(&events);
    assert_eq!(r.len(), 1, "only turn one's synthesized close: {r:?}");
}

/// agy sends several updates per call (`pending`, `in_progress`, `completed`);
/// only the end of a call is a result, and only once.
#[tokio::test]
async fn only_the_first_end_of_a_call_is_a_result() {
    let rig = Rig::new();
    let mut o = ops(EXECUTE);
    o.push(o.last().unwrap().clone());
    let lines = run_ops(&rig, new_args(), o).await;
    let events = parse(&lines);
    assert_eq!((uses(&events).len(), tool_results(&events).len()), (1, 1));
}

// ---- the mapping on its own -------------------------------------------------------------

fn call(v: Value) -> ToolCall {
    ToolCall::from_value(&v)
}

fn servers() -> Vec<String> {
    tools::server_names(None)
}

/// An edit's strings come from `rawInput` (present on the first line), and the
/// diff of a later update is the fallback.
#[test]
fn an_edit_reads_its_strings_from_raw_input_then_from_the_diff() {
    let from_diff_with_old = call(json!({"toolCallId": "c", "kind": "edit", "name": "edit_file", "title": "File a.rs",
        "content": [{"type": "diff", "path": "/C:/p/a.rs", "newText": "N", "oldText": "O"}]}));
    let m = tools::map_call(&from_diff_with_old, &servers());
    assert_eq!((m.name.as_str(), &m.input), ("Edit", &json!({"file_path": "C:/p/a.rs", "old_string": "O", "new_string": "N"})));
    let from_diff_new_file = call(json!({"toolCallId": "c", "kind": "edit", "name": "write_file",
        "content": [{"type": "diff", "path": "C:\\p\\b.rs", "newText": "BODY"}]}));
    let m = tools::map_call(&from_diff_new_file, &servers());
    assert_eq!((m.name.as_str(), &m.input), ("Write", &json!({"file_path": "C:/p/b.rs", "content": "BODY"})));
    // An empty replacement is a deletion, still an Edit.
    let delete = call(json!({"toolCallId": "c", "kind": "edit", "rawInput": {"Path": "C:\\p\\a.rs", "Target": "gone", "Replacement": ""}}));
    let m = tools::map_call(&delete, &servers());
    assert_eq!((m.name.as_str(), &m.input), ("Edit", &json!({"file_path": "C:/p/a.rs", "old_string": "gone", "new_string": ""})));
}

/// agy 1.5.18 has no grep, glob or fetch tool (S1-0 check 8): these inputs are
/// hand-written, so only the mapping is pinned, not agy's field names.
#[test]
fn search_and_fetch_kinds_map_to_grep_glob_and_web_fetch() {
    let grep = tools::map_call(&call(json!({"toolCallId": "c", "kind": "search", "name": "grep_search", "rawInput": {"Query": "TODO", "SearchPath": "C:\\p\\src"}})), &servers());
    assert_eq!((grep.name.as_str(), &grep.input), ("Grep", &json!({"pattern": "TODO", "path": "C:/p/src"})));
    let glob = tools::map_call(&call(json!({"toolCallId": "c", "kind": "search", "name": "find_by_name", "rawInput": {"Pattern": "*.rs"}})), &servers());
    assert_eq!((glob.name.as_str(), &glob.input), ("Glob", &json!({"pattern": "*.rs"})));
    let fetch = tools::map_call(&call(json!({"toolCallId": "c", "kind": "fetch", "name": "read_url", "rawInput": {"Url": "https://example.com"}})), &servers());
    assert_eq!((fetch.name.as_str(), &fetch.input), ("WebFetch", &json!({"url": "https://example.com", "prompt": ""})));
}

/// A tool agy has that Claude does not keeps its own title, with agy's own
/// summary sentence taken out of the input.
#[test]
fn an_unknown_tool_keeps_its_title_and_loses_the_summary_sentence() {
    let m = tools::map_call(&call(json!({"toolCallId": "c", "kind": "other", "name": "manage_task", "title": "Run manage_task",
        "rawInput": {"Action": "add", "toolSummary": "Adds a task"}})), &servers());
    assert_eq!((m.name.as_str(), &m.input), ("Run manage_task", &json!({"Action": "add"})));
}

/// The newer proxy form lands on the same Claude name, with the tool's own arguments.
#[test]
fn the_call_mcp_tool_proxy_maps_to_the_claude_mcp_name() {
    let m = tools::map_call(
        &call(json!({"toolCallId": "c", "kind": "other", "name": "call_mcp_tool", "title": "MCP Tool ask_user_question",
            "rawInput": {"ServerName": "cc_conductor", "ToolName": "ask_user_question", "Arguments": {"questions": []}}})),
        &servers(),
    );
    assert_eq!((m.name.as_str(), &m.input), ("mcp__cc_conductor__ask_user_question", &json!({"questions": []})));
}

/// A server name with an underscore splits right only because the shim knows
/// the servers it handed to agy (the `--mcp-config` keys).
#[tokio::test]
async fn an_mcp_server_from_the_config_file_splits_its_tool_name_correctly() {
    let rig = Rig::new();
    let cfg = rig.cfg.path().join("mcp.json");
    std::fs::write(&cfg, json!({"mcpServers": {"my_srv": {"command": "x"}}}).to_string()).unwrap();
    let args = ShimArgs { mcp_config: Some(cfg), ..new_args() };
    let tool = update(json!({"sessionUpdate": "tool_call", "toolCallId": "c1", "name": "mcp_my_srv_do_it", "kind": "other",
        "title": "Run mcp_my_srv_do_it", "status": "in_progress", "rawInput": {"a": 1, "toolSummary": "s"}}));
    // The config's server is handed to agy too (S1c2), so this session/new carries it.
    let mut steps = init_steps();
    steps.push(json!({"expect": "session/new", "expect_params": {"mcpServers": [{"name": "my_srv", "command": "x"}]},
        "reply": {"sessionId": "agy-1", "configOptions": config_options()}}));
    steps.extend(set_steps());
    steps.push(prompt_step("go", vec![tool], end_turn()));
    let (code, lines) = rig.run(args, json!(steps), &[&user("go")]).await;
    assert_eq!(code, 0, "{lines:?}");
    let u = uses(&parse(&lines));
    assert_eq!((u[0].name.as_str(), &u[0].input), ("mcp__my_srv__do_it", &json!({"a": 1})));
}

/// A denied call's `rawOutput` is a bare string with no content block beside
/// it; that string is the result text, not "The tool call failed.".
#[test]
fn a_plain_string_raw_output_is_the_result_text() {
    let denied = call(json!({"toolCallId": "c", "status": "failed", "kind": "execute", "rawOutput": "The user denied permission for this action."}));
    let m = tools::Mapped { name: "Bash".into(), input: Value::Null };
    assert_eq!(tools::result_text(&denied, &m), "The user denied permission for this action.");
}

/// A result with no text anywhere says what ran, never an empty card.
#[test]
fn a_result_without_text_says_what_ran() {
    let done = call(json!({"toolCallId": "c", "status": "completed", "kind": "other"}));
    let failed = call(json!({"toolCallId": "c", "status": "failed", "kind": "other"}));
    let m = tools::Mapped { name: "x".into(), input: Value::Null };
    assert_eq!(tools::result_text(&done, &m), "Done.");
    assert_eq!(tools::result_text(&failed, &m), "The tool call failed.");
    // A text content block is used when rawOutput holds none.
    let with_content = call(json!({"toolCallId": "c", "status": "completed",
        "content": [{"type": "content", "content": {"type": "text", "text": "from content"}}]}));
    assert_eq!(tools::result_text(&with_content, &m), "from content");
}
