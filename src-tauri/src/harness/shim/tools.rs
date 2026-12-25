//! agy's tool calls as Claude's tool lines. A `tool_call` becomes one
//! `tool_use` (Claude's tool name and input shape, so the existing tool cards,
//! the changes panel and history render it), and the completed or failed update
//! of the same call becomes its `tool_result`. Shapes come from the S1-0
//! fixtures (`src-tauri/tests/fixtures/acp/`) and the "Tool call shapes" section
//! of docs/architecture/harness-adapter.md.

use std::collections::{HashMap, HashSet};
use std::path::Path;

use serde_json::{json, Value};

use crate::harness::acp::wire::{normalize_path, ToolCall, ToolContent, ToolStatus};
use crate::harness::tool_names;

/// A tool call in Claude's terms.
#[derive(Debug, Clone, PartialEq)]
pub struct Mapped {
    pub name: String,
    pub input: Value,
}

/// The MCP server names the shim handed to agy: `cc_conductor` always, plus the
/// keys of the `--mcp-config` file. Needed to split `mcp_<server>_<tool>`.
pub fn server_names(mcp_config: Option<&Path>) -> Vec<String> {
    let mut names = vec!["cc_conductor".to_string()];
    let parsed = mcp_config
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|t| serde_json::from_str::<Value>(&t).ok());
    if let Some(servers) = parsed.as_ref().and_then(|v| v.get("mcpServers")).and_then(Value::as_object) {
        for k in servers.keys() {
            if !names.contains(k) {
                names.push(k.clone());
            }
        }
    }
    names
}

fn text<'a>(input: &'a Value, keys: &[&str]) -> Option<&'a str> {
    keys.iter().find_map(|k| input.get(*k).and_then(Value::as_str)).filter(|s| !s.is_empty())
}

fn path_of(call: &ToolCall, input: &Value) -> String {
    let raw = text(input, &["Path", "path", "AbsolutePath", "TargetFile", "file_path"])
        .map(str::to_string)
        .or_else(|| call.locations.first().map(|l| l.path.clone()))
        .or_else(|| {
            call.content.iter().find_map(|c| match c {
                ToolContent::Diff { path, .. } if !path.is_empty() => Some(path.clone()),
                _ => None,
            })
        })
        .unwrap_or_default();
    normalize_path(&raw)
}

fn diff_of(call: &ToolCall) -> Option<(&str, Option<&str>)> {
    call.content.iter().find_map(|c| match c {
        ToolContent::Diff { new_text, old_text, .. } => Some((new_text.as_str(), old_text.as_deref())),
        _ => None,
    })
}

/// `execute` to `Bash`, `edit` to `Edit` or `Write`, `read` to `Read`, a web
/// search to `WebSearch`, an MCP tool to its Claude name, anything else to its
/// title. Grep, Glob and WebFetch have no agy 1.5.18 tool behind them (S1-0
/// check 8), so those three arms read guessed field names and are pinned only
/// by hand-written inputs.
pub fn map_call(call: &ToolCall, servers: &[String]) -> Mapped {
    let input = call.raw_input.clone().unwrap_or(Value::Null);
    let name = call.name.as_deref();
    let title = call.title.as_deref();
    if let Some(mcp) = tool_names::mcp_call(name, title, call.raw_input.as_ref(), servers) {
        // The proxy form carries the tool's own arguments one level down.
        let args = input.get("Arguments").filter(|_| name == Some("call_mcp_tool")).cloned().unwrap_or_else(|| strip_summary(&input));
        return Mapped { name: mcp.claude_name(), input: args };
    }
    match call.kind.as_deref() {
        Some("execute") => {
            let command = text(&input, &["CommandLine", "command"]).or(title).unwrap_or("");
            let description = text(&input, &["toolSummary"]).unwrap_or("");
            Mapped { name: "Bash".into(), input: json!({"command": command, "description": description}) }
        }
        Some("edit") => map_edit(call, &input),
        Some("read") => Mapped { name: "Read".into(), input: json!({"file_path": path_of(call, &input)}) },
        Some("search") => map_search(call, &input),
        Some("fetch") => {
            let url = text(&input, &["Url", "URL", "url"]).or(title).unwrap_or("");
            Mapped { name: "WebFetch".into(), input: json!({"url": url, "prompt": ""}) }
        }
        _ => Mapped { name: title.or(name).unwrap_or("tool").to_string(), input: strip_summary(&input) },
    }
}

/// The ACP kinds of a call that changes files by itself. Only `edit` maps to a Claude write tool;
/// `delete` and `move` are named by their free-text title.
const FILE_CHANGE_KINDS: [&str; 3] = ["edit", "delete", "move"];
// Claude's tools the sub write guard treats as file writes: the guard's own list, so a tool it
// adds is never asked here under another name.
use crate::daemon::hooks_server::subchat_write_guard::WRITE_TOOLS as CLAUDE_WRITE_TOOLS;

/// The tool name the sub write guard is asked under. A built-in call whose kind changes files is
/// a write whatever its mapped name, so a `delete` or a `move` (named by its title, which the guard
/// does not know) is asked as `Write`; an MCP call keeps its own name, which the guard knows.
pub fn guard_name<'a>(call: &ToolCall, mapped: &'a Mapped, servers: &[String]) -> &'a str {
    let changes_files = call.kind.as_deref().is_some_and(|k| FILE_CHANGE_KINDS.contains(&k));
    let is_mcp = tool_names::mcp_call(call.name.as_deref(), call.title.as_deref(), call.raw_input.as_ref(), servers).is_some();
    if changes_files && !is_mcp && !CLAUDE_WRITE_TOOLS.contains(&mapped.name.as_str()) {
        "Write"
    } else {
        &mapped.name
    }
}

fn map_edit(call: &ToolCall, input: &Value) -> Mapped {
    let file_path = path_of(call, input);
    let diff = diff_of(call);
    // `edit_file` carries Target and Replacement from its first line; `write_file`
    // carries Content. A call is mapped once, from its first `tool_call` line, so a
    // diff that only arrives on a later update is never read (S1-0 fixtures always
    // have rawInput on the first line); the diff is the fallback for a first line
    // that carries one.
    if input.get("Target").is_some() {
        let old = text(input, &["Target"]).unwrap_or("");
        let new = input.get("Replacement").and_then(Value::as_str).unwrap_or("");
        return Mapped { name: "Edit".into(), input: json!({"file_path": file_path, "old_string": old, "new_string": new}) };
    }
    if let Some(content) = input.get("Content").and_then(Value::as_str) {
        return Mapped { name: "Write".into(), input: json!({"file_path": file_path, "content": content}) };
    }
    match diff {
        Some((new, Some(old))) => Mapped { name: "Edit".into(), input: json!({"file_path": file_path, "old_string": old, "new_string": new}) },
        Some((new, None)) => Mapped { name: "Write".into(), input: json!({"file_path": file_path, "content": new}) },
        None => Mapped { name: "Edit".into(), input: json!({"file_path": file_path, "old_string": "", "new_string": ""}) },
    }
}

fn map_search(call: &ToolCall, input: &Value) -> Mapped {
    let name = call.name.as_deref().unwrap_or("");
    if let Some(query) = text(input, &["query", "Query"]).filter(|_| name == "search_web" || name.contains("web")) {
        return Mapped { name: "WebSearch".into(), input: json!({"query": query}) };
    }
    if name.contains("glob") || name.starts_with("find_by") {
        return Mapped { name: "Glob".into(), input: json!({"pattern": text(input, &["Pattern", "pattern", "Query", "query"]).unwrap_or("")}) };
    }
    let mut grep = json!({"pattern": text(input, &["Query", "query", "Pattern", "pattern"]).unwrap_or(call.title.as_deref().unwrap_or(""))});
    if let Some(path) = text(input, &["SearchPath", "Path", "path"]) {
        grep["path"] = json!(normalize_path(path));
    }
    Mapped { name: "Grep".into(), input: grep }
}

/// agy adds its own `toolSummary` sentence to every raw input; it is not an argument.
fn strip_summary(input: &Value) -> Value {
    match input {
        Value::Object(o) => Value::Object(o.iter().filter(|(k, _)| k.as_str() != "toolSummary").map(|(k, v)| (k.clone(), v.clone())).collect()),
        other => other.clone(),
    }
}

/// The text of a tool's result. agy puts it in `rawOutput` as a plain string
/// (a denial) or an object with `output`; a read, an edit, an MCP call and a
/// web search complete with no text at all (S1-0), so the card says what ran.
pub fn result_text(call: &ToolCall, mapped: &Mapped) -> String {
    if let Some(t) = reported_text(call) {
        return t;
    }
    let failed = call.status == Some(ToolStatus::Failed);
    let file = mapped.input.get("file_path").and_then(Value::as_str).unwrap_or("");
    match (mapped.name.as_str(), failed) {
        ("Read", false) => format!("Read {file}"),
        ("Edit", false) => format!("The file {file} has been updated."),
        ("Write", false) => format!("The file {file} has been written."),
        (_, false) => "Done.".to_string(),
        (_, true) => "The tool call failed.".to_string(),
    }
}

/// What agy itself reported as the call's output, `None` when it said nothing.
pub fn reported_text(call: &ToolCall) -> Option<String> {
    let from_raw = match &call.raw_output {
        Some(Value::String(s)) => Some(s.clone()),
        Some(v) => v.get("output").and_then(Value::as_str).map(str::to_string),
        None => None,
    };
    let from_content = || {
        let parts: Vec<String> = call
            .content
            .iter()
            .filter_map(|c| match c {
                ToolContent::Content { content } => content.get("text").and_then(Value::as_str).map(str::to_string),
                _ => None,
            })
            .collect();
        (!parts.is_empty()).then(|| parts.join("\n"))
    };
    from_raw.filter(|t| !t.trim().is_empty()).or_else(from_content)
}

/// A `tool_use` line to write.
#[derive(Debug, Clone, PartialEq)]
pub struct ToolUseOut {
    pub id: String,
    pub mapped: Mapped,
}

/// A `tool_result` line to write.
#[derive(Debug, Clone, PartialEq)]
pub struct ToolResultOut {
    pub id: String,
    pub text: String,
    pub is_error: bool,
}

/// The tool calls of ONE turn. agy's `toolCallId` is only known to repeat per
/// process (`call_1` in the fixtures), so each gets a fresh Claude-style id
/// and the map starts empty every turn: a transcript pairs a result with its
/// call by id alone, across turns and resumes.
pub struct TurnTools {
    servers: Vec<String>,
    ids: HashMap<String, (String, Mapped)>,
    done: HashSet<String>,
    order: Vec<String>,
}

impl TurnTools {
    pub fn new(servers: Vec<String>) -> Self {
        Self { servers, ids: HashMap::new(), done: HashSet::new(), order: Vec::new() }
    }

    /// A `tool_call`. `None` for one already seen this turn.
    pub fn on_call(&mut self, call: &ToolCall) -> Option<ToolUseOut> {
        if self.ids.contains_key(&call.tool_call_id) {
            return None;
        }
        let mapped = map_call(call, &self.servers);
        let id = format!("toolu_{}", uuid::Uuid::new_v4().simple());
        self.ids.insert(call.tool_call_id.clone(), (id.clone(), mapped.clone()));
        self.order.push(call.tool_call_id.clone());
        Some(ToolUseOut { id, mapped })
    }

    /// A `tool_call_update`: a result only for a call seen this turn that has
    /// ended, once. `ask_question` completes on the NEXT turn's first updates
    /// (S1-0 check 5); by then its map is gone and the update is dropped.
    pub fn on_update(&mut self, call: &ToolCall) -> Option<ToolResultOut> {
        let ended = matches!(call.status, Some(ToolStatus::Completed | ToolStatus::Failed));
        if !ended || self.done.contains(&call.tool_call_id) {
            return None;
        }
        let (id, mapped) = self.ids.get(&call.tool_call_id)?.clone();
        self.done.insert(call.tool_call_id.clone());
        Some(ToolResultOut { id, text: result_text(call, &mapped), is_error: call.status == Some(ToolStatus::Failed) })
    }

    /// Results for the calls that never ended, so no card spins forever.
    pub fn close_open(&mut self) -> Vec<ToolResultOut> {
        let open: Vec<String> = self.order.iter().filter(|k| !self.done.contains(*k)).cloned().collect();
        open.into_iter()
            .filter_map(|k| {
                self.done.insert(k.clone());
                let (id, _) = self.ids.get(&k)?.clone();
                Some(ToolResultOut { id, text: "No result was reported for this tool call.".into(), is_error: true })
            })
            .collect()
    }
}
