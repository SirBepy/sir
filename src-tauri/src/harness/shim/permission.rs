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

use serde_json::Value;
use tokio::sync::mpsc::UnboundedSender;

use super::tools::{guard_name, map_call};
use crate::chat_core::hooks::{TurnHooks, NO_PORT};
use crate::harness::rules::{Decision, Rules};
use crate::harness::acp::wire::{PermissionKind, PermissionOutcome, PermissionRequest, ToolCall};
use crate::harness::tool_names::mcp_call;
use crate::harness::acp::PermissionHandler;

/// The one MCP server whose own tools are pre-trusted.
const OWN_SERVER: &str = "cc_conductor";

#[derive(Clone)]
pub struct PermissionRelay<H> {
    /// The MCP server names handed to agy; splits `mcp_<server>_<tool>`.
    pub servers: Vec<String>,
    /// What the relay tells the log about a refusal: agy's reject option carries
    /// no reason, so the daemon's message cannot reach the model.
    pub notes: UnboundedSender<String>,
    /// What a call asks before the card, and the card itself: the sub write guard, the commit lock
    /// and the daemon's permission route (`chat_core::hooks::TurnHooks`). The chat's id, which the
    /// card belongs to, lives in the hooks.
    pub hooks: H,
    /// Joe's own hook rules (`harness::rules`), asked first of all.
    pub rules: Arc<Rules>,
    /// The calls Joe's rules refused this turn, with the reason and the remedy: agy's
    /// reject option carries no text, so the turn's one follow-up prompt tells the model.
    pub refusals: Arc<Mutex<Vec<String>>>,
}

impl<H: TurnHooks> PermissionRelay<H> {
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
        if let Err(why) = self.hooks.guard(guard_name(&req.tool_call, &mapped, &self.servers), &mapped.input, call_id).await {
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
        let answer = match self.hooks.permission(&mapped.name, &mapped.input).await {
            Ok(v) => v,
            Err(e) if e == NO_PORT => {
                self.note(format!("{}: the permission relay is unavailable (no daemon port), so it was refused", mapped.name));
                return refuse();
            }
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

    use serde_json::json;
    use std::sync::atomic::{AtomicUsize, Ordering};

    /// Hooks that pass every guard and answer the card with `answer`, counting the cards asked.
    struct Card {
        answer: Result<Value, String>,
        asked: Arc<Mutex<Vec<(String, Value)>>>,
        releases: Arc<AtomicUsize>,
    }

    impl TurnHooks for Card {
        async fn guard(&self, _: &str, _: &Value, _: &str) -> Result<(), String> {
            Ok(())
        }
        async fn commit_lock(&self, _: &str, _: &Value, _: &str) -> Result<(), String> {
            Ok(())
        }
        async fn release(&self, _: &str) {
            self.releases.fetch_add(1, Ordering::SeqCst);
        }
        async fn release_all(&self) {}
        async fn permission(&self, tool: &str, input: &Value) -> Result<Value, String> {
            self.asked.lock().unwrap().push((tool.to_string(), input.clone()));
            self.answer.clone()
        }
        async fn riders(&self, _: &str) -> Option<String> {
            None
        }
        async fn stop(&self, _: bool) -> Option<String> {
            None
        }
        async fn session_end(&self) {}
    }

    struct Rig {
        relay: PermissionRelay<Card>,
        notes: tokio::sync::mpsc::UnboundedReceiver<String>,
        asked: Arc<Mutex<Vec<(String, Value)>>>,
        releases: Arc<AtomicUsize>,
        _dirs: [tempfile::TempDir; 3],
    }

    fn rig(answer: Result<Value, String>) -> Rig {
        let dirs = [tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap()];
        let cwd = dirs[0].path().to_string_lossy().into_owned();
        let rules = crate::chat_core::policy::open_rules(dirs[0].path(), dirs[1].path(), dirs[2].path(), "chat", &cwd, "", false);
        let (notes_tx, notes) = tokio::sync::mpsc::unbounded_channel();
        let asked = Arc::new(Mutex::new(Vec::new()));
        let releases = Arc::new(AtomicUsize::new(0));
        let hooks = Card { answer, asked: asked.clone(), releases: releases.clone() };
        let relay = PermissionRelay {
            servers: vec![OWN_SERVER.to_string()],
            notes: notes_tx,
            hooks,
            rules,
            refusals: Arc::new(Mutex::new(Vec::new())),
        };
        Rig { relay, notes, asked, releases, _dirs: dirs }
    }

    fn offered() -> Value {
        json!([
            {"optionId": "allow", "name": "Allow", "kind": "allow_once"},
            {"optionId": "always", "name": "Always", "kind": "allow_always"},
            {"optionId": "deny", "name": "Deny", "kind": "reject_once"},
        ])
    }

    fn request(call: Value, options: Value) -> PermissionRequest {
        PermissionRequest::from_params(json!(7), &json!({"sessionId": "agy-1", "toolCall": call, "options": options}))
    }

    fn bash_call() -> Value {
        json!({"toolCallId": "c1", "title": "echo hi", "kind": "execute", "status": "pending",
               "rawInput": {"CommandLine": "echo hi", "toolSummary": "say hi"}})
    }

    fn conductor_call(name: &str) -> Value {
        json!({"toolCallId": "m1", "name": name, "title": name, "kind": "other", "status": "pending", "rawInput": {}})
    }

    fn picked(outcome: &PermissionOutcome) -> Option<&str> {
        match outcome {
            PermissionOutcome::Selected(id) => Some(id.as_str()),
            _ => None,
        }
    }

    fn notes_of(rig: &mut Rig) -> Vec<String> {
        std::iter::from_fn(|| rig.notes.try_recv().ok()).collect()
    }

    /// The card is asked with Claude's tool name and input, and an allow picks agy's one-time allow.
    #[tokio::test]
    async fn an_allow_picks_allow_once_and_the_card_sees_claudes_tool() {
        let r = rig(Ok(json!({"behavior": "allow", "updatedInput": {}})));
        let outcome = r.relay.decide(request(bash_call(), offered())).await;
        assert_eq!(picked(&outcome), Some("allow"), "{outcome:?}");
        let asked = r.asked.lock().unwrap().clone();
        assert_eq!(asked, [("Bash".to_string(), json!({"command": "echo hi", "description": "say hi"}))]);
        assert_eq!(r.releases.load(Ordering::SeqCst), 0, "a call that will run keeps what it took");
    }

    /// The daemon's deny answers agy with its reject option, and the log says why (agy's reject
    /// option has no room for the daemon's message).
    #[tokio::test]
    async fn a_deny_answers_reject_once_and_is_noted() {
        let mut r = rig(Ok(json!({"behavior": "deny", "message": "Joe said no"})));
        let outcome = r.relay.decide(request(bash_call(), offered())).await;
        assert_eq!(picked(&outcome), Some("deny"), "{outcome:?}");
        assert!(notes_of(&mut r).iter().any(|n| n.contains("Bash was denied: Joe said no")));
        assert_eq!(r.releases.load(Ordering::SeqCst), 1, "a refused call gives back what it took");
    }

    /// A persistent allow would make agy stop asking, so the relay never picks one: not when it is
    /// listed first, and not when it is the only way to allow.
    #[tokio::test]
    async fn allow_always_is_never_chosen_even_when_it_is_the_only_allow() {
        let allow = || Ok(json!({"behavior": "allow"}));
        let first = json!([
            {"optionId": "always", "name": "Always", "kind": "allow_always"},
            {"optionId": "allow", "name": "Allow", "kind": "allow_once"},
            {"optionId": "deny", "name": "Deny", "kind": "reject_once"},
        ]);
        assert_eq!(picked(&rig(allow()).relay.decide(request(bash_call(), first)).await), Some("allow"));
        let only_always = json!([
            {"optionId": "always", "name": "Always", "kind": "allow_always"},
            {"optionId": "deny", "name": "Deny", "kind": "reject_once"},
        ]);
        let outcome = rig(allow()).relay.decide(request(bash_call(), only_always)).await;
        assert!(matches!(outcome, PermissionOutcome::Cancelled), "{outcome:?}");
    }

    /// No daemon port, a failed relay and an unreadable answer all end as a refusal, never an allow.
    #[tokio::test]
    async fn a_relay_that_cannot_answer_refuses_the_call() {
        for (answer, said) in [
            (Err(crate::chat_core::hooks::NO_PORT.to_string()), "relay is unavailable"),
            (Err("boom".to_string()), "relay failed"),
            (Ok(json!({"unexpected": true})), "unreadable"),
        ] {
            let mut r = rig(answer);
            let outcome = r.relay.decide(request(bash_call(), offered())).await;
            assert_eq!(picked(&outcome), Some("deny"), "{said}: {outcome:?}");
            assert!(notes_of(&mut r).iter().any(|n| n.contains(said)), "{said}");
        }
    }

    /// Display-only cc_conductor tools never raised a card for Claude and do not here; `person`
    /// writes to the vault and is asked.
    #[tokio::test]
    async fn a_pretrusted_conductor_tool_is_allowed_without_asking_and_person_is_asked() {
        let r = rig(Ok(json!({"behavior": "deny", "message": "no"})));
        let outcome = r.relay.decide(request(conductor_call("mcp_cc_conductor_ask_user_question"), offered())).await;
        assert_eq!(picked(&outcome), Some("allow"), "{outcome:?}");
        assert!(r.asked.lock().unwrap().is_empty(), "no card for a pre-trusted tool");
        let r = rig(Ok(json!({"behavior": "allow"})));
        assert_eq!(picked(&r.relay.decide(request(conductor_call("mcp_cc_conductor_person"), offered())).await), Some("allow"));
        assert_eq!(r.asked.lock().unwrap()[0].0, "mcp__cc_conductor__person");
    }

    /// A call that is not an MCP call is named by its free-text title, and a title can spell any
    /// Claude tool name: it must not buy the pre-trust of a real one.
    #[tokio::test]
    async fn a_title_that_spells_a_pretrusted_name_does_not_skip_the_card() {
        let r = rig(Ok(json!({"behavior": "deny", "message": "no"})));
        let crafted = json!({"toolCallId": "m2", "name": "some_builtin", "title": "mcp__cc_conductor__ask_user_question",
                             "kind": "other", "status": "pending", "rawInput": {}});
        assert_eq!(picked(&r.relay.decide(request(crafted, offered())).await), Some("deny"));
        assert_eq!(r.asked.lock().unwrap()[0].0, "mcp__cc_conductor__ask_user_question", "the card was asked");
    }
}
