//! The deep dive (Joe, 2026-12-11): for mail rodge says is urgent AND needs a reply,
//! a worker reads the whole conversation and past mail with that person, puts a
//! reply draft into rodge, and Jarvis tells Joe in one line. Each dive costs about
//! 10 to 25 calls of his weekly cap, so it is off until he turns it on, and it
//! has hard caps (`TriageLinkSettings`: per hour, per day, tool calls, minutes).
//!
//! The pieces, in the order a hostile mail would meet them:
//! - `brief`: rodge's own brief tools. A proposal becomes a brief in rodge, where
//!   Joe approves it (or his switch there does); Conductor only starts a worker
//!   for a brief rodge lists as approved, and never approves one.
//! - `worker`: the `claude` child. It has no built-in tool at all (`--tools ""`),
//!   no MCP server but the one below, and a playbook that calls mail untrusted data.
//! - `ctl` + `handle`: the door to rodge. The tool allowlist lives here, in the
//!   daemon, so it holds whatever the model is talked into. See `ctl.rs`.
//! - `step`: the loop's part: make briefs, start one worker, end it visibly, tell
//!   rodge and Jarvis.
//!
//! No mail text is logged or stored by any of it: ids and fixed words only.

mod brief;
mod ctl;
mod step;
#[cfg(test)]
mod tests;
mod worker;

use crate::util::BoxFut;
use ctl::Route;
use serde_json::{json, Value};
use std::sync::Arc;

pub use ctl::{lookup, DiveCtl};
pub use worker::ClaudeHost;

/// How a worker process ended, before the daemon reads what it left behind.
#[derive(Debug, PartialEq, Eq)]
pub enum WorkerEnd {
    Exited { success: bool },
    TimedOut,
    /// The controller asked for it to be stopped (see `ctl::AbortWhy`).
    Aborted,
    /// Joe turned the link or the dive switch off while it ran.
    Stopped,
    /// The worker could not even start (no account, drift, metered billing).
    StartFailed,
}

/// What the runner needs from outside: a worker process and a way to tell Jarvis.
/// Tests stand in for both.
pub trait DiveHost: Send + Sync {
    /// Runs one worker for `ctl` and returns how it ended. `keep_going` is read about
    /// every two seconds; false stops the worker.
    fn run<'a>(&'a self, ctl: Arc<DiveCtl>, secs: u64, keep_going: &'a (dyn Fn() -> bool + Sync)) -> BoxFut<'a, WorkerEnd>;

    /// Queues one wake line for Jarvis. False when there is no Jarvis to tell.
    fn tell_jarvis(&self, line: String) -> bool;
}

fn error_reply(request: &[u8], text: &str) -> Value {
    let id = serde_json::from_slice::<Value>(request).ok().and_then(|v| v.get("id").cloned()).unwrap_or(Value::Null);
    json!({"jsonrpc": "2.0", "id": id, "error": {"code": -32000, "message": text}})
}

/// One request of a worker's `claude`: decided by the controller, then answered
/// here or by rodge (with the daemon's own sign-in, which the worker never sees).
/// `None` means a notification, which has no answer.
pub async fn handle(ctl: &Arc<DiveCtl>, body: &[u8]) -> Option<Value> {
    let route = ctl.route(body);
    match &route {
        Route::Ack => None,
        Route::Reply(v) => Some(v.clone()),
        Route::Forward { .. } => {
            let token = match &ctl.store {
                Some(p) => crate::daemon::mcp_oauth::access_token(p, &ctl.rodge_url).await,
                None => None,
            };
            let Some(token) = token else { return Some(error_reply(body, "the sign-in to rodge lapsed")) };
            let Ok(text) = String::from_utf8(body.to_vec()) else { return Some(error_reply(body, "not text")) };
            match super::client::post_rpc(&ctl.rodge_url, &token, text).await {
                Ok((content_type, bytes)) => match ctl.filter_reply(&route, &content_type, &bytes) {
                    Some(v) => Some(v),
                    None => Some(error_reply(body, "rodge's answer was refused")),
                },
                Err(e) => Some(error_reply(body, &e.to_string())),
            }
        }
    }
}
