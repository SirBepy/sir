//! The ACP messages Conductor uses, typed just enough. Every struct ignores
//! fields it does not name (agy adds `name`, `args`, `_meta.antigravity` and
//! more), and every field a message may omit has a default, so a newer agy
//! cannot break a decode. Message shapes come from the S1-0 fixtures in
//! `src-tauri/tests/fixtures/acp/` and docs/architecture/harness-adapter.md.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

/// A JSON-RPC error object.
#[derive(Debug, Clone, Deserialize)]
pub struct RpcError {
    pub code: i64,
    #[serde(default)]
    pub message: String,
    #[serde(default)]
    pub data: Option<Value>,
}

/// One line off the agent's stdout, sorted by which of `id`, `method`,
/// `result` and `error` it carries.
#[derive(Debug, Clone)]
pub enum Incoming {
    /// A reply to one of our requests (numeric id).
    Response { id: u64, result: Result<Value, RpcError> },
    /// A request from the agent. `id` is kept as received (agy sends strings)
    /// and echoed back with the same type.
    Request { id: Value, method: String, params: Value },
    Notification { method: String, params: Value },
}

impl Incoming {
    /// `None` for a line that is not a JSON-RPC message (agy and libtest both
    /// print stray lines); the reader skips those.
    pub fn parse(line: &str) -> Option<Incoming> {
        let v: Value = serde_json::from_str(line.trim()).ok()?;
        let obj = v.as_object()?;
        let id = obj.get("id").cloned().filter(|i| !i.is_null());
        let method = obj.get("method").and_then(Value::as_str).map(str::to_string);
        let params = obj.get("params").cloned().unwrap_or(Value::Null);
        match (id, method) {
            (Some(id), Some(method)) => Some(Incoming::Request { id, method, params }),
            (None, Some(method)) => Some(Incoming::Notification { method, params }),
            (Some(id), None) => {
                // Our own ids are numbers; a reply with any other id answers nothing.
                let id = id.as_u64()?;
                let result = match obj.get("error") {
                    Some(e) => Err(serde_json::from_value::<RpcError>(e.clone()).unwrap_or(RpcError {
                        code: -32603,
                        message: "malformed error object".into(),
                        data: None,
                    })),
                    None => Ok(obj.get("result").cloned().unwrap_or(Value::Null)),
                };
                Some(Incoming::Response { id, result })
            }
            (None, None) => None,
        }
    }
}

pub fn request_line(id: u64, method: &str, params: Value) -> String {
    json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params}).to_string()
}

pub fn notification_line(method: &str, params: Value) -> String {
    json!({"jsonrpc": "2.0", "method": method, "params": params}).to_string()
}

pub fn result_line(id: &Value, result: Value) -> String {
    json!({"jsonrpc": "2.0", "id": id, "result": result}).to_string()
}

pub fn error_line(id: &Value, code: i64, message: &str) -> String {
    json!({"jsonrpc": "2.0", "id": id, "error": {"code": code, "message": message}}).to_string()
}

/// One helper for agy's three path spellings (`C:\p\f`, `C:/p/f`, `/C:/p/f`):
/// forward slashes, no slash before a drive letter, upper-case drive letter.
pub fn normalize_path(path: &str) -> String {
    let mut s = path.replace('\\', "/");
    let b = s.as_bytes();
    if b.len() >= 3 && b[0] == b'/' && b[1].is_ascii_alphabetic() && b[2] == b':' {
        s.remove(0);
    }
    let b = s.as_bytes();
    if b.len() >= 2 && b[0].is_ascii_lowercase() && b[1] == b':' {
        s[..1].make_ascii_uppercase();
    }
    s
}

// ---- results of our requests ------------------------------------------------

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AgentInfo {
    pub name: String,
    pub version: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AuthMethod {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct InitializeResult {
    pub protocol_version: u64,
    pub agent_info: AgentInfo,
    pub auth_methods: Vec<AuthMethod>,
    pub agent_capabilities: Value,
}

/// One select option of a config option (`model`, `thought_level`, `mode`).
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(default)]
pub struct ConfigChoice {
    pub value: String,
    pub name: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ConfigOption {
    pub id: String,
    pub name: String,
    pub category: Option<String>,
    pub current_value: Option<String>,
    options: Vec<Value>,
}

impl ConfigOption {
    /// The offered values. A grouped option (`{group, options:[..]}`) is
    /// flattened; an entry with no `value` is dropped.
    pub fn choices(&self) -> Vec<ConfigChoice> {
        fn walk(v: &Value, out: &mut Vec<ConfigChoice>) {
            if let Some(inner) = v.get("options").and_then(Value::as_array) {
                inner.iter().for_each(|i| walk(i, out));
            } else if let Ok(c) = serde_json::from_value::<ConfigChoice>(v.clone()) {
                if !c.value.is_empty() {
                    out.push(c);
                }
            }
        }
        let mut out = Vec::new();
        self.options.iter().for_each(|o| walk(o, &mut out));
        out
    }
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SessionSetup {
    pub session_id: String,
    pub models: Value,
    pub modes: Value,
    pub config_options: Vec<ConfigOption>,
    #[serde(rename = "_meta")]
    pub meta: Value,
}

impl SessionSetup {
    pub fn config_option(&self, id: &str) -> Option<&ConfigOption> {
        self.config_options.iter().find(|o| o.id == id)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StopReason {
    EndTurn,
    MaxTokens,
    MaxTurnRequests,
    Refusal,
    Cancelled,
    #[serde(other)]
    Other,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Usage {
    pub input_tokens: Option<u64>,
    pub output_tokens: Option<u64>,
    pub cached_read_tokens: Option<u64>,
    pub cached_write_tokens: Option<u64>,
    pub thought_tokens: Option<u64>,
    pub total_tokens: Option<u64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PromptResult {
    pub stop_reason: StopReason,
    #[serde(default)]
    pub usage: Option<Usage>,
}

// ---- requests we build ------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
pub struct EnvVar {
    pub name: String,
    pub value: String,
}

/// A stdio MCP server handed to the agent in `session/new`.
#[derive(Debug, Clone, Serialize)]
pub struct McpServer {
    pub name: String,
    pub command: String,
    pub args: Vec<String>,
    pub env: Vec<EnvVar>,
}

/// An ACP image content block. agy advertises `promptCapabilities.image`.
pub fn image_block(data: &str, mime_type: &str) -> Value {
    serde_json::json!({"type": "image", "data": data, "mimeType": mime_type})
}

// ---- session/update ---------------------------------------------------------

#[derive(Debug, Clone, PartialEq)]
pub enum ContentBlock {
    Text(String),
    /// An image, resource or anything else; the raw block.
    Other(Value),
}

impl ContentBlock {
    fn from_value(v: &Value) -> ContentBlock {
        match (v.get("type").and_then(Value::as_str), v.get("text").and_then(Value::as_str)) {
            (Some("text"), Some(t)) => ContentBlock::Text(t.to_string()),
            _ => ContentBlock::Other(v.clone()),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ToolStatus {
    Pending,
    InProgress,
    Completed,
    Failed,
    #[serde(other)]
    Other,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(default)]
pub struct Location {
    pub path: String,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ToolContent {
    #[serde(rename_all = "camelCase")]
    Diff {
        #[serde(default)]
        path: String,
        #[serde(default)]
        new_text: String,
        /// Absent for a new file.
        #[serde(default)]
        old_text: Option<String>,
    },
    Content {
        #[serde(default)]
        content: Value,
    },
    #[serde(other)]
    Other,
}

/// A `tool_call`, a `tool_call_update` or the `toolCall` inside a permission
/// request: all three share this shape, with every field but the id optional
/// on an update. `name` is agy's own tool name, a non-standard extra.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ToolCall {
    pub tool_call_id: String,
    pub name: Option<String>,
    pub title: Option<String>,
    pub kind: Option<String>,
    pub status: Option<ToolStatus>,
    pub raw_input: Option<Value>,
    pub raw_output: Option<Value>,
    pub content: Vec<ToolContent>,
    pub locations: Vec<Location>,
}

impl ToolCall {
    pub fn from_value(v: &Value) -> ToolCall {
        let mut call: ToolCall = serde_json::from_value(v.clone()).unwrap_or_default();
        for l in &mut call.locations {
            l.path = normalize_path(&l.path);
        }
        for c in &mut call.content {
            if let ToolContent::Diff { path, .. } = c {
                *path = normalize_path(path);
            }
        }
        call
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum Update {
    AgentMessageChunk(ContentBlock),
    AgentThoughtChunk(ContentBlock),
    /// Only seen replayed by `session/load`.
    UserMessageChunk(ContentBlock),
    ToolCall(ToolCall),
    ToolCallUpdate(ToolCall),
    UsageUpdate { used: u64, size: u64 },
    SessionInfo { title: Option<String> },
    Plan { entries: Vec<Value> },
    AvailableCommands { commands: Vec<Value> },
    ConfigOptionUpdate { config_options: Vec<ConfigOption> },
    CurrentModeUpdate { mode_id: String },
    /// A kind this client does not type; the raw update.
    Other { kind: String, raw: Value },
}

impl Update {
    pub fn from_value(v: &Value) -> Update {
        let kind = v.get("sessionUpdate").and_then(Value::as_str).unwrap_or("");
        let block = || ContentBlock::from_value(v.get("content").unwrap_or(&Value::Null));
        let list = |key: &str| v.get(key).and_then(Value::as_array).cloned().unwrap_or_default();
        match kind {
            "agent_message_chunk" => Update::AgentMessageChunk(block()),
            "agent_thought_chunk" => Update::AgentThoughtChunk(block()),
            "user_message_chunk" => Update::UserMessageChunk(block()),
            "tool_call" => Update::ToolCall(ToolCall::from_value(v)),
            "tool_call_update" => Update::ToolCallUpdate(ToolCall::from_value(v)),
            "usage_update" => Update::UsageUpdate {
                used: v.get("used").and_then(Value::as_u64).unwrap_or(0),
                size: v.get("size").and_then(Value::as_u64).unwrap_or(0),
            },
            "session_info_update" => Update::SessionInfo {
                title: v.get("title").and_then(Value::as_str).map(str::to_string),
            },
            "plan" => Update::Plan { entries: list("entries") },
            "available_commands_update" => Update::AvailableCommands { commands: list("availableCommands") },
            "config_option_update" => Update::ConfigOptionUpdate {
                config_options: serde_json::from_value(Value::Array(list("configOptions"))).unwrap_or_default(),
            },
            "current_mode_update" => Update::CurrentModeUpdate {
                mode_id: v.get("currentModeId").and_then(Value::as_str).unwrap_or("").to_string(),
            },
            other => Update::Other { kind: other.to_string(), raw: v.clone() },
        }
    }
}

/// An update with the session it belongs to.
#[derive(Debug, Clone, PartialEq)]
pub struct SessionUpdate {
    pub session_id: String,
    pub update: Update,
}

// ---- session/request_permission --------------------------------------------

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PermissionKind {
    AllowOnce,
    AllowAlways,
    RejectOnce,
    RejectAlways,
    #[default]
    #[serde(other)]
    Other,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PermissionOption {
    pub option_id: String,
    #[serde(default)]
    pub name: String,
    /// A missing kind reads as `Other`, so the option is still listed.
    #[serde(default)]
    pub kind: PermissionKind,
}

#[derive(Debug, Clone, PartialEq)]
pub struct PermissionRequest {
    /// The server's own id, string or number as it arrived.
    pub rpc_id: Value,
    pub session_id: String,
    pub tool_call: ToolCall,
    pub options: Vec<PermissionOption>,
}

impl PermissionRequest {
    pub fn from_params(rpc_id: Value, params: &Value) -> PermissionRequest {
        PermissionRequest {
            rpc_id,
            session_id: params.get("sessionId").and_then(Value::as_str).unwrap_or("").to_string(),
            tool_call: ToolCall::from_value(params.get("toolCall").unwrap_or(&Value::Null)),
            options: params
                .get("options")
                .and_then(Value::as_array)
                .map(|a| a.iter().filter_map(|o| serde_json::from_value(o.clone()).ok()).collect())
                .unwrap_or_default(),
        }
    }

    /// The first option of this kind.
    pub fn option_of(&self, kind: PermissionKind) -> Option<&PermissionOption> {
        self.options.iter().find(|o| o.kind == kind)
    }
}

/// What the handler answers a permission request with.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PermissionOutcome {
    Selected(String),
    Cancelled,
}

impl PermissionOutcome {
    pub fn to_result(&self) -> Value {
        match self {
            PermissionOutcome::Selected(id) => json!({"outcome": {"outcome": "selected", "optionId": id}}),
            PermissionOutcome::Cancelled => json!({"outcome": {"outcome": "cancelled"}}),
        }
    }
}
