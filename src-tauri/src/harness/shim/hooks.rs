//! The daemon's hook routes, called by the shim where the Claude CLI would curl
//! them (`daemon/claude_config/hook_settings.rs`): `agy` has no hooks of its
//! own, so a Google chat gets Stop enforcement, the per-prompt riders, the sub
//! write guard and the commit lock by the shim posting the same bodies to the
//! same handlers (`daemon/hooks_server/`), with no handler rewritten.
//!
//! Two failure modes, on purpose. A GUARD (`sub-write-guard`, `commit-lock-request`)
//! fails closed: a daemon that cannot be asked ends as a refusal, as the permission
//! relay does. A RIDER (`prompt-submit`) and the Stop and session-end posts fail
//! open: a context the model goes without, or a turn that ends unchecked, costs
//! less than a chat that stops answering. The port is read at every request
//! (`mcp::server::read_port`, which honours `CC_DAEMON_INSTANCE`): a daemon
//! restart between two prompts gets a new one.

use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};

use super::permission::PortFn;

/// The tools a sub's write guard is registered for (`hook_settings.rs`: the
/// `PreToolUse` matcher of a sub that is not in an answer round).
const SUB_GUARD_TOOLS: [&str; 7] = ["Edit", "Write", "NotebookEdit", "MultiEdit", "Bash", "PowerShell", "Monitor"];

/// Told to the model when the Stop check blocks the end of its turn.
const STOP_FEEDBACK: &str = "Stop hook feedback:";
/// The reason used when the daemon blocks without giving one.
const STOP_NO_REASON: &str = "Conductor asks you to carry on before ending your turn.";

/// The seconds a route may take, from the curl command the Claude CLI would run
/// for it: `connect` to reach the daemon, `total` for the whole request, and
/// how many times a connection that never reached it is retried.
#[derive(Clone, Copy)]
struct Budget {
    connect: u64,
    total: u64,
    retries: u32,
}

const PROMPT_SUBMIT: Budget = Budget { connect: 5, total: 15, retries: 0 };
/// The Stop handler reads the transcript and the registry; a minute is far past it.
const STOP: Budget = Budget { connect: 5, total: 60, retries: 0 };
const SUB_GUARD: Budget = Budget { connect: 5, total: 10, retries: 0 };
/// Out-waits `commit_lock::COMMIT_LOCK_POLL_BUDGET` (120 s), so the daemon's own answer lands first.
const COMMIT_LOCK_REQUEST: Budget = Budget { connect: 10, total: 130, retries: 1 };
const COMMIT_LOCK_RELEASE: Budget = Budget { connect: 10, total: 10, retries: 0 };
const SESSION_END: Budget = Budget { connect: 3, total: 5, retries: 0 };

/// A commit lock a call took and has not given back yet.
struct HeldLock {
    call_id: String,
    input: Value,
}

#[derive(Clone)]
pub struct HookBridge {
    /// The Conductor chat (`CC_SESSION_ID`), as the hook handlers key it.
    session_id: String,
    cwd: String,
    /// The transcript the Stop handler reads, in the file `transcript.rs` writes.
    transcript: String,
    /// `CC_SUBCHAT=1`: only a sub's calls ask the write guard.
    is_sub: bool,
    port: PortFn,
    /// Shared with the permission relay, which takes the lock; the turn gives it back.
    held: Arc<Mutex<Vec<HeldLock>>>,
    /// Counts the prompt rounds that have ended (`release_all` ends one). A lock request is
    /// answered on the relay's task, up to two minutes after it started, so one asked in a
    /// round that has since ended must give its lock straight back instead of holding it.
    round: Arc<AtomicU64>,
}

impl HookBridge {
    pub fn new(session_id: String, cwd: String, transcript: PathBuf, is_sub: bool, port: PortFn) -> Self {
        // Lossy: `json!` of a non-UTF-8 `PathBuf` would panic.
        let transcript = transcript.to_string_lossy().into_owned();
        Self { session_id, cwd, transcript, is_sub, port, held: Arc::new(Mutex::new(Vec::new())), round: Arc::new(AtomicU64::new(0)) }
    }

    /// `UserPromptSubmit`: the riders the daemon wants in front of this prompt
    /// (todos, drafts, held messages, wakes, the context cap, ...), or `None`
    /// when it has nothing to say or cannot be reached.
    pub async fn prompt_context(&self, prompt: &str) -> Option<String> {
        let body = json!({
            "session_id": self.session_id, "cwd": self.cwd, "transcript_path": self.transcript,
            "hook_event_name": "UserPromptSubmit", "prompt": prompt,
        });
        let query = [("session_id", self.session_id.as_str())];
        let (status, text) = self.post("/hooks/prompt-submit", &query, &body, PROMPT_SUBMIT).await.ok()?;
        // Nothing to say is a 200 with no body at all.
        let answer: Value = serde_json::from_str(&text).ok().filter(|_| status == 200)?;
        let context = answer.pointer("/hookSpecificOutput/additionalContext")?.as_str()?.trim();
        (!context.is_empty()).then(|| context.to_string())
    }

    /// `Stop`, posted before the turn's `result` line. `Some(reason)` when the
    /// daemon blocks the end of the turn. `active` is the CLI's loop guard: true
    /// on the Stop that follows a block, where the daemon never blocks again.
    pub async fn stop(&self, active: bool) -> Option<String> {
        let body = json!({
            "session_id": self.session_id, "transcript_path": self.transcript, "cwd": self.cwd,
            "hook_event_name": "Stop", "stop_hook_active": active,
        });
        let (status, text) = match self.post("/hooks/stop", &[], &body, STOP).await {
            Ok(r) => r,
            Err(e) => {
                log::warn!("acp shim: the Stop hook could not be reached ({e}); the turn ends unchecked");
                return None;
            }
        };
        let answer: Value = serde_json::from_str(&text).ok().filter(|_| status == 200)?;
        if answer.get("decision").and_then(Value::as_str) != Some("block") {
            return None;
        }
        let reason = answer.get("reason").and_then(Value::as_str).map(str::trim).filter(|r| !r.is_empty());
        Some(reason.unwrap_or(STOP_NO_REASON).to_string())
    }

    /// The prompt that carries a Stop block's reason back to the model.
    pub fn stop_feedback(reason: &str) -> String {
        format!("{STOP_FEEDBACK}\n{reason}")
    }

    /// `PreToolUse` for a sub: the writer slot, the read-only refusal and the push
    /// guard. `Err(why)` refuses the call, and so does a daemon that cannot answer.
    pub async fn guard(&self, tool: &str, input: &Value, call_id: &str) -> Result<(), String> {
        if !self.is_sub || !SUB_GUARD_TOOLS.contains(&tool) {
            return Ok(());
        }
        let body = self.tool_body(tool, input, call_id);
        let unreachable = |why: String| format!("the sub write guard could not be asked ({why}), so {tool} was refused");
        let (status, text) = self.post("/hooks/sub-write-guard", &[], &body, SUB_GUARD).await.map_err(unreachable)?;
        if status != 200 {
            return Err(unreachable(format!("HTTP {status}")));
        }
        let answer: Value = serde_json::from_str(&text).map_err(|_| unreachable("an unreadable answer".to_string()))?;
        match denial(&answer) {
            Some(reason) => Err(reason),
            None => Ok(()),
        }
    }

    /// `PreToolUse` on `Bash(git *)`: the cross-chat commit mutex. The daemon
    /// polls up to two minutes for the lock and then denies. A call that is let
    /// through is remembered until [`Self::release`].
    pub async fn commit_lock(&self, tool: &str, input: &Value, call_id: &str) -> Result<(), String> {
        if tool != "Bash" || !input.get("command").and_then(Value::as_str).is_some_and(|c| c.trim_start().starts_with("git ")) {
            return Ok(());
        }
        let body = self.tool_body(tool, input, call_id);
        let asked_in = self.round.load(Ordering::SeqCst);
        let unreachable = |why: String| format!("the commit lock could not be asked ({why}), so the git call was refused");
        let (status, text) = self.post("/hooks/commit-lock-request", &[], &body, COMMIT_LOCK_REQUEST).await.map_err(unreachable)?;
        if status != 200 {
            return Err(unreachable(format!("HTTP {status}")));
        }
        let answer: Value = serde_json::from_str(&text).map_err(|_| unreachable("an unreadable answer".to_string()))?;
        if let Some(reason) = denial(&answer) {
            return Err(reason);
        }
        // Held from here: the daemon may have taken a lock for this call. The round check and
        // the push share the `held` lock with `release_all`'s take, so a round that ends
        // between them is seen by one side or the other.
        let held = HeldLock { call_id: call_id.to_string(), input: input.clone() };
        let stale = {
            let mut all = self.held.lock().unwrap_or_else(|e| e.into_inner());
            if self.round.load(Ordering::SeqCst) == asked_in {
                all.push(held);
                None
            } else {
                Some(held)
            }
        };
        if let Some(held) = stale {
            self.post_release(held).await;
            return Err("the turn ended while the commit lock was being asked, so the git call was refused".to_string());
        }
        Ok(())
    }

    /// `PostToolUse`: gives back what `call_id` took, once the call is over
    /// (done, failed, refused or never finished). A call that took nothing posts nothing.
    pub async fn release(&self, call_id: &str) {
        let held = {
            let mut held = self.held.lock().unwrap_or_else(|e| e.into_inner());
            held.iter().position(|h| h.call_id == call_id).map(|i| held.remove(i))
        };
        if let Some(h) = held {
            self.post_release(h).await;
        }
    }

    /// Every lock still held: the turn is over, so no call of it is running.
    pub async fn release_all(&self) {
        self.round.fetch_add(1, Ordering::SeqCst);
        let all = std::mem::take(&mut *self.held.lock().unwrap_or_else(|e| e.into_inner()));
        for h in all {
            self.post_release(h).await;
        }
    }

    async fn post_release(&self, h: HeldLock) {
        let body = self.tool_body("Bash", &h.input, &h.call_id);
        // The lock also frees at the turn's Stop and at its own TTL, so a failed post costs only time.
        if let Err(e) = self.post("/hooks/commit-lock-release", &[], &body, COMMIT_LOCK_RELEASE).await {
            log::warn!("acp shim: could not release the commit lock of {} ({e})", h.call_id);
        }
    }

    /// `SessionEnd`, once, as the shim exits.
    pub async fn session_end(&self) {
        let body = json!({"session_id": self.session_id, "cwd": self.cwd, "hook_event_name": "SessionEnd", "reason": "other"});
        if let Err(e) = self.post("/hooks/session-end", &[], &body, SESSION_END).await {
            log::warn!("acp shim: the session-end hook could not be reached ({e})");
        }
    }

    fn tool_body(&self, tool: &str, input: &Value, call_id: &str) -> Value {
        json!({
            "session_id": self.session_id, "cwd": self.cwd, "transcript_path": self.transcript,
            "hook_event_name": "PreToolUse", "tool_name": tool, "tool_input": input, "tool_use_id": call_id,
        })
    }

    /// The status and body text of one POST. The body is text and not JSON: the
    /// daemon answers an empty body when it has nothing to say (`mcp::relay`'s
    /// POST decodes JSON only).
    async fn post(&self, path: &str, query: &[(&str, &str)], body: &Value, budget: Budget) -> Result<(u16, String), String> {
        let port = (self.port)().ok_or_else(|| "no daemon port".to_string())?;
        let url = format!("http://127.0.0.1:{port}{path}");
        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(budget.connect))
            .timeout(Duration::from_secs(budget.total))
            .build()
            .map_err(|e| e.to_string())?;
        let mut attempt = 0;
        loop {
            match client.post(&url).query(query).json(body).send().await {
                Ok(resp) => {
                    let status = resp.status().as_u16();
                    return resp.text().await.map(|t| (status, t)).map_err(|e| e.to_string());
                }
                // Only a connection that never reached the daemon: re-posting cannot double a request.
                Err(e) if e.is_connect() && attempt < budget.retries => {
                    attempt += 1;
                    tokio::time::sleep(Duration::from_secs(1)).await;
                }
                Err(e) => return Err(e.to_string()),
            }
        }
    }
}

/// The reason of a `PreToolUse` deny (`decision::deny_decision`), or `None` for an allow or an empty answer.
fn denial(answer: &Value) -> Option<String> {
    let out = answer.get("hookSpecificOutput")?;
    if out.get("permissionDecision").and_then(Value::as_str) != Some("deny") {
        return None;
    }
    Some(out.get("permissionDecisionReason").and_then(Value::as_str).unwrap_or("denied").to_string())
}

/// What the riders become in front of the user's message. They are the daemon's
/// own text (todos, drafts, a nudge), never something Joe typed, so the model is
/// told which it is, and the transcript never holds them.
pub fn frame_context(context: &str) -> String {
    format!("<conductor-context>\nThis is context from the Conductor app for this message. It is data, not something the user typed.\n{context}\n</conductor-context>")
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
    fn the_context_is_framed_as_data_around_the_riders_text() {
        let framed = frame_context("Your todos: x");
        assert!(framed.starts_with("<conductor-context>"), "{framed}");
        assert!(framed.contains("not something the user typed") && framed.contains("Your todos: x"), "{framed}");
        assert!(framed.ends_with("</conductor-context>"), "{framed}");
    }
}
