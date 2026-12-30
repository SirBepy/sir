//! The Claude CLI's stream-json (live) and transcript JSONL (history) as CCP events.
//!
//! Two modes, each pinned byte for byte against the parser it will replace
//! (`chat_core/drivers/claude/golden_tests.rs`): `Live` against `ParserContext::new_live().feed`,
//! `History` against `chat::parser::parse_line`. Where the parser has an odd corner (a user line
//! with only tool results still raises an empty user message, a `usage: null` assistant line still
//! raises a zero usage) this decoder keeps it, because the projection must equal the parser until
//! the parser is retired.
//!
//! `docs/architecture/chat-core.md` lists every field read off a raw line and its CCP home.

use crate::chat::markers::{detect_autopilot, detect_awaiting};
use crate::chat::parser::blocks::{extract_content_blocks, strip_daemon_author_sentinel, strip_daemon_meta_sentinel};
use crate::chat::parser::{event_timestamp, tool_result_output};
use crate::chat_core::event::{
    CcpEvent, MessageUsage, TokenUsage, ToolCall, ToolCallUpdate, ToolConductorMeta, ToolKind, ToolMeta, ToolStatus,
};
use crate::chat_core::ext::{ErrorKind, StopReason, TurnEnd};
use crate::types::chat::ContentBlock;
use serde_json::Value;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    /// A running child's stdout: stream events, a `result` line per turn, the full assistant line
    /// suppressed except for what only it carries.
    Live,
    /// A persisted transcript: whole assistant lines with their own usage, no result lines.
    History,
}

pub struct ClaudeDecoder {
    mode: Mode,
    /// Bytes of a line not yet ended by `\n` (`decode_chunk` only).
    buf: Vec<u8>,
    /// Ordinal of the current text block, bumped on every `content_block_start` of type text.
    text_block: u64,
    /// A thinking block was seen on this stream. Sticky for the decoder's life, like the parser's.
    has_thinking: bool,
    /// A turn has streamed and its `result` has not come yet: `TurnStarted` fires once per turn.
    turn_open: bool,
}

impl ClaudeDecoder {
    pub fn new(mode: Mode) -> Self {
        Self { mode, buf: Vec::with_capacity(4096), text_block: 0, has_thinking: false, turn_open: false }
    }

    pub fn new_live() -> Self {
        Self::new(Mode::Live)
    }

    pub fn new_history() -> Self {
        Self::new(Mode::History)
    }

    /// Bytes as they arrive from the child's stdout: complete lines are decoded, a partial one is
    /// kept for the next call. Same line rules as `ParserContext::feed` (a trailing `\r` is
    /// dropped, a blank line is skipped).
    pub fn decode_chunk(&mut self, bytes: &[u8]) -> Vec<CcpEvent> {
        self.buf.extend_from_slice(bytes);
        let mut events = Vec::new();
        while let Some(pos) = self.buf.iter().position(|&b| b == b'\n') {
            let line: Vec<u8> = self.buf.drain(..=pos).collect();
            let len = line.len().saturating_sub(1);
            let trimmed = if len > 0 && line[len - 1] == b'\r' { len - 1 } else { len };
            let line_str = String::from_utf8_lossy(&line[..trimmed]);
            if line_str.trim().is_empty() {
                continue;
            }
            events.extend(self.decode_line(&line_str));
        }
        events
    }

    /// One complete line. A line that is not JSON, or has no `type`, decodes to nothing.
    pub fn decode_line(&mut self, line: &str) -> Vec<CcpEvent> {
        let Ok(v) = serde_json::from_str::<Value>(line) else { return vec![] };
        let Some(ty) = v.get("type").and_then(Value::as_str) else { return vec![] };
        let ts = event_timestamp(&v);
        if self.mode == Mode::Live {
            match ty {
                "stream_event" => {
                    if let Some(events) = self.stream_event(&v, ts) {
                        return events;
                    }
                }
                "result" => return vec![self.result(&v, ts)],
                // The streamed deltas and the `result` line already carry this line's text and
                // usage. Only a complete tool call, the CLI's own 529 retry and the context figure
                // live nowhere else.
                "assistant" => {
                    let mut out = api_retry(&v);
                    out.extend(tool_calls(&v, ts));
                    out.extend(context_usage(&v, Mode::Live));
                    return out;
                }
                _ => {}
            }
        }
        decode_plain(&v, ty, ts)
    }

    /// `None` when the line has no `event.type`: it then decodes as any other (unknown) line.
    fn stream_event(&mut self, v: &Value, ts: i64) -> Option<Vec<CcpEvent>> {
        let event = v.get("event")?;
        let event_type = event.get("type").and_then(Value::as_str)?;
        let mut out = Vec::new();
        if !self.turn_open {
            self.turn_open = true;
            out.push(CcpEvent::TurnStarted);
        }
        match event_type {
            "content_block_start" => {
                match event.get("content_block").and_then(|c| c.get("type")).and_then(Value::as_str) {
                    Some("text") => self.text_block += 1,
                    Some("thinking") => self.has_thinking = true,
                    _ => {}
                }
            }
            "content_block_delta" => {
                // thinking, signature and input_json deltas carry nothing the app shows.
                let delta = event.get("delta");
                let is_text = delta.and_then(|d| d.get("type")).and_then(Value::as_str) == Some("text_delta");
                if let (true, Some(text)) = (is_text, delta.and_then(|d| d.get("text")).and_then(Value::as_str)) {
                    out.push(CcpEvent::AgentMessageChunk {
                        content: ContentBlock::Text { text: text.to_string() },
                        block: self.text_block,
                        timestamp: ts,
                    });
                }
            }
            // message_start, content_block_stop, message_delta, message_stop are bookkeeping: the
            // `result` line ends the turn.
            _ => {}
        }
        Some(out)
    }

    fn result(&mut self, v: &Value, ts: i64) -> CcpEvent {
        self.turn_open = false;
        let text = v.get("result").and_then(Value::as_str).unwrap_or("");
        let usage = v.get("usage");
        let n = |key: &str| usage.and_then(|u| u.get(key)).and_then(Value::as_u64).unwrap_or(0);
        let stated = v.get("is_error").and_then(Value::as_bool);
        let is_error = stated.unwrap_or(false);
        CcpEvent::TurnEnd(TurnEnd {
            stop_reason: stop_reason(v),
            usage: TokenUsage {
                input: n("input_tokens"),
                output: n("output_tokens"),
                cache_creation: n("cache_creation_input_tokens"),
                cache_read: n("cache_read_input_tokens"),
            },
            is_error,
            ok_stated: stated == Some(false),
            error_kind: is_error.then(|| error_kind(text)),
            interrupted: false,
            awaiting: detect_awaiting(text),
            autopilot_changed: detect_autopilot(text),
            has_thinking: self.has_thinking,
            cost_usd: v.get("total_cost_usd").and_then(Value::as_f64).unwrap_or(0.0),
            duration_ms: v.get("duration_ms").and_then(Value::as_u64).unwrap_or(0),
            result_text: text.to_string(),
            timestamp: ts,
        })
    }
}

fn stop_reason(v: &Value) -> StopReason {
    match v.get("stop_reason").and_then(Value::as_str) {
        Some("max_tokens") => StopReason::MaxTokens,
        Some("refusal") => StopReason::Refusal,
        _ => StopReason::EndTurn,
    }
}

/// What a failed result line's text shows. A Google chat writes its expired-login text exactly;
/// `net_retry::classify` is the one judge of a transport blip.
pub(crate) fn error_kind(text: &str) -> ErrorKind {
    if text == crate::harness::shim::AUTH_REQUIRED_TEXT {
        ErrorKind::Auth
    } else if crate::daemon::net_retry::classify::is_transient(text.trim()) {
        ErrorKind::Transient
    } else {
        ErrorKind::Other
    }
}

/// Every line that is not a live-mode stream event, result or assistant line.
fn decode_plain(v: &Value, ty: &str, ts: i64) -> Vec<CcpEvent> {
    match ty {
        "system" => system(v, ts),
        "user" => user(v, ts),
        "assistant" => assistant(v, ts),
        "tool_use" => {
            let Some(id) = v.get("id").and_then(Value::as_str) else { return vec![] };
            vec![tool_call(
                id,
                v.get("name").and_then(Value::as_str).unwrap_or(""),
                v.get("input").cloned().unwrap_or(Value::Null),
                None,
                ts,
            )]
        }
        "tool_result" => vec![tool_result(
            v.get("tool_use_id").and_then(Value::as_str).unwrap_or(""),
            v.get("content"),
            v.get("is_error").and_then(Value::as_bool).unwrap_or(false),
            ts,
        )],
        "attachment" => attachment(v, ts),
        "rate_limit_event" => {
            let info = v.get("rate_limit_info").cloned().unwrap_or(Value::Null);
            // Only a refused turn matters: "allowed" is a heartbeat and "allowed_warning" a nudge
            // the user does not want shown.
            if info.get("status").and_then(Value::as_str) != Some("rejected") {
                return vec![];
            }
            let resets_at = info.get("resetsAt").and_then(Value::as_i64);
            vec![CcpEvent::RateLimit { info, resets_at }]
        }
        "control_response" => interrupt_ack(v).into_iter().chain(control_refused(v)).collect(),
        _ => vec![],
    }
}

fn system(v: &Value, ts: i64) -> Vec<CcpEvent> {
    match v.get("subtype").and_then(Value::as_str).unwrap_or("") {
        "init" => {
            let text = |key: &str| v.get(key).and_then(Value::as_str).unwrap_or("").to_string();
            vec![CcpEvent::SessionStarted {
                session_id: text("session_id"),
                model: text("model"),
                cwd: text("cwd"),
                timestamp: ts,
            }]
        }
        "compact_boundary" => {
            // The transcript writes the metadata camelCase, the live stream snake_case.
            let meta = v.get("compactMetadata").or_else(|| v.get("compact_metadata"));
            let num = |camel: &str, snake: &str| {
                meta.and_then(|m| m.get(camel).or_else(|| m.get(snake))).and_then(Value::as_u64).unwrap_or(0)
            };
            vec![CcpEvent::Compacted {
                pre_tokens: num("preTokens", "pre_tokens"),
                post_tokens: num("postTokens", "post_tokens"),
                duration_ms: num("durationMs", "duration_ms"),
                trigger: meta.and_then(|m| m.get("trigger")).and_then(Value::as_str).unwrap_or("").to_string(),
                timestamp: ts,
            }]
        }
        // A Google chat's own slash commands (`harness/shim`).
        "available_commands" => vec![CcpEvent::AvailableCommandsUpdate {
            available_commands: v.get("commands").cloned().unwrap_or_else(|| Value::Array(vec![])),
        }],
        // hook_started, hook_response, status and the rest are noise for the chat surface.
        _ => vec![],
    }
}

fn user(v: &Value, ts: i64) -> Vec<CcpEvent> {
    let Some(content_val) = v.get("message").and_then(|m| m.get("content")) else { return vec![] };
    // The continuation summary after a compaction is model input, not something anyone said.
    if v.get("isCompactSummary").and_then(Value::as_bool).unwrap_or(false) {
        return vec![];
    }
    let mut content = extract_content_blocks(content_val);
    // A daemon-injected wake carries no `isMeta` on replay, only the sentinel in its text.
    let sentinel_stripped = strip_daemon_meta_sentinel(&mut content);
    let is_meta = sentinel_stripped || v.get("isMeta").and_then(Value::as_bool).unwrap_or(false);
    let author_session_id = strip_daemon_author_sentinel(&mut content);
    let mut out = vec![CcpEvent::UserMessage {
        content,
        timestamp: ts,
        remote_echo: false,
        is_meta,
        author_session_id,
        client_msg_id: None,
    }];
    // Tool results (an ask card's answer among them) arrive as blocks inside a user message.
    if let Some(items) = content_val.as_array() {
        for item in items.iter().filter(|i| i.get("type").and_then(Value::as_str) == Some("tool_result")) {
            out.push(tool_result(
                item.get("tool_use_id").and_then(Value::as_str).unwrap_or(""),
                item.get("content"),
                item.get("is_error").and_then(Value::as_bool).unwrap_or(false),
                ts,
            ));
        }
    }
    out
}

/// A persisted assistant line: its text (one message per text block), its tool calls, then the
/// usage and model it carries.
fn assistant(v: &Value, ts: i64) -> Vec<CcpEvent> {
    // A line with no content raises no message, but its usage row still counts for the context
    // readers (`context_status`), so the figure is read before either early return.
    let Some(message) = v.get("message") else { return context_usage(v, Mode::History).into_iter().collect() };
    let Some(content_val) = message.get("content") else {
        return context_usage(v, Mode::History).into_iter().collect();
    };
    let has_thinking = content_val
        .as_array()
        .map(|arr| arr.iter().any(|b| b.get("type").and_then(Value::as_str) == Some("thinking")))
        .unwrap_or(false);
    let content = extract_content_blocks(content_val);
    let model = message.get("model").and_then(Value::as_str).map(str::to_string);
    let usage = message.get("usage");
    let mut out = Vec::new();

    // A tool-use-only line has no visible content but still carries usage that must be shown.
    if !content.is_empty() {
        let finished = message
            .get("stop_reason")
            .and_then(Value::as_str)
            .map(|s| !s.is_empty())
            .unwrap_or(false);
        // One bubble per text block, so a reload shows the split the live path drew; an image
        // rides with the text block it follows.
        let mut groups: Vec<Vec<ContentBlock>> = Vec::new();
        for block in content {
            if groups.is_empty() || matches!(block, ContentBlock::Text { .. }) {
                groups.push(vec![block]);
            } else {
                groups.last_mut().expect("just checked non-empty").push(block);
            }
        }
        let last = groups.len() - 1;
        for (i, group) in groups.into_iter().enumerate() {
            // Only the final block of an unfinished line is still growing.
            out.push(CcpEvent::AgentMessage { content: group, streaming: !finished && i == last, timestamp: ts });
        }
    }

    out.extend(tool_calls(v, ts));

    // `usage: null` still counts as present: the zero row is what the parser raised.
    if model.is_some() || usage.is_some() {
        let n = |key: &str| usage.and_then(|u| u.get(key)).and_then(Value::as_u64).unwrap_or(0);
        let awaiting = content_val
            .as_array()
            .and_then(|arr| {
                arr.iter()
                    .filter_map(|b| {
                        if b.get("type")?.as_str()? == "text" { b.get("text")?.as_str() } else { None }
                    })
                    .last()
            })
            .and_then(detect_awaiting);
        out.push(CcpEvent::MessageUsage(MessageUsage {
            usage: TokenUsage {
                input: n("input_tokens"),
                output: n("output_tokens"),
                cache_creation: n("cache_creation_input_tokens"),
                cache_read: n("cache_read_input_tokens"),
            },
            model,
            has_thinking,
            awaiting,
        }));
    }
    out.extend(context_usage(v, Mode::History));
    out
}

/// A mid-turn delivery the CLI writes as an `attachment` line, never as a user line. Only the
/// `hook_additional_context` form is read: the `hook_success` blob repeats it.
fn attachment(v: &Value, ts: i64) -> Vec<CcpEvent> {
    let Some(attachment) = v.get("attachment") else { return vec![] };
    if attachment.get("type").and_then(Value::as_str) != Some("hook_additional_context") {
        return vec![];
    }
    let Some(items) = attachment.get("content").and_then(Value::as_array) else { return vec![] };
    let mut out = Vec::new();
    for text in items.iter().filter_map(Value::as_str) {
        let Some(messages) = crate::daemon::hooks_server::nudge::parse_mid_turn_frame(text) else { continue };
        // One bubble per delivery, one block per delivered item.
        let content: Vec<ContentBlock> = messages.into_iter().map(|text| ContentBlock::Text { text }).collect();
        if content.is_empty() {
            continue;
        }
        out.push(CcpEvent::UserMessage {
            content,
            timestamp: ts,
            remote_echo: false,
            is_meta: false,
            author_session_id: None,
            client_msg_id: None,
        });
    }
    out
}

fn api_retry(v: &Value) -> Vec<CcpEvent> {
    if !v.get("isApiErrorMessage").and_then(Value::as_bool).unwrap_or(false) {
        return vec![];
    }
    let status = v.get("apiErrorStatus").and_then(Value::as_u64).map(|s| s.to_string()).unwrap_or_default();
    vec![CcpEvent::ApiRetry { status }]
}

/// The context size of an assistant line. `Live` is the question "what is this chat's context
/// now": a subagent's line (its own context) and a zero row (the CLI's synthetic error line) say
/// nothing about it. `History` is the transcript's record, which the context readers fold row by
/// row exactly as they always have: every row that states `input_tokens` counts, zero rows and
/// their `<synthetic>` model included.
fn context_usage(v: &Value, mode: Mode) -> Option<CcpEvent> {
    if mode == Mode::Live && v.get("parent_tool_use_id").is_some_and(|p| !p.is_null()) {
        return None;
    }
    let (used, model) = crate::context_status::usage_from_line(v)?;
    (mode == Mode::History || used > 0).then_some(CcpEvent::UsageUpdate { used, size: None, model })
}

/// A finished `tool_use` block of an assistant line, each as a `ToolCall`. The envelope's
/// `parent_tool_use_id` marks a subagent's call.
fn tool_calls(v: &Value, ts: i64) -> Vec<CcpEvent> {
    let parent = v.get("parent_tool_use_id").and_then(Value::as_str).map(str::to_string);
    let Some(items) = v.get("message").and_then(|m| m.get("content")).and_then(Value::as_array) else {
        return vec![];
    };
    items
        .iter()
        .filter_map(|b| {
            if b.get("type")?.as_str()? != "tool_use" {
                return None;
            }
            let id = b.get("id")?.as_str()?;
            Some(tool_call(
                id,
                b.get("name").and_then(Value::as_str).unwrap_or(""),
                b.get("input").cloned().unwrap_or(Value::Null),
                parent.clone(),
                ts,
            ))
        })
        .collect()
}

fn tool_call(id: &str, name: &str, input: Value, parent_tool_use_id: Option<String>, ts: i64) -> CcpEvent {
    CcpEvent::ToolCall(ToolCall {
        tool_call_id: id.to_string(),
        title: name.to_string(),
        kind: tool_kind(name),
        status: ToolStatus::InProgress,
        raw_input: input,
        meta: ToolMeta { conductor: ToolConductorMeta { tool_name: name.to_string(), parent_tool_use_id } },
        timestamp: ts,
    })
}

fn tool_result(id: &str, content: Option<&Value>, is_error: bool, ts: i64) -> CcpEvent {
    CcpEvent::ToolCallUpdate(ToolCallUpdate {
        tool_call_id: id.to_string(),
        status: if is_error { ToolStatus::Failed } else { ToolStatus::Completed },
        content: vec![tool_result_output(content)],
        timestamp: ts,
    })
}

/// ACP's tool kind for one of Claude's tools. A guess for display only: nothing keys on it, the
/// app's name stays in `_meta.conductor.tool_name`.
fn tool_kind(name: &str) -> ToolKind {
    match name {
        "Read" => ToolKind::Read,
        "Edit" | "MultiEdit" | "Write" | "NotebookEdit" => ToolKind::Edit,
        "Bash" | "BashOutput" | "KillShell" => ToolKind::Execute,
        "Grep" | "Glob" | "WebSearch" => ToolKind::Search,
        "WebFetch" => ToolKind::Fetch,
        "Task" | "Agent" | "TodoWrite" => ToolKind::Think,
        "ExitPlanMode" => ToolKind::SwitchMode,
        _ => ToolKind::Other,
    }
}

/// The child's refusal of a live model or effort switch: a `control_response` that is not a
/// `success` for a `set-model-` or `set-effort-` request id (`driver::set_model_line`). A success
/// is not reported: the switch is recorded when it is written.
fn control_refused(v: &Value) -> Option<CcpEvent> {
    let response = v.get("response")?;
    let request_id = response.get("request_id")?.as_str()?;
    if !(request_id.starts_with("set-model-") || request_id.starts_with("set-effort-")) {
        return None;
    }
    (response.get("subtype")?.as_str()? != "success").then(|| CcpEvent::ControlRefused { request_id: request_id.to_string() })
}

/// The child's answer to a stdin interrupt: `{"type":"control_response","response":{"subtype":..,
/// "request_id":"interrupt-<uuid>"}}`, written ahead of the `result` the interrupt causes.
fn interrupt_ack(v: &Value) -> Option<CcpEvent> {
    let response = v.get("response")?;
    let request_id = response.get("request_id")?.as_str()?;
    if !request_id.starts_with("interrupt-") {
        return None;
    }
    Some(CcpEvent::InterruptAck {
        request_id: request_id.to_string(),
        ok: response.get("subtype")?.as_str()? == "success",
    })
}
