//! Opening a Codex chat's thread in the daemon's own process: start `codex app-server`,
//! `initialize`, resume the chat's thread or start a new one, and record the pair in the session
//! map. The same shape and the same texts as `acp::open` (Google), over Codex's thread calls.
//!
//! Every thread call runs `account/read` first (the client does it), so a thread never opens under
//! a sign-in that is not ChatGPT. The sandbox and the approval policy ride on every call
//! (`wire::check_pinned`). The developer instructions and the MCP servers ride on the thread
//! calls, which is the only place Codex takes them.
//!
//! The session map's `agy_session_id` field holds the Codex thread id (the map is the Google
//! chat's, reused as it is: one file per chat, a fingerprint of the instructions, a flag for a turn
//! cut off by a kill).

use std::path::PathBuf;

use serde_json::Value;
use tokio::sync::mpsc::UnboundedReceiver;

use super::client::{AppServerClient, ApprovalHandler, Notification};
use super::env::CodexEnv;
use super::error::CodexErrorKind;
use super::wire::{ApprovalPolicy, ThreadParams};
use crate::harness::shim::session_map::{self, SessionRecord};
use crate::harness::shim::{CUT_OFF_NOTE, FRESH_START_NOTE};

pub struct OpenParams<'a> {
    /// The Conductor chat id: the key of the session map.
    pub session_id: &'a str,
    pub resume: bool,
    pub model: Option<&'a str>,
    /// The developer instructions (`inputs::developer_instructions`). Their fingerprint decides
    /// whether a resume sends them again.
    pub instructions: &'a str,
    /// The thread's `config` (`inputs::mcp_config`).
    pub config: Option<&'a Value>,
    pub approval: ApprovalPolicy,
}

/// An open that failed: the text is what the chat shows as the error.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OpenError {
    pub text: String,
    /// The app-server's own error kind, when the failure came from it (`Auth` is a sign-in that
    /// is missing or is not ChatGPT).
    pub kind: Option<CodexErrorKind>,
}

impl OpenError {
    fn text(text: impl Into<String>) -> OpenError {
        OpenError { text: text.into(), kind: None }
    }

    fn codex(e: &super::CodexError) -> OpenError {
        OpenError { text: e.message.clone(), kind: Some(e.kind) }
    }
}

/// A thread that is open.
pub struct Opened {
    pub client: AppServerClient,
    pub notifications: UnboundedReceiver<Notification>,
    pub thread_id: String,
    pub record: SessionRecord,
    /// Goes in front of the next prompt: a fresh thread after a failed restore, or a turn cut off
    /// by a kill.
    pub note: Option<&'static str>,
    config_dir: PathBuf,
    session_id: String,
}

impl Opened {
    /// Records whether a turn is running, so a kill mid-turn is told to the model next time.
    pub fn mark_turn(&mut self, open: bool) {
        self.record.turn_open = open;
        if let Err(e) = session_map::save(&self.config_dir, &self.session_id, &self.record) {
            log::warn!("codex driver: cannot save the session map: {e}");
        }
    }
}

/// Starts the server and opens the chat's thread.
pub async fn open(env: &CodexEnv, p: OpenParams<'_>, on_approval: ApprovalHandler) -> Result<Opened, OpenError> {
    let cwd = env.cwd.to_string_lossy().into_owned();
    let hash = session_map::fingerprint(p.instructions);
    let command = (env.command)().map_err(OpenError::text)?;
    let (client, notifications) = AppServerClient::spawn(command, on_approval, env.timeouts)
        .map_err(|e| OpenError::text(format!("Could not start Codex: {e}. Is it installed?")))?;
    if let Err(e) = client.initialize().await {
        client.kill().await;
        return Err(OpenError::codex(&e));
    }

    let model = p.model.filter(|m| !m.is_empty() && *m != "default");
    let record = if p.resume { session_map::load(&env.config_dir, p.session_id) } else { None };
    let mut note = None;
    let mut opened = None;
    if let Some(rec) = &record {
        // The instructions go again only when they changed: a resumed thread keeps its own.
        let send = (rec.prompt_hash != hash).then_some(p.instructions);
        let thread = ThreadParams {
            cwd: &cwd,
            model,
            approval: p.approval,
            developer_instructions: send,
            config: p.config,
        };
        match client.thread_resume(&rec.agy_session_id, &thread).await {
            Ok(t) => {
                if rec.turn_open {
                    note = Some(CUT_OFF_NOTE);
                }
                opened = Some((t.thread_id, SessionRecord { agy_session_id: rec.agy_session_id.clone(), prompt_hash: hash.clone(), turn_open: rec.turn_open }));
            }
            // A sign-in problem or a dead server fails a new thread the same way.
            Err(e) if matches!(e.kind, CodexErrorKind::Auth | CodexErrorKind::Died | CodexErrorKind::Timeout) => {
                client.kill().await;
                return Err(OpenError::codex(&e));
            }
            // The thread is gone (or Codex would not load it): start over, and say so.
            Err(e) => log::warn!("codex driver: could not resume thread {}: {}", rec.agy_session_id, e.message),
        }
    }
    let (thread_id, record) = match opened {
        Some(o) => o,
        None => {
            if p.resume {
                note = Some(FRESH_START_NOTE);
            }
            let thread = ThreadParams { cwd: &cwd, model, approval: p.approval, developer_instructions: Some(p.instructions), config: p.config };
            match client.thread_start(&thread).await {
                Ok(t) => {
                    let record = SessionRecord { agy_session_id: t.thread_id.clone(), prompt_hash: hash, turn_open: false };
                    (t.thread_id, record)
                }
                Err(e) => {
                    client.kill().await;
                    return Err(OpenError::codex(&e));
                }
            }
        }
    };
    if let Err(e) = session_map::save(&env.config_dir, p.session_id, &record) {
        log::warn!("codex driver: cannot save the session map: {e}");
    }
    Ok(Opened { client, notifications, thread_id, record, note, config_dir: env.config_dir.clone(), session_id: p.session_id.to_string() })
}

#[cfg(test)]
#[path = "open_tests.rs"]
mod tests;
