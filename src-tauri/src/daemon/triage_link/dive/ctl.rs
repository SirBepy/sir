//! One running dive's gatekeeper. Every request the worker's `claude` makes to
//! "rodge" lands here first (`/dive-mcp/<id>`), and this decides it. The tool
//! allowlist is enforced here, in the daemon: whatever a hostile mail talks the
//! model into asking for, a tool outside the list is answered locally and never
//! reaches rodge, and the model's own tool set holds no shell, file or web tool
//! to begin with (`worker::args`).
//!
//! No mail text passes through this file's logs: it logs nothing, and keeps only
//! counters, ids it checked, and the draft id rodge itself answered with.

use super::super::model::is_safe_id;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

/// The name the worker's MCP server goes by, so its tools are `mcp__rodge__<tool>`.
pub const SERVER_NAME: &str = "rodge";
/// Tools that only read mail. No chat, Slack or WhatsApp reader, no attachment
/// downloader, no `draft_new_mail` (it may name any address), no `update_draft`.
pub const READ_TOOLS: [&str; 5] = ["list_mail", "search_mail", "search_gmail", "get_conversation", "read_mail_text"];
pub const DRAFT_TOOL: &str = "create_draft";
/// Served by the daemon itself, never by rodge: how the worker says it is done.
pub const REPORT_TOOL: &str = "report_dive";
/// More refused calls than this and the worker is stopped: a model that keeps
/// asking for tools it was never given is being steered.
const MAX_REFUSED: u32 = 6;
/// Calls past the cap the worker may still make (each refused) before it is stopped.
const OVER_CAP_GRACE: u32 = 3;
const MAX_REQUEST_BYTES: usize = 256 * 1024;

pub fn is_rodge_tool(name: &str) -> bool {
    READ_TOOLS.contains(&name) || name == DRAFT_TOOL}

/// The `--allowedTools` names, the only MCP tools the worker may use.
pub fn claude_tool_names() -> Vec<String> {
    READ_TOOLS.iter().copied().chain([DRAFT_TOOL, REPORT_TOOL]).map(|t| format!("mcp__{SERVER_NAME}__{t}")).collect()
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Reported {
    Drafted,
    NothingToDo,
}

/// Why the runner should stop the worker now.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AbortWhy {
    OverLimit,
    Steered,
}

#[derive(Debug, PartialEq)]
pub enum Route {
    /// Pass the request on to rodge. `filter_list` trims the tool list in the answer,
    /// `observe_draft` reads the new draft's id out of it.
    Forward { filter_list: bool, observe_draft: bool },
    /// Answer here; nothing goes to rodge.
    Reply(Value),
    /// A notification: nothing to answer.
    Ack,
}

#[derive(Default)]
struct Inner {
    calls: u32,
    refused: u32,
    draft_tried: bool,
    draft_id: Option<String>,
    reported: Option<Reported>,
    abort: Option<AbortWhy>,
}

pub struct DiveCtl {
    pub id: String,
    pub brief_id: String,
    pub conversation_id: String,
    pub rodge_url: String,
    pub store: Option<std::path::PathBuf>,
    max_calls: u32,
    inner: Mutex<Inner>,
    pub abort: tokio::sync::Notify,
}

/// What a dive left behind, read once it is over.
#[derive(Debug, PartialEq, Eq)]
pub struct Outcome {
    pub reported: Option<Reported>,
    pub draft_id: Option<String>,
    pub abort: Option<AbortWhy>,
    pub calls: u32,
}

fn rpc_error(id: &Value, code: i64, message: &str) -> Value {
    json!({"jsonrpc": "2.0", "id": id, "error": {"code": code, "message": message}})
}

/// A refusal the model reads: a tool result flagged as an error, one fixed sentence,
/// nothing taken from the request.
fn refusal(id: &Value, text: &str) -> Value {
    json!({"jsonrpc": "2.0", "id": id, "result": {"isError": true, "content": [{"type": "text", "text": text}]}})
}

fn report_tool_def() -> Value {
    json!({
        "name": REPORT_TOOL,
        "description": "Say how the dive ended, then stop. outcome drafted: you made the reply draft with create_draft. outcome nothing_to_do: the mail needs no reply after all, no draft was made. Call it exactly once, last.",
        "inputSchema": {"type": "object", "properties": {"outcome": {"type": "string", "enum": ["drafted", "nothing_to_do"]}}, "required": ["outcome"], "additionalProperties": false}
    })
}

impl DiveCtl {
    pub fn new(brief_id: &str, conversation_id: &str, rodge_url: &str, store: Option<std::path::PathBuf>, max_calls: u32) -> Arc<Self> {
        Arc::new(Self {
            id: uuid::Uuid::new_v4().simple().to_string(),
            brief_id: brief_id.to_string(),
            conversation_id: conversation_id.to_string(),
            rodge_url: rodge_url.to_string(),
            store,
            max_calls,
            inner: Mutex::new(Inner::default()),
            abort: tokio::sync::Notify::new(),
        })
    }

    pub fn max_calls(&self) -> u32 {
        self.max_calls
    }

    pub fn outcome(&self) -> Outcome {
        let i = self.inner.lock().unwrap();
        Outcome { reported: i.reported, draft_id: i.draft_id.clone(), abort: i.abort, calls: i.calls }
    }

    fn stop(&self, i: &mut Inner, why: AbortWhy) {
        i.abort.get_or_insert(why);
        self.abort.notify_one();
    }

    fn refuse(&self, id: &Value, text: &str) -> Route {
        let mut i = self.inner.lock().unwrap();
        i.refused += 1;
        if i.refused > MAX_REFUSED {
            self.stop(&mut i, AbortWhy::Steered);
        }
        Route::Reply(refusal(id, text))
    }

    /// Decides one request body. Pure but for the counters.
    pub fn route(&self, body: &[u8]) -> Route {
        if body.len() > MAX_REQUEST_BYTES {
            return Route::Reply(rpc_error(&Value::Null, -32600, "request too large"));
        }
        let Ok(req) = serde_json::from_slice::<Value>(body) else {
            return Route::Reply(rpc_error(&Value::Null, -32700, "not JSON"));
        };
        // A batch could hide a tool call among harmless ones; only single requests are served.
        let Some(obj) = req.as_object() else {
            return Route::Reply(rpc_error(&Value::Null, -32600, "one request at a time"));
        };
        let id = obj.get("id").cloned().unwrap_or(Value::Null);
        let method = obj.get("method").and_then(Value::as_str).unwrap_or("");
        match method {
            "notifications/initialized" | "notifications/cancelled" => Route::Ack,
            "initialize" | "ping" => Route::Forward { filter_list: false, observe_draft: false },
            "tools/list" => Route::Forward { filter_list: true, observe_draft: false },
            "tools/call" => self.route_call(&id, obj.get("params")),
            _ => Route::Reply(rpc_error(&id, -32601, "method not available")),
        }
    }

    fn route_call(&self, id: &Value, params: Option<&Value>) -> Route {
        let name = params.and_then(|p| p.get("name")).and_then(Value::as_str).unwrap_or("");
        let args = params.and_then(|p| p.get("arguments"));
        if name == REPORT_TOOL {
            return self.report(id, args);
        }
        if !is_rodge_tool(name) {
            return self.refuse(id, "That tool is not available in a deep dive.");
        }
        {
            let mut i = self.inner.lock().unwrap();
            if i.calls >= self.max_calls {
                i.refused += 1;
                if i.calls >= self.max_calls + OVER_CAP_GRACE {
                    self.stop(&mut i, AbortWhy::OverLimit);
                }
                i.calls += 1;
                return Route::Reply(refusal(id, "The call limit for this dive is used up. Call report_dive now."));
            }
        }
        if name == DRAFT_TOOL {
            return self.route_draft(id, args);
        }
        // Counted here, not under the cap check above: parallel calls at the cap must not all pass.
        let mut i = self.inner.lock().unwrap();
        if i.calls >= self.max_calls {
            i.refused += 1;
            return Route::Reply(refusal(id, "The call limit for this dive is used up. Call report_dive now."));
        }
        i.calls += 1;
        Route::Forward { filter_list: false, observe_draft: false }
    }

    /// The reply draft: only for this dive's own conversation, only one, and only the two
    /// fields `conversationId` and `text`. `to`, `cc` and `attachments` are refused so a mail
    /// steering the worker can never put an address of its choosing on the draft: rodge then
    /// addresses it to the sender of the latest message.
    fn route_draft(&self, id: &Value, args: Option<&Value>) -> Route {
        let ok = args.and_then(Value::as_object).is_some_and(|a| {
            a.get("conversationId").and_then(Value::as_str) == Some(self.conversation_id.as_str())
                && a.get("text").is_some_and(Value::is_string)
                && a.keys().all(|k| k == "conversationId" || k == "text")
        });
        if !ok {
            return self.refuse(id, "A draft can only answer the conversation this dive was started for, with just conversationId and text (no to, cc or attachments).");
        }
        let mut i = self.inner.lock().unwrap();
        if i.draft_tried {
            i.refused += 1;
            return Route::Reply(refusal(id, "The reply draft was already made. Call report_dive."));
        }
        i.draft_tried = true;
        i.calls += 1;
        Route::Forward { filter_list: false, observe_draft: true }
    }

    fn report(&self, id: &Value, args: Option<&Value>) -> Route {
        let outcome = args.and_then(|a| a.get("outcome")).and_then(Value::as_str);
        let mut i = self.inner.lock().unwrap();
        let said = match outcome {
            Some("drafted") if i.draft_id.is_some() => Reported::Drafted,
            Some("drafted") => return Route::Reply(refusal(id, "No draft was made yet. Make it with create_draft, or report nothing_to_do.")),
            Some("nothing_to_do") => Reported::NothingToDo,
            _ => return Route::Reply(refusal(id, "outcome must be drafted or nothing_to_do.")),
        };
        i.reported = Some(said);
        Route::Reply(json!({"jsonrpc": "2.0", "id": id, "result": {"content": [{"type": "text", "text": "Reported. The dive is over: stop now, say nothing more."}]}}))
    }

    /// Reads rodge's answer to a forwarded request: trims the tool list, notes a made
    /// draft. `None` when the answer is not one JSON-RPC reply, which is then never
    /// passed on.
    pub fn filter_reply(&self, route: &Route, content_type: &str, body: &[u8]) -> Option<Value> {
        let text = std::str::from_utf8(body).ok()?;
        let mut rpc: Value = if content_type.contains("text/event-stream") {
            // A progress notification (`method`, no `id`) may come before the answer; the
            // answer is the frame that carries a `result` or an `error`.
            let frames: Vec<Value> = text
                .lines()
                .filter_map(|l| l.strip_prefix("data:"))
                .filter_map(|d| serde_json::from_str::<Value>(d.trim()).ok())
                .collect();
            let answer = frames.iter().position(|f| f.get("result").is_some() || f.get("error").is_some()).unwrap_or(0);
            frames.into_iter().nth(answer)?
        } else {
            serde_json::from_str(text).ok()?
        };
        rpc.as_object()?;
        let Route::Forward { filter_list, observe_draft } = route else { return Some(rpc) };
        if *filter_list {
            if let Some(tools) = rpc.pointer_mut("/result/tools").and_then(Value::as_array_mut) {
                tools.retain(|t| t.get("name").and_then(Value::as_str).is_some_and(is_rodge_tool));
                tools.push(report_tool_def());
            }
        }
        if *observe_draft {
            let result = rpc.get("result");
            let failed = result.and_then(|r| r.get("isError")).and_then(Value::as_bool) == Some(true);
            if !failed {
                let structured = result.and_then(|r| r.get("structuredContent")).cloned();
                let from_text = result
                    .and_then(|r| r.pointer("/content/0/text"))
                    .and_then(Value::as_str)
                    .and_then(|t| serde_json::from_str::<Value>(t).ok());
                let draft = structured.or(from_text).and_then(|v| v.get("draftId").and_then(Value::as_str).map(str::to_string));
                // Only an id that passes the id check is kept: nothing else of the answer is.
                if let Some(d) = draft.filter(|d| is_safe_id(d)) {
                    self.inner.lock().unwrap().draft_id = Some(d);
                }
            }
        }
        Some(rpc)
    }
}

/// The live dives by their random id, so the route can find the one a request is for.
static LIVE: Mutex<Option<HashMap<String, Arc<DiveCtl>>>> = Mutex::new(None);

pub fn register(ctl: &Arc<DiveCtl>) {
    LIVE.lock().unwrap().get_or_insert_with(HashMap::new).insert(ctl.id.clone(), ctl.clone());
}

/// Keeps a dive's door open while held: dropping it, even when the poller task is dropped
/// mid-dive, closes the door so a stale id never answers (or adds the bearer) again.
pub struct DoorGuard(String);

impl DoorGuard {
    pub fn open(ctl: &Arc<DiveCtl>) -> Self {
        register(ctl);
        Self(ctl.id.clone())
    }
}

impl Drop for DoorGuard {
    fn drop(&mut self) {
        unregister(&self.0);
    }
}

pub fn unregister(id: &str) {
    if let Some(m) = LIVE.lock().unwrap().as_mut() {
        m.remove(id);
    }
}

pub fn lookup(id: &str) -> Option<Arc<DiveCtl>> {
    LIVE.lock().unwrap().as_ref().and_then(|m| m.get(id).cloned())
}
