//! The in-process wire of `chat_core::hooks::TurnHooks`: a driver that runs inside the daemon
//! calls the same handlers the HTTP routes do (`subchat_write_guard::decide`,
//! `commit_lock`, `permission::permission_decision`) as function calls, with no port, no JSON
//! round trip over a socket and no way for a daemon restart to leave it talking to a stranger.
//!
//! The guard logic itself is `chat_core::hooks::Hooks`, the one decider every driver shares. This
//! file only reaches the handlers, and keeps their fail-closed rule: a daemon whose state is
//! gone, or a request body the permission route would not decode, is "could not be asked", which
//! `Hooks` turns into a refusal. The riders, Stop and session-end handlers are axum handlers, so
//! they are called with the extractors a request would have built and their response is read
//! back: no handler is rewritten, and what the HTTP route answers is what this answers.
// Only `core_hooks` is built outside the tests; the rest of the wire is its parts.
#![allow(dead_code)]

use std::sync::{Arc, Weak};
use std::time::Duration;

use axum::extract::{Query, State as AxState};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::{json, Value};

use super::lifecycle::on_session_end;
use super::stop::on_stop;
use super::prompt_submit::on_prompt_submit;
use super::commit_lock::{commit_lock_decision_with_budget, commit_lock_release, COMMIT_LOCK_POLL_BUDGET, COMMIT_LOCK_POLL_INTERVAL, LEAK_GRACE};
use super::permission::{permission_decision, PermRequestBody};
use super::subchat_write_guard;
use super::HookCtx;
use crate::chat_core::hooks::{HookWire, Hooks};

const DAEMON_GONE: &str = "the daemon's hook state is gone";

/// The hook handlers of this daemon, reached by a function call. Holds the context weakly: a
/// driver that outlives the daemon's state gets refusals, never a stale answer.
pub(crate) struct InProcessWire {
    ctx: Weak<HookCtx>,
    lock_budget: Duration,
    lock_interval: Duration,
}

/// A chat's guards and card, answered inside the daemon.
pub(crate) type InProcessHooks = Hooks<InProcessWire>;

/// The hooks of one core chat, and what keeps the daemon's hook state alive for it: the wire
/// holds the state weakly, so whoever drives the chat holds the returned `Arc` for its life.
pub(crate) fn core_hooks(
    state: &Arc<crate::daemon::state::DaemonState>,
    scope: crate::chat_core::hooks::HookScope,
) -> (InProcessHooks, Arc<dyn std::any::Any + Send + Sync>) {
    let ctx = Arc::new(HookCtx { state: Arc::clone(state) });
    (Hooks::new(scope, InProcessWire::new(&ctx)), ctx)
}

impl InProcessWire {
    pub(crate) fn new(ctx: &Arc<HookCtx>) -> Self {
        Self { ctx: Arc::downgrade(ctx), lock_budget: COMMIT_LOCK_POLL_BUDGET, lock_interval: COMMIT_LOCK_POLL_INTERVAL }
    }

    /// A shorter wait for the commit lock, so a test can see the deny without waiting two minutes.
    #[cfg(test)]
    pub(super) fn with_lock_wait(mut self, budget: Duration, interval: Duration) -> Self {
        self.lock_budget = budget;
        self.lock_interval = interval;
        self
    }

    fn ctx(&self) -> Result<Arc<HookCtx>, String> {
        self.ctx.upgrade().ok_or_else(|| DAEMON_GONE.to_string())
    }
}

impl HookWire for InProcessWire {
    async fn guard(&self, body: Value) -> Result<Value, String> {
        let ctx = self.ctx()?;
        Ok(subchat_write_guard::decide(&ctx, &body))
    }

    async fn lock_request(&self, body: Value) -> Result<Value, String> {
        let ctx = self.ctx()?;
        Ok(commit_lock_decision_with_budget(&ctx, body, self.lock_budget, self.lock_interval, LEAK_GRACE).await)
    }

    async fn lock_release(&self, body: Value) -> Result<(), String> {
        let ctx = self.ctx()?;
        commit_lock_release(&ctx, &body);
        Ok(())
    }

    async fn permission(&self, body: Value) -> Result<Value, String> {
        let ctx = self.ctx()?;
        let request: PermRequestBody = serde_json::from_value(body).map_err(|e| format!("an unreadable request ({e})"))?;
        Ok(permission_decision(&ctx, request).await)
    }

    async fn prompt_submit(&self, body: Value) -> Result<Option<Value>, String> {
        let ctx = self.ctx()?;
        // The route reads the chat's id from its query string (the id the daemon keys on), and the
        // query type keeps its field private, so it is built the way a request would.
        let query = serde_json::from_value(json!({"session_id": body.get("session_id").and_then(Value::as_str).unwrap_or_default()}))
            .map_err(|e| format!("an unreadable request ({e})"))?;
        let reply = on_prompt_submit(AxState(ctx), Query(query), body.to_string()).await.into_response();
        Ok(json_body(reply).await)
    }

    async fn stop(&self, body: Value) -> Result<Option<Value>, String> {
        let ctx = self.ctx()?;
        let payload = serde_json::from_value(body).map_err(|e| format!("an unreadable request ({e})"))?;
        let reply = on_stop(AxState(ctx), Json(payload)).await.into_response();
        Ok(json_body(reply).await)
    }

    async fn session_end(&self, body: Value) -> Result<(), String> {
        let ctx = self.ctx()?;
        let payload = serde_json::from_value(body).map_err(|e| format!("an unreadable request ({e})"))?;
        let _ = on_session_end(AxState(ctx), Json(payload)).await;
        Ok(())
    }
}

/// A handler's JSON answer: `None` for a status other than 200, an empty body (the riders' "nothing
/// to say") or text that is not JSON, as the HTTP wire reads the same response.
async fn json_body(reply: Response) -> Option<Value> {
    if reply.status() != StatusCode::OK {
        return None;
    }
    let bytes = axum::body::to_bytes(reply.into_body(), usize::MAX).await.ok()?;
    serde_json::from_slice(&bytes).ok()
}
