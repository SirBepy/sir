//! agy's ACP `session/update` stream as CCP events: what the retired `--acp-shim` wrote as Claude
//! stream-json lines for `chat::parser` to read back. ACP is already CCP's base, so most kinds
//! pass through; the work is in the three places agy differs from what a card needs:
//!
//! - **Tool calls** are named and shaped like Claude's (`harness::shim::tools::map_call`), so the
//!   cards, the changes panel and the history render them unchanged. The mapped input is the
//!   event's `rawInput` and the Claude name its `_meta.conductor.toolName`. agy's `toolCallId`
//!   repeats per process, so each call gets a fresh `toolu_` id and the map lives for one turn.
//! - **A turn's end** is built from the prompt's reply, the error text and the quota reset, with
//!   the fields `chat::parser` read off the shim's `result` line.
//! - **A text block** is what streams between two tool calls: the ordinal moves each time one
//!   opens, as the parser's did for the shim's `content_block_start`.
//!
//! Pinned by `decode_tests.rs`: the S1c1 fixtures and a few turns run through this decoder
//! project to the `ChatEvent`s the shim's last run wrote (`tests/fixtures/acp/parity/`, frozen
//! when the shim was deleted in K9). Not here: the turn loop, the permission relay, the journal.

use serde_json::{json, Value};

use crate::chat::markers::{detect_autopilot, detect_awaiting};
use crate::chat_core::drivers::claude::decode::error_kind;
use crate::chat_core::event::{
    CcpEvent, PlanEntry, TokenUsage, ToolCall, ToolCallUpdate, ToolConductorMeta, ToolKind, ToolMeta, ToolStatus,
};
use crate::chat_core::ext::{StopReason, TurnEnd};
use crate::harness::acp::wire::{ContentBlock, PromptResult, SessionUpdate, StopReason as AcpStop, Update, Usage};
use crate::harness::acp::{AcpError, AcpErrorKind};
use crate::harness::shim::tools::{ToolResultOut, ToolUseOut, TurnTools};
use crate::harness::shim::{error_text, quota};
use crate::types::chat::ContentBlock as ChatBlock;

pub struct AcpDecoder {
    /// The MCP server names handed to agy, for splitting `mcp_<server>_<tool>`.
    servers: Vec<String>,
    tools: TurnTools,
    /// Ordinal of the current text block, bumped when a chunk opens a new one. Never reset: a
    /// consumer treats a changed ordinal as a new block, across turns too.
    text_block: u64,
    block_open: bool,
    /// Text since the last tool call: a turn's `TurnEnd` carries only what follows the last call,
    /// the earlier text has already been streamed.
    segment: String,
    /// The latest mode agy announced that is not `default` (the shim keeps the last too, and names
    /// it in its end-of-chat text). From then on its calls may skip the permission relay, so the
    /// turn loop must end the chat (K8b1 reads this).
    mode_drift: Option<String>,
    /// Whether a usage limit on this chat's model may block the Google account (see
    /// `quota::model_blocks_account`).
    limit_blocks_account: bool,
}

impl AcpDecoder {
    pub fn new(servers: Vec<String>) -> Self {
        Self {
            tools: TurnTools::new(servers.clone()),
            servers,
            text_block: 0,
            block_open: false,
            segment: String::new(),
            mode_drift: None,
            limit_blocks_account: true,
        }
    }

    /// The model the chat runs, which decides whether a usage limit blocks the account.
    pub fn for_model(mut self, model: Option<&str>) -> Self {
        self.limit_blocks_account = quota::model_blocks_account(model);
        self
    }

    /// The first event of every turn, before anything it streams: the pump marks the chat busy on
    /// it, also for a turn that opens with a tool call. Starts a fresh tool-call map.
    pub fn begin_turn(&mut self) -> Vec<CcpEvent> {
        self.tools = TurnTools::new(self.servers.clone());
        self.segment.clear();
        self.block_open = false;
        vec![CcpEvent::TurnStarted]
    }

    /// The mode agy switched itself to, once, when it is not `default`.
    pub fn take_mode_drift(&mut self) -> Option<String> {
        self.mode_drift.take()
    }

    /// Ends the text said so far without ending the turn, for a turn that asks agy a second time
    /// (the Stop follow-up): the first round's text is closed, so the `TurnEnd` carries only the
    /// last round's, as the shim's `emit_segment` did.
    pub fn close_text(&mut self) {
        self.segment.clear();
        self.block_open = false;
    }

    /// A result for every tool call that never ended, at the end of one prompt round: a card
    /// must not spin, and the next round starts with a fresh map of calls.
    pub fn close_open_tools(&mut self) -> Vec<CcpEvent> {
        let ts = now_ms();
        self.tools.close_open().into_iter().map(|r| tool_result(r, ts)).collect()
    }

    /// A turn the driver itself ended with `text` as its result (agy switched itself out of the
    /// pinned mode): the error end `finish_turn` builds for an agent error, with the driver's words.
    pub fn finish_turn_with_error_text(&mut self, text: String, duration_ms: u64) -> Vec<CcpEvent> {
        let ts = now_ms();
        let mut out: Vec<CcpEvent> = self.tools.close_open().into_iter().map(|r| tool_result(r, ts)).collect();
        self.segment.clear();
        self.block_open = false;
        out.push(CcpEvent::TurnEnd(TurnEnd {
            stop_reason: StopReason::EndTurn,
            usage: TokenUsage::default(),
            is_error: true,
            ok_stated: false,
            error_kind: Some(error_kind(&text)),
            interrupted: false,
            awaiting: None,
            autopilot_changed: None,
            has_thinking: false,
            cost_usd: 0.0,
            duration_ms,
            result_text: text,
            timestamp: ts,
        }));
        out
    }

    /// One `session/update` of the running turn.
    pub fn update(&mut self, u: SessionUpdate) -> Vec<CcpEvent> {
        self.update_at(u, now_ms())
    }

    fn update_at(&mut self, u: SessionUpdate, ts: i64) -> Vec<CcpEvent> {
        match u.update {
            Update::AgentMessageChunk(ContentBlock::Text(t)) if !t.is_empty() => {
                if !self.block_open {
                    self.block_open = true;
                    self.text_block += 1;
                }
                self.segment.push_str(&t);
                vec![CcpEvent::AgentMessageChunk { content: ChatBlock::Text { text: t }, block: self.text_block, timestamp: ts }]
            }
            Update::AgentThoughtChunk(ContentBlock::Text(t)) if !t.is_empty() => {
                vec![CcpEvent::AgentThoughtChunk { content: ChatBlock::Text { text: t }, block: self.text_block, timestamp: ts }]
            }
            Update::ToolCall(call) => match self.tools.on_call(&call) {
                Some(out) => {
                    // The text before a call is closed; what follows opens a new block.
                    self.block_open = false;
                    self.segment.clear();
                    vec![tool_call(out, call.kind.as_deref(), ts)]
                }
                None => vec![],
            },
            Update::ToolCallUpdate(call) => self.tools.on_update(&call).map(|r| tool_result(r, ts)).into_iter().collect(),
            // Zero says nothing about the context, as for the Claude stream.
            Update::UsageUpdate { used, size } if used > 0 => {
                vec![CcpEvent::UsageUpdate { used, size: (size > 0).then_some(size), model: None }]
            }
            Update::SessionInfo { title } => vec![CcpEvent::SessionInfoUpdate { title }],
            Update::Plan { entries } => vec![CcpEvent::Plan { entries: entries.iter().map(plan_entry).collect() }],
            Update::AvailableCommands { commands } => {
                vec![CcpEvent::AvailableCommandsUpdate { available_commands: Value::Array(cut_commands(&commands)) }]
            }
            Update::CurrentModeUpdate { mode_id } => {
                if mode_id != "default" {
                    self.mode_drift = Some(mode_id.clone());
                }
                vec![CcpEvent::CurrentModeUpdate { current_mode_id: mode_id }]
            }
            Update::ConfigOptionUpdate { config_options } => {
                // A mode option with no readable value is not `default` either.
                if let Some(opt) = config_options.iter().find(|o| o.id == "mode").filter(|o| o.current_value.as_deref() != Some("default")) {
                    self.mode_drift = Some(opt.current_value.clone().unwrap_or_else(|| "unknown".to_string()));
                }
                vec![CcpEvent::ConfigOptionUpdate { config_options: serde_json::to_value(&config_options).unwrap_or(Value::Null) }]
            }
            // An image chunk, a replayed user chunk and a kind this client does not type have no
            // line, as on the shim's wire.
            _ => vec![],
        }
    }

    /// The events that close a turn: a result for every call that never ended (so no card spins),
    /// the usage-limit block when the error reads as one, then the `TurnEnd`.
    pub fn finish_turn(&mut self, reply: Result<PromptResult, AcpError>, duration_ms: u64) -> Vec<CcpEvent> {
        self.finish_turn_at(reply, duration_ms, now_ms())
    }

    pub(super) fn finish_turn_at(&mut self, reply: Result<PromptResult, AcpError>, duration_ms: u64, ts_ms: i64) -> Vec<CcpEvent> {
        let mut out: Vec<CcpEvent> = self.tools.close_open().into_iter().map(|r| tool_result(r, ts_ms)).collect();
        // The `TurnEnd` carries the text after the last call only.
        let last = std::mem::take(&mut self.segment);
        self.block_open = false;
        let end = match reply {
            Ok(r) => ok_end(&r, last, duration_ms, ts_ms),
            Err(e) => {
                if self.limit_blocks_account {
                    out.extend(rate_limit(&e, ts_ms / 1000));
                }
                error_end(&e, duration_ms, ts_ms)
            }
        };
        out.push(CcpEvent::TurnEnd(end));
        out
    }
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

fn tool_call(out: ToolUseOut, agy_kind: Option<&str>, ts: i64) -> CcpEvent {
    CcpEvent::ToolCall(ToolCall {
        tool_call_id: out.id,
        title: out.mapped.name.clone(),
        kind: tool_kind(agy_kind),
        status: ToolStatus::InProgress,
        raw_input: out.mapped.input,
        meta: ToolMeta { conductor: ToolConductorMeta { tool_name: out.mapped.name, parent_tool_use_id: None } },
        timestamp: ts,
    })
}

fn tool_result(r: ToolResultOut, ts: i64) -> CcpEvent {
    CcpEvent::ToolCallUpdate(ToolCallUpdate {
        tool_call_id: r.id,
        status: if r.is_error { ToolStatus::Failed } else { ToolStatus::Completed },
        content: vec![ChatBlock::Text { text: r.text }],
        timestamp: ts,
    })
}

/// agy reports ACP's own kind strings; one it does not know is `other`.
fn tool_kind(kind: Option<&str>) -> ToolKind {
    match kind {
        Some("read") => ToolKind::Read,
        Some("edit") => ToolKind::Edit,
        Some("delete") => ToolKind::Delete,
        Some("move") => ToolKind::Move,
        Some("search") => ToolKind::Search,
        Some("execute") => ToolKind::Execute,
        Some("think") => ToolKind::Think,
        Some("fetch") => ToolKind::Fetch,
        Some("switch_mode") => ToolKind::SwitchMode,
        _ => ToolKind::Other,
    }
}

fn plan_entry(v: &Value) -> PlanEntry {
    let text = |k: &str, default: &str| v.get(k).and_then(Value::as_str).unwrap_or(default).to_string();
    PlanEntry { content: text("content", ""), priority: text("priority", "medium"), status: text("status", "pending") }
}

/// agy's slash commands cut to what the composer's popup draws: the name without its slash, the
/// description and the input hint. A nameless entry is dropped. The shim wrote the same cut, which
/// the frozen parity goldens hold.
fn cut_commands(commands: &[Value]) -> Vec<Value> {
    commands
        .iter()
        .filter_map(|c| {
            let name = c.get("name")?.as_str()?.trim_start_matches('/');
            if name.is_empty() {
                return None;
            }
            Some(json!({
                "name": name,
                "description": c.get("description").and_then(Value::as_str).unwrap_or(""),
                "args": c.pointer("/input/hint").and_then(Value::as_str),
            }))
        })
        .collect()
}

fn usage_of(usage: &Option<Usage>) -> TokenUsage {
    let u = usage.clone().unwrap_or_default();
    TokenUsage {
        input: u.input_tokens.unwrap_or(0),
        output: u.output_tokens.unwrap_or(0),
        cache_creation: u.cached_write_tokens.unwrap_or(0),
        cache_read: u.cached_read_tokens.unwrap_or(0),
    }
}

/// The agent's own stop reason, one for one. The shim ignored it (every reply was an end of turn);
/// the core states it so the turn loop can tell a cancel, a cut-off and a refusal apart.
fn stop_reason(s: AcpStop) -> StopReason {
    match s {
        AcpStop::MaxTokens => StopReason::MaxTokens,
        AcpStop::MaxTurnRequests => StopReason::MaxTurnRequests,
        AcpStop::Refusal => StopReason::Refusal,
        AcpStop::Cancelled => StopReason::Cancelled,
        AcpStop::EndTurn | AcpStop::Other => StopReason::EndTurn,
    }
}

fn ok_end(r: &PromptResult, text: String, duration_ms: u64, ts: i64) -> TurnEnd {
    TurnEnd {
        stop_reason: stop_reason(r.stop_reason),
        usage: usage_of(&r.usage),
        is_error: false,
        ok_stated: true,
        error_kind: None,
        interrupted: false,
        awaiting: detect_awaiting(&text),
        autopilot_changed: detect_autopilot(&text),
        // The shim never marked thinking, and the frozen parity goldens hold the wire equal to it.
        has_thinking: false,
        cost_usd: 0.0,
        duration_ms,
        result_text: text,
        timestamp: ts,
    }
}

/// A failed turn: the error text is the result, and its kind is what the text shows (the same
/// reading `ClaudeDecoder` gives the shim's error `result` line), so `net_retry` and the sign-in
/// card see what they always saw. `UsageLimit` is set by `after_turn` from the [`rate_limit`]
/// event that precedes this one; `Died` stays with `after_exit`.
fn error_end(e: &AcpError, duration_ms: u64, ts: i64) -> TurnEnd {
    let text = error_text(e);
    TurnEnd {
        stop_reason: StopReason::EndTurn,
        usage: TokenUsage::default(),
        is_error: true,
        ok_stated: false,
        error_kind: Some(error_kind(&text)),
        interrupted: false,
        awaiting: None,
        autopilot_changed: None,
        has_thinking: false,
        cost_usd: 0.0,
        duration_ms,
        result_text: text,
        timestamp: ts,
    }
}

/// The block the daemon puts a Google account behind until its quota resets, from a usage-limit
/// error whose reset text reads as a moment still ahead. The info is the Claude CLI's own
/// `rate_limit_info` shape: `daemon::rate_limit` parses `resetsAt` back out of it. `None` for any
/// other error and for a reset that does not read, which leaves only the plain error end.
fn rate_limit(e: &AcpError, now_secs: i64) -> Option<CcpEvent> {
    let AcpErrorKind::UsageLimit { reset: Some(text) } = &e.kind else { return None };
    let at = quota::reset_epoch(text, now_secs)?;
    let info = json!({"status": "rejected", "rateLimitType": quota::window_type(at, now_secs), "resetsAt": at});
    Some(CcpEvent::RateLimit { info, resets_at: Some(at) })
}
