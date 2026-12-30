//! CCP to `ChatEvent`: the outward wire the frontend, the phone and peers decode.
//!
//! Pure and per event: every field a `ChatEvent` carries is on the CCP event (block ordinals,
//! parent tool ids, the result text), so projection holds no state. An event with no
//! `ChatEvent` shape (a turn start, a context figure, a plan) projects to nothing.

use super::event::{CcpEvent, ToolStatus};
use crate::types::chat::{ChatEvent, ContentBlock};

pub fn project(event: &CcpEvent) -> Vec<ChatEvent> {
    match event {
        CcpEvent::AgentMessageChunk { content, block, timestamp } => match content {
            ContentBlock::Text { text } => vec![ChatEvent::AssistantDelta {
                text: text.clone(),
                block: *block,
                // The pump assigns `seq` after coalescing.
                seq: 0,
                snapshot: false,
                timestamp: *timestamp,
            }],
            ContentBlock::Image { .. } => vec![],
        },
        CcpEvent::AgentMessage { content, streaming, timestamp } => vec![ChatEvent::AssistantMessage {
            content: content.clone(),
            streaming: *streaming,
            timestamp: *timestamp,
        }],
        CcpEvent::UserMessage { content, timestamp, remote_echo, is_meta, author_session_id, client_msg_id } => {
            vec![ChatEvent::UserMessage {
                content: content.clone(),
                timestamp: *timestamp,
                remote_echo: *remote_echo,
                is_meta: *is_meta,
                author_session_id: author_session_id.clone(),
                client_msg_id: client_msg_id.clone(),
            }]
        }
        CcpEvent::ToolCall(call) => vec![ChatEvent::ToolUse {
            tool_name: call.meta.conductor.tool_name.clone(),
            input: call.raw_input.clone(),
            id: call.tool_call_id.clone(),
            timestamp: call.timestamp,
            parent_tool_use_id: call.meta.conductor.parent_tool_use_id.clone(),
        }],
        CcpEvent::ToolCallUpdate(update) => vec![ChatEvent::ToolResult {
            tool_use_id: update.tool_call_id.clone(),
            output: update.content.first().cloned().unwrap_or(ContentBlock::Text { text: String::new() }),
            is_error: update.status == ToolStatus::Failed,
            timestamp: update.timestamp,
            output_truncated: false,
            full_seq: None,
            output_bytes: None,
        }],
        CcpEvent::MessageUsage(m) => vec![ChatEvent::TurnUsage {
            input_tokens: m.usage.input,
            output_tokens: m.usage.output,
            cache_creation_input_tokens: m.usage.cache_creation,
            cache_read_input_tokens: m.usage.cache_read,
            total_cost_usd: 0.0,
            duration_ms: 0,
            has_thinking: m.has_thinking,
            model: m.model.clone(),
            awaiting: m.awaiting.clone(),
            autopilot_changed: None,
        }],
        CcpEvent::TurnEnd(end) => {
            let mut out = Vec::with_capacity(2);
            if !end.result_text.is_empty() {
                out.push(ChatEvent::AssistantMessage {
                    content: vec![ContentBlock::Text { text: end.result_text.clone() }],
                    streaming: false,
                    timestamp: end.timestamp,
                });
            }
            out.push(ChatEvent::TurnUsage {
                input_tokens: end.usage.input,
                output_tokens: end.usage.output,
                cache_creation_input_tokens: end.usage.cache_creation,
                cache_read_input_tokens: end.usage.cache_read,
                total_cost_usd: end.cost_usd,
                duration_ms: end.duration_ms,
                has_thinking: end.has_thinking,
                model: None,
                awaiting: end.awaiting.clone(),
                autopilot_changed: end.autopilot_changed,
            });
            out
        }
        CcpEvent::ApiRetry { status } => {
            vec![ChatEvent::Notification { kind: "api_retry".into(), body: status.clone() }]
        }
        // The body is the CLI's own JSON as text: `daemon::rate_limit` parses `resetsAt` back out.
        CcpEvent::RateLimit { info, .. } => {
            vec![ChatEvent::Notification { kind: "rate_limit".into(), body: info.to_string() }]
        }
        CcpEvent::AvailableCommandsUpdate { available_commands } => vec![ChatEvent::Notification {
            kind: "available_commands".into(),
            body: available_commands.to_string(),
        }],
        CcpEvent::Notification { kind, body } => {
            vec![ChatEvent::Notification { kind: kind.clone(), body: body.clone() }]
        }
        CcpEvent::Compacted { pre_tokens, post_tokens, duration_ms, trigger, timestamp } => {
            vec![ChatEvent::Compacted {
                pre_tokens: *pre_tokens,
                post_tokens: *post_tokens,
                duration_ms: *duration_ms,
                trigger: trigger.clone(),
                timestamp: *timestamp,
            }]
        }
        CcpEvent::SessionStarted { session_id, model, cwd, timestamp } => vec![ChatEvent::SessionStarted {
            session_id: session_id.clone(),
            model: model.clone(),
            cwd: cwd.clone(),
            timestamp: *timestamp,
        }],
        CcpEvent::SessionEnded { exit_code, timestamp } => {
            vec![ChatEvent::SessionEnded { exit_code: *exit_code, timestamp: *timestamp }]
        }
        CcpEvent::UserMessageChunk { .. }
        | CcpEvent::AgentThoughtChunk { .. }
        | CcpEvent::Plan { .. }
        | CcpEvent::UsageUpdate { .. }
        | CcpEvent::SessionInfoUpdate { .. }
        | CcpEvent::ConfigOptionUpdate { .. }
        | CcpEvent::CurrentModeUpdate { .. }
        | CcpEvent::TurnStarted
        | CcpEvent::InterruptAck { .. }
        | CcpEvent::ControlRefused { .. }
        | CcpEvent::ReviewRun(_) => vec![],
    }
}

/// [`project`] over a run of events, in order.
pub fn project_all<'a>(events: impl IntoIterator<Item = &'a CcpEvent>) -> Vec<ChatEvent> {
    events.into_iter().flat_map(project).collect()
}
