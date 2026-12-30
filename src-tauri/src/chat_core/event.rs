//! The CCP event: ACP's `session/update` kinds plus the `_conductor/*` extension kinds.
//!
//! One flat enum, tagged `sessionUpdate` the way ACP tags a `session/update`. The ACP kinds keep
//! ACP's snake_case names; the app's own kinds carry the `_conductor/` prefix ACP reserves for
//! extensions. Fields are camelCase like ACP's. See `docs/architecture/chat-core.md`.
//!
//! Content is the app's own [`ContentBlock`], not ACP's: it is what `ChatEvent` already carries,
//! so projection to the frontend wire stays a field copy.

use super::ext::{ReviewRun, TurnEnd};
use crate::types::chat::ContentBlock;
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "sessionUpdate", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum CcpEvent {
    // ---- ACP `session/update` kinds -------------------------------------------------------
    /// One piece of what the user said. The Claude decoder never emits it (a user line arrives
    /// whole, as `UserMessage`); a native driver replaying a load may.
    UserMessageChunk { content: ContentBlock, timestamp: i64 },
    /// One streamed piece of the answer. `block` is the text-block ordinal of the turn, which
    /// ACP has no field for: a consumer resets its accumulator when it changes.
    AgentMessageChunk { content: ContentBlock, block: u64, timestamp: i64 },
    /// One streamed piece of thinking. The Claude decoder does not emit it (the parser drops
    /// thinking deltas too); the type exists for drivers that stream thought.
    AgentThoughtChunk { content: ContentBlock, block: u64, timestamp: i64 },
    ToolCall(ToolCall),
    ToolCallUpdate(ToolCallUpdate),
    Plan { entries: Vec<PlanEntry> },
    /// The context window: `used` tokens of `size` (when the driver knows it). Not a turn's
    /// token bill, which rides on `TurnEnd`. `model` is the model the line named, when it did:
    /// the context readers take their window from the last one.
    UsageUpdate {
        used: u64,
        size: Option<u64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        model: Option<String>,
    },
    SessionInfoUpdate { title: Option<String> },
    /// A provider's slash commands, verbatim (`name`, `description`, `input.hint`).
    AvailableCommandsUpdate { available_commands: Value },
    ConfigOptionUpdate { config_options: Value },
    CurrentModeUpdate { current_mode_id: String },

    // ---- `_conductor/*` extension kinds ---------------------------------------------------
    /// The first streamed line of a turn, the earliest sign the child is working (also for a
    /// tool-only turn). Never produced by a history replay.
    #[serde(rename = "_conductor/turn_started")]
    TurnStarted,
    #[serde(rename = "_conductor/turn_end")]
    TurnEnd(TurnEnd),
    /// The child answered a stdin interrupt (`request_id` starts `interrupt-`).
    #[serde(rename = "_conductor/interrupt_ack")]
    InterruptAck { request_id: String, ok: bool },
    /// The child refused a live model or effort switch (`request_id` starts `set-model-` or
    /// `set-effort-`), so it still runs the pair it had.
    #[serde(rename = "_conductor/control_refused")]
    ControlRefused { request_id: String },
    /// The CLI retried a 529 on its own; `status` is the HTTP status as text.
    #[serde(rename = "_conductor/api_retry")]
    ApiRetry { status: String },
    #[serde(rename = "_conductor/compacted")]
    Compacted { pre_tokens: u64, post_tokens: u64, duration_ms: u64, trigger: String, timestamp: i64 },
    /// A turn the plan refused. `info` is the CLI's `rate_limit_info` verbatim (the account block
    /// reads it back as text); `resets_at` is its `resetsAt` in Unix seconds when present.
    #[serde(rename = "_conductor/rate_limit")]
    RateLimit { info: Value, resets_at: Option<i64> },
    /// A generic kind-and-body note (`waiting_on`, `available_commands` on the old wire).
    #[serde(rename = "_conductor/notification")]
    Notification { kind: String, body: String },
    #[serde(rename = "_conductor/session_started")]
    SessionStarted { session_id: String, model: String, cwd: String, timestamp: i64 },
    #[serde(rename = "_conductor/session_ended")]
    SessionEnded { exit_code: Option<i32>, timestamp: i64 },
    #[serde(rename = "_conductor/review_run")]
    ReviewRun(ReviewRun),
    /// A whole user message with the echo meta ACP's chunk has no room for.
    #[serde(rename = "_conductor/user_message")]
    UserMessage {
        content: Vec<ContentBlock>,
        timestamp: i64,
        remote_echo: bool,
        is_meta: bool,
        author_session_id: Option<String>,
        client_msg_id: Option<String>,
    },
    /// A whole assistant message (a history line, or a turn's closing text). `streaming` is true
    /// for the last block of a line the CLI had not finished.
    #[serde(rename = "_conductor/agent_message")]
    AgentMessage { content: Vec<ContentBlock>, streaming: bool, timestamp: i64 },
    /// The usage and model one persisted assistant line carries. History replay only: a live turn
    /// reports its usage once, on `TurnEnd`.
    #[serde(rename = "_conductor/message_usage")]
    MessageUsage(MessageUsage),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ToolKind {
    Read,
    Edit,
    Delete,
    Move,
    Search,
    Execute,
    Think,
    Fetch,
    SwitchMode,
    Other,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ToolStatus {
    Pending,
    InProgress,
    Completed,
    Failed,
}

/// ACP's `tool_call`. The input stays verbatim in `raw_input`, so a card needs no frontend
/// change; the app's own tool name rides in `_meta.conductor.tool_name`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolCall {
    pub tool_call_id: String,
    pub title: String,
    pub kind: ToolKind,
    pub status: ToolStatus,
    pub raw_input: Value,
    #[serde(rename = "_meta")]
    pub meta: ToolMeta,
    pub timestamp: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ToolMeta {
    pub conductor: ToolConductorMeta,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolConductorMeta {
    /// The tool's name as the provider reported it (`Bash`, `Edit`, `mcp__cc_conductor__x`), or
    /// empty when the line named none.
    pub tool_name: String,
    /// Set on a subagent's call: the Task/Agent call it runs under.
    #[serde(default)]
    pub parent_tool_use_id: Option<String>,
}

/// ACP's `tool_call_update`, here always the final one: a result.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolCallUpdate {
    pub tool_call_id: String,
    pub status: ToolStatus,
    /// The result: one block (an image when the tool returned one, else the joined text).
    pub content: Vec<ContentBlock>,
    pub timestamp: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanEntry {
    pub content: String,
    pub priority: String,
    pub status: String,
}

/// The token bill split the way the CLI reports it. `input` excludes the two cache counters.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TokenUsage {
    pub input: u64,
    pub output: u64,
    pub cache_creation: u64,
    pub cache_read: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MessageUsage {
    pub usage: TokenUsage,
    pub model: Option<String>,
    pub has_thinking: bool,
    pub awaiting: Option<String>,
}
