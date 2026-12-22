//! Runs a hook command the way the Claude CLI does: one JSON payload on stdin, the
//! answer by exit code and stdout. Claude treats exit 2 (stderr is the reason) and a
//! JSON `deny` as a refusal and every other outcome, a crash or a timeout included, as
//! a non-blocking error, so this does too.

use std::time::Duration;

use serde_json::Value;
use tokio::io::AsyncWriteExt;
use tokio::process::Command;

use crate::harness::hub::HookEntry;

/// What came back from one command.
#[derive(Debug, Default, Clone)]
pub struct HookResult {
    /// `None` when the process never ran to an exit (spawn error or timeout).
    pub exit: Option<i32>,
    pub stdout: String,
    pub stderr: String,
}

/// What a tool hook decided.
#[derive(Debug, Clone, PartialEq)]
pub enum Decision {
    /// No opinion. A hook's own `allow` lands here too: a harness chat never lets a
    /// hook skip Joe's permission card.
    None,
    Ask(String),
    Deny(String),
}

/// Does Claude's matcher select this tool (or, for `SessionStart`, source)? A matcher of
/// only letters, digits, `_` and `|` is a list of exact names; anything else is a regex.
pub fn matches(matcher: Option<&str>, subject: &str) -> bool {
    let Some(m) = matcher.map(str::trim).filter(|m| !m.is_empty() && *m != "*") else { return true };
    if m.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '|') {
        return m.split('|').any(|n| n == subject);
    }
    match regex::Regex::new(m) {
        Ok(re) => re.is_match(subject),
        Err(e) => {
            log::warn!("harness rules: matcher {m:?} is not a regex ({e}); it matches nothing");
            false
        }
    }
}

/// The shell a hook command runs in: `sh -c` where there is one, Git for Windows'
/// bash on Windows (Claude Code runs hooks there too), else `cmd /C`.
fn shell() -> (String, &'static str) {
    #[cfg(windows)]
    {
        let from_env = std::env::var_os("CLAUDE_CODE_GIT_BASH_PATH").map(std::path::PathBuf::from).filter(|p| p.is_file());
        let fixed = ["C:\\Program Files\\Git\\bin\\bash.exe", "C:\\Program Files (x86)\\Git\\bin\\bash.exe"]
            .iter()
            .map(std::path::PathBuf::from)
            .find(|p| p.is_file());
        match from_env.or(fixed) {
            Some(p) => (p.to_string_lossy().into_owned(), "-c"),
            None => ("cmd".to_string(), "/C"),
        }
    }
    #[cfg(not(windows))]
    {
        ("sh".to_string(), "-c")
    }
}

/// Run one entry's command with `payload` on stdin.
pub async fn run_command(entry: &HookEntry, payload: &Value, cwd: &str, env: &[(String, String)]) -> HookResult {
    let (program, flag) = shell();
    let mut cmd = Command::new(program);
    cmd.arg(flag).arg(&entry.command).current_dir(cwd);
    for (k, v) in env {
        cmd.env(k, v);
    }
    cmd.stdin(std::process::Stdio::piped()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped()).kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000);
    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            log::warn!("harness rules: {} did not start: {e}", entry.label());
            return HookResult::default();
        }
    };
    if let Some(mut stdin) = child.stdin.take() {
        let body = payload.to_string();
        // A separate task: a child that exits without reading a large payload must not block us.
        tokio::spawn(async move {
            let _ = stdin.write_all(body.as_bytes()).await;
        });
    }
    match tokio::time::timeout(Duration::from_secs(entry.timeout_s.max(1)), child.wait_with_output()).await {
        Ok(Ok(out)) => HookResult {
            exit: out.status.code(),
            stdout: String::from_utf8_lossy(&out.stdout).into_owned(),
            stderr: String::from_utf8_lossy(&out.stderr).into_owned(),
        },
        Ok(Err(e)) => {
            log::warn!("harness rules: {} could not be read: {e}", entry.label());
            HookResult::default()
        }
        Err(_) => {
            log::warn!("harness rules: {} timed out after {} s; the turn goes on", entry.label(), entry.timeout_s);
            HookResult::default()
        }
    }
}

fn json_of(r: &HookResult) -> Option<Value> {
    serde_json::from_str(r.stdout.trim()).ok()
}

fn reason_or(stderr: &str, fallback: &str) -> String {
    let t = stderr.trim();
    if t.is_empty() { fallback.to_string() } else { t.to_string() }
}

/// A `PreToolUse` answer: exit 2 or a JSON `deny` refuses, a JSON `ask` asks Joe.
pub fn pre_decision(r: &HookResult) -> Decision {
    if r.exit == Some(2) {
        return Decision::Deny(reason_or(&r.stderr, "refused by a hook"));
    }
    if r.exit != Some(0) {
        return Decision::None;
    }
    let Some(v) = json_of(r) else { return Decision::None };
    let out = v.get("hookSpecificOutput");
    let reason = out
        .and_then(|o| o.get("permissionDecisionReason"))
        .and_then(Value::as_str)
        .or_else(|| v.get("reason").and_then(Value::as_str))
        .unwrap_or("refused by a hook")
        .to_string();
    match out.and_then(|o| o.get("permissionDecision")).and_then(Value::as_str) {
        Some("deny") => Decision::Deny(reason),
        Some("ask") => Decision::Ask(reason),
        // The old top-level form of a refusal.
        _ if v.get("decision").and_then(Value::as_str) == Some("block") => Decision::Deny(reason),
        _ => Decision::None,
    }
}

/// A `Stop` answer: `Some(reason)` when the hook will not let the turn end.
pub fn stop_block(r: &HookResult) -> Option<String> {
    if r.exit == Some(2) {
        return Some(reason_or(&r.stderr, "a hook asks you to carry on before ending your turn"));
    }
    if r.exit != Some(0) {
        return None;
    }
    let v = json_of(r)?;
    if v.get("decision").and_then(Value::as_str) != Some("block") {
        return None;
    }
    Some(v.get("reason").and_then(Value::as_str).filter(|s| !s.trim().is_empty()).unwrap_or("a hook asks you to carry on before ending your turn").to_string())
}

/// The context a `UserPromptSubmit` or `SessionStart` hook adds: its `additionalContext`,
/// or, for a plain-text answer, its stdout.
pub fn context_of(r: &HookResult) -> Option<String> {
    if r.exit != Some(0) {
        return None;
    }
    let text = match json_of(r) {
        Some(v) => v.pointer("/hookSpecificOutput/additionalContext").and_then(Value::as_str)?.to_string(),
        None => r.stdout.clone(),
    };
    let text = text.trim();
    (!text.is_empty()).then(|| text.to_string())
}
