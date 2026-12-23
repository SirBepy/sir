//! Chat drivers: one module per provider, each turning its child's output into CCP events and
//! owning the writes into the child.
//!
//! K4 added [`Driver`] with the write half; the read half (`next_event`, resume, permission
//! answers) joins it in K4b and the Gemini rounds.

pub mod claude;

use std::io;

/// One user turn for a driver to write. The caller decides the text (sentinels, mention block,
/// subchats note and every record a message updates are the daemon's policy, in
/// `daemon::lifecycle`); the driver only puts it on the wire.
#[derive(Debug, Clone, Copy)]
pub struct Prompt<'a> {
    /// What the sender gave, before any decoration: what the provenance ledger matches.
    pub clean: &'a str,
    /// The text that reaches the child.
    pub wire: &'a str,
    pub is_meta: bool,
    pub author: Option<&'a str>,
}

/// The write side of a chat child. Each method returns once its bytes are flushed, or the
/// write error; a failed write leaves no record behind that says it happened.
#[allow(async_fn_in_trait)]
pub trait Driver {
    /// A user turn.
    async fn send_prompt(&self, prompt: Prompt<'_>) -> io::Result<()>;
    /// A slash command the daemon itself issues (`/compact <focus>`), as the whole content:
    /// no sentinels, mention block or echo.
    async fn send_bare(&self, text: &str) -> io::Result<()>;
    /// Stops the running turn and keeps the process.
    async fn interrupt(&self) -> io::Result<()>;
    /// Ends the input so the child exits on its own.
    async fn close_input(&self) -> io::Result<()>;
}
