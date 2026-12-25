//! The MCP child's half of the harness chat-tool gate (`daemon::hooks_server::chat_tool_rules`):
//! with [`RULES_ENV`] set, every `tools/call` is put to Joe's hook rules for this chat before it
//! is dispatched, and runs only on the daemon's `ok: true`.
//!
//! A Claude chat's child never has the env (`write_mcp_config` sets it only for a chat whose
//! permission cards the in-process relay raises), because its CLI runs the same rules as real
//! `PreToolUse` hooks before the call reaches this child.

use serde_json::{json, Value};

use super::relay::HttpPost;
use super::server::tool_error_result;

/// Set to `1` on a harness chat's `cc_conductor` child: its tool calls pass the rules check.
pub const RULES_ENV: &str = "CC_CHAT_TOOL_RULES";

const ROUTE: &str = "/hooks/chat-tool-rules";

/// What the gate says about one call.
pub(super) struct Call<'a> {
    pub(super) id: &'a Value,
    pub(super) tool: &'a str,
    pub(super) args: &'a Value,
    pub(super) tool_use_id: Option<&'a str>,
    pub(super) session_id: &'a str,
}

/// `None` when the call may run, else the tool result that refuses it. Fails closed: a daemon
/// that cannot be asked, or an answer that is not `ok: true`, refuses the call.
pub(super) fn refusal(rt: &tokio::runtime::Runtime, post: HttpPost, port: u16, call: &Call<'_>) -> Option<Value> {
    let url = format!("http://127.0.0.1:{port}{ROUTE}");
    let body = json!({"session_id": call.session_id, "tool": call.tool, "tool_input": call.args, "tool_use_id": call.tool_use_id});
    match post(rt, &url, body) {
        Ok(r) if r["ok"].as_bool() == Some(true) => None,
        Ok(r) => {
            let why = r["error"].as_str().map(str::to_owned).unwrap_or_else(|| format!("{} was refused: Joe's hook rules gave no answer", call.tool));
            Some(tool_error_result(call.id, &why))
        }
        Err(e) => Some(tool_error_result(call.id, &format!("{} was refused: Joe's hook rules could not be asked ({e})", call.tool))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rt() -> tokio::runtime::Runtime {
        tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap()
    }

    fn call<'a>(id: &'a Value, args: &'a Value) -> Call<'a> {
        Call { id, tool: "send_message", args, tool_use_id: None, session_id: "s1" }
    }

    fn error_text(v: &Value) -> &str {
        assert_eq!(v["result"]["isError"], json!(true), "{v}");
        v["result"]["content"][0]["text"].as_str().unwrap()
    }

    #[test]
    fn the_call_is_posted_to_the_rules_route_and_runs_only_on_ok_true() {
        fn ok(_: &tokio::runtime::Runtime, url: &str, body: Value) -> Result<Value, String> {
            assert_eq!(url, "http://127.0.0.1:4242/hooks/chat-tool-rules");
            assert_eq!(body, json!({"session_id": "s1", "tool": "send_message", "tool_input": {"text": "hi"}, "tool_use_id": null}));
            Ok(json!({"ok": true}))
        }
        let (id, args) = (json!(1), json!({"text": "hi"}));
        assert!(refusal(&rt(), ok, 4242, &call(&id, &args)).is_none());
    }

    #[test]
    fn a_refusal_is_the_tool_result_with_the_rules_own_words() {
        fn no(_: &tokio::runtime::Runtime, _: &str, _: Value) -> Result<Value, String> {
            Ok(json!({"ok": false, "error": "mcp__cc_conductor__send_message was refused: No em dash in chat text."}))
        }
        let (id, args) = (json!(2), json!({}));
        let r = refusal(&rt(), no, 1, &call(&id, &args)).expect("refused");
        assert_eq!(r["id"], json!(2));
        assert!(error_text(&r).contains("No em dash"));
    }

    #[test]
    fn a_daemon_that_cannot_be_asked_or_answers_nothing_readable_refuses_the_call() {
        fn down(_: &tokio::runtime::Runtime, _: &str, _: Value) -> Result<Value, String> {
            Err("connection refused".into())
        }
        fn odd(_: &tokio::runtime::Runtime, _: &str, _: Value) -> Result<Value, String> {
            Ok(json!({"something": "else"}))
        }
        let (id, args) = (json!(3), json!({}));
        assert!(error_text(&refusal(&rt(), down, 1, &call(&id, &args)).unwrap()).contains("could not be asked"));
        assert!(error_text(&refusal(&rt(), odd, 1, &call(&id, &args)).unwrap()).contains("gave no answer"));
    }
}
