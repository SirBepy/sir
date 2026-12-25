//! Chat drivers: one module per provider, each turning its child's output into CCP events and
//! owning the writes into the child.
//!
//! A driver has two halves. [`Driver`] is the write half: shared (`&self`), called from every
//! sender in `daemon::lifecycle`. [`DriverEvents`] is the read half: owned (`&mut self`) by the
//! one pump that drains the child, which reads CCP from `next_event` and never a raw line.
//! Resume and permission answers join in the Gemini rounds.

pub mod acp;
pub mod claude;
pub mod codex;

use crate::chat_core::event::CcpEvent;
use std::io;

/// What a core chat's task returns when its agent was lost in the middle of a turn (it died,
/// timed out, or was ended for switching its own mode). That turn's error end has already reached
/// the pump and cleared `busy`, so the exit handler reads this code to know the chat did not end
/// between turns (`daemon::pump::exit`). A clean end is 0.
pub const EXIT_AGENT_LOST: i32 = 1;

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

/// What one read from a child yields: the CCP events of one source line (none for a line that
/// says nothing, which still proves the child is alive) and what the pump needs besides them.
#[derive(Debug)]
pub struct Incoming {
    pub events: Vec<CcpEvent>,
    /// The child printed its workspace-trust menu and waits for the answer a driver's write half
    /// gives; not CCP, so it rides here.
    pub trust_prompt: bool,
    /// The source line, for the pump's idle-line log only: nothing decides from it.
    pub line: Vec<u8>,
}

/// The read half of a chat child.
#[allow(async_fn_in_trait)]
pub trait DriverEvents {
    /// The next read: `None` once the child's output has ended. Safe to drop mid-await (the pump
    /// selects it against a timer): a half-read line is kept for the next call.
    async fn next_event(&mut self) -> io::Result<Option<Incoming>>;
}
