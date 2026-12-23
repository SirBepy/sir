//! The in-process wire of `chat_core::hooks::TurnHooks`: a driver that runs inside the daemon
//! calls the same handlers the HTTP routes do (`subchat_write_guard::decide`,
//! `commit_lock`, `permission::permission_decision`) as function calls, with no port, no JSON
//! round trip over a socket and no way for a daemon restart to leave it talking to a stranger.
//!
//! The guard logic itself is `chat_core::hooks::Hooks`, shared with the shim's HTTP wire. This
//! file only reaches the handlers, and keeps their fail-closed rule: a daemon whose state is
//! gone, or a request body the permission route would not decode, is "could not be asked", which
//! `Hooks` turns into a refusal.
// Nothing builds one yet: the core Gemini driver takes it in K8b2/K8c.
#![allow(dead_code)]

use std::sync::{Arc, Weak};
use std::time::Duration;

use serde_json::Value;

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
}
