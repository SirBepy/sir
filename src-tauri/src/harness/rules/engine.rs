//! The neutral runner: Joe's hook list and what it does at each point of a harness
//! chat's turn. It holds no rule of its own: every refusal comes from a script of
//! Joe's (or the one `no-push` script) that this module feeds a Claude-shaped payload
//! and whose answer it maps back (`runner.rs`).
//!
//! Where a hook runs: `PreToolUse` on every permission request, before the pre-trust
//! answer and before the card; `PostToolUse` when a call that was let through completes;
//! `UserPromptSubmit` and `SessionStart` as framed context in front of the prompt;
//! `Stop` after the stop reason, a block becoming the turn's one follow-up prompt.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde_json::{json, Value};

use super::catalog::NO_PUSH_REMEDY;
use super::entry::{HookEntry, Need, Provides, Unsupported};
use super::import::import_settings;
use super::report;
use super::runner::{context_of, matches, pre_decision, run_command, stop_block, Decision, HookResult};

/// The script `no-push` runs, written next to the account's files so a hook command can name it.
const NO_PUSH_PY: &str = include_str!("no_push.py");
const NO_PUSH_FILE: &str = "no-push.py";
/// Where the generated files go, inside the account's own folder.
const OUT_DIR: &str = "harness-hooks";

/// What the hooks are told about the chat they run for.
#[derive(Clone, Debug)]
pub struct RunCtx {
    /// The Conductor chat id (`CC_SESSION_ID`), as every hook handler keys it.
    pub session_id: String,
    pub cwd: String,
    /// The Claude-format JSONL the shim writes; a hook that reads the turn reads this.
    pub transcript: String,
    /// `SessionStart`'s `source`: `startup` or `resume`.
    pub source: &'static str,
}

/// What `pre_tool` decided for one call.
#[derive(Debug)]
pub struct PreOutcome {
    pub decision: Decision,
    /// What to do instead, from the refusing hooks' `remedy` fields.
    pub remedies: Vec<String>,
    /// Rules this chat cannot enforce for this call, said once each.
    pub notes: Vec<String>,
}

pub struct Rules {
    entries: Vec<HookEntry>,
    provides: Provides,
    ctx: RunCtx,
    env: Vec<(String, String)>,
    /// Entries already named in a "not enforced" note: once per chat each.
    warned: Mutex<HashSet<String>>,
    /// Calls let through and not yet finished: a `PostToolUse` hook needs the input.
    calls: Mutex<HashMap<String, (String, Value)>>,
}

impl Rules {
    /// Joe's hooks from the first readable `settings.json` (the account's own folder, then
    /// `~/.claude`) plus the shim's `no-push`, for a chat on `home`. Writes the generated
    /// files (the `no-push` script and the not-enforced report) under `<config_dir>/harness-hooks`.
    pub fn load(home: &Path, config_dir: &Path, ctx: RunCtx) -> Rules {
        let mut entries = read_settings(&[config_dir.join("settings.json"), home.join(".claude").join("settings.json")]);
        let provides = Provides::harness(home);
        let out = config_dir.join(OUT_DIR);
        entries.push(no_push_entry(&out));
        let env = vec![
            ("CLAUDE_PROJECT_DIR".to_string(), ctx.cwd.clone()),
            ("CC_PROVIDER".to_string(), "antigravity".to_string()),
            ("CC_SESSION_ID".to_string(), ctx.session_id.clone()),
        ];
        let rules = Rules { entries, provides, ctx, env, warned: Mutex::new(HashSet::new()), calls: Mutex::new(HashMap::new()) };
        write_generated(&out.join("NOT-ENFORCED.md"), &rules.not_enforced());
        rules
    }

    pub fn entries(&self) -> &[HookEntry] {
        &self.entries
    }

    /// Flip what a chat does with the hooks of `id` it cannot run: the switch a release with
    /// other users turns to `DenyTool`, which no catalog row uses yet.
    #[cfg(test)]
    pub(super) fn set_unsupported(&mut self, id: &str, how: Unsupported) {
        self.entries.iter_mut().filter(|e| e.id == id).for_each(|e| e.unsupported = how);
    }

    /// The `# Rules in force` section for the system prompt append.
    pub fn rules_in_force(&self) -> String {
        report::rules_in_force(&self.entries, &self.provides)
    }

    /// The generated list of what this chat does not enforce.
    pub fn not_enforced(&self) -> String {
        report::not_enforced(&self.entries, &self.provides)
    }

    fn base(&self, event: &str) -> Value {
        json!({
            "session_id": self.ctx.session_id, "transcript_path": self.ctx.transcript, "cwd": self.ctx.cwd,
            "hook_event_name": event, "permission_mode": "default",
        })
    }

    /// The runnable entries of `event` whose matcher selects `subject`.
    fn picked(&self, event: &str, subject: &str) -> Vec<&HookEntry> {
        self.entries.iter().filter(|e| e.event == event && matches(e.matcher.as_deref(), subject) && e.runs_on(&self.provides)).collect()
    }

    /// Every picked entry at once; results in list order.
    async fn run_all(&self, picked: Vec<&HookEntry>, payload: &Value) -> Vec<(HookEntry, HookResult)> {
        let handles: Vec<_> = picked
            .into_iter()
            .map(|e| {
                let (entry, payload, cwd, env) = (e.clone(), payload.clone(), self.ctx.cwd.clone(), self.env.clone());
                tokio::spawn(async move {
                    let r = run_command(&entry, &payload, &cwd, &env).await;
                    (entry, r)
                })
            })
            .collect();
        let mut out = Vec::new();
        for h in handles {
            if let Ok(pair) = h.await {
                out.push(pair);
            }
        }
        out
    }

    /// `PreToolUse`: Joe's guards for one tool call. A refusal wins over a question, a
    /// question over nothing. Rules this chat cannot enforce follow their `unsupported`.
    pub async fn pre_tool(&self, tool: &str, input: &Value, call_id: &str) -> PreOutcome {
        let mut outcome = PreOutcome { decision: Decision::None, remedies: Vec::new(), notes: Vec::new() };
        let mut unmet: Vec<&HookEntry> = Vec::new();
        for e in self.entries.iter().filter(|e| e.event == "PreToolUse" && matches(e.matcher.as_deref(), tool)) {
            if !e.runs_on(&self.provides) {
                unmet.push(e);
            }
        }
        // A rule that cannot be checked here: refuse the tool, say so once, or say nothing.
        let mut to_say = Vec::new();
        for e in unmet {
            match e.unsupported {
                Unsupported::DenyTool => {
                    let why = e.missing(&self.provides).first().map_or("", |n| n.why());
                    outcome.decision = Decision::Deny(format!("{} cannot be checked in this chat ({why}), so {tool} is refused", e.label()));
                    if let Some(r) = &e.remedy {
                        outcome.remedies.push(r.clone());
                    }
                }
                Unsupported::Warn if self.warned.lock().unwrap_or_else(|p| p.into_inner()).insert(e.label()) => to_say.push(e.id.clone()),
                _ => {}
            }
        }
        if !to_say.is_empty() {
            to_say.dedup();
            outcome.notes.push(format!("Rules not enforced in this chat for {tool}: {}", to_say.join(", ")));
        }
        if matches!(outcome.decision, Decision::Deny(_)) {
            return outcome;
        }

        let mut payload = self.base("PreToolUse");
        payload["tool_name"] = json!(tool);
        payload["tool_input"] = input.clone();
        payload["tool_use_id"] = json!(call_id);
        let mut asked = None;
        for (entry, result) in self.run_all(self.picked("PreToolUse", tool), &payload).await {
            match pre_decision(&result) {
                Decision::Deny(reason) => {
                    // The first refusal is the one said; its remedy, and every other refuser's, is kept.
                    if !matches!(outcome.decision, Decision::Deny(_)) {
                        outcome.decision = Decision::Deny(reason);
                    }
                    if let Some(r) = entry.remedy.clone().filter(|r| !outcome.remedies.contains(r)) {
                        outcome.remedies.push(r);
                    }
                }
                Decision::Ask(reason) if asked.is_none() => asked = Some(reason),
                _ => {}
            }
        }
        if let (Decision::None, Some(reason)) = (&outcome.decision, asked) {
            outcome.decision = Decision::Ask(reason);
        }
        if !matches!(outcome.decision, Decision::Deny(_)) {
            self.calls.lock().unwrap_or_else(|p| p.into_inner()).insert(call_id.to_string(), (tool.to_string(), input.clone()));
        }
        outcome
    }

    /// `PostToolUse`, for a call `pre_tool` let through that has now completed.
    pub async fn post_tool(&self, call_id: &str, response: &str) {
        let Some((tool, input)) = self.calls.lock().unwrap_or_else(|p| p.into_inner()).remove(call_id) else { return };
        let mut payload = self.base("PostToolUse");
        payload["tool_name"] = json!(tool);
        payload["tool_input"] = input;
        payload["tool_use_id"] = json!(call_id);
        payload["tool_response"] = json!({"output": response, "success": true});
        let _ = self.run_all(self.picked("PostToolUse", &tool), &payload).await;
    }

    /// A call that will never complete (refused by Joe's card, or cut off): forget its input.
    pub fn forget_call(&self, call_id: &str) {
        self.calls.lock().unwrap_or_else(|p| p.into_inner()).remove(call_id);
    }

    /// `SessionStart`: what Joe's startup hooks add, once, before the first prompt.
    pub async fn session_start(&self) -> Option<String> {
        let mut payload = self.base("SessionStart");
        payload["source"] = json!(self.ctx.source);
        let picked = self.picked("SessionStart", self.ctx.source);
        join_context(self.run_all(picked, &payload).await)
    }

    /// `UserPromptSubmit`: what Joe's prompt hooks add in front of this message.
    pub async fn prompt_context(&self, prompt: &str) -> Option<String> {
        let mut payload = self.base("UserPromptSubmit");
        payload["prompt"] = json!(prompt);
        join_context(self.run_all(self.picked("UserPromptSubmit", ""), &payload).await)
    }

    /// `Stop`: the reasons Joe's Stop hooks give for not ending the turn yet, joined; `None`
    /// when none blocks. `active` is the CLI's loop guard: true on the Stop after a block.
    pub async fn stop(&self, active: bool, last_message: &str) -> Option<String> {
        let mut payload = self.base("Stop");
        payload["stop_hook_active"] = json!(active);
        payload["last_assistant_message"] = json!(last_message);
        let reasons: Vec<String> = self.run_all(self.picked("Stop", ""), &payload).await.iter().filter_map(|(_, r)| stop_block(r)).collect();
        (!reasons.is_empty()).then(|| reasons.join("\n"))
    }
}

fn join_context(results: Vec<(HookEntry, HookResult)>) -> Option<String> {
    let parts: Vec<String> = results.iter().filter_map(|(_, r)| context_of(r)).collect();
    (!parts.is_empty()).then(|| parts.join("\n\n"))
}

/// The hooks of the first `settings.json` that parses; an unreadable file is logged, never read as empty
/// hooks silently.
fn read_settings(candidates: &[PathBuf]) -> Vec<HookEntry> {
    for path in candidates {
        let Ok(text) = std::fs::read_to_string(path) else { continue };
        return match serde_json::from_str::<Value>(&text) {
            Ok(v) => import_settings(&v),
            Err(e) => {
                log::warn!("harness rules: {} is not JSON ({e}); none of Joe's hooks run in this chat", path.display());
                Vec::new()
            }
        };
    }
    Vec::new()
}

/// `no-push`: the script is written when the chat starts and the entry names it.
fn no_push_entry(out: &Path) -> HookEntry {
    let path = out.join(NO_PUSH_FILE);
    let written = std::fs::create_dir_all(out).and_then(|_| match std::fs::read_to_string(&path) {
        Ok(old) if old == NO_PUSH_PY => Ok(()),
        _ => std::fs::write(&path, NO_PUSH_PY),
    });
    let mut needs = Vec::new();
    if let Err(e) = written {
        log::error!("harness rules: cannot write {}: {e}; a git push is NOT refused in this chat", path.display());
        needs.push(Need::ScriptMissing);
    }
    let py = if cfg!(windows) { "python" } else { "python3" };
    HookEntry {
        id: "no-push".to_string(),
        event: "PreToolUse".to_string(),
        matcher: Some("Bash|PowerShell".to_string()),
        command: format!("{py} \"{}\"", path.to_string_lossy().replace('\\', "/")),
        timeout_s: 20,
        needs,
        unsupported: Unsupported::Warn,
        remedy: Some(NO_PUSH_REMEDY.to_string()),
        degraded: None,
    }
}

fn write_generated(path: &Path, text: &str) {
    if let Err(e) = std::fs::write(path, text) {
        log::warn!("harness rules: cannot write {}: {e}", path.display());
    }
}
