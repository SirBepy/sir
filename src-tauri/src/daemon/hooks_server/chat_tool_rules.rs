//! The one gate in front of the daemon's own chat tools for a harness chat (Google or Codex):
//! every `cc_conductor` tool such a chat calls passes `harness::rules::Rules::pre_tool` for that
//! chat before it acts, as a Claude chat's `PreToolUse` hooks see every MCP call.
//!
//! Neither agent asks a permission for most of our tools (agy sends none for `send_message`, and
//! Codex's `cc_conductor` server is pre-approved in `codex::inputs`), so the permission relays
//! never saw them and Joe's rules never ran on them. The MCP child is the one point every call
//! crosses: with `CC_CHAT_TOOL_RULES` set (`write_mcp_config`, harness chats only) it posts here
//! first and runs the tool only on `ok: true`. A Claude chat's child never posts here.
//!
//! The sub guard (`subchat_write_guard::decide`) is asked first, so a Google or Codex sub woken
//! to answer a sibling meets the same read-and-answer-only list here as in its permission relay.
//!
//! Fails closed: a chat whose rules are not registered (its chat task ended, or a daemon that
//! never opened them) is refused, never let through unchecked. A rule that asks raises the
//! ordinary permission card and only an `allow` lets the call run.
//!
//! Limits: no `PostToolUse` runs for these calls (the child does not report the result back),
//! so each call is forgotten right after its check. A Google own-server call that agy does ask
//! about (`spawn_chat`) is checked twice, once by `PermissionRelay` and once here; a rule that
//! asks would then card twice.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, Mutex, Weak};

use axum::extract::State as AxState;
use axum::http::StatusCode;
use axum::response::IntoResponse;
use axum::Json;
use serde::Deserialize;
use serde_json::{json, Value};

use super::permission::{permission_decision, PermRequestBody};
use super::rejected_sends;
use super::HookCtx;
use crate::harness::rules::{Decision, Rules};

const ROUTE: &str = "/hooks/chat-tool-rules";
/// The server name a chat's tools carry, so a rule's matcher sees `mcp__cc_conductor__send_message`
/// exactly as in a Claude chat.
const OWN_SERVER: &str = "cc_conductor";

/// Each running harness chat's rules, by chat id. Weak: the chat task owns them, and a chat that
/// ended leaves nothing that could answer for it.
static LIVE: LazyLock<Mutex<HashMap<String, Weak<Rules>>>> = LazyLock::new(|| Mutex::new(HashMap::new()));

/// Ids for calls whose child sent none, unique within this daemon.
static NEXT_CALL: AtomicU64 = AtomicU64::new(1);

/// Makes `rules` the ones this chat's tools are checked against; a respawn replaces the old ones.
pub(crate) fn register(session_id: &str, rules: &Arc<Rules>) {
    let mut live = LIVE.lock().unwrap_or_else(|p| p.into_inner());
    live.retain(|_, w| w.strong_count() > 0);
    live.insert(session_id.to_string(), Arc::downgrade(rules));
}

fn rules_of(session_id: &str) -> Option<Arc<Rules>> {
    LIVE.lock().unwrap_or_else(|p| p.into_inner()).get(session_id).and_then(Weak::upgrade)
}

#[derive(Debug, Deserialize)]
pub(super) struct Body {
    pub(super) session_id: String,
    /// The tool's own name (`send_message`), as the child knows it.
    pub(super) tool: String,
    #[serde(default)]
    pub(super) tool_input: Value,
    #[serde(default)]
    pub(super) tool_use_id: Option<String>,
}

pub(super) async fn on_chat_tool_rules(AxState(ctx): AxState<Arc<HookCtx>>, Json(body): Json<Value>) -> impl IntoResponse {
    let body: Body = match serde_json::from_value(body) {
        Ok(b) => b,
        Err(e) => return rejected_sends::reply(ROUTE, "", format!("the rules check could not read the call ({e}), so it was refused")),
    };
    let session_id = body.session_id.clone();
    match decide(&ctx, body).await {
        Ok(()) => (StatusCode::OK, Json(json!({"ok": true}))),
        Err(why) => rejected_sends::reply(ROUTE, &session_id, why),
    }
}

/// `Ok` when the call may run; `Err` is the refusal the model is shown as the tool's result.
pub(super) async fn decide(ctx: &Arc<HookCtx>, body: Body) -> Result<(), String> {
    let tool = format!("mcp__{OWN_SERVER}__{}", body.tool);
    // The sub guard first, as a Claude sub's `PreToolUse` runs it on every tool while it answers
    // a sibling (`*` matcher): such a sub may only read and answer. It answers nothing for a chat
    // that is not a sub.
    let guard_body = json!({"session_id": body.session_id, "hook_event_name": "PreToolUse", "tool_name": tool, "tool_input": body.tool_input});
    if let Some(why) = crate::chat_core::hooks::denial(&super::subchat_write_guard::decide(ctx, &guard_body)) {
        return Err(format!("{tool} was refused: {why}"));
    }
    let Some(rules) = rules_of(&body.session_id) else {
        return Err(format!("{tool} was refused: Joe's hook rules for this chat are not loaded, so the call cannot be checked"));
    };
    let call_id = body.tool_use_id.clone().filter(|i| !i.is_empty()).unwrap_or_else(|| format!("chat-tool-{}", NEXT_CALL.fetch_add(1, Ordering::Relaxed)));
    let outcome = rules.pre_tool(&tool, &body.tool_input, &call_id).await;
    // No after-tool report comes back for these calls, so the input is not kept for one.
    rules.forget_call(&call_id);
    for n in &outcome.notes {
        log::info!("chat tool rules ({}): {n}", body.session_id);
    }
    match outcome.decision {
        Decision::None => Ok(()),
        Decision::Deny(why) => {
            let mut told = format!("{tool} was refused: {}", why.trim());
            for r in &outcome.remedies {
                told.push_str(&format!("\nWhat to do instead: {r}"));
            }
            Err(told)
        }
        Decision::Ask(why) => {
            log::info!("chat tool rules ({}): {tool}: a rule asks Joe first: {why}", body.session_id);
            let request = PermRequestBody { id: call_id, tool_name: tool.clone(), input: body.tool_input, session_id: Some(body.session_id) };
            let answer = permission_decision(ctx, request).await;
            match answer.get("behavior").and_then(Value::as_str) {
                Some("allow") => Ok(()),
                _ => {
                    let message = answer.get("message").and_then(Value::as_str).unwrap_or("denied");
                    Err(format!("{tool} was not allowed: {message}"))
                }
            }
        }
    }
}

#[cfg(test)]
#[path = "chat_tool_rules_tests.rs"]
mod tests;
