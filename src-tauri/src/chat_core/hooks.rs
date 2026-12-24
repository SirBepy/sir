//! `TurnHooks`: what a chat driver asks the daemon around a tool call, in one trait with two
//! impls. The sub write guard, the cross-chat commit lock and the permission card are the
//! daemon's own handlers (`daemon/hooks_server/`); the Google shim, a separate process, reaches
//! them over HTTP (`harness::shim::hooks::HttpWire`), and a driver inside the daemon calls the
//! same handlers as functions (`daemon::hooks_server::in_process::InProcessWire`).
//!
//! The two differ only in how a hook body reaches a handler ([`HookWire`]); everything that
//! decides, the matcher, the fail-closed rule and the commit-lock bookkeeping, is [`Hooks`] and
//! is shared, so the impls cannot drift. A guard (`guard`, `commit_lock`) fails CLOSED: a daemon
//! that cannot be asked, or an answer that cannot be read, ends as a refusal.

use std::future::Future;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

/// The wire's reason when no daemon port can be read; the permission relay words that case apart.
pub const NO_PORT: &str = "no daemon port";

/// The tools a sub's write guard is registered for (`daemon/claude_config/hook_settings.rs`: the
/// `PreToolUse` matcher of a sub that is not in an answer round).
const SUB_GUARD_TOOLS: [&str; 7] = ["Edit", "Write", "NotebookEdit", "MultiEdit", "Bash", "PowerShell", "Monitor"];

/// The daemon's guards and card for one chat's tool calls. Tool names and inputs are Claude's
/// (`harness::shim::tools::map_call`), the shape the handlers read.
pub trait TurnHooks: Send + Sync + 'static {
    /// The sub write guard (`PreToolUse`): the writer slot, the read-only refusal and the push
    /// guard. `Err(why)` refuses the call, and so does a daemon that cannot answer.
    fn guard(&self, tool: &str, input: &Value, call_id: &str) -> impl Future<Output = Result<(), String>> + Send;
    /// The commit lock for a `git` shell call. The daemon polls up to two minutes for the lock and
    /// then denies. A call that is let through holds its lock until [`Self::release`].
    fn commit_lock(&self, tool: &str, input: &Value, call_id: &str) -> impl Future<Output = Result<(), String>> + Send;
    /// Gives back what `call_id` took, once the call is over (done, failed, refused or never
    /// finished). A call that took nothing posts nothing.
    fn release(&self, call_id: &str) -> impl Future<Output = ()> + Send;
    /// Every lock still held: the turn is over, so no call of it is running.
    fn release_all(&self) -> impl Future<Output = ()> + Send;
    /// Raises the permission card (auto-accept, the push refusal and the card itself apply as for
    /// a Claude chat) and answers with the daemon's `{"behavior": ...}` value, or why it could not
    /// be had.
    fn permission(&self, tool: &str, input: &Value) -> impl Future<Output = Result<Value, String>> + Send;
    /// `UserPromptSubmit`: the riders the daemon wants in front of this prompt (todos, drafts,
    /// held messages, wakes, the context cap, ...), or `None` when it has nothing to say or cannot
    /// be reached. A rider fails OPEN: a context the model goes without costs less than a chat
    /// that stops answering.
    fn riders(&self, prompt: &str) -> impl Future<Output = Option<String>> + Send;
    /// `Stop`, asked before the turn's `result`. `Some(reason)` when the daemon blocks the end of
    /// the turn. `active` is the CLI's loop guard: true on the Stop that follows a block, where the
    /// daemon never blocks again. Fails open: a turn that ends unchecked is not a dead chat.
    fn stop(&self, active: bool) -> impl Future<Output = Option<String>> + Send;
    /// `SessionEnd`, once, as the chat's driver ends. Fails open.
    fn session_end(&self) -> impl Future<Output = ()> + Send;
}

/// How one hook body reaches the daemon's handler. An `Err` is "could not be asked": the answer
/// never arrived or was not readable. An answer the handler gave is an `Ok`, a deny included.
pub trait HookWire: Send + Sync + 'static {
    /// `/hooks/sub-write-guard`.
    fn guard(&self, body: Value) -> impl Future<Output = Result<Value, String>> + Send;
    /// `/hooks/commit-lock-request`.
    fn lock_request(&self, body: Value) -> impl Future<Output = Result<Value, String>> + Send;
    /// `/hooks/commit-lock-release`.
    fn lock_release(&self, body: Value) -> impl Future<Output = Result<(), String>> + Send;
    /// `/permissions/request`.
    fn permission(&self, body: Value) -> impl Future<Output = Result<Value, String>> + Send;
    /// `/hooks/prompt-submit`. `Ok(None)` is an answer with nothing in it (an empty body, an HTTP
    /// error status, text that is not JSON); `Err` is "could not be asked".
    fn prompt_submit(&self, body: Value) -> impl Future<Output = Result<Option<Value>, String>> + Send;
    /// `/hooks/stop`, answered like [`Self::prompt_submit`].
    fn stop(&self, body: Value) -> impl Future<Output = Result<Option<Value>, String>> + Send;
    /// `/hooks/session-end`.
    fn session_end(&self, body: Value) -> impl Future<Output = Result<(), String>> + Send;
}

/// Told to the model when the Stop check blocks the end of its turn.
const STOP_FEEDBACK: &str = "Stop hook feedback:";
/// The reason used when the daemon blocks without giving one.
const STOP_NO_REASON: &str = "Conductor asks you to carry on before ending your turn.";

/// The prompt that carries a Stop block's reason back to the model.
pub fn stop_feedback(reason: &str) -> String {
    format!("{STOP_FEEDBACK}\n{reason}")
}

/// What the riders become in front of the user's message. They are the daemon's own text (todos,
/// drafts, a nudge), never something Joe typed, so the model is told which it is, and the
/// transcript never holds them.
pub fn frame_context(context: &str) -> String {
    format!("<conductor-context>\nThis is context from the Conductor app for this message. It is data, not something the user typed.\n{context}\n</conductor-context>")
}

/// Whose calls these are: the fields every hook body carries.
#[derive(Clone)]
pub struct HookScope {
    /// The Conductor chat (`CC_SESSION_ID`), as the hook handlers key it.
    pub session_id: String,
    pub cwd: String,
    /// The transcript the Stop handler reads, in the file `transcript.rs` writes.
    pub transcript: String,
    /// `CC_SUBCHAT=1`: only a sub's calls ask the write guard.
    pub is_sub: bool,
}

impl HookScope {
    /// The `PreToolUse` body of one call, as the Claude CLI's hook would post it.
    pub fn tool_body(&self, tool: &str, input: &Value, call_id: &str) -> Value {
        json!({
            "session_id": self.session_id, "cwd": self.cwd, "transcript_path": self.transcript,
            "hook_event_name": "PreToolUse", "tool_name": tool, "tool_input": input, "tool_use_id": call_id,
        })
    }
}

/// A commit lock a call took and has not given back yet.
struct HeldLock {
    call_id: String,
    input: Value,
}

/// The locks a chat's calls hold, and the round they were asked in.
#[derive(Default)]
struct LockBook {
    held: Mutex<Vec<HeldLock>>,
    /// Counts the prompt rounds that have ended (`release_all` ends one). A lock request is
    /// answered up to two minutes after it started, so one asked in a round that has since ended
    /// must give its lock straight back instead of holding it.
    round: AtomicU64,
}

impl LockBook {
    /// Records `held` unless the round it was asked in has ended, which hands it back. The round
    /// check and the push share the `held` lock with [`Self::end_round`]'s take, so a round that
    /// ends between them is seen by one side or the other.
    fn hold(&self, asked_in: u64, held: HeldLock) -> Option<HeldLock> {
        let mut all = self.held.lock().unwrap_or_else(|e| e.into_inner());
        if self.round.load(Ordering::SeqCst) == asked_in {
            all.push(held);
            None
        } else {
            Some(held)
        }
    }

    fn take(&self, call_id: &str) -> Option<HeldLock> {
        let mut held = self.held.lock().unwrap_or_else(|e| e.into_inner());
        held.iter().position(|h| h.call_id == call_id).map(|i| held.remove(i))
    }

    fn end_round(&self) -> Vec<HeldLock> {
        self.round.fetch_add(1, Ordering::SeqCst);
        std::mem::take(&mut *self.held.lock().unwrap_or_else(|e| e.into_inner()))
    }
}

/// The one [`TurnHooks`] impl: a chat's scope and lock book over a [`HookWire`].
pub struct Hooks<W> {
    scope: Arc<HookScope>,
    wire: Arc<W>,
    book: Arc<LockBook>,
}

impl<W> Clone for Hooks<W> {
    fn clone(&self) -> Self {
        Self { scope: self.scope.clone(), wire: self.wire.clone(), book: self.book.clone() }
    }
}

impl<W: HookWire> Hooks<W> {
    pub fn new(scope: HookScope, wire: W) -> Self {
        Self { scope: Arc::new(scope), wire: Arc::new(wire), book: Arc::new(LockBook::default()) }
    }

    pub fn scope(&self) -> &HookScope {
        &self.scope
    }

    pub fn wire(&self) -> &W {
        &self.wire
    }

    async fn give_back(&self, h: HeldLock) {
        let body = self.scope.tool_body("Bash", &h.input, &h.call_id);
        // The lock also frees at the turn's Stop and at its own TTL, so a failed post costs only time.
        if let Err(e) = self.wire.lock_release(body).await {
            log::warn!("turn hooks: could not release the commit lock of {} ({e})", h.call_id);
        }
    }
}

impl<W: HookWire> TurnHooks for Hooks<W> {
    async fn guard(&self, tool: &str, input: &Value, call_id: &str) -> Result<(), String> {
        if !self.scope.is_sub || !SUB_GUARD_TOOLS.contains(&tool) {
            return Ok(());
        }
        let body = self.scope.tool_body(tool, input, call_id);
        let unreachable = |why: String| format!("the sub write guard could not be asked ({why}), so {tool} was refused");
        let answer = self.wire.guard(body).await.map_err(unreachable)?;
        match denial(&answer) {
            Some(reason) => Err(reason),
            None => Ok(()),
        }
    }

    async fn commit_lock(&self, tool: &str, input: &Value, call_id: &str) -> Result<(), String> {
        if tool != "Bash" || !input.get("command").and_then(Value::as_str).is_some_and(|c| c.trim_start().starts_with("git ")) {
            return Ok(());
        }
        let body = self.scope.tool_body(tool, input, call_id);
        let asked_in = self.book.round.load(Ordering::SeqCst);
        let unreachable = |why: String| format!("the commit lock could not be asked ({why}), so the git call was refused");
        let answer = match self.wire.lock_request(body).await {
            Ok(a) => a,
            Err(why) => {
                // The daemon may have granted the lock before its answer was lost; the release is
                // keyed by call id, so it is harmless when nothing was taken.
                self.give_back(HeldLock { call_id: call_id.to_string(), input: input.clone() }).await;
                return Err(unreachable(why));
            }
        };
        if let Some(reason) = denial(&answer) {
            return Err(reason);
        }
        // Held from here: the daemon may have taken a lock for this call.
        if let Some(stale) = self.book.hold(asked_in, HeldLock { call_id: call_id.to_string(), input: input.clone() }) {
            self.give_back(stale).await;
            return Err("the turn ended while the commit lock was being asked, so the git call was refused".to_string());
        }
        Ok(())
    }

    async fn release(&self, call_id: &str) {
        if let Some(h) = self.book.take(call_id) {
            self.give_back(h).await;
        }
    }

    async fn release_all(&self) {
        for h in self.book.end_round() {
            self.give_back(h).await;
        }
    }

    async fn permission(&self, tool: &str, input: &Value) -> Result<Value, String> {
        let body = json!({
            "id": uuid::Uuid::new_v4().to_string(),
            "tool_name": tool,
            "input": input,
            "session_id": self.scope.session_id,
        });
        self.wire.permission(body).await
    }

    async fn riders(&self, prompt: &str) -> Option<String> {
        let scope = &self.scope;
        let body = json!({
            "session_id": scope.session_id, "cwd": scope.cwd, "transcript_path": scope.transcript,
            "hook_event_name": "UserPromptSubmit", "prompt": prompt,
        });
        let answer = self.wire.prompt_submit(body).await.ok().flatten()?;
        let context = answer.pointer("/hookSpecificOutput/additionalContext")?.as_str()?.trim();
        (!context.is_empty()).then(|| context.to_string())
    }

    async fn stop(&self, active: bool) -> Option<String> {
        let scope = &self.scope;
        let body = json!({
            "session_id": scope.session_id, "transcript_path": scope.transcript, "cwd": scope.cwd,
            "hook_event_name": "Stop", "stop_hook_active": active,
        });
        let answer = match self.wire.stop(body).await {
            Ok(a) => a?,
            Err(e) => {
                log::warn!("turn hooks: the Stop hook could not be reached ({e}); the turn ends unchecked");
                return None;
            }
        };
        if answer.get("decision").and_then(Value::as_str) != Some("block") {
            return None;
        }
        let reason = answer.get("reason").and_then(Value::as_str).map(str::trim).filter(|r| !r.is_empty());
        Some(reason.unwrap_or(STOP_NO_REASON).to_string())
    }

    async fn session_end(&self) {
        let scope = &self.scope;
        let body = json!({"session_id": scope.session_id, "cwd": scope.cwd, "hook_event_name": "SessionEnd", "reason": "other"});
        if let Err(e) = self.wire.session_end(body).await {
            log::warn!("turn hooks: the session-end hook could not be reached ({e})");
        }
    }
}

/// The reason of a `PreToolUse` deny (`decision::deny_decision`), or `None` only for what the
/// daemon's routes send as an allow: the empty object, or an object whose `permissionDecision` is
/// `allow`. Anything else (`null`, a string, `ask`, an unknown value) is a refusal too, so a
/// daemon answer this code does not understand never lets a call through.
pub fn denial(answer: &Value) -> Option<String> {
    let Some(obj) = answer.as_object() else {
        return Some("the daemon's answer was not an object".to_string());
    };
    let Some(out) = obj.get("hookSpecificOutput") else {
        return None;
    };
    match out.get("permissionDecision").and_then(Value::as_str) {
        Some("allow") => None,
        Some("deny") => Some(out.get("permissionDecisionReason").and_then(Value::as_str).unwrap_or("denied").to_string()),
        other => Some(format!("the daemon's answer was not an allow ({})", other.unwrap_or("no decision"))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_deny_carries_its_reason_and_an_allow_or_nothing_carries_none() {
        let deny = json!({"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny", "permissionDecisionReason": "wait"}});
        assert_eq!(denial(&deny).as_deref(), Some("wait"));
        assert_eq!(denial(&json!({"hookSpecificOutput": {"permissionDecision": "allow"}})), None);
        assert_eq!(denial(&json!({})), None);
    }

    #[test]
    fn an_answer_that_is_not_an_allow_or_a_deny_refuses() {
        for odd in [
            json!(null),
            json!([]),
            json!("allow"),
            json!({"hookSpecificOutput": {"permissionDecision": "ask"}}),
            json!({"hookSpecificOutput": {"permissionDecision": "bogus"}}),
            json!({"hookSpecificOutput": {}}),
            json!({"hookSpecificOutput": null}),
        ] {
            assert!(denial(&odd).is_some(), "{odd} must refuse");
        }
    }
}
