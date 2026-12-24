//! What the Codex app-server dialect puts on the wire, as pure builders: the request lines, the
//! thread and turn parameters, the three approval requests and their answers.
//!
//! The safety pins live here, where a test can read them: [`ApprovalPolicy`] has no variant that
//! never asks, [`SANDBOX`] is the one sandbox a thread or a turn is opened with, and every
//! thread or turn builder writes both. The method list the client may send is [`ALLOWED_METHODS`].
//!
//! UNVERIFIED against a real `codex app-server` (Codex is not on this PC yet): every method and
//! field name below is the dialect as documented, to be checked against `codex-cli` in C2a and
//! proven live in C4.

use serde_json::{json, Value};

/// A JSON-RPC line without the `jsonrpc` header: the app-server dialect omits it, and its parser
/// does not need it.
pub fn request_line(id: u64, method: &str, params: Value) -> String {
    json!({"id": id, "method": method, "params": params}).to_string()
}

pub fn notification_line(method: &str) -> String {
    json!({"method": method}).to_string()
}

pub fn result_line(id: &Value, result: Value) -> String {
    json!({"id": id, "result": result}).to_string()
}

pub fn error_line(id: &Value, code: i64, message: &str) -> String {
    json!({"id": id, "error": {"code": code, "message": message}}).to_string()
}

/// Every method the client may send as a request. The public methods of the client are the only
/// callers, and `AppServerClient::call` refuses anything else, so a method that runs a command
/// outside the sandbox cannot be added by accident: it has to be added here, in review.
pub const ALLOWED_METHODS: &[&str] =
    &["initialize", "account/read", "model/list", "account/rateLimits/read", "thread/start", "thread/resume", "turn/start", "turn/interrupt"];

/// The sandbox a thread is opened with (`thread/start`, `thread/resume`): the workspace is
/// writable, nothing else is.
pub const SANDBOX: &str = "workspace-write";

/// The same sandbox as a turn's `sandboxPolicy`, which the dialect spells as a tagged object.
pub fn sandbox_policy() -> Value {
    json!({"type": "workspaceWrite"})
}

/// When Codex asks before acting. There is deliberately no variant that never asks: such a
/// policy would let a command run with no card and no relay. Checked against `codex-cli`
/// 0.180.0's own schema (`codex app-server generate-json-schema`, C2a): its string policies are
/// `untrusted`, `on-request` and the one that never asks, so the `on-failure` C1 listed does not
/// exist in the dialect and is gone.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum ApprovalPolicy {
    /// Only commands Codex knows are safe run on their own; everything else asks.
    Untrusted,
    /// The model decides when to ask, normally to leave the sandbox. The default.
    #[default]
    OnRequest,
}

impl ApprovalPolicy {
    /// Every policy there is, for the check that refuses any other value on the wire.
    pub const ALL: [ApprovalPolicy; 2] = [ApprovalPolicy::Untrusted, ApprovalPolicy::OnRequest];

    pub fn wire(self) -> &'static str {
        match self {
            ApprovalPolicy::Untrusted => "untrusted",
            ApprovalPolicy::OnRequest => "on-request",
        }
    }
}

/// What opens or resumes a thread.
#[derive(Debug, Clone, Copy, Default)]
pub struct ThreadParams<'a> {
    pub cwd: &'a str,
    pub model: Option<&'a str>,
    pub approval: ApprovalPolicy,
    /// The system-prompt append (Joe's rules text, the daemon's own text): the thread's
    /// `developerInstructions`, which Codex keeps in front of every turn.
    pub developer_instructions: Option<&'a str>,
    /// The thread's config overrides. Only the keys in [`ALLOWED_CONFIG_KEYS`] ever go out
    /// (`check_pinned`): the object is the one way a thread request could carry a routing
    /// setting past the billing guard's config scan.
    pub config: Option<&'a Value>,
}

/// The only top-level keys a thread's `config` may carry: the MCP servers Conductor hands the
/// chat. A model provider, a base URL or a profile there would route a turn off the ChatGPT
/// subscription, which `chat::billing_codex` refuses in every config FILE, so the wire may not be
/// a way around it.
pub const ALLOWED_CONFIG_KEYS: &[&str] = &["mcp_servers"];

/// What starts a turn.
#[derive(Debug, Clone, Copy, Default)]
pub struct TurnParams<'a> {
    pub cwd: &'a str,
    pub model: Option<&'a str>,
    pub effort: Option<&'a str>,
    pub approval: ApprovalPolicy,
}

fn thread_body(p: &ThreadParams) -> Value {
    let mut v = json!({"cwd": p.cwd, "approvalPolicy": p.approval.wire(), "sandbox": SANDBOX});
    if let Some(m) = p.model.filter(|m| !m.is_empty()) {
        v["model"] = json!(m);
    }
    if let Some(d) = p.developer_instructions.filter(|d| !d.trim().is_empty()) {
        v["developerInstructions"] = json!(d);
    }
    if let Some(c) = p.config {
        v["config"] = c.clone();
    }
    v
}

pub fn thread_start_params(p: &ThreadParams) -> Value {
    thread_body(p)
}

pub fn thread_resume_params(thread_id: &str, p: &ThreadParams) -> Value {
    let mut v = thread_body(p);
    v["threadId"] = json!(thread_id);
    v
}

pub fn turn_start_params(thread_id: &str, input: &[Value], p: &TurnParams) -> Value {
    let mut v = json!({
        "threadId": thread_id,
        "input": input,
        "cwd": p.cwd,
        "approvalPolicy": p.approval.wire(),
        "sandboxPolicy": sandbox_policy(),
    });
    if let Some(m) = p.model.filter(|m| !m.is_empty()) {
        v["model"] = json!(m);
    }
    if let Some(e) = p.effort.filter(|e| !e.is_empty()) {
        v["effort"] = json!(e);
    }
    v
}

/// The last gate before a thread or turn request is written: its params must carry one of the
/// approval policies in [`ApprovalPolicy::ALL`] and the workspace-write sandbox, whoever built
/// them. Other methods pass.
pub fn check_pinned(method: &str, params: &Value) -> Result<(), String> {
    let (sandbox_ok, what) = match method {
        "thread/start" | "thread/resume" => (params.get("sandbox") == Some(&json!(SANDBOX)), "sandbox"),
        "turn/start" => (params.get("sandboxPolicy") == Some(&sandbox_policy()), "sandboxPolicy"),
        _ => return Ok(()),
    };
    let policy_ok = params.get("approvalPolicy").and_then(Value::as_str).is_some_and(|p| ApprovalPolicy::ALL.iter().any(|a| a.wire() == p));
    if !policy_ok {
        return Err(format!("{method} was refused: it carries no approvalPolicy the client allows"));
    }
    if !sandbox_ok {
        return Err(format!("{method} was refused: its {what} is not the workspace-write sandbox"));
    }
    if let Some(config) = params.get("config").filter(|c| !c.is_null()) {
        let only_allowed = config.as_object().is_some_and(|o| o.keys().all(|k| ALLOWED_CONFIG_KEYS.contains(&k.as_str())));
        if !only_allowed {
            return Err(format!("{method} was refused: its config carries more than {ALLOWED_CONFIG_KEYS:?}"));
        }
    }
    Ok(())
}

pub fn text_input(text: &str) -> Value {
    json!({"type": "text", "text": text})
}

pub fn initialize_params() -> Value {
    json!({"clientInfo": {"name": "claude-conductor", "title": "Claude Conductor", "version": env!("CARGO_PKG_VERSION")}})
}

/// `account/read`'s params. Never asks for a token refresh: the check reads who is signed in
/// and nothing else.
pub fn account_read_params() -> Value {
    json!({"refreshToken": false})
}

/// The sign-in a thread may run under: a ChatGPT account, the only kind that bills the
/// subscription.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChatGptAccount {
    pub email: Option<String>,
    pub plan: Option<String>,
}

/// Why an `account/read` reply does not allow a thread.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AccountProblem {
    /// Nobody is signed in.
    SignedOut,
    /// Signed in, but not with ChatGPT (any other account type is a different bill). Carries the
    /// reply's account type word.
    NotChatGpt(String),
}

/// Reads an `account/read` reply (schema checked against `codex-cli` 0.180.0: `account` is null
/// or `{type, email, planType}`). An allowlist: only the `chatgpt` type passes, so a type nobody
/// listed yet refuses too.
pub fn chatgpt_account(result: &Value) -> Result<ChatGptAccount, AccountProblem> {
    let Some(account) = result.get("account").filter(|a| !a.is_null()) else {
        return Err(AccountProblem::SignedOut);
    };
    match account.get("type").and_then(Value::as_str) {
        Some("chatgpt") => {
            let text = |k: &str| account.get(k).and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_string);
            Ok(ChatGptAccount { email: text("email"), plan: text("planType") })
        }
        other => Err(AccountProblem::NotChatGpt(other.unwrap_or("unknown").to_string())),
    }
}

/// `result.thread.id` of a `thread/start` or `thread/resume` reply.
pub fn thread_id_of(result: &Value) -> Option<String> {
    result.pointer("/thread/id").and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_string)
}

/// `result.turn.id` of a `turn/start` reply.
pub fn turn_id_of(result: &Value) -> Option<String> {
    result.pointer("/turn/id").and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_string)
}

// ---- the approval requests -------------------------------------------------------------

/// The three requests Codex makes of the client before it acts outside what it may do alone.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ApprovalKind {
    Command,
    FileChange,
    Permissions,
}

impl ApprovalKind {
    pub fn from_method(method: &str) -> Option<ApprovalKind> {
        match method {
            "item/commandExecution/requestApproval" => Some(ApprovalKind::Command),
            "item/fileChange/requestApproval" => Some(ApprovalKind::FileChange),
            "item/permissions/requestApproval" => Some(ApprovalKind::Permissions),
            _ => None,
        }
    }
}

/// One approval request, with the raw params kept for the card.
#[derive(Debug, Clone)]
pub struct ApprovalRequest {
    /// The server's id, echoed back with the same type.
    pub id: Value,
    pub kind: ApprovalKind,
    pub thread_id: String,
    pub turn_id: String,
    pub item_id: String,
    pub params: Value,
    /// The item this request is about, as its `item/started` notification carried it (the file
    /// changes of a patch, the command line): the request itself names only the item's id. The
    /// client's reader fills it from the notifications it has already read, so a handler never
    /// races the decoder for it. `None` when the item was not seen.
    pub item: Option<Value>,
}

impl ApprovalRequest {
    pub fn parse(id: Value, kind: ApprovalKind, params: Value) -> ApprovalRequest {
        let text = |k: &str| params.get(k).and_then(Value::as_str).unwrap_or("").to_string();
        ApprovalRequest { id, kind, thread_id: text("threadId"), turn_id: text("turnId"), item_id: text("itemId"), params, item: None }
    }
}

/// The answer to an approval request. There is no "for the rest of the session" variant: a
/// persistent allow is never granted from here, and a turn's approval ends with the turn.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ApprovalDecision {
    /// This one action.
    Accept,
    /// Not this action; the turn goes on.
    Decline,
    /// Not this action, and the turn stops.
    Cancel,
}

impl ApprovalDecision {
    /// The reply's `result` for a request of `kind`. A permissions request is answered with the
    /// permission set granted, empty for a refusal and scoped to the turn for a grant.
    pub fn result(self, kind: ApprovalKind, request: &Value) -> Value {
        match kind {
            ApprovalKind::Command | ApprovalKind::FileChange => {
                let decision = match self {
                    ApprovalDecision::Accept => "accept",
                    ApprovalDecision::Decline => "decline",
                    ApprovalDecision::Cancel => "cancel",
                };
                json!({"decision": decision})
            }
            ApprovalKind::Permissions => {
                let granted = match self {
                    ApprovalDecision::Accept => request.get("permissions").cloned().unwrap_or_else(|| json!({})),
                    _ => json!({}),
                };
                json!({"permissions": granted, "scope": "turn"})
            }
        }
    }
}
