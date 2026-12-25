//! The app-server's notifications as CCP events: what the Codex driver's pump reads, and what its
//! journal is written from.
//!
//! The decoder is fed one `Notification` at a time and keeps what a turn needs between them: the
//! text-block ordinal, the text since the last tool call (a turn's `TurnEnd` carries only that),
//! the tool calls still open, and the turn's token bill (summed from `thread/tokenUsage/updated`,
//! whose `last` is one model request).
//!
//! - **Tool calls** are named and shaped like Claude's, so the cards, the changes panel and the
//!   history render them unchanged: a command is `Bash {command}`, a patch is one `Edit` or
//!   `Write` per changed file, an MCP call is `mcp__<server>__<tool>`. A call's id is Codex's own
//!   item id (the one an approval request names), so the hook locks a call took are given back
//!   under the same id when the item completes. A patch of several files gets `<id>`, `<id>:2`, ...
//! - **A turn's end** is built by the loop from `turn/completed` ([`Completed`]) and the
//!   milliseconds it measured, never by this module on its own: a Stop follow-up makes a second
//!   round, and the end comes after the last one.
//!
//! Every shape is the one `codex app-server generate-json-schema` (codex-cli 0.180.0) lists; no
//! live turn has been read yet (C4), so a field the schema marks optional is read as optional.
//! An item type with no card (a user message, a hook prompt, sub-agent activity, an image
//! generation, a sleep) decodes to nothing.

use std::collections::{HashMap, HashSet};

use serde_json::{json, Value};

use crate::chat::markers::{detect_autopilot, detect_awaiting};
use crate::chat_core::drivers::claude::decode::error_kind;
use crate::chat_core::event::{CcpEvent, PlanEntry, TokenUsage, ToolCall, ToolCallUpdate, ToolConductorMeta, ToolKind, ToolMeta, ToolStatus};
use crate::chat_core::ext::{ErrorKind, StopReason, TurnEnd};
use crate::types::chat::ContentBlock as ChatBlock;

/// How a turn ended, as `turn/completed` says it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Status {
    Completed,
    Interrupted,
    Failed,
}

/// `turn/completed`, reduced to what the end of a turn needs.
#[derive(Debug, Clone, PartialEq)]
pub struct Completed {
    pub status: Status,
    /// The turn's `error` (a failed turn's, or the one an interrupted turn carries).
    pub error: Option<TurnFailure>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct TurnFailure {
    pub message: String,
    /// `codexErrorInfo` verbatim: a word (`serverOverloaded`) or an object keyed by the kind
    /// (`httpConnectionFailed`).
    pub info: Option<Value>,
}

/// A call the app-server finished: the hook locks and rules it took are over.
#[derive(Debug, Clone, PartialEq)]
pub struct Finished {
    /// Codex's item id, which is also the tool call's id (the first of them, for a patch).
    pub item_id: String,
    /// What the call reported, only for one that worked: Joe's after-tool hooks read it.
    pub output: Option<String>,
}

/// What one notification decoded to.
#[derive(Debug, Default, PartialEq)]
pub struct Decoded {
    pub events: Vec<CcpEvent>,
    pub finished: Vec<Finished>,
    /// Set by `turn/completed`; the loop ends the round on it.
    pub completed: Option<Completed>,
}

pub struct CodexDecoder {
    /// Ordinal of the current text block, bumped when a chunk opens a new one. Never reset: a
    /// consumer treats a changed ordinal as a new block, across turns too.
    text_block: u64,
    block_open: bool,
    /// Text since the last tool call.
    segment: String,
    /// Tool call ids of every item that has started and not completed, by Codex item id.
    calls: HashMap<String, Vec<String>>,
    /// The order the open items started in, for [`Self::close_open_tools`].
    order: Vec<String>,
    /// Agent messages whose text has streamed as deltas, so their completion adds nothing.
    streamed: HashSet<String>,
    usage: TokenUsage,
    /// The plan's two windows (`primary`, `secondary`) as `account/rateLimits/updated` last told
    /// them, merged (an update is sparse): a usage-limit end reads its reset from the full one.
    windows: [Option<Window>; 2],
}

/// One usage window of the ChatGPT plan (`RateLimitWindow`).
#[derive(Debug, Clone, Copy, PartialEq)]
struct Window {
    used_percent: i64,
    resets_at: Option<i64>,
    duration_mins: Option<i64>,
}

impl Default for CodexDecoder {
    fn default() -> Self {
        Self::new()
    }
}

impl CodexDecoder {
    pub fn new() -> Self {
        Self {
            text_block: 0,
            block_open: false,
            segment: String::new(),
            calls: HashMap::new(),
            order: Vec::new(),
            streamed: HashSet::new(),
            usage: TokenUsage::default(),
            windows: [None, None],
        }
    }

    /// The first event of every turn: the pump marks the chat busy on it, also for a turn that
    /// opens with a tool call. Starts a fresh tool-call map and a fresh token bill.
    pub fn begin_turn(&mut self) -> Vec<CcpEvent> {
        self.calls.clear();
        self.order.clear();
        self.streamed.clear();
        self.segment.clear();
        self.block_open = false;
        self.usage = TokenUsage::default();
        vec![CcpEvent::TurnStarted]
    }

    /// The text said so far, without ending the turn, for a turn that prompts Codex a second time
    /// (the Stop follow-up): the first round's text is closed, so the `TurnEnd` carries only the
    /// last round's.
    pub fn close_text(&mut self) {
        self.segment.clear();
        self.block_open = false;
    }

    /// A result for every call that never ended, at the end of one round: a card must not spin.
    pub fn close_open_tools(&mut self) -> Vec<CcpEvent> {
        let ts = now_ms();
        let open = std::mem::take(&mut self.order);
        let mut out = Vec::new();
        for item in open {
            for id in self.calls.remove(&item).unwrap_or_default() {
                out.push(result(id, ToolStatus::Failed, "No result was reported for this tool call.".to_string(), ts));
            }
        }
        out
    }

    /// One server notification of the running turn.
    pub fn notification(&mut self, method: &str, params: &Value) -> Decoded {
        self.notification_at(method, params, now_ms())
    }

    fn notification_at(&mut self, method: &str, params: &Value, ts: i64) -> Decoded {
        let mut out = Decoded::default();
        match method {
            "item/agentMessage/delta" => {
                if let Some(item) = text_of(params, "itemId") {
                    self.streamed.insert(item.to_string());
                }
                out.events.extend(self.agent_text(text_of(params, "delta").unwrap_or(""), ts));
            }
            "item/reasoning/summaryTextDelta" | "item/reasoning/textDelta" => {
                if let Some(t) = text_of(params, "delta").filter(|t| !t.is_empty()) {
                    out.events.push(CcpEvent::AgentThoughtChunk { content: ChatBlock::Text { text: t.to_string() }, block: self.text_block, timestamp: ts });
                }
            }
            "item/started" => {
                if let Some(item) = params.get("item") {
                    out.events.extend(self.item_started(item, ts));
                }
            }
            "item/completed" => {
                if let Some(item) = params.get("item") {
                    self.item_completed(item, ts, &mut out);
                }
            }
            // A patch that started with no changes shows its calls once it has some.
            "item/fileChange/patchUpdated" => {
                if let (Some(id), Some(changes)) = (text_of(params, "itemId"), params.get("changes")) {
                    out.events.extend(self.item_started(&json!({"type": "fileChange", "id": id, "changes": changes}), ts));
                }
            }
            "thread/tokenUsage/updated" => out.events.extend(self.token_usage(params.get("tokenUsage"))),
            "turn/plan/updated" => {
                let entries = params.get("plan").and_then(Value::as_array).map(|a| a.iter().map(plan_entry).collect()).unwrap_or_default();
                out.events.push(CcpEvent::Plan { entries });
            }
            "thread/name/updated" => {
                out.events.push(CcpEvent::SessionInfoUpdate { title: text_of(params, "threadName").filter(|t| !t.is_empty()).map(str::to_string) });
            }
            // A failed request the server will try again: the turn goes on, so only a note.
            "error" if params.get("willRetry").and_then(Value::as_bool) == Some(true) => {
                let message = params.pointer("/error/message").and_then(Value::as_str).unwrap_or("The request failed and Codex is trying again.");
                out.events.push(CcpEvent::Notification { kind: "codex_retry".to_string(), body: message.to_string() });
            }
            "warning" => {
                if let Some(m) = text_of(params, "message") {
                    out.events.push(CcpEvent::Notification { kind: "codex_warning".to_string(), body: m.to_string() });
                }
            }
            "turn/completed" => out.completed = Some(completed_of(params.get("turn"))),
            "account/rateLimits/updated" => self.merge_windows(params.get("rateLimits")),
            // `turn/started`, the thread and account notices, model reroutes, hook and diff
            // updates, the MCP server status: the pump has no use for them yet.
            _ => {}
        }
        out
    }

    fn agent_text(&mut self, text: &str, ts: i64) -> Vec<CcpEvent> {
        if text.is_empty() {
            return vec![];
        }
        if !self.block_open {
            self.block_open = true;
            self.text_block += 1;
        }
        self.segment.push_str(text);
        vec![CcpEvent::AgentMessageChunk { content: ChatBlock::Text { text: text.to_string() }, block: self.text_block, timestamp: ts }]
    }

    fn item_started(&mut self, item: &Value, ts: i64) -> Vec<CcpEvent> {
        let Some(id) = text_of(item, "id").filter(|i| !i.is_empty()) else { return vec![] };
        if self.calls.contains_key(id) {
            return vec![];
        }
        let calls = calls_of(item);
        if calls.is_empty() {
            return vec![];
        }
        // The text before a call is closed; what follows opens a new block.
        self.block_open = false;
        self.segment.clear();
        let mut ids = Vec::new();
        let mut events = Vec::new();
        for (n, call) in calls.into_iter().enumerate() {
            let tool_id = if n == 0 { id.to_string() } else { format!("{id}:{}", n + 1) };
            ids.push(tool_id.clone());
            events.push(CcpEvent::ToolCall(ToolCall {
                tool_call_id: tool_id,
                title: call.name.clone(),
                kind: call.kind,
                status: ToolStatus::InProgress,
                raw_input: call.input,
                meta: ToolMeta { conductor: ToolConductorMeta { tool_name: call.name, parent_tool_use_id: None } },
                timestamp: ts,
            }));
        }
        self.calls.insert(id.to_string(), ids);
        self.order.push(id.to_string());
        events
    }

    fn item_completed(&mut self, item: &Value, ts: i64, out: &mut Decoded) {
        let Some(id) = text_of(item, "id").filter(|i| !i.is_empty()) else { return };
        if text_of(item, "type") == Some("agentMessage") {
            // A message that never streamed (the server sent it whole) is still said.
            if !self.streamed.remove(id) {
                out.events.extend(self.agent_text(text_of(item, "text").unwrap_or(""), ts));
            }
            return;
        }
        // A patch whose changes were empty at its start (and never updated) had no card: it gets
        // its calls now, so the transcript and the changes panel still show what it wrote.
        if text_of(item, "type") == Some("fileChange") && !self.calls.contains_key(id) {
            out.events.extend(self.item_started(item, ts));
        }
        let Some(ids) = self.calls.remove(id) else { return };
        self.order.retain(|i| i != id);
        let (status, text) = outcome(item);
        for tool_id in ids {
            out.events.push(result(tool_id, status, text.clone(), ts));
        }
        out.finished.push(Finished { item_id: id.to_string(), output: (status == ToolStatus::Completed).then_some(text) });
    }

    /// The context window (`last` is the request just made: its input plus what it answered is
    /// what the next one starts from) and the turn's bill so far (the sum of every `last`).
    fn token_usage(&mut self, usage: Option<&Value>) -> Vec<CcpEvent> {
        let Some(usage) = usage else { return vec![] };
        let num = |p: &str| usage.pointer(p).and_then(Value::as_u64).unwrap_or(0);
        let (input, cached, written, output) = (num("/last/inputTokens"), num("/last/cachedInputTokens"), num("/last/cacheWriteInputTokens"), num("/last/outputTokens"));
        self.usage.input += input.saturating_sub(cached);
        self.usage.cache_read += cached;
        self.usage.cache_creation += written;
        self.usage.output += output;
        let used = num("/last/totalTokens");
        let size = usage.get("modelContextWindow").and_then(Value::as_u64).filter(|s| *s > 0);
        // Zero says nothing about the context, as for the Claude stream.
        if used == 0 {
            return vec![];
        }
        vec![CcpEvent::UsageUpdate { used, size, model: None }]
    }

    fn merge_windows(&mut self, snapshot: Option<&Value>) {
        let Some(snapshot) = snapshot else { return };
        for (slot, key) in self.windows.iter_mut().zip(["primary", "secondary"]) {
            let Some(w) = snapshot.get(key).filter(|w| !w.is_null()) else { continue };
            let Some(used_percent) = w.get("usedPercent").and_then(Value::as_i64) else { continue };
            let num = |k: &str| w.get(k).and_then(Value::as_i64);
            *slot = Some(Window { used_percent, resets_at: num("resetsAt"), duration_mins: num("windowDurationMins") });
        }
    }

    /// When the plan's usage comes back: the latest reset among the windows that are full, the
    /// moment every one of them has reset. `None` when no full window with a future reset is known,
    /// so an unknown figure never blocks the account.
    fn limit_reset(&self, now_secs: i64) -> Option<(i64, &'static str)> {
        self.windows
            .iter()
            .flatten()
            .filter(|w| w.used_percent >= 100)
            .filter_map(|w| Some((w.resets_at.filter(|at| *at > now_secs)?, w.duration_mins)))
            .max_by_key(|(at, _)| *at)
            .map(|(at, mins)| {
                let window = match mins {
                    Some(m) if m > 5 * 60 => "seven_day",
                    Some(_) => "five_hour",
                    None => crate::harness::shim::quota::window_type(at, now_secs),
                };
                (at, window)
            })
    }

    /// The events that close a turn: a result for every call that never ended, then the `TurnEnd`.
    pub fn finish_turn(&mut self, done: Completed, duration_ms: u64) -> Vec<CcpEvent> {
        self.finish_turn_at(done, duration_ms, now_ms())
    }

    fn finish_turn_at(&mut self, done: Completed, duration_ms: u64, ts: i64) -> Vec<CcpEvent> {
        let mut out = self.close_open_tools();
        let last = std::mem::take(&mut self.segment);
        self.block_open = false;
        let usage = self.usage;
        let end = match done.status {
            Status::Completed => ok_end(StopReason::EndTurn, usage, last, duration_ms, ts),
            // An interrupt is a stop the user asked for, not a failure.
            Status::Interrupted => ok_end(StopReason::Cancelled, usage, last, duration_ms, ts),
            Status::Failed => {
                let failure = done.error.unwrap_or(TurnFailure { message: "Codex ended the turn with an error.".to_string(), info: None });
                let mut reset = None;
                if matches!(failure_kind(failure.info.as_ref()), Failure::UsageLimit) {
                    // The block the daemon puts the account behind until the plan resets, in the
                    // Claude CLI's `rate_limit_info` shape, ahead of the end as for a Claude chat.
                    if let Some((at, window)) = self.limit_reset(ts / 1000) {
                        reset = Some(at);
                        out.push(CcpEvent::RateLimit { info: json!({"status": "rejected", "rateLimitType": window, "resetsAt": at}), resets_at: Some(at) });
                    }
                }
                error_end(&failure, reset, usage, duration_ms, ts)
            }
        };
        out.push(CcpEvent::TurnEnd(end));
        out
    }

    /// A turn the driver itself ended with `text` as its result: the app-server died, or a call
    /// to it failed. `kind` is what the call's error said; with none, the text is read for one.
    pub fn finish_turn_with_error_text(&mut self, text: String, kind: Option<ErrorKind>, duration_ms: u64) -> Vec<CcpEvent> {
        let ts = now_ms();
        let mut out = self.close_open_tools();
        self.segment.clear();
        self.block_open = false;
        out.push(CcpEvent::TurnEnd(failed_end(text, kind, self.usage, duration_ms, ts)));
        out
    }
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

fn text_of<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

fn result(id: String, status: ToolStatus, text: String, ts: i64) -> CcpEvent {
    CcpEvent::ToolCallUpdate(ToolCallUpdate { tool_call_id: id, status, content: vec![ChatBlock::Text { text }], timestamp: ts })
}

fn plan_entry(step: &Value) -> PlanEntry {
    let status = match text_of(step, "status") {
        Some("inProgress") => "in_progress",
        Some("completed") => "completed",
        _ => "pending",
    };
    PlanEntry { content: text_of(step, "step").unwrap_or("").to_string(), priority: "medium".to_string(), status: status.to_string() }
}

fn completed_of(turn: Option<&Value>) -> Completed {
    let status = match turn.and_then(|t| text_of(t, "status")) {
        Some("interrupted") => Status::Interrupted,
        Some("failed") => Status::Failed,
        _ => Status::Completed,
    };
    let error = turn.and_then(|t| t.get("error")).filter(|e| !e.is_null()).map(|e| TurnFailure {
        message: text_of(e, "message").unwrap_or("").to_string(),
        info: e.get("codexErrorInfo").filter(|i| !i.is_null()).cloned(),
    });
    Completed { status, error }
}

// ---- items as tool calls -------------------------------------------------------------------

struct Call {
    name: String,
    kind: ToolKind,
    input: Value,
}

/// The tool calls an item stands for: none for an item with no card.
fn calls_of(item: &Value) -> Vec<Call> {
    match text_of(item, "type") {
        Some("commandExecution") => {
            let command = text_of(item, "command").unwrap_or("");
            vec![Call { name: "Bash".into(), kind: ToolKind::Execute, input: json!({"command": command, "description": ""}) }]
        }
        Some("fileChange") => item
            .get("changes")
            .and_then(Value::as_array)
            .map(|changes| changes.iter().map(change_call).collect())
            .unwrap_or_default(),
        Some("mcpToolCall") => {
            let (server, tool) = (text_of(item, "server").unwrap_or(""), text_of(item, "tool").unwrap_or(""));
            let input = item.get("arguments").cloned().filter(|a| !a.is_null()).unwrap_or_else(|| json!({}));
            vec![Call { name: format!("mcp__{server}__{tool}"), kind: ToolKind::Other, input }]
        }
        Some("webSearch") => vec![Call { name: "WebSearch".into(), kind: ToolKind::Fetch, input: json!({"query": text_of(item, "query").unwrap_or("")}) }],
        Some("dynamicToolCall") => {
            let input = item.get("arguments").cloned().filter(|a| !a.is_null()).unwrap_or_else(|| json!({}));
            vec![Call { name: text_of(item, "tool").unwrap_or("tool").to_string(), kind: ToolKind::Other, input }]
        }
        Some("imageView") => vec![Call { name: "Read".into(), kind: ToolKind::Read, input: json!({"file_path": text_of(item, "path").unwrap_or("")}) }],
        _ => vec![],
    }
}

/// One changed file: an added file is a `Write` of its content, any other change an `Edit` whose
/// `new_string` is the change's diff (Codex reports a unified diff, not the two strings).
fn change_call(change: &Value) -> Call {
    let path = text_of(change, "path").unwrap_or("");
    let diff = text_of(change, "diff").unwrap_or("");
    if change.pointer("/kind/type").and_then(Value::as_str) == Some("add") {
        Call { name: "Write".into(), kind: ToolKind::Edit, input: json!({"file_path": path, "content": diff}) }
    } else {
        Call { name: "Edit".into(), kind: ToolKind::Edit, input: json!({"file_path": path, "old_string": "", "new_string": diff}) }
    }
}

/// An ended item's status and the text its card shows.
fn outcome(item: &Value) -> (ToolStatus, String) {
    let status = text_of(item, "status").unwrap_or("completed");
    let ok = status == "completed";
    match text_of(item, "type") {
        Some("commandExecution") => {
            let output = text_of(item, "aggregatedOutput").unwrap_or("");
            let code = item.get("exitCode").and_then(Value::as_i64);
            if status == "declined" {
                return (ToolStatus::Failed, "The command was declined.".to_string());
            }
            let failed = !ok || code.is_some_and(|c| c != 0);
            let mut text = output.to_string();
            if failed {
                if let Some(c) = code.filter(|c| *c != 0) {
                    if !text.is_empty() {
                        text.push('\n');
                    }
                    text.push_str(&format!("Exit code {c}"));
                }
                if text.is_empty() {
                    text = "The command failed.".to_string();
                }
                return (ToolStatus::Failed, text);
            }
            (ToolStatus::Completed, if text.is_empty() { "Done.".to_string() } else { text })
        }
        Some("fileChange") => {
            let names = item
                .get("changes")
                .and_then(Value::as_array)
                .map(|c| c.iter().filter_map(|c| text_of(c, "path")).collect::<Vec<_>>().join(", "))
                .unwrap_or_default();
            match status {
                "declined" => (ToolStatus::Failed, "The change was declined.".to_string()),
                "completed" => (ToolStatus::Completed, format!("The file {names} has been updated.")),
                _ => (ToolStatus::Failed, "The change failed.".to_string()),
            }
        }
        Some("mcpToolCall") => {
            if let Some(m) = item.pointer("/error/message").and_then(Value::as_str) {
                return (ToolStatus::Failed, m.to_string());
            }
            let text = item
                .pointer("/result/content")
                .and_then(Value::as_array)
                .map(|c| c.iter().filter_map(|b| b.get("text").and_then(Value::as_str)).collect::<Vec<_>>().join("\n"))
                .unwrap_or_default();
            match (ok, text.is_empty()) {
                (true, true) => (ToolStatus::Completed, "Done.".to_string()),
                (true, false) => (ToolStatus::Completed, text),
                (false, true) => (ToolStatus::Failed, "The tool call failed.".to_string()),
                (false, false) => (ToolStatus::Failed, text),
            }
        }
        Some("dynamicToolCall") => {
            let text = item
                .get("contentItems")
                .and_then(Value::as_array)
                .map(|c| c.iter().filter_map(|b| b.get("text").and_then(Value::as_str)).collect::<Vec<_>>().join("\n"))
                .unwrap_or_default();
            let worked = ok && item.get("success").and_then(Value::as_bool) != Some(false);
            let text = if text.is_empty() { (if worked { "Done." } else { "The tool call failed." }).to_string() } else { text };
            (if worked { ToolStatus::Completed } else { ToolStatus::Failed }, text)
        }
        Some("webSearch") => (ToolStatus::Completed, format!("Searched: {}", text_of(item, "query").unwrap_or(""))),
        Some("imageView") => (ToolStatus::Completed, format!("Read {}", text_of(item, "path").unwrap_or(""))),
        _ => (if ok { ToolStatus::Completed } else { ToolStatus::Failed }, "Done.".to_string()),
    }
}

// ---- a turn's end ----------------------------------------------------------------------------

fn ok_end(stop_reason: StopReason, usage: TokenUsage, text: String, duration_ms: u64, ts: i64) -> TurnEnd {
    TurnEnd {
        stop_reason,
        usage,
        is_error: false,
        ok_stated: true,
        error_kind: None,
        interrupted: false,
        awaiting: detect_awaiting(&text),
        autopilot_changed: detect_autopilot(&text),
        has_thinking: false,
        cost_usd: 0.0,
        duration_ms,
        result_text: text,
        timestamp: ts,
    }
}

/// A failed turn: the error text is the result. A server that was busy or unreachable is worded
/// so `net_retry` retries it (the same words the Google chat uses), a sign-in that Codex refused
/// is an `Auth` end, and a usage limit is a `UsageLimit` end with the plan's reset when the rate
/// limits named one (`reset`).
fn error_end(failure: &TurnFailure, reset: Option<i64>, usage: TokenUsage, duration_ms: u64, ts: i64) -> TurnEnd {
    let detail = failure.message.trim();
    let detail = if detail.is_empty() { "Codex reported an error." } else { detail };
    let (kind, text) = match failure_kind(failure.info.as_ref()) {
        Failure::Transient => (Some(ErrorKind::Transient), transient_wording(detail)),
        Failure::Auth => (
            Some(ErrorKind::Auth),
            "Codex is not signed in with ChatGPT for this account. Run `codex login` for it, then send your message again.".to_string(),
        ),
        Failure::UsageLimit => (Some(ErrorKind::UsageLimit { reset }), "Usage limit reached on your ChatGPT plan. Try again later.".to_string()),
        Failure::Other => {
            let text = no_retry_words(format!("Codex error: {}", clip(detail)));
            (Some(error_kind(&text)), text)
        }
    };
    failed_end(text, kind, usage, duration_ms, ts)
}

/// The words `net_retry` retries on, with Codex's own detail after them when that detail does not
/// carry a word that makes the classifier refuse a retry.
pub fn transient_wording(detail: &str) -> String {
    let base = "API Error: Can't reach the API server - check your internet or DNS";
    let worded = format!("{base} (Codex said: {})", clip(detail));
    if crate::daemon::net_retry::classify::is_transient(&worded) {
        worded
    } else {
        base.to_string()
    }
}

fn failed_end(text: String, kind: Option<ErrorKind>, usage: TokenUsage, duration_ms: u64, ts: i64) -> TurnEnd {
    TurnEnd {
        stop_reason: StopReason::EndTurn,
        usage,
        is_error: true,
        ok_stated: false,
        error_kind: kind.or_else(|| Some(error_kind(&text))),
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

enum Failure {
    Transient,
    Auth,
    UsageLimit,
    Other,
}

/// `codexErrorInfo` is a word for a plain kind and an object keyed by the kind for one that
/// carries details.
fn failure_kind(info: Option<&Value>) -> Failure {
    let word = match info {
        Some(Value::String(s)) => s.as_str(),
        Some(Value::Object(o)) => o.keys().next().map(String::as_str).unwrap_or(""),
        _ => "",
    };
    match word {
        "serverOverloaded" | "internalServerError" | "httpConnectionFailed" | "responseStreamConnectionFailed" | "responseStreamDisconnected" => Failure::Transient,
        "unauthorized" => Failure::Auth,
        "usageLimitExceeded" | "rateLimitExceeded" => Failure::UsageLimit,
        _ => Failure::Other,
    }
}

/// A failed turn's detail, kept to a line. Codex's own words must not carry one `net_retry` takes
/// for a retryable failure, so a transient-looking message with no transient kind is reworded.
fn no_retry_words(text: String) -> String {
    if crate::daemon::net_retry::classify::is_transient(&text) {
        "Codex error.".to_string()
    } else {
        text
    }
}

const MAX_DETAIL_CHARS: usize = 300;

fn clip(s: &str) -> String {
    let one_line = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if one_line.chars().count() <= MAX_DETAIL_CHARS {
        return one_line;
    }
    let cut: String = one_line.chars().take(MAX_DETAIL_CHARS).collect();
    format!("{cut}...")
}

#[cfg(test)]
#[path = "decode_tests.rs"]
mod tests;
