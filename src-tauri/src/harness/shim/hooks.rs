//! The daemon's hook routes, called by the shim where the Claude CLI would curl
//! them (`daemon/claude_config/hook_settings.rs`): `agy` has no hooks of its
//! own, so a Google chat gets Stop enforcement, the per-prompt riders, the sub
//! write guard and the commit lock by the shim posting the same bodies to the
//! same handlers (`daemon/hooks_server/`), with no handler rewritten.
//!
//! Two failure modes, on purpose. A GUARD (`sub-write-guard`, `commit-lock-request`)
//! fails closed: a daemon that cannot be asked ends as a refusal, as the permission
//! relay does (that logic is `chat_core::hooks`, shared with the in-process driver). A
//! RIDER (`prompt-submit`) and the Stop and session-end posts fail open: a context the
//! model goes without, or a turn that ends unchecked, costs less than a chat that
//! stops answering.

use std::path::PathBuf;
use std::time::Duration;

use serde_json::{json, Value};

use super::permission::PortFn;
use crate::chat_core::hooks::{HookScope, HookWire, Hooks, TurnHooks, NO_PORT};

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

/// The HTTP wire of [`TurnHooks`]: each hook body is posted to the daemon's route. The port is
/// read at every request (`mcp::server::read_port`, which honours `CC_DAEMON_INSTANCE`): a
/// daemon restart between two prompts gets a new one.
#[derive(Clone)]
pub struct HttpWire {
    port: PortFn,
}

impl HttpWire {
    /// The status and body text of one POST. The body is text and not JSON: the
    /// daemon answers an empty body when it has nothing to say (`mcp::relay`'s
    /// POST decodes JSON only).
    async fn post(&self, path: &str, query: &[(&str, &str)], body: &Value, budget: Budget) -> Result<(u16, String), String> {
        let port = (self.port)().ok_or_else(|| NO_PORT.to_string())?;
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

    /// A guard route's answer: a 200 holding JSON; anything else is "could not be asked".
    async fn ask(&self, path: &str, body: &Value, budget: Budget) -> Result<Value, String> {
        let (status, text) = self.post(path, &[], body, budget).await?;
        if status != 200 {
            return Err(format!("HTTP {status}"));
        }
        serde_json::from_str(&text).map_err(|_| "an unreadable answer".to_string())
    }
}

impl HookWire for HttpWire {
    async fn guard(&self, body: Value) -> Result<Value, String> {
        self.ask("/hooks/sub-write-guard", &body, SUB_GUARD).await
    }

    async fn lock_request(&self, body: Value) -> Result<Value, String> {
        self.ask("/hooks/commit-lock-request", &body, COMMIT_LOCK_REQUEST).await
    }

    async fn lock_release(&self, body: Value) -> Result<(), String> {
        self.post("/hooks/commit-lock-release", &[], &body, COMMIT_LOCK_RELEASE).await.map(|_| ())
    }

    async fn permission(&self, body: Value) -> Result<Value, String> {
        let port = (self.port)().ok_or_else(|| NO_PORT.to_string())?;
        let url = format!("http://127.0.0.1:{port}/permissions/request");
        crate::mcp::relay::http_post_async(&url, body).await.map_err(|e| e.to_string())
    }
}

/// The shim's view of the daemon's hook routes: the guards and the card (the HTTP
/// [`TurnHooks`], same logic as the in-process driver's) plus the routes only the shim posts,
/// the riders, Stop and the session end (K8b2 moves those in-process).
#[derive(Clone)]
pub struct HookBridge {
    core: Hooks<HttpWire>,
}

impl HookBridge {
    pub fn new(session_id: String, cwd: String, transcript: PathBuf, is_sub: bool, port: PortFn) -> Self {
        // Lossy: `json!` of a non-UTF-8 `PathBuf` would panic.
        let transcript = transcript.to_string_lossy().into_owned();
        Self { core: Hooks::new(HookScope { session_id, cwd, transcript, is_sub }, HttpWire { port }) }
    }

    /// `UserPromptSubmit`: the riders the daemon wants in front of this prompt
    /// (todos, drafts, held messages, wakes, the context cap, ...), or `None`
    /// when it has nothing to say or cannot be reached.
    pub async fn prompt_context(&self, prompt: &str) -> Option<String> {
        let scope = self.core.scope();
        let body = json!({
            "session_id": scope.session_id, "cwd": scope.cwd, "transcript_path": scope.transcript,
            "hook_event_name": "UserPromptSubmit", "prompt": prompt,
        });
        let query = [("session_id", scope.session_id.as_str())];
        let (status, text) = self.core.wire().post("/hooks/prompt-submit", &query, &body, PROMPT_SUBMIT).await.ok()?;
        // Nothing to say is a 200 with no body at all.
        let answer: Value = serde_json::from_str(&text).ok().filter(|_| status == 200)?;
        let context = answer.pointer("/hookSpecificOutput/additionalContext")?.as_str()?.trim();
        (!context.is_empty()).then(|| context.to_string())
    }

    /// `Stop`, posted before the turn's `result` line. `Some(reason)` when the
    /// daemon blocks the end of the turn. `active` is the CLI's loop guard: true
    /// on the Stop that follows a block, where the daemon never blocks again.
    pub async fn stop(&self, active: bool) -> Option<String> {
        let scope = self.core.scope();
        let body = json!({
            "session_id": scope.session_id, "transcript_path": scope.transcript, "cwd": scope.cwd,
            "hook_event_name": "Stop", "stop_hook_active": active,
        });
        let (status, text) = match self.core.wire().post("/hooks/stop", &[], &body, STOP).await {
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

    /// `SessionEnd`, once, as the shim exits.
    pub async fn session_end(&self) {
        let scope = self.core.scope();
        let body = json!({"session_id": scope.session_id, "cwd": scope.cwd, "hook_event_name": "SessionEnd", "reason": "other"});
        if let Err(e) = self.core.wire().post("/hooks/session-end", &[], &body, SESSION_END).await {
            log::warn!("acp shim: the session-end hook could not be reached ({e})");
        }
    }
}

impl TurnHooks for HookBridge {
    async fn guard(&self, tool: &str, input: &Value, call_id: &str) -> Result<(), String> {
        self.core.guard(tool, input, call_id).await
    }

    async fn commit_lock(&self, tool: &str, input: &Value, call_id: &str) -> Result<(), String> {
        self.core.commit_lock(tool, input, call_id).await
    }

    async fn release(&self, call_id: &str) {
        self.core.release(call_id).await
    }

    async fn release_all(&self) {
        self.core.release_all().await
    }

    async fn permission(&self, tool: &str, input: &Value) -> Result<Value, String> {
        self.core.permission(tool, input).await
    }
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
    fn the_context_is_framed_as_data_around_the_riders_text() {
        let framed = frame_context("Your todos: x");
        assert!(framed.starts_with("<conductor-context>"), "{framed}");
        assert!(framed.contains("not something the user typed") && framed.contains("Your todos: x"), "{framed}");
        assert!(framed.ends_with("</conductor-context>"), "{framed}");
    }
}
