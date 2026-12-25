//! Codex's three approval requests, answered through the daemon's in-process `TurnHooks`: the same
//! route, order and fail-closed rule as `harness::shim::permission::PermissionRelay` has for
//! Google, so Joe's hook rules, the sub write guard, the commit lock and the permission card
//! apply to a Codex chat as to a Claude one.
//!
//! Order, as for a Claude `PreToolUse` hook ahead of the permission prompt: Joe's rules, the
//! daemon's guard, the commit lock, then the card. Only a card answered `allow` accepts; a relay
//! that cannot be reached, an answer that is not an allow, a rule or guard refusal and a call whose
//! input cannot be read all end as a decline. Nothing here ever grants more than this one action:
//! [`ApprovalDecision`] has no "for the session" variant.
//!
//! What a request is shown as: a command is `Bash {command}` (the shell wrapper Codex puts around
//! it is taken off, so a rule written for `git push` sees `git push`), a patch is `Write` or
//! `Edit` of its first file, a request for more permissions is `RequestPermissions`.
//!
//! Limit: Codex asks only for what leaves its sandbox (`on-request`) or for everything that is not
//! known safe (`untrusted`, which a sub gets so its write guard sees every write). A command that
//! runs inside the sandbox under `on-request` is never asked, so the rules, the lock and the guard
//! never see it. An MCP tool that needs approval comes as `mcpServer/elicitation/request`, which
//! the client refuses (`-32601`), so such a tool does not run.

use std::sync::{Arc, Mutex};

use serde_json::{json, Value};
use tokio::sync::mpsc::UnboundedSender;

use super::client::ApprovalHandler;
use super::wire::{ApprovalDecision, ApprovalKind, ApprovalRequest};
use crate::chat_core::hooks::{TurnHooks, NO_PORT};
use crate::harness::rules::{Decision, Rules};

/// A request in the shape the daemon's hooks and rules read.
#[derive(Debug, Clone, PartialEq)]
pub struct Mapped {
    pub name: String,
    pub input: Value,
}

pub struct CodexRelay<H> {
    /// What the relay tells the log about a refusal: a decline carries no reason Codex shows the
    /// model, so the turn's follow-up prompt does (`refusals`).
    pub notes: UnboundedSender<String>,
    pub hooks: H,
    /// Joe's own hook rules (`harness::rules`), asked first of all.
    pub rules: Arc<Rules>,
    /// The calls Joe's rules refused this turn, with the reason and the remedy.
    pub refusals: Arc<Mutex<Vec<String>>>,
}

impl<H: TurnHooks> CodexRelay<H> {
    pub fn handler(self) -> ApprovalHandler {
        let relay = Arc::new(self);
        Arc::new(move |req| {
            let relay = relay.clone();
            Box::pin(async move { relay.decide(req).await })
        })
    }

    pub async fn decide(&self, req: ApprovalRequest) -> ApprovalDecision {
        let Some(mapped) = map_request(&req) else {
            self.note("an approval request named no readable action, so it was declined".to_string());
            return ApprovalDecision::Decline;
        };
        let call_id = req.item_id.as_str();

        let verdict = self.rules.pre_tool(&mapped.name, &mapped.input, call_id).await;
        for n in &verdict.notes {
            self.note(n.clone());
        }
        match verdict.decision {
            Decision::Deny(why) => {
                self.note(format!("{} was refused by a rule: {why}", mapped.name));
                let mut told = format!("{} was refused: {}", mapped.name, why.trim());
                for r in &verdict.remedies {
                    told.push_str(&format!("\nWhat to do instead: {r}"));
                }
                self.refusals.lock().unwrap_or_else(|e| e.into_inner()).push(told);
                self.rules.forget_call(call_id);
                return ApprovalDecision::Decline;
            }
            // A hook that asks wants Joe to see the call; every call that reaches here is carded.
            Decision::Ask(why) => self.note(format!("{}: a rule asks Joe first: {why}", mapped.name)),
            Decision::None => {}
        }
        if let Err(why) = self.hooks.guard(&mapped.name, &mapped.input, call_id).await {
            self.note(format!("{} was refused: {why}", mapped.name));
            self.rules.forget_call(call_id);
            return ApprovalDecision::Decline;
        }
        if let Err(why) = self.hooks.commit_lock(&mapped.name, &mapped.input, call_id).await {
            self.note(format!("{} was refused: {why}", mapped.name));
            self.rules.forget_call(call_id);
            return ApprovalDecision::Decline;
        }
        let decision = self.ask(&mapped).await;
        // A call that is not going to run takes nothing: no item completion will come to give the
        // lock back.
        if decision != ApprovalDecision::Accept {
            self.hooks.release(call_id).await;
            self.rules.forget_call(call_id);
        }
        decision
    }

    /// The daemon's card. Nothing is pre-trusted: Codex asks only for what is not safe by itself.
    async fn ask(&self, mapped: &Mapped) -> ApprovalDecision {
        let answer = match self.hooks.permission(&mapped.name, &mapped.input).await {
            Ok(v) => v,
            Err(e) if e == NO_PORT => {
                self.note(format!("{}: the permission relay is unavailable (no daemon port), so it was declined", mapped.name));
                return ApprovalDecision::Decline;
            }
            Err(e) => {
                self.note(format!("{}: the permission relay failed ({e}), so it was declined", mapped.name));
                return ApprovalDecision::Decline;
            }
        };
        match answer.get("behavior").and_then(Value::as_str) {
            Some("allow") => ApprovalDecision::Accept,
            Some("deny") => {
                let why = answer.get("message").and_then(Value::as_str).unwrap_or("denied");
                self.note(format!("{} was denied: {why}", mapped.name));
                ApprovalDecision::Decline
            }
            _ => {
                self.note(format!("{}: the permission relay answered something unreadable, so it was declined", mapped.name));
                ApprovalDecision::Decline
            }
        }
    }

    fn note(&self, text: String) {
        let _ = self.notes.send(text);
    }
}

/// The request as the tool call the hooks and rules know. `None` when it names nothing to judge.
pub fn map_request(req: &ApprovalRequest) -> Option<Mapped> {
    let reason = req.params.get("reason").and_then(Value::as_str).unwrap_or("");
    match req.kind {
        ApprovalKind::Command => {
            let command = req.params.get("command").and_then(Value::as_str).or_else(|| req.item.as_ref()?.get("command")?.as_str())?;
            let command = unwrap_shell(command);
            if command.trim().is_empty() {
                return None;
            }
            Some(Mapped { name: "Bash".to_string(), input: json!({"command": command, "description": reason}) })
        }
        ApprovalKind::FileChange => {
            let changes: Vec<&Value> = req.item.as_ref().and_then(|i| i.get("changes")).and_then(Value::as_array).map(|a| a.iter().collect()).unwrap_or_default();
            let Some(first) = changes.first() else {
                // The item was not seen: the request still names the folder it wants to write to.
                let root = req.params.get("grantRoot").and_then(Value::as_str).unwrap_or("");
                return Some(Mapped { name: "Edit".to_string(), input: json!({"file_path": root, "old_string": "", "new_string": "", "reason": reason}) });
            };
            let path = first.get("path").and_then(Value::as_str).unwrap_or("");
            let diff = first.get("diff").and_then(Value::as_str).unwrap_or("");
            let add = first.pointer("/kind/type").and_then(Value::as_str) == Some("add");
            let mut input = if add {
                json!({"file_path": path, "content": diff})
            } else {
                json!({"file_path": path, "old_string": "", "new_string": diff})
            };
            if changes.len() > 1 {
                let files: Vec<&str> = changes.iter().filter_map(|c| c.get("path").and_then(Value::as_str)).collect();
                input["files"] = json!(files);
            }
            if !reason.is_empty() {
                input["reason"] = json!(reason);
            }
            Some(Mapped { name: if add { "Write" } else { "Edit" }.to_string(), input })
        }
        ApprovalKind::Permissions => Some(Mapped {
            name: "RequestPermissions".to_string(),
            input: json!({
                "reason": reason,
                "permissions": req.params.get("permissions").cloned().unwrap_or(Value::Null),
                "cwd": req.params.get("cwd").cloned().unwrap_or(Value::Null),
            }),
        }),
    }
}

/// The command the shell wrapper runs: Codex starts every command as `<shell> -lc <command>` (or
/// `-Command` for PowerShell, `/c` for cmd), so a rule or the commit lock reading the wrapper
/// would never see `git push` or `git commit`. Anything that is not that shape is returned whole.
pub fn unwrap_shell(command: &str) -> String {
    let trimmed = command.trim();
    let (program, rest) = split_program(trimmed);
    let name = program.rsplit(['/', '\\']).next().unwrap_or(program).to_ascii_lowercase();
    let name = name.strip_suffix(".exe").unwrap_or(&name);
    let flags: &[&str] = match name {
        "bash" | "sh" | "zsh" | "dash" => &["-lc", "-c", "-ic"],
        "pwsh" | "powershell" => &["-command", "-c"],
        "cmd" => &["/c", "/d /s /c"],
        _ => return trimmed.to_string(),
    };
    let mut rest = rest.trim_start();
    // PowerShell's own switches before the command word (`-NoProfile`, `-NonInteractive`).
    if matches!(name, "pwsh" | "powershell") {
        while let Some(stripped) = strip_switch(rest) {
            rest = stripped;
        }
    }
    let posix = matches!(name, "bash" | "sh" | "zsh" | "dash");
    let lower = rest.to_ascii_lowercase();
    for flag in flags {
        if let Some(after) = lower.strip_prefix(flag) {
            if after.starts_with(char::is_whitespace) {
                let body = rest[flag.len()..].trim();
                // Codex quotes the body the POSIX way (`"git commit -m \"x\""`, or `'it'"'"'s'`),
                // so a bash body is read as the shell reads it; a plain pair of ends would leave the
                // escapes in and the commit lock would see `"git ...` instead of `git ...`.
                if posix {
                    return shell_word(body).unwrap_or_else(|| body.to_string());
                }
                return unquote(body).to_string();
            }
        }
    }
    trimmed.to_string()
}

/// The value of `s` read as exactly one POSIX shell word (quotes and backslash escapes resolved),
/// `None` when it is several words or a quote never closes: then the body is shown as it came.
fn shell_word(s: &str) -> Option<String> {
    let mut out = String::new();
    let mut chars = s.chars();
    while let Some(c) = chars.next() {
        match c {
            '\'' => loop {
                match chars.next()? {
                    '\'' => break,
                    ch => out.push(ch),
                }
            },
            '"' => loop {
                match chars.next()? {
                    '"' => break,
                    // Inside double quotes a backslash escapes only these; before anything else it
                    // stays a backslash.
                    '\\' => match chars.next()? {
                        e @ ('"' | '\\' | '$' | '`') => out.push(e),
                        '\n' => {}
                        e => {
                            out.push('\\');
                            out.push(e);
                        }
                    },
                    ch => out.push(ch),
                }
            },
            '\\' => match chars.next()? {
                '\n' => {}
                e => out.push(e),
            },
            c if c.is_whitespace() => return None,
            c => out.push(c),
        }
    }
    Some(out)
}

/// `-NoProfile` style switches that take no value; `-Command` ends them.
fn strip_switch(s: &str) -> Option<&str> {
    let word_end = s.find(char::is_whitespace).unwrap_or(s.len());
    let word = s[..word_end].to_ascii_lowercase();
    let switch = matches!(word.as_str(), "-noprofile" | "-noninteractive" | "-nologo" | "-noexit");
    switch.then(|| s[word_end..].trim_start())
}

/// The program word and the rest of the line; a quoted program path is read to its closing quote.
fn split_program(line: &str) -> (&str, &str) {
    if let Some(inner) = line.strip_prefix('"') {
        if let Some(end) = inner.find('"') {
            return (&inner[..end], &inner[end + 1..]);
        }
    }
    match line.find(char::is_whitespace) {
        Some(i) => (&line[..i], &line[i..]),
        None => (line, ""),
    }
}

/// Takes one pair of matching quotes off the ends, only when they wrap the whole body: a body
/// like `"a" "b"` has the same quote inside, so its outer pair is two words' quotes, not a wrapper.
fn unquote(s: &str) -> &str {
    let b = s.as_bytes();
    if b.len() >= 2 && (b[0] == b'"' || b[0] == b'\'') && b[b.len() - 1] == b[0] && !s[1..s.len() - 1].contains(b[0] as char) {
        &s[1..s.len() - 1]
    } else {
        s
    }
}

#[cfg(test)]
#[path = "approval_tests.rs"]
mod tests;
