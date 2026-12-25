//! The library parts on their own: the tool mapping and result texts, the error texts, the quota
//! pool test, the harness note, and the subscription-only scan of the adapter's sources. What a
//! whole chat does with them is pinned on the core (`chat_core::drivers::acp`).

use std::path::{Path, PathBuf};

use serde_json::{json, Value};

use super::{error_text, is_login_expired_result, tools, AUTH_REQUIRED_TEXT, HARNESS_NOTE};
use crate::harness::acp::wire::ToolCall;
use crate::harness::acp::{AcpError, AcpErrorKind};

// ---- the tool mapping -------------------------------------------------------------------

fn call(v: Value) -> ToolCall {
    ToolCall::from_value(&v)
}

fn servers() -> Vec<String> {
    tools::server_names(None)
}

/// pc-2051: a built-in call that changes files is asked under a name the sub write guard
/// treats as a write, whatever it maps to, so a read-only Google sub cannot slip one past it.
#[test]
fn every_file_changing_call_is_asked_under_one_of_the_guards_write_tools() {
    use crate::daemon::hooks_server::subchat_write_guard::WRITE_TOOLS;
    let calls = [
        json!({"toolCallId": "c", "kind": "edit", "rawInput": {"Path": "C:\\p\\a.rs", "Target": "a", "Replacement": "b"}}),
        json!({"toolCallId": "c", "kind": "edit", "rawInput": {"Path": "C:\\p\\a.rs", "Content": "x"}}),
        json!({"toolCallId": "c", "kind": "delete", "title": "Delete a.rs"}),
        json!({"toolCallId": "c", "kind": "move", "title": "Move a.rs"}),
    ];
    for v in calls {
        let c = call(v);
        let m = tools::map_call(&c, &servers());
        let asked = tools::guard_name(&c, &m, &servers());
        assert!(WRITE_TOOLS.contains(&asked), "{:?} is asked as {asked}", c.kind);
    }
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

/// A server name with an underscore splits right only because the driver knows the servers it
/// handed to agy (the `--mcp-config` keys).
#[test]
fn an_mcp_server_from_the_config_file_splits_its_tool_name_correctly() {
    let dir = tempfile::tempdir().unwrap();
    let cfg = dir.path().join("mcp.json");
    std::fs::write(&cfg, json!({"mcpServers": {"my_srv": {"command": "x"}}}).to_string()).unwrap();
    let servers = tools::server_names(Some(cfg.as_path()));
    let m = tools::map_call(
        &call(json!({"toolCallId": "c1", "name": "mcp_my_srv_do_it", "kind": "other", "title": "Run mcp_my_srv_do_it",
            "status": "in_progress", "rawInput": {"a": 1, "toolSummary": "s"}})),
        &servers,
    );
    assert_eq!((m.name.as_str(), &m.input), ("mcp__my_srv__do_it", &json!({"a": 1})));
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

// ---- texts ------------------------------------------------------------------------------

#[test]
fn the_error_texts_match_what_net_retry_and_rate_limit_parse() {
    use crate::daemon::net_retry::classify::is_transient;
    let transient = error_text(&AcpError::new(AcpErrorKind::Transient, "service unavailable"));
    assert!(is_transient(&transient), "{transient}");
    // The agent's own words never turn a transient error into a permanent one.
    let tainted = error_text(&AcpError::new(AcpErrorKind::Transient, "network blip, permission to retry"));
    assert!(is_transient(&tainted), "{tainted}");
    let limit = error_text(&AcpError::new(AcpErrorKind::UsageLimit { reset: Some("in 3h".into()) }, "quota"));
    assert!(!is_transient(&limit) && limit.contains("in 3h"), "{limit}");
    assert!(error_text(&AcpError::new(AcpErrorKind::AuthRequired, "x")).contains("agy"));
    // The daemon tells the expired login from every other failure by this text (round G3a).
    let expired = json!({"type": "result", "is_error": true, "result": error_text(&AcpError::new(AcpErrorKind::AuthRequired, "x"))});
    assert!(is_login_expired_result(&expired.to_string()));
    for other in [
        json!({"type": "result", "is_error": false, "result": AUTH_REQUIRED_TEXT}),
        json!({"type": "result", "is_error": true, "result": limit}),
        json!({"type": "assistant", "is_error": true, "result": AUTH_REQUIRED_TEXT}),
    ] {
        assert!(!is_login_expired_result(&other.to_string()), "{other}");
    }
    assert!(!is_login_expired_result("not json"));
    // Only a network blip is retried: an agent's "connection timed out" inside
    // another kind of error must not turn it into one.
    for kind in [AcpErrorKind::Other, AcpErrorKind::Died] {
        let text = error_text(&AcpError::new(kind, "tool connection timed out"));
        assert!(!is_transient(&text), "{text}");
    }
}

#[test]
fn only_a_gemini_or_default_model_may_block_the_google_account() {
    use super::quota::model_blocks_account as blocks;
    assert!(blocks(None) && blocks(Some("")) && blocks(Some("  ")), "the account's default is a Gemini model");
    assert!(blocks(Some("default")) && blocks(Some("m-7f3a")), "the sentinel and an id that names nothing run the default");
    assert!(blocks(Some("gemini-4-hydrogen")) && blocks(Some("Gemini 3 Pro")));
    assert!(!blocks(Some("claude-sonnet-4-5")), "Claude on agy is another quota pool");
    assert!(!blocks(Some("gpt-oss-120b")), "GPT on agy is another quota pool");
}

#[test]
fn the_harness_note_sends_questions_through_the_conductor_tool() {
    assert!(HARNESS_NOTE.contains("ask_user_question"), "{HARNESS_NOTE}");
    assert!(HARNESS_NOTE.contains("ask_question"), "the built-in tool is named so the model can tell them apart");
}

// ---- the subscription-only scan -----------------------------------------------------------

/// Files of the adapter that ship (no test files, no fake agent), as (path, text).
fn production_sources() -> Vec<(PathBuf, String)> {
    fn walk(dir: &Path, out: &mut Vec<(PathBuf, String)>) {
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                walk(&path, out);
                continue;
            }
            let name = path.file_name().unwrap().to_string_lossy().to_string();
            // Exact test-file shapes only: a production file with "test" inside its name stays scanned.
            let is_test_file = name == "tests.rs" || name.ends_with("_tests.rs") || name == "fake_agent.rs";
            if path.extension().is_some_and(|e| e == "rs") && !is_test_file {
                let text = std::fs::read_to_string(&path).unwrap();
                out.push((path, text));
            }
        }
    }
    let mut out = Vec::new();
    walk(&Path::new(env!("CARGO_MANIFEST_DIR")).join("src").join("harness"), &mut out);
    out
}

/// The ACP client never calls `authenticate` and never names an API-key or Cloud auth
/// method, a key field or a custom endpoint: `agy` keeps the login it already has, and the
/// only auth method on this path is the Google plan's `oauth-personal` that `agy` picks itself.
#[test]
fn no_production_file_of_the_adapter_names_a_metered_auth_method_or_endpoint() {
    let banned = ["authenticate", "gemini-api-key", "agent-platform", "cloud_code_endpoint", "apiKey", "api_key", "vertex"];
    let files = production_sources();
    assert!(files.len() > 5, "the scan found no sources: {}", files.len());
    for (path, text) in &files {
        for (n, line) in text.lines().enumerate() {
            if line.trim_start().starts_with("//") {
                continue;
            }
            for word in banned {
                assert!(!line.to_ascii_lowercase().contains(&word.to_ascii_lowercase()), "{}:{} names {word}: {line}", path.display(), n + 1);
            }
        }
    }
}
