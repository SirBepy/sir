//! The hidden `--acp-shim` mode: Claude's stream-json CLI protocol on the
//! outside, `agy acp` on the inside. The daemon spawns this executable instead
//! of `claude` for a Google account, so the spawn, the stdout pump, send, the
//! transcript readers and the tool cards work unchanged. Read
//! docs/architecture/harness-adapter.md and todo pc-2012 (Slice 1) first.
//!
//! Round S1b covers text turns, resume and the rules text, S1c1 the tool
//! lines (`tools.rs`). Permissions, MCP and interrupt are S1c2; until then a
//! permission request is cancelled (the tool fails, nothing runs unasked) and a
//! `control_request` is ignored.

pub mod args;
pub mod out_stream;
pub mod rules_text;
pub mod session_map;
pub mod tools;
pub mod transcript;

#[cfg(test)]
mod tests;

use std::path::PathBuf;
use std::time::Instant;

use serde_json::Value;
use tokio::io::{AsyncBufRead, AsyncBufReadExt};
use tokio::process::Command;
use tokio::sync::mpsc::UnboundedReceiver;

use super::acp::client::system_prompt_meta;
use super::acp::wire::{ConfigOption, ContentBlock, PromptResult, SessionUpdate, Update, Usage};
use super::acp::{AcpClient, AcpError, AcpErrorKind, PermissionHandler, Timeouts};
use crate::harness::acp::wire::PermissionOutcome;
use args::ShimArgs;
use out_stream::{Out, TurnTokens};
use session_map::SessionRecord;
use tools::{ToolResultOut, TurnTools};
use transcript::Transcript;

/// Appended to every Google chat's system prompt after the rules text.
pub const HARNESS_NOTE: &str = "You run inside Conductor through Antigravity. There are no Claude skills, no /commit skill and no hooks here; commit only when Joe asks.";

/// Told to the model at the start of the turn after a kill mid-turn: agy keeps
/// the user's message but not the half answer (S1-0 check 6).
const CUT_OFF_NOTE: &str = "Conductor note: your previous turn was cut off when the app stopped, and what you had written of it was lost. Pick up from the user's next message.";
/// Prepended to the first prompt of a chat whose agy conversation could not be restored.
const FRESH_START_NOTE: &str = "Conductor note: this chat's earlier conversation could not be restored, so you are starting without it. The user may refer to things you cannot see.";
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
}

impl ShimEnv {
    pub fn from_process_env() -> ShimEnv {
        let home = dirs::home_dir().unwrap_or_default();
        let config_dir = std::env::var_os("CLAUDE_CONFIG_DIR")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join(".claude"));
        let bin = std::env::var("CC_AGY_BIN").ok().filter(|v| !v.is_empty()).unwrap_or_else(|| "agy".to_string());
        ShimEnv {
            config_dir,
            cwd: std::env::current_dir().unwrap_or_default(),
            home,
            agent: Box::new(move || {
                let mut cmd = Command::new(&bin);
                cmd.arg("acp");
                cmd
            }),
            timeouts: Timeouts::default(),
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
    rt.block_on(run(parsed, ShimEnv::from_process_env(), stdin, Out::stdout()))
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

/// The text of the `result` line for a failed turn. A transient failure is
/// worded so `net_retry::classify` retries it; a usage limit carries words
/// `classify` refuses to retry (the plan's quota would fail the same way again).
/// agy's quota error shape is UNVERIFIED (S1g records the first real one), so no
/// `rate_limit_event` with a reset epoch is made up from it.
pub fn error_text(e: &AcpError) -> String {
    let detail = clip(&e.message);
    match &e.kind {
        AcpErrorKind::AuthRequired => {
            "Antigravity is not signed in. Run `agy` in a terminal, sign in with your Google account, then send your message again.".to_string()
        }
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
        // Thought chunks, plans, titles and config echoes have no line.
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
}

/// Run until stdin closes or the agent dies. Exit code 0 for a clean end.
pub async fn run<R: AsyncBufRead + Unpin>(args: ShimArgs, env: ShimEnv, mut input: R, mut out: Out) -> i32 {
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
    // Bytes, not `read_line`: one stray non-UTF-8 byte in a message must not
    // read as the end of stdin and end the chat.
    let mut raw = Vec::new();
    loop {
        raw.clear();
        match input.read_until(b'\n', &mut raw).await {
            Ok(0) | Err(_) => {
                shim.client.kill().await;
                return 0;
            }
            Ok(_) => {}
        }
        let line = String::from_utf8_lossy(&raw);
        let Ok(v) = serde_json::from_str::<Value>(line.trim()) else { continue };
        // Interrupt (`control_request`) is S1c2; every other line type is not ours.
        let Some(text) = user_line_text(&v) else { continue };
        if !shim.turn(&text).await {
            return 1;
        }
    }
}

type StartError = (Out, String);

impl Shim {
    async fn start(args: ShimArgs, env: ShimEnv, session_id: String, cwd: String, out: Out) -> Result<Shim, StartError> {
        let rules = rules_text::build(&env.home, &env.config_dir, &env.cwd);
        let append = system_append(&rules, args.append_system_prompt.as_deref());
        let hash = session_map::fingerprint(&append);

        // S1c2 replaces this handler with the daemon's permission relay.
        let handler: PermissionHandler = std::sync::Arc::new(|_| Box::pin(async { PermissionOutcome::Cancelled }));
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
            Some(rec) => match open_existing(&client, &mut updates, &rec, &cwd, (rec.prompt_hash != hash).then_some(&append)).await {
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
                match client.new_session(&cwd, &[], Some(system_prompt_meta(&append))).await {
                    Ok(setup) => {
                        record = Some(SessionRecord { agy_session_id: setup.session_id.clone(), prompt_hash: hash.clone(), turn_open: false });
                        (setup.session_id, setup.config_options)
                    }
                    Err(e) => return Err((out, error_text(&e))),
                }
            }
        };
        let record = record.unwrap_or_else(|| SessionRecord { agy_session_id: agy_session_id.clone(), prompt_hash: hash, turn_open: false });
        if let Err(e) = session_map::save(&env.config_dir, &session_id, &record) {
            log::warn!("acp shim: cannot save the session map: {e}");
        }

        let transcript = Transcript::open(&env.config_dir, &cwd, &session_id);
        let servers = tools::server_names(args.mcp_config.as_deref());
        let mut shim = Shim {
            args, env, session_id, client, updates, agy_session_id, record, transcript, out, pending_note, used: None, servers,
        };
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
    async fn turn(&mut self, user_text: &str) -> bool {
        let started = Instant::now();
        self.transcript.user(user_text);
        self.record.turn_open = true;
        self.save_record();
        self.out.line(&out_stream::message_start());

        let note = self.pending_note.take();
        let prompt = match &note {
            Some(note) => format!("[{note}]\n\n{user_text}"),
            None => user_text.to_string(),
        };
        let mut st = TurnState {
            segment: String::new(),
            block_open: false,
            used: self.used,
            tools: TurnTools::new(self.servers.clone()),
        };
        let model = self.args.model.clone().unwrap_or_default();
        let reply = {
            let mut sink = Sink { out: &mut self.out, transcript: &mut self.transcript, session_id: &self.session_id, model: &model };
            let fut = self.client.prompt(&self.agy_session_id, &prompt);
            tokio::pin!(fut);
            let reply = loop {
                tokio::select! {
                    r = &mut fut => break r,
                    Some(u) = self.updates.recv() => on_update(&mut sink, &mut st, u),
                }
            };
            // Updates the agent sent before its reply are already queued.
            while let Ok(u) = self.updates.try_recv() {
                on_update(&mut sink, &mut st, u);
            }
            // A call that never ended must not leave its card spinning.
            for r in st.tools.close_open() {
                sink.tool_result(&r);
            }
            sink.close_block(&mut st);
            sink.out.line(&out_stream::message_stop());
            reply
        };
        self.used = st.used;

        let ms = started.elapsed().as_millis() as u64;
        let mut sink = Sink { out: &mut self.out, transcript: &mut self.transcript, session_id: &self.session_id, model: &model };
        match reply {
            Ok(PromptResult { usage, .. }) => {
                let tokens = tokens_of(&usage);
                // The result carries the text after the last tool call only: the
                // earlier text already has its own assistant line.
                let last = sink.emit_segment(&mut st, tokens);
                self.out.line(&out_stream::result_line(&self.session_id, &last, false, tokens, ms));
                self.record.turn_open = false;
                self.save_record();
                true
            }
            Err(e) => {
                sink.emit_segment(&mut st, TurnTokens::default());
                self.out.line(&out_stream::result_line(&self.session_id, &error_text(&e), true, TurnTokens::default(), ms));
                if e.kind == AcpErrorKind::Died || e.timed_out {
                    // The open flag stays set: agy lost this turn's partial answer.
                    self.client.kill().await;
                    return false;
                }
                // A retry resends the user message: the note it carried goes with it.
                self.pending_note = note;
                self.record.turn_open = false;
                self.save_record();
                true
            }
        }
    }

}

/// Reopen the stored agy conversation: `session/resume`, then `session/load`
/// (its replay is dropped, the transcript already holds it). `Ok(None)` means
/// neither worked and the caller starts a fresh conversation; an error that no
/// other call can fix (agent dead, signed out, a timeout) is returned.
async fn open_existing(
    client: &AcpClient,
    updates: &mut UnboundedReceiver<SessionUpdate>,
    rec: &SessionRecord,
    cwd: &str,
    changed_append: Option<&String>,
) -> Result<Option<Vec<ConfigOption>>, AcpError> {
    let meta = changed_append.map(|a| system_prompt_meta(a));
    let fatal = |e: &AcpError| e.timed_out || matches!(e.kind, AcpErrorKind::Died | AcpErrorKind::AuthRequired);
    match client.resume_session(&rec.agy_session_id, cwd, &[], meta.clone()).await {
        Ok(setup) => return Ok(Some(setup.config_options)),
        Err(e) if fatal(&e) => return Err(e),
        Err(_) => {}
    }
    match client.load_session(&rec.agy_session_id, cwd, &[], meta).await {
        Ok(setup) => {
            while updates.try_recv().is_ok() {}
            Ok(Some(setup.config_options))
        }
        Err(e) if fatal(&e) => Err(e),
        Err(_) => Ok(None),
    }
}
