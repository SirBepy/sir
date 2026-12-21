//! agy's `session/request_permission`, answered through the daemon's permission
//! relay: the same route and payload the MCP `approval_prompt` tool posts
//! (`daemon/hooks_server/permission.rs` `on_permission_request`), so auto-accept,
//! the sub push refusal and the permission card apply to a Gemini chat exactly as
//! to a Claude one.
//!
//! Fail closed: a relay that cannot be reached, a malformed answer, or an
//! option the agent did not offer all end as a refusal. Only `allow_once` is ever
//! chosen: a persistent allow would make agy stop asking, and every later call
//! would skip the relay.

use std::sync::{Arc, Mutex};

use serde_json::{json, Value};
use tokio::sync::mpsc::UnboundedSender;

use super::hooks::HookBridge;
use super::tools::map_call;
use crate::harness::rules::{Decision, Rules};
use crate::harness::acp::wire::{PermissionKind, PermissionOutcome, PermissionRequest, ToolCall};
use crate::harness::tool_names::mcp_call;
use crate::harness::acp::PermissionHandler;

/// The daemon's hooks port, read at every request: a daemon restart between two
/// prompts gets a new one.
pub type PortFn = Arc<dyn Fn() -> Option<u16> + Send + Sync>;

/// The one MCP server whose own tools are pre-trusted.
const OWN_SERVER: &str = "cc_conductor";

#[derive(Clone)]
pub struct PermissionRelay {
    /// The Conductor chat the card belongs to.
    pub session_id: String,
    /// The MCP server names handed to agy; splits `mcp_<server>_<tool>`.
    pub servers: Vec<String>,
    pub port: PortFn,
    /// What the shim tells the log about a refusal: agy's reject option carries
    /// no reason, so the daemon's message cannot reach the model.
    pub notes: UnboundedSender<String>,
    /// The hook routes a call asks before the card: the sub write guard and the commit lock.
    pub hooks: HookBridge,
    /// Joe's own hook rules (`harness::rules`), asked first of all.
    pub rules: Arc<Rules>,
    /// The calls Joe's rules refused this turn, with the reason and the remedy: agy's
    /// reject option carries no text, so the turn's one follow-up prompt tells the model.
    pub refusals: Arc<Mutex<Vec<String>>>,
}

impl PermissionRelay {
    pub fn handler(self) -> PermissionHandler {
        let relay = Arc::new(self);
        Arc::new(move |req| {
            let relay = relay.clone();
            Box::pin(async move { relay.decide(req).await })
        })
    }

    pub async fn decide(&self, req: PermissionRequest) -> PermissionOutcome {
        let mapped = map_call(&req.tool_call, &self.servers);
        let allow = option_of(&req, PermissionKind::AllowOnce);
        let reject = option_of(&req, PermissionKind::RejectOnce);
        let refuse = || reject.clone().map_or(PermissionOutcome::Cancelled, PermissionOutcome::Selected);

        // Joe's hook rules, then the daemon's guard and lock, all ahead of the card and the
        // pre-trust answer, as a Claude `PreToolUse` hook runs ahead of the permission prompt:
        // a call a rule refuses never reaches Joe, and a pre-trusted tool still meets its guard.
        let call_id = req.tool_call.tool_call_id.as_str();
        let verdict = self.rules.pre_tool(&mapped.name, &mapped.input, call_id).await;
        for n in &verdict.notes {
            self.note(n.clone());
        }
        let mut force_card = false;
        match verdict.decision {
            Decision::Deny(why) => {
                self.note(format!("{} was refused by a rule: {why}", mapped.name));
                let mut told = format!("{} was refused: {}", mapped.name, why.trim());
                for r in &verdict.remedies {
                    told.push_str(&format!("\nWhat to do instead: {r}"));
                }
                self.refusals.lock().unwrap_or_else(|e| e.into_inner()).push(told);
                return refuse();
            }
            // A hook that asks wants Joe to see the call, even a pre-trusted one.
            Decision::Ask(why) => {
                self.note(format!("{}: a rule asks Joe first: {why}", mapped.name));
                force_card = true;
            }
            Decision::None => {}
        }
        if let Err(why) = self.hooks.guard(&mapped.name, &mapped.input, call_id).await {
            self.note(format!("{} was refused: {why}", mapped.name));
            self.rules.forget_call(call_id);
            return refuse();
        }
        if let Err(why) = self.hooks.commit_lock(&mapped.name, &mapped.input, call_id).await {
            self.note(format!("{} was refused: {why}", mapped.name));
            self.rules.forget_call(call_id);
            return refuse();
        }
        let allow_id = allow.clone();
        let outcome = self.ask(&req, &mapped, allow, force_card, refuse).await;
        // A call that is not going to run takes nothing: no update will come to give the lock back.
        if !matches!(&outcome, PermissionOutcome::Selected(id) if allow_id.as_deref() == Some(id.as_str())) {
            self.hooks.release(call_id).await;
            self.rules.forget_call(call_id);
        }
        outcome
    }

    /// The pre-trust shortcut (unless a rule asked for the card), then the daemon's card.
    async fn ask(
        &self,
        req: &PermissionRequest,
        mapped: &super::tools::Mapped,
        allow: Option<String>,
        force_card: bool,
        refuse: impl Fn() -> PermissionOutcome,
    ) -> PermissionOutcome {
        if !force_card && self.is_pretrusted(&req.tool_call, &mapped.name) {
            return allow.map_or(PermissionOutcome::Cancelled, PermissionOutcome::Selected);
        }
        let Some(port) = (self.port)() else {
            self.note(format!("{}: the permission relay is unavailable (no daemon port), so it was refused", mapped.name));
            return refuse();
        };
        let body = json!({
            "id": uuid::Uuid::new_v4().to_string(),
            "tool_name": mapped.name,
            "input": mapped.input,
            "session_id": self.session_id,
        });
        let url = format!("http://127.0.0.1:{port}/permissions/request");
        let answer = match crate::mcp::relay::http_post_async(&url, body).await {
            Ok(v) => v,
            Err(e) => {
                self.note(format!("{}: the permission relay failed ({e}), so it was refused", mapped.name));
                return refuse();
            }
        };
        match answer.get("behavior").and_then(Value::as_str) {
            Some("allow") => allow.map_or(PermissionOutcome::Cancelled, PermissionOutcome::Selected),
            Some("deny") => {
                let why = answer.get("message").and_then(Value::as_str).unwrap_or("denied");
                self.note(format!("{} was denied: {why}", mapped.name));
                refuse()
            }
            _ => {
                self.note(format!("{}: the permission relay answered something unreadable, so it was refused", mapped.name));
                refuse()
            }
        }
    }

    /// Claude's `PRETRUSTED_TOOLS` (display-only and app-local tools that never
    /// asked for a card), read from the one list so the two harnesses cannot
    /// drift. `person` and `spawn_chat` are on purpose not in it. Only a call
    /// agy itself reports as an MCP call of our own server counts: any other call
    /// is named by its free-text title (`map_call`'s last arm), which must never
    /// be able to spell a pre-trusted name.
    fn is_pretrusted(&self, call: &ToolCall, claude_name: &str) -> bool {
        let own_call = mcp_call(call.name.as_deref(), call.title.as_deref(), call.raw_input.as_ref(), &self.servers)
            .is_some_and(|c| c.server == OWN_SERVER && c.claude_name() == claude_name);
        own_call
            && own_name_is_unambiguous(&self.servers)
            && crate::daemon::claude_config::PRETRUSTED_TOOLS.split_whitespace().any(|t| t == claude_name)
    }

    fn note(&self, text: String) {
        let _ = self.notes.send(text);
    }
}

fn option_of(req: &PermissionRequest, kind: PermissionKind) -> Option<String> {
    req.options.iter().find(|o| o.kind == kind).map(|o| o.option_id.clone())
}

/// agy writes `mcp_<server>_<tool>`, which is ambiguous when two servers' names
/// run into each other: with a server `cc`, `mcp_cc_conductor_x` could be that
/// server's tool `conductor_x`. A pre-trust is only given when the name cannot be
/// anyone else's.
fn own_name_is_unambiguous(servers: &[String]) -> bool {
    let own_prefix = format!("{OWN_SERVER}_");
    !servers.iter().any(|s| s != OWN_SERVER && own_prefix.starts_with(&format!("{s}_")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_server_whose_name_is_a_prefix_of_ours_makes_the_pretrust_ambiguous() {
        let own = |extra: &[&str]| {
            let mut s = vec![OWN_SERVER.to_string()];
            s.extend(extra.iter().map(|e| e.to_string()));
            own_name_is_unambiguous(&s)
        };
        assert!(own(&[]));
        assert!(own(&["probe", "cc_conductors", "conductor"]));
        assert!(!own(&["cc"]), "mcp_cc_conductor_x could be cc's conductor_x");
    }
}
