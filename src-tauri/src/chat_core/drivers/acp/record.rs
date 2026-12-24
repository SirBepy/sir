//! What a core Google chat writes to its journal (K8c).
//!
//! The live stream a driver reports is shaped for the pump: text arrives in chunks, a turn's end
//! carries its closing text. A journal is read back as history, the context percent and the
//! facts scan, so it holds the shape those readers fold: a whole `agent_message` for each stretch
//! of text a tool call closes, the tool calls and their results, the usage rows, and the turn's
//! end with its closing text. A chunk, a thought, a plan, the command list and the mode
//! announcements are live-only and never written.
//!
//! Reading a journal back through `project` therefore draws what the shim's Claude-format
//! transcript drew: the user's message, the text before each tool call, the call, its result, the
//! closing text and a usage row.

use crate::chat_core::event::CcpEvent;
use crate::types::chat::ContentBlock;

/// Turns the live events of one chat into the events its journal holds. Holds only the text since
/// the last tool call.
#[derive(Default)]
pub struct Recorder {
    text: String,
}

impl Recorder {
    pub fn new() -> Self {
        Self::default()
    }

    /// The journal's record of what the user said. `clean` is the text without the daemon's
    /// sentinels: the flags carry what they said.
    pub fn user(clean: &str, is_meta: bool, author: Option<&str>, ts: i64) -> CcpEvent {
        CcpEvent::UserMessage {
            content: vec![ContentBlock::Text { text: clean.to_string() }],
            timestamp: ts,
            remote_echo: false,
            is_meta,
            author_session_id: author.map(str::to_string),
            client_msg_id: None,
        }
    }

    /// The text said since the last tool call: what the model said last, which Stop is shown.
    pub fn pending_text(&self) -> &str {
        &self.text
    }

    /// The text said since the last tool call as one whole message, when there is some. Also the
    /// close of a round that a follow-up prompt ends.
    pub fn flush_text(&mut self, ts: i64) -> Option<CcpEvent> {
        let text = std::mem::take(&mut self.text);
        (!text.is_empty()).then(|| CcpEvent::AgentMessage { content: vec![ContentBlock::Text { text }], streaming: false, timestamp: ts })
    }

    /// What the journal gets for one live event: nothing, the event, or a message ahead of it.
    pub fn record(&mut self, ev: &CcpEvent) -> Vec<CcpEvent> {
        match ev {
            CcpEvent::AgentMessageChunk { content: ContentBlock::Text { text }, .. } => {
                self.text.push_str(text);
                vec![]
            }
            CcpEvent::ToolCall(call) => {
                // The text before a call is closed and written first, so history keeps the order
                // the user saw.
                let mut out: Vec<CcpEvent> = self.flush_text(call.timestamp).into_iter().collect();
                out.push(ev.clone());
                out
            }
            CcpEvent::TurnEnd(end) => {
                // A turn that worked ends with the text after its last call, which the end itself
                // carries. A failed one says the error, so the text it had written is kept.
                let mut out: Vec<CcpEvent> = if end.is_error { self.flush_text(end.timestamp).into_iter().collect() } else { Vec::new() };
                self.text.clear();
                out.push(ev.clone());
                out
            }
            CcpEvent::ToolCallUpdate(_)
            | CcpEvent::UsageUpdate { .. }
            | CcpEvent::SessionInfoUpdate { .. }
            | CcpEvent::ReviewRun(_)
            | CcpEvent::SessionEnded { .. }
            | CcpEvent::UserMessage { .. }
            | CcpEvent::AgentMessage { .. } => vec![ev.clone()],
            _ => vec![],
        }
    }
}

#[cfg(test)]
#[path = "record_tests.rs"]
mod tests;
