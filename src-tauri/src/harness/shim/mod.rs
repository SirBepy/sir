//! The hidden `--acp-shim` mode: Claude's stream-json CLI protocol on the
//! outside, `agy acp` on the inside. The daemon spawns this executable instead
//! of `claude` for a Google account, so the spawn, the stdout pump, send, the
//! transcript readers and the tool cards work unchanged. Read
//! docs/architecture/harness-adapter.md and todo pc-2012 (Slice 1) first.
//!
//! Round S1b covers text turns, resume and the rules text, S1c1 the tool
//! lines (`tools.rs`), S1c2 the permission cards (`permission.rs`), the MCP
//! servers (`mcp_servers.rs`) and the interrupt. Every permission request goes
//! to the daemon's relay; a mode other than `default` ends the chat before any
//! tool can run unasked. Round S2a (`hooks.rs`) has the shim call the daemon's
//! hook routes where the Claude CLI would: the riders before a prompt, Stop
//! before the `result` line, the sub write guard and the commit lock before a
//! tool's card, session-end on exit.

pub mod args;
pub mod hooks;
pub mod mcp_servers;
pub mod out_stream;
pub mod permission;
pub mod quota;
pub mod rules_text;
pub mod session_map;
pub mod tools;
pub mod transcript;

#[cfg(test)]
mod guard_tests;
#[cfg(test)]
mod tests;

use std::collections::{BTreeMap, VecDeque};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Instant;

use serde_json::Value;
use tokio::io::{AsyncBufRead, AsyncBufReadExt};
use tokio::process::Command;
use tokio::sync::mpsc::UnboundedReceiver;

use crate::chat::billing::{agent_command, guard_before_spawn, harness_child_env};

use super::acp::client::system_prompt_meta;
use super::acp::wire::{image_block, ConfigOption, ContentBlock, McpServer, PromptResult, SessionUpdate, ToolStatus, Update, Usage};
use super::acp::{AcpClient, AcpError, AcpErrorKind, Timeouts};
use super::rules::{Rules, RunCtx};
use args::ShimArgs;
use hooks::{frame_context, HookBridge};
use out_stream::{Out, TurnTokens};
use permission::{PermissionRelay, PortFn};
use session_map::SessionRecord;
use tools::{ToolResultOut, TurnTools};
use transcript::Transcript;

/// Appended to every Google chat's system prompt after the rules text. agy's own
/// `ask_question` cannot be switched off (S1-0 check 5) and raises no Conductor
/// card, so the note points the model at the tool that does.
pub const HARNESS_NOTE: &str = "You run inside Conductor through Antigravity. There are no Claude skills and no /commit skill here; commit only when Joe or your brief asks (a sub commits its own files through the commit script its rules name). Conductor may block the end of your turn or refuse a tool call and tell you why: follow what it says. To ask Joe a question, call the ask_user_question tool of the cc_conductor MCP server, never the built-in ask_question tool: only the former reaches him.";

/// Told to the model at the start of the turn after a kill mid-turn: agy keeps
/// the user's message but not the half answer (S1-0 check 6).
pub(crate) const CUT_OFF_NOTE: &str = "Conductor note: your previous turn was cut off when the app stopped, and what you had written of it was lost. Pick up from the user's next message.";
/// Prepended to the first prompt of a chat whose agy conversation could not be restored.
pub(crate) const FRESH_START_NOTE: &str = "Conductor note: this chat's earlier conversation could not be restored, so you are starting without it. The user may refer to things you cannot see.";
const FORK_REFUSED: &str = "A Google chat cannot be forked yet. Start a new chat instead.";
/// Longest agent message kept in an error line.
const MAX_ERROR_CHARS: usize = 300;

/// Everything outside the argv and the stdin lines the shim depends on, so a
/// test supplies the agent command, the folders and the clock-free timeouts.
pub struct ShimEnv {
    pub config_dir: PathBuf,
    pub cwd: PathBuf,
    pub home: PathBuf,
    /// A ready-built command for the agent (`agy acp`); the ACP client owns its stdio.
    pub agent: Box<dyn Fn() -> Command + Send + Sync>,
    pub timeouts: Timeouts,
    /// The daemon's hooks port, read per permission request (`mcp::server::read_port`,
    /// which honours `CC_DAEMON_INSTANCE` and `CC_DATA_DIR`, so a dev daemon beside
    /// the live one is never confused with it).
    pub daemon_port: PortFn,
    /// `CC_SESSION_ID`: the chat a permission card belongs to, as the MCP child reads it.
    pub cc_session_id: Option<String>,
    /// `CC_DATA_DIR` and `CC_DAEMON_INSTANCE`, handed on to the `cc_conductor` MCP child.
    pub own_env: Vec<(String, String)>,
    /// `CC_SUBCHAT=1`, as the MCP child reads it: only a sub's calls ask the daemon's write guard.
    pub is_sub: bool,
    /// The hub folder (`harness::hub`): Joe's hook list and scripts. App-owned, never `~/.claude`.
    pub hub_dir: PathBuf,
}

impl ShimEnv {
    /// `child_env` is the whole env `agy` gets (`billing_harness::harness_child_env`):
    /// the child starts from an empty env, so nothing else the daemon holds reaches it.
    pub fn from_process_env(child_env: BTreeMap<String, String>) -> ShimEnv {
        let home = dirs::home_dir().unwrap_or_default();
        let config_dir = std::env::var_os("CLAUDE_CONFIG_DIR")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join(".claude"));
        let hub_dir = std::env::var_os("CC_HUB_DIR")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
            .or_else(|| crate::settings::paths::data_dir().ok().map(|d| d.join("hub")))
            // Never under `config_dir` (Claude's own folder: the hub is app-owned) and never a
            // fixed name in a shared temp dir: another local user could plant a hook list there
            // that the runner would execute as Joe. The home folder is per user.
            .unwrap_or_else(|| {
                if home.as_os_str().is_empty() {
                    std::env::temp_dir().join("conductor-hub")
                } else {
                    home.join(".conductor").join("hub")
                }
            });
        let bin = crate::util::agy_bin::resolve().unwrap_or_else(|_| "agy".into());
        ShimEnv {
            config_dir,
            cwd: std::env::current_dir().unwrap_or_default(),
            home,
            agent: Box::new(move || Command::from(agent_command(&bin, &["acp"], &child_env))),
            timeouts: Timeouts::default(),
            daemon_port: Arc::new(crate::mcp::server::read_port),
            cc_session_id: std::env::var("CC_SESSION_ID").ok().filter(|v| !v.is_empty()),
            own_env: ["CC_DATA_DIR", "CC_DAEMON_INSTANCE"]
                .iter()
                .filter_map(|k| std::env::var(k).ok().filter(|v| !v.is_empty()).map(|v| (k.to_string(), v)))
                .collect(),
            is_sub: std::env::var("CC_SUBCHAT").is_ok_and(|v| v == "1"),
            hub_dir,
        }
    }
}

/// Entry for `<exe> --acp-shim <claude-style flags>`; returns the exit code.
/// Builds its own runtime, so it is called before the app's, like `--mcp-permission`.
pub fn run_from_env(argv: &[String]) -> i32 {
    let parsed = ShimArgs::parse(argv.get(2..).unwrap_or(&[]));
    let rt = match tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build() {
        Ok(rt) => rt,
        Err(e) => {
            eprintln!("acp shim: cannot start a runtime: {e}");
            return 1;
        }
    };
    let stdin = tokio::io::BufReader::new(tokio::io::stdin());
    let set: Vec<(&str, String)> = ["CLAUDE_CONFIG_DIR", "CC_SESSION_ID"]
        .iter()
        .filter_map(|k| std::env::var(k).ok().filter(|v| !v.is_empty()).map(|v| (*k, v)))
        .collect();
    let set_refs: Vec<(&str, &str)> = set.iter().map(|(k, v)| (*k, v.as_str())).collect();
    // `vars_os`, not `vars`: `vars` panics on a name or value that is not UTF-8, and a lossy
    // copy is harmless since only allowlisted names are kept.
    let ambient = std::env::vars_os().map(|(k, v)| (k.to_string_lossy().into_owned(), v.to_string_lossy().into_owned()));
    let child_env = harness_child_env(ambient, &set_refs);
    let home = dirs::home_dir().unwrap_or_default();
    let cwd = std::env::current_dir().unwrap_or_default();
    let guard = guard_before_spawn(&home, &cwd, &child_env);
    rt.block_on(run_guarded(parsed, ShimEnv::from_process_env(child_env), stdin, Out::stdout(), guard))
}

/// `run` behind the subscription-only guard: a refusal ends the chat with the usual
/// `init` and an error `result` before `agy` is started, so the daemon shows the text.
pub async fn run_guarded<R: AsyncBufRead + Unpin>(args: ShimArgs, env: ShimEnv, input: R, mut out: Out, guard: Result<(), String>) -> i32 {
    if let Err(text) = guard {
        let session_id = args
            .effective_session_id()
            .map(str::to_string)
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        let cwd = env.cwd.to_string_lossy().to_string();
        out.line(&out_stream::init_line(&session_id, &cwd, args.model.as_deref().unwrap_or("")));
        out.line(&out_stream::result_line(&session_id, &text, true, TurnTokens::default(), 0));
        return 1;
    }
    run(args, env, input, out).await
}

/// The system prompt append: the rules text, the daemon's own append, the
/// harness note.
pub fn system_append(rules: &str, daemon_append: Option<&str>) -> String {
    [rules, daemon_append.unwrap_or(""), HARNESS_NOTE]
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join("\n\n")
}

/// The `result` text of an expired Google login (`-32000`). The daemon recognises the failure by
/// this exact text on an error result (`is_login_expired_end`), so the shim and the daemon,
/// one executable, cannot disagree about it.
pub const AUTH_REQUIRED_TEXT: &str =
    "Antigravity is not signed in. Run `agy` in a terminal, sign in with your Google account, then send your message again.";

/// Whether a turn's CCP end is the error result of an expired login: the same test as
/// [`is_login_expired_result`] on the line the end was decoded from.
pub fn is_login_expired_end(end: &crate::chat_core::ext::TurnEnd) -> bool {
    end.is_error && end.result_text == AUTH_REQUIRED_TEXT
}

/// Whether `line` (one stream-json line from the shim) is the error `result` of an expired login.
pub fn is_login_expired_result(line: &str) -> bool {
    let Ok(v) = serde_json::from_str::<Value>(line) else { return false };
    v.get("type").and_then(Value::as_str) == Some("result")
        && v.get("is_error").and_then(Value::as_bool) == Some(true)
        && v.get("result").and_then(Value::as_str) == Some(AUTH_REQUIRED_TEXT)
}

/// The text of the `result` line for a failed turn. A transient failure is
/// worded so `net_retry::classify` retries it; a usage limit carries words
/// `classify` refuses to retry (the plan's quota would fail the same way again).
/// agy's quota error shape is UNVERIFIED (S1g records the first real one): a
/// `rate_limit_event` goes with this line only when the reset text parses to a
/// moment still ahead (`quota::reset_epoch`, see `quota_event`), else the plain
/// line is all there is.
pub fn error_text(e: &AcpError) -> String {
    let detail = clip(&e.message);
    match &e.kind {
        AcpErrorKind::AuthRequired => AUTH_REQUIRED_TEXT.to_string(),
        AcpErrorKind::UsageLimit { reset } => match reset {
            Some(r) => format!("Usage limit reached on your Google plan (resets {r}). Try again then, or pick another model."),
            None => "Usage limit reached on your Google plan. Try again later, or pick another model.".to_string(),
        },
        AcpErrorKind::Transient => {
            let with_detail = format!("API Error: Can't reach the API server - check your internet or DNS (Antigravity said: {detail})");
            // The agent's own words could hold one `net_retry` treats as permanent.
            if crate::daemon::net_retry::classify::is_transient(&with_detail) {
                with_detail
            } else {
                "API Error: Can't reach the API server - check your internet or DNS".to_string()
            }
        }
        AcpErrorKind::ForeignConversation => {
            "This conversation was started in the Antigravity app or IDE, which Conductor cannot continue. Start a new chat.".to_string()
        }
        AcpErrorKind::Died => no_retry_words(format!("The Antigravity process ended: {detail}"), "The Antigravity process ended."),
        AcpErrorKind::Other => no_retry_words(format!("Antigravity error: {detail}"), "Antigravity error."),
    }
}

/// The `rate_limit_event` line that goes ahead of a failed turn's `result` when the
/// error is a usage limit whose reset text reads as a future moment: it is what
/// blocks the Google account in the daemon until then. `None` for every other
/// error and for a reset that does not read, which leaves only the plain line.
pub fn quota_event(e: &AcpError, now: i64) -> Option<Value> {
    let AcpErrorKind::UsageLimit { reset: Some(text) } = &e.kind else { return None };
    let at = quota::reset_epoch(text, now)?;
    Some(out_stream::rate_limit_event(quota::window_type(at, now), at))
}

/// The agent's own words ("connection", "timeout") must not make `net_retry`
/// retry an error that is not a network blip: drop them when they would.
fn no_retry_words(with_detail: String, plain: &str) -> String {
    if crate::daemon::net_retry::classify::is_transient(&with_detail) {
        plain.to_string()
    } else {
        with_detail
    }
}

fn clip(text: &str) -> String {
    let flat = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut out: String = flat.chars().take(MAX_ERROR_CHARS).collect();
    if flat.chars().count() > MAX_ERROR_CHARS {
        out.push_str("...");
    }
    out
}

/// The text of a Claude user line: a plain string, or the text blocks of a content array.
pub fn user_line_text(line: &Value) -> Option<String> {
    if line.get("type")?.as_str()? != "user" {
        return None;
    }
    let content = line.get("message")?.get("content")?;
    match content {
        Value::String(s) => Some(s.clone()),
        Value::Array(blocks) => Some(
            blocks
                .iter()
                .filter(|b| b.get("type").and_then(Value::as_str) == Some("text"))
                .filter_map(|b| b.get("text").and_then(Value::as_str))
                .collect::<Vec<_>>()
                .join(""),
        ),
        _ => None,
    }
}

/// One image of a user line, as the CLI's stream-json carries it (`source.type` base64).
#[derive(Debug, Clone, PartialEq)]
pub struct UserImage {
    pub data: String,
    pub mime: String,
}

/// A user line: its text and its pasted images. `content` is the line's own content value,
/// kept for the transcript so the history shows the pictures.
#[derive(Debug, Clone, PartialEq)]
pub struct UserPrompt {
    pub text: String,
    pub images: Vec<UserImage>,
    pub content: Value,
}

/// The images of a user line: base64 `image` blocks only. A block that names a file or URL
/// instead of carrying data is not sent: the shim never reads a path a message names.
pub fn user_line_images(line: &Value) -> Vec<UserImage> {
    let Some(Value::Array(blocks)) = line.pointer("/message/content") else { return Vec::new() };
    blocks
        .iter()
        .filter(|b| b.get("type").and_then(Value::as_str) == Some("image"))
        .filter_map(|b| {
            let src = b.get("source")?;
            if src.get("type").and_then(Value::as_str) != Some("base64") {
                return None;
            }
            let data = src.get("data")?.as_str().filter(|d| !d.is_empty())?;
            let mime = src.get("media_type").and_then(Value::as_str).filter(|m| m.starts_with("image/"))?;
            Some(UserImage { data: data.to_string(), mime: mime.to_string() })
        })
        .collect()
}

/// The whole user line, or `None` when it is not one.
pub fn user_line(line: &Value) -> Option<UserPrompt> {
    let text = user_line_text(line)?;
    Some(UserPrompt { text, images: user_line_images(line), content: line.pointer("/message/content")?.clone() })
}

fn tokens_of(usage: &Option<Usage>) -> TurnTokens {
    let u = usage.clone().unwrap_or_default();
    TurnTokens {
        input: u.input_tokens.unwrap_or(0),
        output: u.output_tokens.unwrap_or(0),
        cache_read: u.cached_read_tokens.unwrap_or(0),
        cache_write: u.cached_write_tokens.unwrap_or(0),
    }
}

/// What one turn gathers from the update stream.
struct TurnState {
    /// Text since the last tool call (or the turn's start). A tool call closes
    /// it as an assistant line, so the transcript keeps text and tools in the
    /// order they happened.
    segment: String,
    block_open: bool,
    /// Context in use, from the latest `usage_update`; kept across turns.
    used: Option<u64>,
    tools: TurnTools,
    /// The mode agy announced mid-turn when it is not `default`: from then on
    /// its calls may skip the relay, so the turn is cancelled and the chat ends.
    mode_drift: Option<String>,
}

/// Where a turn's lines go: stdout (the daemon's pump) and the transcript.
struct Sink<'a> {
    out: &'a mut Out,
    transcript: &'a mut Transcript,
    session_id: &'a str,
    model: &'a str,
}

impl Sink<'_> {
    fn assistant(&mut self, message: &Value) {
        let uuid = uuid::Uuid::new_v4().to_string();
        self.out.line(&out_stream::assistant_line(self.session_id, message, &uuid));
        self.transcript.assistant(message, &uuid);
    }

    fn tool_result(&mut self, r: &ToolResultOut) {
        let message = out_stream::tool_result_message(&r.id, &r.text, r.is_error);
        let uuid = uuid::Uuid::new_v4().to_string();
        self.out.line(&out_stream::user_line(self.session_id, &message, &uuid));
        self.transcript.user_message(&message, &uuid);
    }

    fn close_block(&mut self, st: &mut TurnState) {
        if st.block_open {
            self.out.line(&out_stream::block_stop(0));
            st.block_open = false;
        }
    }

    /// The text said since the last tool call, as an assistant line. Returns it.
    fn emit_segment(&mut self, st: &mut TurnState, tokens: TurnTokens) -> String {
        let text = std::mem::take(&mut st.segment);
        if !text.is_empty() {
            let message = out_stream::assistant_message(self.model, &text, transcript::context_tokens(st.used, tokens));
            self.assistant(&message);
        }
        text
    }
}

/// Throws away what agy announced while the session opened, except its last
/// command list.
pub(crate) fn drain_keeping_commands(updates: &mut UnboundedReceiver<SessionUpdate>) -> Option<Vec<Value>> {
    let mut commands = None;
    while let Ok(u) = updates.try_recv() {
        if let Update::AvailableCommands { commands: c } = u.update {
            commands = Some(c);
        }
    }
    commands
}

fn on_update(sink: &mut Sink, st: &mut TurnState, u: SessionUpdate) {
    match u.update {
        Update::AgentMessageChunk(ContentBlock::Text(t)) if !t.is_empty() => {
            if !st.block_open {
                sink.out.line(&out_stream::text_block_start(0));
                st.block_open = true;
            }
            sink.out.line(&out_stream::text_delta(0, &t));
            st.segment.push_str(&t);
        }
        Update::UsageUpdate { used, .. } => st.used = Some(used),
        Update::AvailableCommands { commands } => sink.out.line(&out_stream::commands_line(sink.session_id, &commands)),
        Update::ToolCall(call) => {
            if let Some(t) = st.tools.on_call(&call) {
                sink.close_block(st);
                sink.emit_segment(st, TurnTokens::default());
                let ctx = transcript::context_tokens(st.used, TurnTokens::default());
                let message = out_stream::tool_use_message(sink.model, &t.id, &t.mapped.name, &t.mapped.input, ctx);
                sink.assistant(&message);
            }
        }
        Update::ToolCallUpdate(call) => {
            if let Some(r) = st.tools.on_update(&call) {
                sink.tool_result(&r);
            }
        }
        // agy can switch itself out of `default` (an accept-edits or plan flow);
        // the check made at open would never see it.
        Update::CurrentModeUpdate { mode_id } if mode_id != "default" => st.mode_drift = Some(mode_id),
        Update::ConfigOptionUpdate { config_options } => {
            // A mode option with no readable value is not `default` either.
            if let Some(opt) = config_options.iter().find(|o| o.id == "mode").filter(|o| o.current_value.as_deref() != Some("default")) {
                st.mode_drift = Some(opt.current_value.clone().unwrap_or_else(|| "unknown".to_string()));
            }
        }
        // Thought chunks, plans and titles have no line.
        _ => {}
    }
}

struct Shim {
    args: ShimArgs,
    env: ShimEnv,
    session_id: String,
    client: AcpClient,
    updates: UnboundedReceiver<SessionUpdate>,
    agy_session_id: String,
    record: SessionRecord,
    transcript: Transcript,
    out: Out,
    /// A note for the model, put ahead of the next prompt.
    pending_note: Option<String>,
    used: Option<u64>,
    /// The MCP servers handed to agy: tells `mcp_<server>_<tool>` where to split.
    servers: Vec<String>,
    /// What the permission relay tells the log (agy's reject option has no room for a reason).
    notes: UnboundedReceiver<String>,
    /// User lines that arrived during a turn, sent as the next turns.
    queued: VecDeque<UserPrompt>,
    /// The daemon's hook routes (S2a).
    hooks: HookBridge,
    /// The riders of a turn whose prompt failed: the retry carries them again, since some
    /// (a held message, a wake) are handed over once.
    pending_rider: Option<String>,
    /// Joe's own hooks (`harness::rules`).
    rules: Arc<Rules>,
    /// What his `PreToolUse` rules refused this turn, to be told to the model in the follow-up.
    refusals: Arc<Mutex<Vec<String>>>,
    /// What his `SessionStart` hooks said: goes in front of the first prompt, once.
    session_ctx: Option<String>,
}

/// The one follow-up prompt of a turn: the daemon's and Joe's Stop blocks as the CLI's
/// `Stop hook feedback`, then what his rules refused. `None` when nothing asks for one.
fn follow_up_prompt(daemon_block: Option<String>, local_block: Option<String>, refused: &[String]) -> Option<String> {
    let reasons = [daemon_block, local_block].into_iter().flatten().collect::<Vec<_>>().join("\n");
    let mut parts = Vec::new();
    if !reasons.is_empty() {
        parts.push(HookBridge::stop_feedback(&reasons));
    }
    if !refused.is_empty() {
        parts.push(format!(
            "Conductor refused these tool calls this turn. Follow what each says and try again only if the task still needs it:\n{}",
            refused.join("\n")
        ));
    }
    (!parts.is_empty()).then(|| parts.join("\n\n"))
}

/// The id of a tool call that has just ended, from the update that says so.
fn finished_call(u: &SessionUpdate) -> Option<String> {
    match &u.update {
        Update::ToolCallUpdate(call) if matches!(call.status, Some(ToolStatus::Completed | ToolStatus::Failed)) => {
            Some(call.tool_call_id.clone())
        }
        _ => None,
    }
}

/// What a call that completed reported, for the after-tool hooks. `None` for a failed or still running call.
fn completed_output(u: &SessionUpdate) -> Option<String> {
    match &u.update {
        Update::ToolCallUpdate(call) if call.status == Some(ToolStatus::Completed) => Some(tools::reported_text(call).unwrap_or_default()),
        _ => None,
    }
}

fn add_tokens(a: TurnTokens, b: TurnTokens) -> TurnTokens {
    TurnTokens {
        input: a.input + b.input,
        output: a.output + b.output,
        cache_read: a.cache_read + b.cache_read,
        cache_write: a.cache_write + b.cache_write,
    }
}

/// Stdin as JSON lines. One stray non-UTF-8 byte in a message must not read as
/// the end of stdin and end the chat, so it reads bytes. `next` can be dropped
/// by a `select!` and called again: the bytes of a half-read line stay in `raw`.
struct Lines<R> {
    input: R,
    raw: Vec<u8>,
    eof: bool,
}

impl<R: AsyncBufRead + Unpin> Lines<R> {
    fn new(input: R) -> Self {
        Self { input, raw: Vec::new(), eof: false }
    }

    /// The next line that is JSON; `None` at the end of stdin.
    async fn next(&mut self) -> Option<Value> {
        loop {
            match self.input.read_until(b'\n', &mut self.raw).await {
                Ok(0) | Err(_) => {
                    self.eof = true;
                    return None;
                }
                Ok(_) => {}
            }
            let parsed = serde_json::from_str::<Value>(String::from_utf8_lossy(&self.raw).trim());
            self.raw.clear();
            if let Ok(v) = parsed {
                return Some(v);
            }
        }
    }
}

/// The `request_id` of a stdin `control_request` interrupt.
fn interrupt_request_id(line: &Value) -> Option<String> {
    if line.get("type")?.as_str()? != "control_request" || line.pointer("/request/subtype")?.as_str()? != "interrupt" {
        return None;
    }
    Some(line.get("request_id").and_then(Value::as_str).unwrap_or_default().to_string())
}

/// Run until stdin closes or the agent dies. Exit code 0 for a clean end.
pub async fn run<R: AsyncBufRead + Unpin>(args: ShimArgs, env: ShimEnv, input: R, mut out: Out) -> i32 {
    let session_id = args
        .effective_session_id()
        .map(str::to_string)
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    let cwd = env.cwd.to_string_lossy().to_string();
    out.line(&out_stream::init_line(&session_id, &cwd, args.model.as_deref().unwrap_or("")));
    if args.fork {
        out.line(&out_stream::result_line(&session_id, FORK_REFUSED, true, TurnTokens::default(), 0));
        return 1;
    }
    let mut shim = match Shim::start(args, env, session_id.clone(), cwd, out).await {
        Ok(s) => s,
        Err((mut out, text)) => {
            out.line(&out_stream::result_line(&session_id, &text, true, TurnTokens::default(), 0));
            return 1;
        }
    };
    let mut lines = Lines::new(input);
    let code = loop {
        // A line that came in during the last turn goes first, and stdin closing
        // during a turn ends the chat only once that turn has its result.
        let next: UserPrompt = match shim.queued.pop_front() {
            Some(t) => t,
            None => {
                let Some(v) = lines.next().await else {
                    shim.client.kill().await;
                    break 0;
                };
                // An interrupt with no turn running (the turn ended just before the
                // daemon's stop reached us) has nothing to stop, but Claude answers
                // it all the same and the daemon waits for that answer.
                if let Some(request_id) = interrupt_request_id(&v) {
                    shim.out.line(&out_stream::interrupt_ack(&request_id));
                    continue;
                }
                // Every other line type is not ours.
                let Some(prompt) = user_line(&v) else { continue };
                prompt
            }
        };
        if !shim.turn(&next, &mut lines).await {
            break 1;
        }
    };
    // The chat's own SessionEnd, which `claude` fires as it exits.
    shim.hooks.session_end().await;
    code
}

type StartError = (Out, String);

impl Shim {
    async fn start(args: ShimArgs, env: ShimEnv, session_id: String, cwd: String, out: Out) -> Result<Shim, StartError> {
        // The daemon's own chat id (`CC_SESSION_ID`): the one its cards and hooks are keyed by.
        let cc_session_id = env.cc_session_id.clone().unwrap_or_else(|| session_id.clone());
        let transcript = Transcript::open(&env.config_dir, &cwd, &session_id);
        // Joe's hook rules: the list, what a Google chat can run of it, and the generated files.
        let rules = Arc::new(Rules::open(
            &env.home,
            &env.config_dir,
            &env.hub_dir,
            RunCtx {
                session_id: cc_session_id.clone(),
                cwd: cwd.clone(),
                transcript: transcript.path().to_string_lossy().into_owned(),
                source: if args.is_plain_resume() { "resume" } else { "startup" },
            },
        ));
        // The rules text, then what the hooks will refuse and what to do instead: the model
        // cannot read a refusal's reason, so it is told ahead.
        let rules_text = [rules_text::build(&env.home, &env.config_dir, &env.cwd), rules.rules_in_force()]
            .into_iter()
            .filter(|s| !s.trim().is_empty())
            .collect::<Vec<_>>()
            .join("\n\n");
        let append = system_append(&rules_text, args.append_system_prompt.as_deref());
        let hash = session_map::fingerprint(&append);

        let mcp = mcp_servers::from_config(args.mcp_config.as_deref(), &env.own_env);
        let servers = tools::server_names(args.mcp_config.as_deref());
        let (notes_tx, notes) = tokio::sync::mpsc::unbounded_channel();
        let hooks = HookBridge::new(cc_session_id.clone(), cwd.clone(), transcript.path().to_path_buf(), env.is_sub, env.daemon_port.clone());
        let refusals = Arc::new(Mutex::new(Vec::new()));
        let handler = PermissionRelay {
            session_id: cc_session_id,
            servers: servers.clone(),
            port: env.daemon_port.clone(),
            notes: notes_tx,
            hooks: hooks.clone(),
            rules: rules.clone(),
            refusals: refusals.clone(),
        }
        .handler();
        let (client, mut updates) = match AcpClient::spawn((env.agent)(), handler, env.timeouts) {
            Ok(pair) => pair,
            Err(e) => return Err((out, format!("Could not start Antigravity (agy): {e}. Is it installed?"))),
        };
        if let Err(e) = client.initialize().await {
            return Err((out, error_text(&e)));
        }

        let mut record = if args.is_plain_resume() { session_map::load(&env.config_dir, &session_id) } else { None };
        let mut pending_note = None;
        let opened = match record.clone() {
            Some(rec) => match open_existing(&client, &mut updates, &rec, &cwd, &mcp, (rec.prompt_hash != hash).then_some(&append)).await {
                Ok(Some(setup)) => {
                    if rec.turn_open {
                        pending_note = Some(CUT_OFF_NOTE.to_string());
                    }
                    Ok(Some((rec.agy_session_id.clone(), setup)))
                }
                Ok(None) => Ok(None),
                Err(e) => Err(e),
            },
            None => Ok(None),
        };
        let (agy_session_id, options) = match opened {
            Err(e) => return Err((out, error_text(&e))),
            Ok(Some((id, options))) => (id, options),
            Ok(None) => {
                if args.is_plain_resume() {
                    pending_note = Some(FRESH_START_NOTE.to_string());
                }
                match client.new_session(&cwd, &mcp, Some(system_prompt_meta(&append))).await {
                    Ok(setup) => {
                        record = Some(SessionRecord { agy_session_id: setup.session_id.clone(), prompt_hash: hash.clone(), turn_open: false });
                        (setup.session_id, setup.config_options)
                    }
                    Err(e) => return Err((out, error_text(&e))),
                }
            }
        };
        // Before the map is saved or a prompt sent: agy resets the mode on every
        // resume, and a mode that auto-approves would run tools without the relay.
        if let Err(text) = enter_default_mode(&client, &agy_session_id).await {
            client.kill().await;
            return Err((out, text));
        }
        // The mode was read back as `default`, so whatever agy announced before that is
        // stale; left queued, the first turn would read it as a switch. Only up to here:
        // an announcement during `apply_config` happened after the check and stays queued.
        let commands = drain_keeping_commands(&mut updates);
        let record = record.unwrap_or_else(|| SessionRecord { agy_session_id: agy_session_id.clone(), prompt_hash: hash, turn_open: false });
        if let Err(e) = session_map::save(&env.config_dir, &session_id, &record) {
            log::warn!("acp shim: cannot save the session map: {e}");
        }

        // Joe's startup hooks (lessons index, ...): their context goes in front of the first prompt.
        let session_ctx = rules.session_start().await;
        let mut shim = Shim {
            args, env, session_id, client, updates, agy_session_id, record, transcript, out, pending_note, used: None, servers,
            notes, queued: VecDeque::new(), hooks, pending_rider: None, rules, refusals, session_ctx,
        };
        // agy lists its slash commands once, at session start, so the popup would
        // never learn them if the stale-update drain above threw that line away.
        if let Some(c) = commands {
            shim.out.line(&out_stream::commands_line(&shim.session_id, &c));
        }
        shim.apply_config(&options).await;
        Ok(shim)
    }

    /// Model and effort come from the argv; mode, thought level and model reset
    /// on every resume (S1-0 check 2), so this runs after each open.
    async fn apply_config(&mut self, options: &[ConfigOption]) {
        let wanted = [("model", self.args.model.clone()), ("thought_level", self.args.effort.clone())];
        for (id, want) in wanted {
            // "default" is the daemon's own sentinel, never an agy value.
            let Some(want) = want.filter(|w| !w.is_empty() && w != "default") else { continue };
            let Some(opt) = options.iter().find(|o| o.id == id) else { continue };
            if opt.current_value.as_deref() == Some(want.as_str()) {
                continue;
            }
            if !opt.choices().iter().any(|c| c.value == want) {
                let note = format!("{id} {want} is not offered by this account; keeping the default");
                self.out.line(&out_stream::note_line(&self.session_id, "model_unavailable", &note));
                continue;
            }
            if let Err(e) = self.client.set_config_option(&self.agy_session_id, id, &want).await {
                let note = format!("could not set {id} to {want}: {}", e.message);
                self.out.line(&out_stream::note_line(&self.session_id, "model_unavailable", &note));
            }
        }
    }

    fn save_record(&self) {
        if let Err(e) = session_map::save(&self.env.config_dir, &self.session_id, &self.record) {
            log::warn!("acp shim: cannot save the session map: {e}");
        }
    }

    /// One turn. False when the agent is gone and the shim must exit.
    async fn turn<R: AsyncBufRead + Unpin>(&mut self, user: &UserPrompt, lines: &mut Lines<R>) -> bool {
        let user_text = user.text.as_str();
        let started = Instant::now();
        if user.images.is_empty() {
            self.transcript.user(user_text);
        } else {
            self.transcript.user_blocks(&user.content);
        }
        self.record.turn_open = true;
        self.save_record();
        self.out.line(&out_stream::message_start());

        let note = self.pending_note.take();
        // The riders go in front of the user's words and never into the transcript (the
        // history would show them as something Joe typed). A failed fetch is no riders.
        let rider = match self.pending_rider.take() {
            Some(r) => Some(r),
            None => self.riders(user_text).await,
        };
        let mut prompt = note.as_ref().map(|n| format!("[{n}]\n\n")).unwrap_or_default();
        if let Some(r) = &rider {
            prompt.push_str(&frame_context(r));
            prompt.push_str("\n\n");
        }
        prompt.push_str(user_text);
        let mut st = TurnState {
            segment: String::new(),
            block_open: false,
            used: self.used,
            tools: TurnTools::new(self.servers.clone()),
            mode_drift: None,
        };
        let model = self.args.model.clone().unwrap_or_default();
        let mut cancelled = false;
        let mut blocks = vec![serde_json::json!({"type": "text", "text": prompt})];
        blocks.extend(user.images.iter().map(|i| image_block(&i.data, &i.mime)));
        let mut reply = self.run_prompt(blocks, &mut st, &model, lines, &mut cancelled).await;
        // What an earlier round of this turn used: a Stop block makes a second prompt.
        let mut earlier = TurnTokens::default();
        let mut followed_up = false;
        // Stop is not asked of a turn that was interrupted, failed, or that ends the chat
        // (the CLI's Stop hook does not fire for those either).
        let first_tokens = reply.as_ref().ok().map(|r| tokens_of(&r.usage));
        // The calls Joe's rules refused this turn, told to the model once the turn ends: agy's
        // refusal carries no reason. Taken whether or not a follow-up follows, so a refusal of
        // an interrupted turn does not leak into the next one.
        let refused = std::mem::take(&mut *self.refusals.lock().unwrap_or_else(|e| e.into_inner()));
        if let Some(first) = first_tokens {
            if !cancelled && st.mode_drift.is_none() {
                // Before the `result` line: the pump reads the verdict this records.
                let daemon_block = self.hooks.stop(false).await;
                let local_block = self.rules.stop(false, &st.segment).await;
                if let Some(follow_up) = follow_up_prompt(daemon_block, local_block, &refused) {
                    earlier = first;
                    followed_up = true;
                    Sink { out: &mut self.out, transcript: &mut self.transcript, session_id: &self.session_id, model: &model }
                        .emit_segment(&mut st, earlier);
                    self.out.line(&out_stream::message_start());
                    reply = self.run_prompt(vec![serde_json::json!({"type": "text", "text": follow_up})], &mut st, &model, lines, &mut cancelled).await;
                    // The CLI's loop guard: the Stop after a block is told so, and the daemon
                    // never blocks it, so its answer is not read.
                    if reply.is_ok() && !cancelled && st.mode_drift.is_none() {
                        let _ = self.hooks.stop(true).await;
                        let _ = self.rules.stop(true, &st.segment).await;
                    }
                }
            }
        }
        self.used = st.used;

        let ms = started.elapsed().as_millis() as u64;
        let mut sink = Sink { out: &mut self.out, transcript: &mut self.transcript, session_id: &self.session_id, model: &model };
        if let Some(mode) = st.mode_drift.take() {
            sink.emit_segment(&mut st, TurnTokens::default());
            let text = format!(
                "Antigravity switched itself to its `{mode}` mode, in which it can run edits and commands without asking, so Conductor ended this chat."
            );
            self.out.line(&out_stream::result_line(&self.session_id, &text, true, TurnTokens::default(), ms));
            // The open flag stays set, as for a dead agent: the turn did not finish cleanly.
            self.client.kill().await;
            return false;
        }
        match reply {
            Ok(PromptResult { usage, .. }) => {
                let tokens = tokens_of(&usage);
                // The result carries the text after the last tool call only: the
                // earlier text already has its own assistant line.
                let last = sink.emit_segment(&mut st, tokens);
                self.out.line(&out_stream::result_line(&self.session_id, &last, false, add_tokens(earlier, tokens), ms));
                self.record.turn_open = false;
                self.save_record();
                true
            }
            Err(e) => {
                sink.emit_segment(&mut st, TurnTokens::default());
                if let Some(event) = quota_event(&e, chrono::Utc::now().timestamp()) {
                    self.out.line(&event);
                }
                // What an earlier round used was still spent when a Stop follow-up fails.
                self.out.line(&out_stream::result_line(&self.session_id, &error_text(&e), true, earlier, ms));
                if e.kind == AcpErrorKind::Died || e.timed_out {
                    // The open flag stays set: agy lost this turn's partial answer.
                    self.client.kill().await;
                    return false;
                }
                // A retry resends the user message: the note and the riders it carried go with it.
                // Only when the failed prompt was the first: after a Stop follow-up the riders
                // and note were already delivered by round 1, and a retry would repeat them.
                if !followed_up {
                    self.pending_note = note;
                    self.pending_rider = rider;
                }
                self.record.turn_open = false;
                self.save_record();
                true
            }
        }
    }

    /// What goes in front of a prompt as the app's own context: Joe's startup hooks (first
    /// prompt only), his prompt hooks, then the daemon's riders. `None` when there are none.
    async fn riders(&mut self, user_text: &str) -> Option<String> {
        let parts = [self.session_ctx.take(), self.rules.prompt_context(user_text).await, self.hooks.prompt_context(user_text).await];
        let joined = parts.into_iter().flatten().collect::<Vec<_>>().join("\n\n");
        (!joined.is_empty()).then_some(joined)
    }

    /// One prompt to agy and everything it sends back until it answers: the
    /// updates become lines, the permission notes become note lines, stdin is
    /// watched for an interrupt, and the turn's message is closed.
    async fn run_prompt<R: AsyncBufRead + Unpin>(
        &mut self,
        prompt: Vec<Value>,
        st: &mut TurnState,
        model: &str,
        lines: &mut Lines<R>,
        cancelled: &mut bool,
    ) -> Result<PromptResult, AcpError> {
        let mut sink = Sink { out: &mut self.out, transcript: &mut self.transcript, session_id: &self.session_id, model };
        let fut = self.client.prompt_blocks(&self.agy_session_id, prompt);
        tokio::pin!(fut);
        let mut killed = false;
        let reply = loop {
            // Biased: the prompt is polled first, so it is registered before
            // any cancel (a cancel sent ahead of it starts no clock).
            tokio::select! {
                biased;
                r = &mut fut => break r,
                Some(u) = self.updates.recv() => {
                    let ended = finished_call(&u);
                    // Joe's after-tool hooks read what the call reported, only for a call that worked.
                    let worked = completed_output(&u);
                    on_update(&mut sink, st, u);
                    // The call is over, so a commit lock it took is given back now and not at the turn's end.
                    if let Some(id) = ended {
                        self.hooks.release(&id).await;
                        match worked {
                            Some(text) => self.rules.post_tool(&id, &text).await,
                            None => self.rules.forget_call(&id),
                        }
                    }
                    // Cancelling would leave agy 15 s to ignore us while its calls skip
                    // the relay: the chat ends either way, so stop the process now.
                    if st.mode_drift.is_some() && !killed {
                        killed = true;
                        self.client.kill().await;
                    }
                }
                Some(n) = self.notes.recv() => sink.out.line(&out_stream::note_line(sink.session_id, "permission_note", &n)),
                line = lines.next(), if !lines.eof => match line {
                    Some(v) => {
                        if let Some(request_id) = interrupt_request_id(&v) {
                            // The pump reads the ack ahead of the `result` the stop causes.
                            sink.out.line(&out_stream::interrupt_ack(&request_id));
                            if !*cancelled {
                                *cancelled = true;
                                self.client.cancel(&self.agy_session_id);
                            }
                        } else if let Some(t) = user_line(&v) {
                            // agy 1.6.1 queues a second prompt as the next turn; it never steers
                            // (G0b-rest row 4), so a mid-turn line waits its turn here too.
                            self.queued.push_back(t);
                        }
                    }
                    // Stdin closed: the turn still ends with its result; `run` exits after it.
                    None => {}
                },
            }
        };
        // Updates the agent sent before its reply are already queued.
        while let Ok(u) = self.updates.try_recv() {
            on_update(&mut sink, st, u);
        }
        while let Ok(n) = self.notes.try_recv() {
            sink.out.line(&out_stream::note_line(sink.session_id, "permission_note", &n));
        }
        // A call that never ended must not leave its card spinning, or its lock held.
        for r in st.tools.close_open() {
            sink.tool_result(&r);
        }
        self.hooks.release_all().await;
        sink.close_block(st);
        sink.out.line(&out_stream::message_stop());
        reply
    }
}

/// agy resets the mode to its own default on every open, and `accept-edits`,
/// `auto` and `plan` skip or change the permission asks the relay answers. Set
/// `default`, read it back, and refuse the chat on anything else: no tool may run
/// unasked. The text is the error the daemon shows.
pub(crate) async fn enter_default_mode(client: &AcpClient, agy_session_id: &str) -> Result<(), String> {
    const REFUSED: &str = "Conductor could not put Antigravity into its ask-before-acting mode, so this chat was not started: it would have run edits and commands without asking.";
    client.set_mode(agy_session_id, "default").await.map_err(|e| format!("{REFUSED} ({})", clip(&e.message)))?;
    let options = client
        .set_config_option(agy_session_id, "mode", "default")
        .await
        .map_err(|e| format!("{REFUSED} ({})", clip(&e.message)))?;
    match options.iter().find(|o| o.id == "mode").and_then(|o| o.current_value.as_deref()) {
        Some("default") => Ok(()),
        Some(other) => Err(format!("{REFUSED} (mode is {other})")),
        None => Err(format!("{REFUSED} (the mode could not be read back)")),
    }
}

/// Reopen the stored agy conversation: `session/resume`, then `session/load`
/// (its replay is dropped, the transcript already holds it). `Ok(None)` means
/// neither worked and the caller starts a fresh conversation; an error that no
/// other call can fix (agent dead, signed out, a timeout) is returned.
pub(crate) async fn open_existing(
    client: &AcpClient,
    updates: &mut UnboundedReceiver<SessionUpdate>,
    rec: &SessionRecord,
    cwd: &str,
    mcp: &[McpServer],
    changed_append: Option<&String>,
) -> Result<Option<Vec<ConfigOption>>, AcpError> {
    let meta = changed_append.map(|a| system_prompt_meta(a));
    let fatal = |e: &AcpError| e.timed_out || matches!(e.kind, AcpErrorKind::Died | AcpErrorKind::AuthRequired);
    match client.resume_session(&rec.agy_session_id, cwd, mcp, meta.clone()).await {
        Ok(setup) => return Ok(Some(setup.config_options)),
        Err(e) if fatal(&e) => return Err(e),
        Err(_) => {}
    }
    match client.load_session(&rec.agy_session_id, cwd, mcp, meta).await {
        Ok(setup) => {
            while updates.try_recv().is_ok() {}
            Ok(Some(setup.config_options))
        }
        Err(e) if fatal(&e) => Err(e),
        Err(_) => Ok(None),
    }
}
