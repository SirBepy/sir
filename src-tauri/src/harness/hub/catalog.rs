//! What each of Joe's hook scripts needs, built from the H0 inventory (docs/architecture/
//! harness-adapter.md, "Round H0") and design.md section 3. The importer asks this table
//! for every hook it reads, keyed by script stem and event; a script that is not here gets
//! `applies_to: ["claude"]`, so it stays Claude only until Joe widens it. The table is classification, not a rule table:
//! what a rule enforces lives in Joe's own script, which the runner executes.

use super::entry::{Need, Unsupported};

pub struct Class {
    pub needs: &'static [Need],
    pub unsupported: Unsupported,
    pub remedy: Option<&'static str>,
    pub degraded: Option<&'static str>,
}

struct Row {
    stem: &'static str,
    /// `*` for every event the script is registered on.
    event: &'static str,
    needs: &'static [Need],
    unsupported: Unsupported,
    remedy: Option<&'static str>,
    degraded: Option<&'static str>,
}

use Need::*;
use Unsupported::{Skip, Warn};

const fn row(stem: &'static str, event: &'static str, needs: &'static [Need], unsupported: Unsupported) -> Row {
    Row { stem, event, needs, unsupported, remedy: None, degraded: None }
}

const fn say(mut r: Row, remedy: &'static str) -> Row {
    r.remedy = Some(remedy);
    r
}

const fn weak(mut r: Row, degraded: &'static str) -> Row {
    r.degraded = Some(degraded);
    r
}

const EM_DASH: &str = "Never write the em dash character in anything you send, write or ask (chat messages, drafts, question cards, todo files, code, commit messages). Use a comma, a colon or a hyphen.";

#[rustfmt::skip]
const ROWS: &[Row] = &[
    // Landing guards.
    say(row("commit-guard", "PreToolUse", &[ClaudeHome], Warn),
        "Commit only through {{skill:commit}} and its commit-pathspec.sh (--expect-branch, --expect-sha, -m and -- <your files>). A raw git commit, commit-tree or ref move is refused, and a commit message carries no AI attribution line."),
    weak(row("push-gate", "PreToolUse", &[ClaudeHome], Warn), "a push is refused outright by no-push, so this gate is a second refusal"),
    weak(row("push-read-gate", "*", &[ClaudeHome], Warn), "a Read is seen after the fact, never blocked"),
    say(row("commit-window-guard", "PreToolUse", &[ClaudeHome], Warn),
        "In a client repo, do not commit, merge, rebase or push between 23:00 and 10:59 local time."),
    row("pr-guard", "PreToolUse", &[GroundCheck], Warn),
    weak(row("git-workdir-guard", "PreToolUse", &[ClaudeHome], Warn), "knows the workspace root, not a cd inside a command"),
    row("gh-account-switch", "PreToolUse", &[], Skip),
    // Command and path guards.
    say(row("destructive-command-guard", "PreToolUse", &[], Warn),
        "Never run a destructive command: rm -rf on a root or home folder, Remove-Item on a drive root, mkfs or dd, SQL DROP, curl piped into a shell, git push --force. Say what you need instead."),
    say(row("shell-content-write-guard", "PreToolUse", &[], Warn),
        "Write file content with your edit and write tools, never through the shell (no >, >>, tee, Set-Content or sed -i)."),
    weak(say(row("cargo-test-pipe-guard", "PreToolUse", &[], Warn),
        "Never pipe cargo output into tail, head or grep: redirect it to a file and read the file."),
        "the rewrite of commit-pathspec.sh pipes needs updatedInput; only the deny arm runs"),
    say(row("unbounded-scan-guard", "PreToolUse", &[], Warn),
        "Never scan recursively from a drive root or the home folder: start inside the project."),
    say(row("dev-server-guard", "PreToolUse", &[], Warn),
        "Do not start a dev server or watcher with a raw command (vite, tauri dev, pnpm dev). Say which command is needed and let Joe start it."),
    say(row("package-manager-guard", "PreToolUse", &[], Warn),
        "Use the package manager the project's package.json pins, never a bare npm, pnpm or yarn that differs from it."),
    row("flutter-workdir-guard", "PreToolUse", &[], Warn),
    row("dev-backend-guard", "PreToolUse", &[], Warn),
    row("approve-rename", "PreToolUse", &[], Skip),
    // Write guards.
    say(row("secret-write-guard", "PreToolUse", &[ClaudeHome], Warn), "Never write a secret, token or key into a file."),
    say(row("sensitive-file-guard", "PreToolUse", &[], Warn),
        "Credential files, lockfiles, .claude/hooks, settings.json and .git/ need Joe's approval to edit."),
    say(row("todos-em-dash-guard", "PreToolUse", &[], Warn), EM_DASH),
    row("todo-duplicate-guard", "PreToolUse", &[], Warn),
    row("config-loosen-guard", "PreToolUse", &[], Warn),
    // Chat tool guards.
    say(row("em-dash-guard", "PreToolUse", &[], Warn), EM_DASH),
    say(row("em-dash-guard", "Stop", &[ClaudeHome], Warn), EM_DASH),
    row("croatian-question-guard", "PreToolUse", &[], Warn),
    row("question-preview-style-guard", "PreToolUse", &[], Warn),
    row("preview-html-guard", "PreToolUse", &[], Warn),
    row("chat-title-guard", "PreToolUse", &[], Skip),
    weak(row("memory-trigger", "PreToolUse", &[], Skip), "a Read is seen, never blocked; the Skill and Agent arms never match"),
    row("list-peers-pre-edit-guard", "*", &[], Skip),
    // Stop rules.
    row("send-message-stop-guard", "Stop", &[ClaudeHome], Skip),
    row("ui-screenshot-reminder", "Stop", &[ClaudeHome], Skip),
    say(row("testing-floor-guard", "Stop", &[ClaudeHome], Warn),
        "Before you end a turn that edited source files, run the project's fast checks (typecheck, unit tests, lint, build) and fix what fails."),
    row("testing-floor-flag", "PostToolUse", &[ClaudeHome], Skip),
    // Prompt and session injectors.
    row("flagged-skill-mention", "UserPromptSubmit", &[], Skip),
    row("output-style-reminder", "UserPromptSubmit", &[], Skip),
    row("lessons-index", "SessionStart", &[], Skip),
    // Outbound writes: need a step only a Claude chat performs, so they warn until round R7.
    row("shortcut-create-guard", "PreToolUse", &[GroundCheck], Warn),
    row("linear-create-guard", "PreToolUse", &[GroundCheck], Warn),
    row("linear-update-guard", "PreToolUse", &[GroundCheck], Warn),
    row("shortcut-mutation-guard", "PreToolUse", &[LiveToken], Warn),
    row("shortcut-raw-write-guard", "PreToolUse", &[LiveToken], Warn),
    row("outbound-verify-guard", "PreToolUse", &[AgentTool], Warn),
    // Claude only.
    row("agent-todo-write-guard", "PreToolUse", &[AgentTool], Skip),
    row("agent-shared-tree-guard", "PreToolUse", &[AgentTool], Skip),
    row("dispatch-preamble-guard", "PreToolUse", &[AgentTool, UpdatedInput], Skip),
    row("deferred-tool-blind-call-guard", "PreToolUse", &[ToolSearch], Skip),
    row("question-card-live-agent-warn", "PreToolUse", &[AgentTool], Skip),
    row("schedulewakeup-guard", "PreToolUse", &[ScheduleTool], Skip),
    row("pubspec-lock-revert-guard", "*", &[PostResultEdit], Skip),
    row("precompact-backup", "PreCompact", &[CompactEvent], Skip),
    row("aiusage-hook", "*", &[NotificationEvent], Skip),
    row("flutter-version-check", "SessionStart", &[ClaudeCodeOnly], Skip),
    row("daemon-curl", "*", &[PostedByShim], Skip),
];

/// The class of one script on one event, or `None` for a script nobody reviewed.
pub fn classify(stem: &str, event: &str) -> Option<Class> {
    let r = ROWS.iter().find(|r| r.stem == stem && r.event == event).or_else(|| ROWS.iter().find(|r| r.stem == stem && r.event == "*"))?;
    Some(Class { needs: r.needs, unsupported: r.unsupported, remedy: r.remedy, degraded: r.degraded })
}

/// The text of the rule the shim's own `no-push` entry carries.
pub const NO_PUSH_REMEDY: &str = "Never run git push, in any form. Commit your own files through {{skill:commit}} and stop there: Joe pushes.";

/// Every `(stem, event)` pair the table names, for the not-enforced report's coverage test.
#[cfg(test)]
pub fn rows() -> Vec<(&'static str, &'static str)> {
    ROWS.iter().map(|r| (r.stem, r.event)).collect()
}
