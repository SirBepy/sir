//! The Claude CLI's stdout as a stream of CCP events: the read half of the driver, owned by the
//! one pump that drains a child.

use super::decode::ClaudeDecoder;
use crate::chat_core::drivers::{DriverEvents, Incoming};
use std::io;
use tokio::io::{AsyncBufReadExt, AsyncRead, BufReader};

/// The CLI prints this menu when its cwd was never trusted; with stdin piped it would wait on a
/// keypress for good, and the driver's write half answers it (`ClaudeDriver::accept_trust_prompt`).
const TRUST_MENU: &str = "Enter to confirm";

pub struct ClaudeEvents<R> {
    chat: String,
    reader: BufReader<R>,
    decoder: ClaudeDecoder,
    /// The line being read. Kept here, not in the call, so a `next_event` future dropped
    /// mid-line (the pump selects it against its flush timer) loses nothing: the next call
    /// carries on filling the same line.
    line: Vec<u8>,
}

impl<R: AsyncRead + Unpin> ClaudeEvents<R> {
    pub fn new(chat: &str, stdout: R) -> Self {
        Self { chat: chat.to_string(), reader: BufReader::new(stdout), decoder: ClaudeDecoder::new_live(), line: Vec::new() }
    }
}

impl<R: AsyncRead + Unpin> DriverEvents for ClaudeEvents<R> {
    /// Cancel safe: everything after the one await is synchronous.
    async fn next_event(&mut self) -> io::Result<Option<Incoming>> {
        // A line the child never terminated before it closed its output is dropped, as it always
        // was: the decoder frames by newline, so it could not read it either.
        if self.reader.read_until(b'\n', &mut self.line).await? == 0 {
            return Ok(None);
        }
        let line = std::mem::take(&mut self.line);
        // Raw stdout, off unless RUST_LOG turns this module to trace: the only way to see which
        // stream-json lines claude actually sent when a turn's reply never finalizes.
        if log::log_enabled!(log::Level::Trace) {
            let raw = String::from_utf8_lossy(&line);
            let raw = raw.trim_end();
            // 2000: a `result` line's own `result` text sits past 600 chars of usage/cost
            // fields, and that field is the one that decides whether a turn finalizes.
            let cut = raw.char_indices().nth(2000).map(|(i, _)| i).unwrap_or(raw.len());
            log::trace!("daemon stdout[{}]: {}", self.chat, &raw[..cut]);
        }
        let trust_prompt = !line.starts_with(b"{") && std::str::from_utf8(&line).is_ok_and(|s| s.contains(TRUST_MENU));
        let events = self.decoder.decode_chunk(&line);
        Ok(Some(Incoming { events, trust_prompt, line }))
    }
}
