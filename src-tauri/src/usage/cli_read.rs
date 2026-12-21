//! One `get_usage` control request to a short-lived `claude` for one account:
//! stream-json on stdin and stdout, the reply is the account's plan limits.
//! No model call, no turn, no token read by Conductor: the CLI reads its own
//! login under the account's `CLAUDE_CONFIG_DIR`. Measured on Claude Code
//! 2.1.334, 2026-12-21: 0.6 to 1.1 s with the flags below, 1.8 to 2.3 s without
//! `--safe-mode` (the account's hooks start first), 15.5 s without
//! `skip_behaviors`. The request is marked experimental upstream, so every
//! shape this does not recognise is an unknown figure, never a limit.
//!
//! Hard rules:
//! - The run goes through `ask::sidecar::prepare`: subscription accounts only,
//!   drift and credential checks, the metered-billing guard, `SpawnEnv`'s scrub.
//! - `--safe-mode --strict-mcp-config` keep the account's hooks, plugins and MCP
//!   servers from starting on every read; `--no-session-persistence` leaves no
//!   session file.
//! - Nothing from the child's output is copied into an error: a failure says
//!   what happened, never what `claude` printed.

use crate::accounts::Account;
use crate::types::UsageSnapshot;
use serde_json::{json, Value};
use std::time::Duration;
use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncWrite, AsyncWriteExt};

/// `request_id` of the one request; the reply echoes it.
pub const REQUEST_ID: &str = "cu1";
/// A hung `claude` must not stall the scheduler's tick.
const RUN_TIMEOUT: Duration = Duration::from_secs(25);

/// Why a read produced no figures. Both are an unknown, never a limit.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ReadError {
    /// The CLI answered that this account has no plan rate limits to report
    /// (`rate_limits_available: false`): not signed in, or an API-key login.
    NotSignedIn,
    /// No usable answer; the text says which step failed.
    Unavailable(String),
}

impl std::fmt::Display for ReadError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::NotSignedIn => f.write_str("Claude Code reports no plan limits for this account (not signed in?)"),
            Self::Unavailable(why) => f.write_str(why),
        }
    }
}

/// `claude`'s arguments for one read (the binary, env and cwd are the Gate's).
pub fn usage_args() -> Vec<String> {
    ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--safe-mode", "--strict-mcp-config", "--no-session-persistence"]
        .iter()
        .map(|a| a.to_string())
        .collect()
}

/// The request line. `skip_behaviors` is what takes the answer from 15 s to under 6.
pub fn request_line() -> String {
    format!("{}\n", json!({ "type": "control_request", "request_id": REQUEST_ID, "request": { "subtype": "get_usage", "skip_behaviors": true } }))
}

/// Reads one stdout line. `None` when it is not our reply (init, hook and
/// status lines are skipped); `Some` holds the figures or why there are none.
pub fn parse_reply(line: &str) -> Option<Result<UsageSnapshot, ReadError>> {
    let v: Value = serde_json::from_str(line.trim()).ok()?;
    if v.get("type").and_then(Value::as_str) != Some("control_response") {
        return None;
    }
    let body = v.get("response")?;
    if body.get("request_id").and_then(Value::as_str) != Some(REQUEST_ID) {
        return None;
    }
    if body.get("subtype").and_then(Value::as_str) != Some("success") {
        return Some(Err(ReadError::Unavailable("Claude Code refused the usage request".to_string())));
    }
    let data = body.get("response");
    if data.and_then(|d| d.get("rate_limits_available")).and_then(Value::as_bool) != Some(true) {
        return Some(Err(ReadError::NotSignedIn));
    }
    let limits = data.and_then(|d| d.get("rate_limits")).filter(|l| l.is_object()).cloned();
    Some(
        limits
            .and_then(crate::scraping::client::snapshot_from_usage_json)
            .ok_or_else(|| ReadError::Unavailable("Claude Code's usage answer had no limits".to_string())),
    )
}

/// Sends the request and reads until the reply (or the end of the stream).
pub async fn exchange<R, W>(reader: R, mut writer: W) -> Result<UsageSnapshot, ReadError>
where
    R: AsyncBufRead + Unpin,
    W: AsyncWrite + Unpin,
{
    let failed = |why: &str| ReadError::Unavailable(why.to_string());
    writer.write_all(request_line().as_bytes()).await.map_err(|_| failed("Claude Code closed before the usage request"))?;
    writer.flush().await.map_err(|_| failed("Claude Code closed before the usage request"))?;
    let mut lines = reader.lines();
    while let Some(line) = lines.next_line().await.map_err(|_| failed("Claude Code's output could not be read"))? {
        if let Some(outcome) = parse_reply(&line) {
            return outcome;
        }
    }
    Err(failed("Claude Code exited without answering the usage request"))
}

/// Runs one read for `account`. Never panics; a failure is a [`ReadError`].
pub async fn run_cli(account: &Account) -> Result<UsageSnapshot, ReadError> {
    let gate = crate::ask::sidecar::prepare("The usage read", Some(account.id.as_str())).map_err(|e| ReadError::Unavailable(e.to_string()))?;
    let mut cmd = gate.command(usage_args());
    // `Gate::command` pipes stderr for callers that read it; this one never does,
    // and an unread pipe could stall a chatty child.
    cmd.stdin(std::process::Stdio::piped()).stderr(std::process::Stdio::null());
    let mut child = cmd.spawn().map_err(|_| ReadError::Unavailable("Claude Code could not be started".to_string()))?;
    crate::util::process::guard_orphan_tree(&child);
    let (Some(stdin), Some(stdout)) = (child.stdin.take(), child.stdout.take()) else {
        return Err(ReadError::Unavailable("Claude Code's pipes could not be opened".to_string()));
    };
    let outcome = tokio::time::timeout(RUN_TIMEOUT, exchange(tokio::io::BufReader::new(stdout), stdin))
        .await
        .unwrap_or_else(|_| Err(ReadError::Unavailable("Claude Code did not answer the usage request in time".to_string())));
    // `exchange` consumed the stdin handle, so the child already sees EOF; the
    // kill is for a child that ignores it. `kill_on_drop` covers a dropped future.
    let _ = child.start_kill();
    let _ = child.wait().await;
    outcome
}

#[cfg(test)]
mod tests;
