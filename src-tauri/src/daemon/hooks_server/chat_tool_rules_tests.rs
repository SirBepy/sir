//! pc-2029: a harness chat's own tools pass Joe's hook rules. The rules are real (`Rules::open`
//! over a `settings.json` whose `PreToolUse` script refuses an em dash, the guard the G9b live run
//! saw let `send_message` through), the route's decision is the one the MCP child acts on.

use std::sync::Arc;

use serde_json::{json, Value};
use tempfile::TempDir;

use super::*;
use crate::daemon::session::new_session_map;
use crate::daemon::settings_cache::SettingsCache;
use crate::daemon::state::DaemonState;
use crate::harness::rules::RunCtx;
use crate::types::Settings;

/// Joe's guard's own matcher, from the hub copy the live run had installed.
const GUARD_MATCHER: &str = "^(AskUserQuestion|([A-Za-z0-9_]+__)?(send_message|post_message|update_message|write_draft|ask_user_question))$";

struct Chat {
    _dirs: [TempDir; 4],
    /// The only strong hold on the rules: the registry keeps a weak one, as for a live chat.
    _rules: Arc<Rules>,
}

/// A chat whose rules hold one `PreToolUse` script that refuses any input with an em dash.
fn chat(session_id: &str) -> Chat {
    let dirs = [tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap()];
    let [cfg, home, cwd, hub] = &dirs;
    std::fs::create_dir_all(home.path().join(".claude")).unwrap();
    // Named after Joe's guard: the hub catalog keys on the script stem, and a stem it does not know
    // stays Claude only, so it would never run here.
    let script = cfg.path().join("em-dash-guard.sh");
    std::fs::write(&script, "if grep -q \"$(printf '\\342\\200\\224')\"; then echo 'No em dash in chat text.' >&2; exit 2; fi\nexit 0\n").unwrap();
    let command = format!("bash \"{}\"", script.to_string_lossy().replace('\\', "/"));
    let settings = json!({"hooks": {"PreToolUse": [{"matcher": GUARD_MATCHER, "hooks": [{"type": "command", "command": command, "timeout": 20}]}]}});
    std::fs::write(cfg.path().join("settings.json"), settings.to_string()).unwrap();
    let ctx = RunCtx { session_id: session_id.into(), cwd: cwd.path().to_string_lossy().into(), transcript: "T.jsonl".into(), source: "startup" };
    let rules = Arc::new(Rules::open(home.path(), cfg.path(), hub.path(), ctx));
    register(session_id, &rules);
    Chat { _dirs: dirs, _rules: rules }
}

fn ctx() -> Arc<HookCtx> {
    Arc::new(HookCtx { state: DaemonState::new(new_session_map(), SettingsCache::new(Settings::default())) })
}

fn call(session_id: &str, tool: &str, input: Value) -> Body {
    Body { session_id: session_id.into(), tool: tool.into(), tool_input: input, tool_use_id: None }
}

#[tokio::test]
async fn a_harness_chats_send_message_with_an_em_dash_is_refused_through_joes_rule() {
    let _chat = chat("ctr-dash");
    let refused = decide(&ctx(), call("ctr-dash", "send_message", json!({"kind": "report", "text": "alpha \u{2014} beta"}))).await;
    let why = refused.expect_err("the em dash guard refuses it");
    assert!(why.starts_with("mcp__cc_conductor__send_message was refused"), "{why}");
    assert!(why.contains("No em dash"), "the rule's own reason reaches the model: {why}");
}

#[tokio::test]
async fn a_call_the_rules_let_through_runs_and_a_tool_they_do_not_match_is_not_checked() {
    let _chat = chat("ctr-ok");
    assert_eq!(decide(&ctx(), call("ctr-ok", "send_message", json!({"text": "alpha, beta"}))).await, Ok(()));
    // The matcher names the chat-text tools only: a dash in another tool's input is not its business.
    assert_eq!(decide(&ctx(), call("ctr-ok", "write_plan", json!({"steps": [{"text": "a \u{2014} b"}]}))).await, Ok(()));
}

#[tokio::test]
async fn a_chat_whose_rules_are_not_loaded_is_refused_not_let_through() {
    let unknown = decide(&ctx(), call("ctr-never-registered", "send_message", json!({"text": "hi"}))).await;
    assert!(unknown.is_err_and(|w| w.contains("not loaded")));
    // A chat that ended dropped its rules: its id answers the same.
    let chat = chat("ctr-ended");
    drop(chat);
    assert!(decide(&ctx(), call("ctr-ended", "send_message", json!({"text": "hi"}))).await.is_err());
}

/// pc-2024: a harness sub woken to answer a sibling may only read and answer, as a Claude sub's
/// `*` matcher has it. agy asks no permission for most of our tools, so this route is the one
/// place its `post_message` or `finish_subchat` can be refused; a running sub keeps its tools.
#[tokio::test]
async fn a_harness_sub_in_an_answer_round_may_only_answer_through_its_chat_tools() {
    let _chat = chat("ctr-answering");
    let _other = chat("ctr-running");
    crate::daemon::subchats::asks::open_for_test("ctr-answering", "ctr-asker", true);
    crate::daemon::subchats::asks::open_for_test("ctr-running", "ctr-asker2", false);
    for tool in ["post_message", "finish_subchat", "send_message"] {
        let why = decide(&ctx(), call("ctr-answering", tool, json!({"text": "hi"}))).await.expect_err(tool);
        assert!(why.starts_with(&format!("mcp__cc_conductor__{tool} was refused")) && why.contains("only to answer"), "{why}");
    }
    for tool in ["siblings", "report_turn_status"] {
        assert_eq!(decide(&ctx(), call("ctr-answering", tool, json!({}))).await, Ok(()), "{tool}");
    }
    assert_eq!(decide(&ctx(), call("ctr-running", "post_message", json!({"text": "hi"}))).await, Ok(()), "a sub merely asked keeps its tools");
}

#[tokio::test]
async fn the_route_answers_ok_false_with_the_refusal_and_ok_true_otherwise() {
    let _chat = chat("ctr-route");
    let body = |text: &str| json!({"session_id": "ctr-route", "tool": "send_message", "tool_input": {"text": text}});
    let read = |r: axum::response::Response| async move { serde_json::from_slice::<Value>(&axum::body::to_bytes(r.into_body(), usize::MAX).await.unwrap()).unwrap() };
    let refused = read(on_chat_tool_rules(AxState(ctx()), Json(body("a \u{2014} b"))).await.into_response()).await;
    assert_eq!(refused["ok"], json!(false));
    assert!(refused["error"].as_str().unwrap().contains("No em dash"), "{refused}");
    let allowed = read(on_chat_tool_rules(AxState(ctx()), Json(body("a, b"))).await.into_response()).await;
    assert_eq!(allowed, json!({"ok": true}));
    let unreadable = read(on_chat_tool_rules(AxState(ctx()), Json(json!({"tool": "send_message"}))).await.into_response()).await;
    assert_eq!(unreadable["ok"], json!(false), "a body with no chat id is refused");
}
