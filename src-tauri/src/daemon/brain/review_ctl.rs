//! `/review-mcp/<id>`: the one door a session review's `claude` has to the daemon. It serves a single tool,
//! `review_report`, and answers every request itself (nothing is forwarded anywhere), so the model's reach is what this
//! file says and nothing a prompt can widen. The brain's own `remember` and `recall` are a second, separate MCP server
//! (`review_run::mcp_config`); they never pass through here.
//!
//! What a report can carry is cut to a fixed shape: an outcome word, up to [`MAX_BREAKS`] short findings (a statement
//! and a reason), and what the stretch said about the person: up to [`MAX_IDEAS`] ideas, [`MAX_DETAILS`] details of
//! ideas and [`MAX_JOURNAL`] journal bullets, each a statement and the exact words of Joe's it came from. The daemon turns
//! a finding into a CANDIDATE note with a keep-or-drop card (never a live rule), and keeps an idea, detail or bullet
//! only when its quote is found in the words Joe typed (`review.rs`), as a recall-only note. So the worst a steered model
//! can do through this door is raise a few cards Joe drops and save a few recall-only notes out of his own words.

use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

/// The name the review's door goes by, so its tool is `mcp__review__review_report`.
pub const SERVER_NAME: &str = "review";
pub const REPORT_TOOL: &str = "review_report";
/// The brain's MCP server as the review names it, so its tools are `mcp__brain-py__remember` and `...__recall`.
pub const BRAIN_SERVER_NAME: &str = "brain-py";
/// Findings one report may carry.
pub const MAX_BREAKS: usize = 3;
/// What a stretch may add about the person, whatever it holds: the plan's "up to 5 journal bullets" and a few ideas and
/// details beside them.
pub const MAX_IDEAS: usize = 5;
pub const MAX_DETAILS: usize = 8;
pub const MAX_JOURNAL: usize = 5;
/// The kinds an idea may have; the brain's `remember` takes the same five.
pub const KINDS: [&str; 5] = ["video", "game", "app", "story", "other"];
const MIN_STATEMENT: usize = 8;
const MAX_STATEMENT: usize = 300;
const MAX_WHY: usize = 200;
const MAX_QUOTE: usize = 300;
/// A model that keeps asking for tools it was never given is being steered: the runner stops it.
const MAX_REFUSED: u32 = 6;
const MAX_REQUEST_BYTES: usize = 64 * 1024;

/// The `--allowedTools` names: the report tool and the brain's two (`remember`, `recall`), nothing else. A brain
/// installed before `recall` existed has no such tool: the name then allows nothing, and the notes reach the review
/// through the plugin's SessionStart hook alone.
pub fn claude_tool_names() -> Vec<String> {
    vec![
        format!("mcp__{SERVER_NAME}__{REPORT_TOOL}"),
        format!("mcp__{BRAIN_SERVER_NAME}__remember"),
        format!("mcp__{BRAIN_SERVER_NAME}__recall"),
    ]
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Finding {
    pub statement: String,
    pub why: String,
}

/// Something Joe said about himself or something he floats to make: the model's one-sentence statement and the words of his
/// it comes from (checked against what he typed before anything is saved).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Said {
    pub statement: String,
    pub quote: String,
    /// An idea's kind; empty for the other two.
    pub kind: String,
    /// A detail's idea, by its statement or its exact title; empty for the other two.
    pub about: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Report {
    /// `saved` (the review used `remember`) or `nothing_to_save`.
    pub outcome: String,
    pub breaks: Vec<Finding>,
    pub ideas: Vec<Said>,
    pub details: Vec<Said>,
    pub journal: Vec<Said>,
}

#[derive(Default)]
struct Inner {
    refused: u32,
    report: Option<Report>,
    stopped: bool,
}

pub struct ReviewCtl {
    /// The random id in the door's URL; the only secret the route has.
    pub id: String,
    inner: Mutex<Inner>,
    /// Notified when the model is steered: the runner stops the child.
    pub abort: tokio::sync::Notify,
}

fn rpc_error(id: &Value, code: i64, message: &str) -> Value {
    json!({"jsonrpc": "2.0", "id": id, "error": {"code": code, "message": message}})
}

/// A refusal the model reads: one fixed sentence, nothing taken from the request.
fn refusal(id: &Value, text: &str) -> Value {
    json!({"jsonrpc": "2.0", "id": id, "result": {"isError": true, "content": [{"type": "text", "text": text}]}})
}

pub(crate) fn report_tool_def() -> Value {
    json!({
        "name": REPORT_TOOL,
        "description": "Say how the review ended, then stop. outcome saved: you saved notes with remember, or listed ideas, details or journal bullets here. outcome nothing_to_save: nothing was worth saving. breaks lists up to 3 times the person's saved notes (rules, decisions) were broken in this stretch: each is a statement of what was broken and a reason. ideas, details and journal list what the person said that is about them and not about the code: each has a statement and a quote, their exact words copied from a [JOE] message (an item whose quote is not found in what they typed is dropped). Call it exactly once, last.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "outcome": {"type": "string", "enum": ["saved", "nothing_to_save"]},
                "breaks": {
                    "type": "array",
                    "maxItems": MAX_BREAKS,
                    "items": {
                        "type": "object",
                        "properties": {"statement": {"type": "string"}, "why": {"type": "string"}},
                        "required": ["statement"],
                        "additionalProperties": false
                    }
                },
                "ideas": {
                    "type": "array",
                    "maxItems": MAX_IDEAS,
                    "description": "Something the person floated to make (a video, game, app, story or other): a sentence naming it, its kind, their words.",
                    "items": {
                        "type": "object",
                        "properties": {"statement": {"type": "string"}, "kind": {"type": "string", "enum": KINDS}, "quote": {"type": "string"}},
                        "required": ["statement", "kind", "quote"],
                        "additionalProperties": false
                    }
                },
                "details": {
                    "type": "array",
                    "maxItems": MAX_DETAILS,
                    "description": "Something the person added to an idea (a title, a hook, a scene, a reason it would work): a sentence, the idea it adds to (its statement as you listed it, or its exact title), their words.",
                    "items": {
                        "type": "object",
                        "properties": {"statement": {"type": "string"}, "about": {"type": "string"}, "quote": {"type": "string"}},
                        "required": ["statement", "about", "quote"],
                        "additionalProperties": false
                    }
                },
                "journal": {
                    "type": "array",
                    "maxItems": MAX_JOURNAL,
                    "description": "Personal things the person said (how the day went, something they finished, a plan, a mood): one short sentence each, their words.",
                    "items": {
                        "type": "object",
                        "properties": {"statement": {"type": "string"}, "quote": {"type": "string"}},
                        "required": ["statement", "quote"],
                        "additionalProperties": false
                    }
                }
            },
            "required": ["outcome"],
            "additionalProperties": false
        }
    })
}

fn flat(text: &str, max: usize) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(max).collect()
}

/// The report in `args`, or why it is refused. Unknown keys are refused, never dropped.
pub fn parse_report(args: Option<&Value>) -> Result<Report, &'static str> {
    let obj = args.and_then(Value::as_object).ok_or("review_report needs an object.")?;
    if obj.keys().any(|k| !["outcome", "breaks", "ideas", "details", "journal"].contains(&k.as_str())) {
        return Err("review_report takes only outcome, breaks, ideas, details and journal.");
    }
    let outcome = match obj.get("outcome").and_then(Value::as_str) {
        Some(o @ ("saved" | "nothing_to_save")) => o.to_string(),
        _ => return Err("outcome must be saved or nothing_to_save."),
    };
    let mut breaks = Vec::new();
    if let Some(list) = obj.get("breaks") {
        let list = list.as_array().ok_or("breaks must be a list.")?;
        if list.len() > MAX_BREAKS {
            return Err("at most 3 breaks.");
        }
        for item in list {
            let o = item.as_object().ok_or("each break is an object with a statement and a why.")?;
            if o.keys().any(|k| k != "statement" && k != "why") {
                return Err("a break takes only statement and why.");
            }
            let statement = flat(o.get("statement").and_then(Value::as_str).ok_or("a break needs a statement.")?, MAX_STATEMENT);
            if statement.chars().count() < MIN_STATEMENT {
                return Err("a break's statement is too short to mean anything.");
            }
            let why = flat(o.get("why").and_then(Value::as_str).unwrap_or(""), MAX_WHY);
            breaks.push(Finding { statement, why });
        }
    }
    let ideas = parse_said(obj.get("ideas"), "ideas", MAX_IDEAS, &["statement", "kind", "quote"])?;
    let details = parse_said(obj.get("details"), "details", MAX_DETAILS, &["statement", "about", "quote"])?;
    let journal = parse_said(obj.get("journal"), "journal", MAX_JOURNAL, &["statement", "quote"])?;
    Ok(Report { outcome, breaks, ideas, details, journal })
}

/// One list of things the person said: at most `max` items, each an object of exactly the `fields`, with a statement and
/// a quote (the words are what the daemon checks against what the person typed, so an item without them is no item).
fn parse_said(list: Option<&Value>, name: &'static str, max: usize, fields: &[&str]) -> Result<Vec<Said>, &'static str> {
    let Some(list) = list else { return Ok(Vec::new()) };
    let list = list.as_array().ok_or("ideas, details and journal must be lists.")?;
    if list.len() > max {
        return Err(match name {
            "ideas" => "at most 5 ideas.",
            "details" => "at most 8 details.",
            _ => "at most 5 journal bullets.",
        });
    }
    let mut out = Vec::new();
    for item in list {
        let o = item.as_object().ok_or("an idea, detail or journal bullet is an object.")?;
        if o.keys().any(|k| !fields.contains(&k.as_str())) || fields.iter().any(|f| !o.contains_key(*f)) {
            return Err("an idea has statement, kind and quote; a detail has statement, about and quote; a journal bullet has statement and quote.");
        }
        let text = |key: &str, max: usize| flat(o.get(key).and_then(Value::as_str).unwrap_or(""), max);
        let (statement, quote) = (text("statement", MAX_STATEMENT), text("quote", MAX_QUOTE));
        if statement.chars().count() < MIN_STATEMENT {
            return Err("a statement is too short to mean anything.");
        }
        if quote.is_empty() {
            return Err("every idea, detail and journal bullet needs the person's words as its quote.");
        }
        let kind = text("kind", 20).to_lowercase();
        if name == "ideas" && !KINDS.contains(&kind.as_str()) {
            return Err("an idea's kind is video, game, app, story or other.");
        }
        let about = text("about", MAX_STATEMENT);
        if name == "details" && about.is_empty() {
            return Err("a detail needs the idea it adds to.");
        }
        out.push(Said { statement, quote, kind, about });
    }
    Ok(out)
}

impl ReviewCtl {
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            id: uuid::Uuid::new_v4().simple().to_string(),
            inner: Mutex::new(Inner::default()),
            abort: tokio::sync::Notify::new(),
        })
    }

    /// The report the model made, once it has.
    pub fn report(&self) -> Option<Report> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner()).report.clone()
    }

    /// True once the model was steered into asking for what it was never given.
    pub fn stopped(&self) -> bool {
        self.inner.lock().unwrap_or_else(|e| e.into_inner()).stopped
    }

    fn refuse(&self, id: &Value, text: &str) -> Value {
        let mut i = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        i.refused += 1;
        if i.refused > MAX_REFUSED && !i.stopped {
            i.stopped = true;
            self.abort.notify_one();
        }
        refusal(id, text)
    }

    /// Decides one request body. None for a notification, which has no answer.
    pub fn handle(&self, body: &[u8]) -> Option<Value> {
        if body.len() > MAX_REQUEST_BYTES {
            return Some(rpc_error(&Value::Null, -32600, "request too large"));
        }
        let Ok(req) = serde_json::from_slice::<Value>(body) else {
            return Some(rpc_error(&Value::Null, -32700, "not JSON"));
        };
        // A batch could hide a tool call among harmless ones; only single requests are served.
        let Some(obj) = req.as_object() else {
            return Some(rpc_error(&Value::Null, -32600, "one request at a time"));
        };
        let id = obj.get("id").cloned().unwrap_or(Value::Null);
        match obj.get("method").and_then(Value::as_str).unwrap_or("") {
            "notifications/initialized" | "notifications/cancelled" => None,
            "initialize" => {
                let asked = obj.get("params").and_then(|p| p.get("protocolVersion")).and_then(Value::as_str).unwrap_or("2025-06-18");
                Some(json!({"jsonrpc": "2.0", "id": id, "result": {
                    "protocolVersion": asked,
                    "capabilities": {"tools": {}},
                    "serverInfo": {"name": "conductor-review", "version": "1"}
                }}))
            }
            "ping" => Some(json!({"jsonrpc": "2.0", "id": id, "result": {}})),
            "tools/list" => Some(json!({"jsonrpc": "2.0", "id": id, "result": {"tools": [report_tool_def()]}})),
            "tools/call" => Some(self.call(&id, obj.get("params"))),
            _ => Some(rpc_error(&id, -32601, "method not available")),
        }
    }

    fn call(&self, id: &Value, params: Option<&Value>) -> Value {
        let name = params.and_then(|p| p.get("name")).and_then(Value::as_str).unwrap_or("");
        if name != REPORT_TOOL {
            return self.refuse(id, "That tool is not available in a session review.");
        }
        let report = match parse_report(params.and_then(|p| p.get("arguments"))) {
            Ok(r) => r,
            Err(why) => return self.refuse(id, why),
        };
        let mut i = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        // Once the door decided to stop the model, nothing it says after that is a report.
        if i.stopped {
            return refusal(id, "The review was stopped. Stop now.");
        }
        if i.report.is_some() {
            i.refused += 1;
            // A model that keeps calling after its report is as stuck as one asking for tools it has not.
            if i.refused > MAX_REFUSED && !i.stopped {
                i.stopped = true;
                self.abort.notify_one();
            }
            return refusal(id, "The review was already reported. Stop now.");
        }
        i.report = Some(report);
        json!({"jsonrpc": "2.0", "id": id, "result": {"content": [{"type": "text", "text": "Reported. The review is over: stop now, say nothing more."}]}})
    }
}

/// The live reviews by their random id, so the route can find the one a request is for.
static LIVE: Mutex<Option<HashMap<String, Arc<ReviewCtl>>>> = Mutex::new(None);

/// Keeps a review's door open while held: dropping it, even when the task is dropped mid-review, closes the door so a
/// stale id never answers again.
pub struct DoorGuard(String);

impl DoorGuard {
    pub fn open(ctl: &Arc<ReviewCtl>) -> Self {
        LIVE.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(HashMap::new).insert(ctl.id.clone(), ctl.clone());
        Self(ctl.id.clone())
    }
}

impl Drop for DoorGuard {
    fn drop(&mut self) {
        if let Some(m) = LIVE.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
            m.remove(&self.0);
        }
    }
}

pub fn lookup(id: &str) -> Option<Arc<ReviewCtl>> {
    LIVE.lock().unwrap_or_else(|e| e.into_inner()).as_ref().and_then(|m| m.get(id).cloned())
}
