//! The library the in-process Google driver (`chat_core::drivers::acp`) is built from: the
//! Claude-style argv it reads (`args`), the MCP servers handed to agy (`mcp_servers`), the
//! permission relay (`permission`), the tool mapping (`tools`), the quota reset reading
//! (`quota`), the rules text (`rules_text`), the agy session map (`session_map`), and the texts
//! and session steps below. It kept the name of the retired `--acp-shim` mode it was first
//! written for, whose Claude stream-json outside half went in round K9; the Codex driver uses
//! parts of it too. Read docs/architecture/harness-adapter.md and docs/architecture/chat-core.md
//! first.

pub mod args;
pub mod mcp_servers;
pub mod permission;
pub mod quota;
pub mod rules_text;
pub mod session_map;
pub mod tools;

#[cfg(test)]
mod tests;

use serde_json::Value;
use tokio::sync::mpsc::UnboundedReceiver;

use super::acp::client::system_prompt_meta;
use super::acp::wire::{ConfigOption, McpServer, SessionUpdate, ToolStatus, Update};
use super::acp::{AcpClient, AcpError, AcpErrorKind};
use session_map::SessionRecord;

/// Appended to every Google chat's system prompt after the rules text. agy's own
/// `ask_question` cannot be switched off (S1-0 check 5) and raises no Conductor
/// card, so the note points the model at the tool that does.
pub const HARNESS_NOTE: &str = "You run inside Conductor through Antigravity. There are no Claude skills and no /commit skill here; commit only when Joe or your brief asks (a sub commits its own files through the commit script its rules name). Conductor may block the end of your turn or refuse a tool call and tell you why: follow what it says. To ask Joe a question, call the ask_user_question tool of the cc_conductor MCP server, never the built-in ask_question tool: only the former reaches him.";

/// Told to the model at the start of the turn after a kill mid-turn: agy keeps
/// the user's message but not the half answer (S1-0 check 6).
pub(crate) const CUT_OFF_NOTE: &str = "Conductor note: your previous turn was cut off when the app stopped, and what you had written of it was lost. Pick up from the user's next message.";
/// Prepended to the first prompt of a chat whose agy conversation could not be restored.
pub(crate) const FRESH_START_NOTE: &str = "Conductor note: this chat's earlier conversation could not be restored, so you are starting without it. The user may refer to things you cannot see.";
/// Longest agent message kept in an error text.
const MAX_ERROR_CHARS: usize = 300;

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

/// The result text of an expired Google login (`-32000`). The daemon recognises the failure by
/// this exact text on an error end (`is_login_expired_end`), so the driver and the daemon cannot
/// disagree about it.
pub const AUTH_REQUIRED_TEXT: &str =
    "Antigravity is not signed in. Run `agy` in a terminal, sign in with your Google account, then send your message again.";

/// Whether a turn's CCP end is the error result of an expired login.
pub fn is_login_expired_end(end: &crate::chat_core::ext::TurnEnd) -> bool {
    end.is_error && end.result_text == AUTH_REQUIRED_TEXT
}

/// The same test on a Claude stream-json `result` line: the golden corpus checks the decoder's
/// end against it (`chat_core::drivers::claude::golden_tests`).
#[cfg(test)]
pub fn is_login_expired_result(line: &str) -> bool {
    let Ok(v) = serde_json::from_str::<Value>(line) else { return false };
    v.get("type").and_then(Value::as_str) == Some("result")
        && v.get("is_error").and_then(Value::as_bool) == Some(true)
        && v.get("result").and_then(Value::as_str) == Some(AUTH_REQUIRED_TEXT)
}

/// The result text of a failed turn. A transient failure is worded so
/// `net_retry::classify` retries it; a usage limit carries words `classify` refuses to
/// retry (the plan's quota would fail the same way again). agy's quota error shape is
/// UNVERIFIED (S1g records the first real one): the account block goes with this text
/// only when the reset text parses to a moment still ahead (`quota::reset_epoch`, read by
/// `AcpDecoder`'s `rate_limit`), else the plain text is all there is.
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

/// One pasted image of a typed message, as the daemon hands it to the driver.
#[derive(Debug, Clone, PartialEq)]
pub struct UserImage {
    pub data: String,
    pub mime: String,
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

/// The id of a tool call that has just ended, from the update that says so.
pub(crate) fn finished_call(u: &SessionUpdate) -> Option<String> {
    match &u.update {
        Update::ToolCallUpdate(call) if matches!(call.status, Some(ToolStatus::Completed | ToolStatus::Failed)) => {
            Some(call.tool_call_id.clone())
        }
        _ => None,
    }
}

/// What a call that completed reported, for the after-tool hooks. `None` for a failed or still running call.
pub(crate) fn completed_output(u: &SessionUpdate) -> Option<String> {
    match &u.update {
        Update::ToolCallUpdate(call) if call.status == Some(ToolStatus::Completed) => Some(tools::reported_text(call).unwrap_or_default()),
        _ => None,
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
/// (its replay is dropped, the journal already holds it). `Ok(None)` means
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
