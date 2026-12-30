//! The Claude CLI's stdin: every line the daemon writes to a `claude -p --input-format
//! stream-json` child goes through [`ClaudeDriver`].

use crate::chat_core::drivers::{Driver, Prompt};
use std::io;
use tokio::io::{AsyncWrite, AsyncWriteExt};
use tokio::sync::Mutex;

/// The interrupts written and not yet answered, kept beside the child so the pump can tell an
/// interrupted turn from a `--resume` replay (`daemon::session::Session`).
pub trait InterruptNotes {
    /// Flags one interrupt about to be written; the token goes to [`Self::withdraw`] if the
    /// write fails.
    fn note(&self, request_id: &str) -> u64;
    /// Takes back one `note` whose interrupt never reached the child.
    fn withdraw(&self, token: u64);
}

/// A user turn: `{"type":"user","message":{"role":"user","content":<wire>}}` and a newline.
pub fn user_line(wire: &str) -> Vec<u8> {
    json_line(&serde_json::json!({ "type": "user", "message": { "role": "user", "content": wire } }))
}

/// The line [`ClaudeDriver::send_bare`] writes: the text as the whole content.
pub fn bare_line(text: &str) -> Vec<u8> {
    user_line(text)
}

/// The control request that stops the running turn without ending the process.
/// `spare_background_tasks` is the CLI's per-request form of what an SDK client declares as
/// `perTaskStopAffordance` (read in the 2.1.334 binary's interrupt schema): without it the
/// CLI also kills the agents and workflows the turn left running in the background. A CLI
/// that does not know the field treats the request as a plain interrupt.
pub fn interrupt_line(request_id: &str) -> Vec<u8> {
    json_line(&serde_json::json!({
        "type": "control_request",
        "request_id": request_id,
        "request": { "subtype": "interrupt", "spare_background_tasks": true }
    }))
}

/// The efforts the CLI's `apply_flag_settings` takes as `effortLevel` (read in the 2.1.334
/// binary's settings schema). `max` is a valid launch `--effort` but not an `effortLevel`, so
/// a pick of it needs a respawn.
pub fn live_effort_accepted(effort: &str) -> bool {
    matches!(effort, "low" | "medium" | "high" | "xhigh")
}

/// The control request that switches a running child's model; it applies to the next API call.
/// Checked against a real claude 2.1.334: the child answers `success` and its `get_settings`
/// `applied.model` is the new one.
pub fn set_model_line(request_id: &str, model: &str) -> Vec<u8> {
    json_line(&serde_json::json!({
        "type": "control_request",
        "request_id": request_id,
        "request": { "subtype": "set_model", "model": model }
    }))
}

/// The control request that switches a running child's effort: a flag-settings layer carrying
/// `effortLevel`, which the CLI reads over its `--effort` launch value (a real 2.1.334 child's
/// `get_settings` `applied.effort` followed it). Callers check [`live_effort_accepted`] first.
pub fn set_effort_line(request_id: &str, effort: &str) -> Vec<u8> {
    json_line(&serde_json::json!({
        "type": "control_request",
        "request_id": request_id,
        "request": { "subtype": "apply_flag_settings", "settings": { "effortLevel": effort } }
    }))
}

fn json_line(value: &serde_json::Value) -> Vec<u8> {
    let mut line = serde_json::to_vec(value).expect("serialize");
    line.push(b'\n');
    line
}

/// A borrowed view of one child's stdin. The stdin mutex is the order of the lines: a stamp
/// is taken under it, so two sends are stamped in the order they are written.
pub struct ClaudeDriver<'a, W, N> {
    chat: &'a str,
    stdin: &'a Mutex<W>,
    notes: &'a N,
}

impl<'a, W, N> ClaudeDriver<'a, W, N> {
    pub fn new(chat: &'a str, stdin: &'a Mutex<W>, notes: &'a N) -> Self {
        Self { chat, stdin, notes }
    }
}

/// The answer to the CLI's workspace-trust menu (option 1, "yes, trust this folder"): the one
/// stdin write that is not JSON.
pub const TRUST_ANSWER: &[u8] = b"1\n";

impl<W: AsyncWrite + Unpin, N> ClaudeDriver<'_, W, N> {
    /// Answers the workspace-trust prompt `claude -p` shows when its cwd has not been trusted
    /// before: with stdin piped it would block on a keypress for good. Stamps nothing, since
    /// no prompt hook fires for it.
    pub async fn accept_trust_prompt(&self) -> io::Result<()> {
        let mut stdin = self.stdin.lock().await;
        write_flushed(&mut *stdin, TRUST_ANSWER).await
    }

    /// Switches the running child's model with no respawn. The child's `control_response` is
    /// not read back: the pump ignores any id that is not an interrupt's.
    pub async fn set_model(&self, model: &str) -> io::Result<()> {
        let line = set_model_line(&format!("set-model-{}", uuid::Uuid::new_v4()), model);
        write_flushed(&mut *self.stdin.lock().await, &line).await
    }

    /// Switches the running child's effort with no respawn; [`live_effort_accepted`] first.
    pub async fn set_effort(&self, effort: &str) -> io::Result<()> {
        let line = set_effort_line(&format!("set-effort-{}", uuid::Uuid::new_v4()), effort);
        write_flushed(&mut *self.stdin.lock().await, &line).await
    }
}

async fn write_flushed<W: AsyncWrite + Unpin>(w: &mut W, line: &[u8]) -> io::Result<()> {
    w.write_all(line).await?;
    w.flush().await
}

impl<W, N> Driver for ClaudeDriver<'_, W, N>
where
    W: AsyncWrite + Unpin,
    N: InterruptNotes,
{
    async fn send_prompt(&self, prompt: Prompt<'_>) -> io::Result<()> {
        let line = user_line(prompt.wire);
        let mut stdin = self.stdin.lock().await;
        // Under the stdin lock, so lines reach the CLI in the order they are stamped, and
        // before the write: the CLI fires its UserPromptSubmit hook as soon as it reads the
        // line, and that hook asks the ledger who wrote it.
        // Dropped unconfirmed (a failed write, or this future cancelled mid-write), the stamp
        // undoes itself: the line never reached the CLI.
        let stamped = crate::daemon::provenance::stamp_guarded(self.chat, prompt.clean, prompt.wire, prompt.is_meta, prompt.author);
        write_flushed(&mut *stdin, &line).await?;
        stamped.confirm();
        Ok(())
    }

    async fn send_bare(&self, text: &str) -> io::Result<()> {
        debug_assert!(text.starts_with('/'), "a bare command starts with a slash: {text}");
        let line = bare_line(text);
        let mut stdin = self.stdin.lock().await;
        let stamped = crate::daemon::provenance::stamp_bare(self.chat, text);
        write_flushed(&mut *stdin, &line).await?;
        stamped.confirm();
        Ok(())
    }

    async fn interrupt(&self) -> io::Result<()> {
        let request_id = format!("interrupt-{}", uuid::Uuid::new_v4());
        let line = interrupt_line(&request_id);
        // Noted before the stdin lock and the write: the pump reads claude's
        // `control_response` for this id concurrently, and one that arrives before the
        // note would find nothing to acknowledge. A write that fails withdraws its own flag,
        // since no interrupt reached the child and the next real result is not its answer;
        // an overlapping call's flag stays.
        let token = self.notes.note(&request_id);
        let mut stdin = self.stdin.lock().await;
        if let Err(e) = write_flushed(&mut *stdin, &line).await {
            self.notes.withdraw(token);
            return Err(e);
        }
        Ok(())
    }

    async fn close_input(&self) -> io::Result<()> {
        self.stdin.lock().await.shutdown().await
    }
}
