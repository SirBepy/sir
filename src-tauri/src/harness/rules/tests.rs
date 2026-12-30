//! Round H1: Joe's hook list for a chat run through a harness. The classification table names
//! EVERY hook of his list with the outcome written by hand (never computed from the catalog);
//! the runner tests run real shell scripts through the real runner; the `no-push` cases run the
//! shipped script under python. Declared in `mod.rs`.

use std::path::Path;

use serde_json::{json, Value};
use tempfile::TempDir;

use super::engine::{RunCtx, Rules};
use super::report;
use crate::harness::hub::catalog::{self, NO_PUSH_REMEDY};
use crate::harness::hub::import::{import_settings, script_path, stem_of, with_script_check, Sources};
use crate::harness::hub::{HookEntry, Need, Provides, Tokens, Unsupported};
use super::runner::{context_of, matches, pre_decision, run_command, stop_block, Decision, HookResult};

// ---- helpers --------------------------------------------------------------------------------

fn fwd(p: &Path) -> String {
    p.to_string_lossy().replace('\\', "/")
}

/// Joe's `settings.json` shape for a list of (event, matcher, command).
fn settings_of(hooks: &[(&str, Option<&str>, String)]) -> Value {
    let mut events = serde_json::Map::new();
    for (event, matcher, command) in hooks {
        let mut group = json!({"hooks": [{"type": "command", "command": command, "timeout": 20}]});
        if let Some(m) = matcher {
            group["matcher"] = json!(m);
        }
        events.entry(event.to_string()).or_insert_with(|| json!([])).as_array_mut().unwrap().push(group);
    }
    json!({"hooks": events})
}

/// A machine for one chat: a config folder (where `settings.json` and the scripts live), a home that
/// does or does not have a Claude Code home, and the chat's working folder.
struct Machine {
    cfg: TempDir,
    home: TempDir,
    cwd: TempDir,
    hub: TempDir,
}

impl Machine {
    fn new(claude_home: bool) -> Machine {
        let m = Machine { cfg: tempfile::tempdir().unwrap(), home: tempfile::tempdir().unwrap(), cwd: tempfile::tempdir().unwrap(), hub: tempfile::tempdir().unwrap() };
        if claude_home {
            std::fs::create_dir_all(m.home.path().join(".claude")).unwrap();
        }
        m
    }

    /// A shell script named after the hook it stands in for (the stem picks its catalog row),
    /// and the command that runs it. It runs in the chat's folder, so a relative file is its output.
    fn script(&self, stem: &str, body: &str) -> String {
        let dir = self.cfg.path().join("hooks");
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(format!("{stem}.sh"));
        std::fs::write(&path, body).unwrap();
        format!("bash \"{}\"", fwd(&path))
    }

    fn rules(&self, hooks: &[(&str, Option<&str>, String)]) -> Rules {
        self.rules_of(&settings_of(hooks))
    }

    /// A chat's rules from a `settings.json`, in a hub that was never imported.
    fn rules_of(&self, settings: &Value) -> Rules {
        std::fs::write(self.cfg.path().join("settings.json"), settings.to_string()).unwrap();
        let _ = std::fs::remove_dir_all(self.hub.path());
        self.load()
    }

    fn load(&self) -> Rules {
        let ctx = RunCtx { session_id: "s1".into(), cwd: self.cwd.path().to_string_lossy().into(), transcript: "T.jsonl".into(), source: "startup" };
        Rules::open(self.home.path(), self.cfg.path(), self.hub.path(), ctx)
    }

    /// A catalog text as the chat is told it.
    fn told(&self, text: &str) -> String {
        Tokens::new(&fwd(self.hub.path()), &fwd(&self.home.path().join(".claude").join("skills")), "antigravity").resolve(text)
    }

    /// What the importer makes of a settings value for this machine, no-push included.
    fn imported(&self, settings: &Value) -> Vec<HookEntry> {
        import_settings(settings, &Sources { dir: self.cfg.path(), home: self.home.path() }).change.hooks.unwrap()
    }

    fn out(&self, file: &str) -> Value {
        let text = std::fs::read_to_string(self.cwd.path().join(file)).unwrap_or_else(|e| panic!("{file} was not written: {e}"));
        serde_json::from_str(&text).unwrap_or_else(|e| panic!("{file} is not JSON ({e}): {text}"))
    }

    fn has_out(&self, file: &str) -> bool {
        self.cwd.path().join(file).exists()
    }
}

fn plain_entry(command: &str, timeout_s: u64) -> HookEntry {
    HookEntry {
        id: "x".into(),
        event: "PreToolUse".into(),
        matcher: None,
        command: command.into(),
        timeout_s,
        os: vec![],
        needs: vec![],
        unsupported: Unsupported::Warn,
        remedy: None,
        applies_to: vec![],
        exclude: vec![],
        degraded: None,
    }
}

fn denied(d: &Decision) -> &str {
    match d {
        Decision::Deny(r) => r,
        other => panic!("expected a refusal, got {other:?}"),
    }
}

// ---- every hook of Joe's list, and what a harness chat does with it -----------------------------

#[derive(Debug, Clone, Copy, PartialEq)]
enum Want {
    /// The script runs in a harness chat.
    Runs,
    /// It cannot run; a matching call goes ahead with one note.
    Warn,
    /// It cannot run and nothing is said.
    Skip,
}
use Want::{Runs as R, Skip as S, Warn as W};

/// (event, script stem, outcome on a machine with a Claude Code home, outcome on one without).
/// Written by hand from the H0 inventory in docs/architecture/harness-adapter.md.
#[rustfmt::skip]
const JOES_HOOKS: &[(&str, &str, Want, Want)] = &[
    ("PreToolUse", "commit-guard", R, W),
    ("PreToolUse", "push-gate", R, W),
    ("PreToolUse", "push-read-gate", R, W),
    ("PreToolUse", "commit-window-guard", R, W),
    ("PreToolUse", "pr-guard", W, W),
    ("PreToolUse", "git-workdir-guard", R, W),
    ("PreToolUse", "gh-account-switch", R, R),
    ("PreToolUse", "destructive-command-guard", R, R),
    ("PreToolUse", "shell-content-write-guard", R, R),
    ("PreToolUse", "cargo-test-pipe-guard", R, R),
    ("PreToolUse", "unbounded-scan-guard", R, R),
    ("PreToolUse", "dev-server-guard", R, R),
    ("PreToolUse", "package-manager-guard", R, R),
    ("PreToolUse", "flutter-workdir-guard", R, R),
    ("PreToolUse", "dev-backend-guard", R, R),
    ("PreToolUse", "approve-rename", R, R),
    ("PreToolUse", "secret-write-guard", R, W),
    ("PreToolUse", "sensitive-file-guard", R, R),
    ("PreToolUse", "todos-em-dash-guard", R, R),
    ("PreToolUse", "todo-duplicate-guard", R, R),
    ("PreToolUse", "config-loosen-guard", R, R),
    ("PreToolUse", "em-dash-guard", R, R),
    ("Stop", "em-dash-guard", R, W),
    ("PreToolUse", "croatian-question-guard", R, R),
    ("PreToolUse", "question-preview-style-guard", R, R),
    ("PreToolUse", "preview-html-guard", R, R),
    ("PreToolUse", "chat-title-guard", R, R),
    ("PreToolUse", "memory-trigger", R, R),
    ("PreToolUse", "list-peers-pre-edit-guard", R, R),
    ("Stop", "send-message-stop-guard", R, S),
    ("Stop", "ui-screenshot-reminder", R, S),
    ("Stop", "testing-floor-guard", R, W),
    ("PostToolUse", "testing-floor-flag", R, S),
    ("UserPromptSubmit", "flagged-skill-mention", R, R),
    ("UserPromptSubmit", "output-style-reminder", R, R),
    ("SessionStart", "lessons-index", R, R),
    ("PreToolUse", "shortcut-create-guard", W, W),
    ("PreToolUse", "linear-create-guard", W, W),
    ("PreToolUse", "linear-update-guard", W, W),
    ("PreToolUse", "shortcut-mutation-guard", W, W),
    ("PreToolUse", "shortcut-raw-write-guard", W, W),
    ("PreToolUse", "outbound-verify-guard", W, W),
    ("PreToolUse", "agent-todo-write-guard", S, S),
    ("PreToolUse", "agent-shared-tree-guard", S, S),
    ("PreToolUse", "dispatch-preamble-guard", S, S),
    ("PreToolUse", "deferred-tool-blind-call-guard", S, S),
    ("PreToolUse", "question-card-live-agent-warn", S, S),
    ("PreToolUse", "schedulewakeup-guard", S, S),
    ("PostToolUse", "pubspec-lock-revert-guard", S, S),
    ("PreCompact", "precompact-backup", S, S),
    ("Notification", "aiusage-hook", S, S),
    ("SessionStart", "flutter-version-check", S, S),
    ("SessionStart", "daemon-curl", S, S),
];

/// Joe's list as a `settings.json`: every script exists on disk (an empty file), so a hook is
/// never held back by a missing script and the table is about what a chat provides.
fn joes_settings(dir: &Path) -> Value {
    let hooks: Vec<(&str, Option<&str>, String)> = JOES_HOOKS
        .iter()
        .map(|(event, stem, _, _)| {
            if *stem == "daemon-curl" {
                return (*event, None, "curl -s -X POST http://127.0.0.1:1/hooks/session-start -d @-".to_string());
            }
            let path = dir.join(format!("{stem}.py"));
            std::fs::write(&path, "").unwrap();
            (*event, None, format!("python \"{}\"", fwd(&path)))
        })
        .collect();
    settings_of(&hooks)
}

fn outcome(e: &HookEntry, p: &Provides) -> Want {
    if e.runs_on(p) {
        R
    } else if e.unsupported == Unsupported::Warn {
        W
    } else {
        S
    }
}

fn check_table(claude_home: bool) {
    let m = Machine::new(claude_home);
    let entries = m.imported(&joes_settings(m.cfg.path()));
    assert_eq!(entries.len(), JOES_HOOKS.len() + 1, "every row of the list imports as one entry, plus the hub's own no-push");
    assert_eq!(entries.last().map(|e| e.id.as_str()), Some("no-push"));
    let provides = Provides::harness(m.home.path());
    for (event, stem, with_home, without) in JOES_HOOKS {
        let want = if claude_home { with_home } else { without };
        let entry = entries.iter().find(|e| e.event == *event && e.id == *stem).unwrap_or_else(|| panic!("{stem} ({event}) did not import"));
        assert_eq!(outcome(entry, &provides), *want, "{} on a machine {} a Claude Code home", entry.label(), if claude_home { "with" } else { "without" });
    }
}

#[test]
fn every_hook_of_joes_list_has_its_hand_written_outcome_on_a_machine_with_a_claude_home() {
    check_table(true);
}

#[test]
fn and_the_same_list_on_a_machine_without_one() {
    check_table(false);
}

/// Adding a row to the catalog without naming it in the table above fails here: the list of
/// mirrored hooks cannot grow unseen.
#[test]
fn every_catalog_row_is_a_row_of_the_table() {
    for (stem, event) in catalog::rows() {
        let named = JOES_HOOKS.iter().any(|(e, s, _, _)| *s == stem && (event == "*" || *e == event));
        assert!(named, "the catalog classifies {stem} ({event}) but JOES_HOOKS does not name it");
    }
}

#[test]
fn a_hook_nobody_reviewed_is_claude_only_and_a_missing_script_never_runs() {
    let m = Machine::new(true);
    let real = m.cfg.path().join("brand-new-guard.py");
    std::fs::write(&real, "").unwrap();
    let gone = m.cfg.path().join("commit-guard.py");
    let settings = settings_of(&[
        ("PreToolUse", None, format!("python \"{}\"", fwd(&real))),
        ("PreToolUse", None, format!("python \"{}\"", fwd(&gone))),
    ]);
    let entries = m.imported(&settings);
    let p = Provides::harness(m.home.path());
    assert_eq!(entries[0].applies_to, vec!["claude".to_string()], "an unknown stem is limited to Claude until Joe widens it");
    assert!(!entries[0].runs_on(&p));
    assert_eq!(entries[0].unsupported, Unsupported::Skip);
    let checked = with_script_check(entries[1].clone(), &entries[1].command);
    assert!(checked.needs.contains(&Need::ScriptMissing) && !checked.runs_on(&p), "a script that is not on the machine is not run");
}

#[test]
fn the_importer_reads_ids_events_matchers_and_timeouts_and_finds_the_script() {
    assert_eq!(stem_of("python \"C:\\Users\\a b\\.claude\\hooks\\em-dash-guard.py\" --x"), "em-dash-guard");
    assert_eq!(stem_of("bash \"C:/h/commit-pathspec.sh\""), "commit-pathspec");
    assert_eq!(stem_of("curl -s http://127.0.0.1:9/hooks/stop -d @-"), "daemon-curl");
    assert_eq!(script_path("python \"C:/a b/x.py\"").unwrap().to_string_lossy(), "C:/a b/x.py");
    assert!(script_path("echo hi").is_none());

    let m = Machine::new(false);
    let s = json!({"hooks": {"PreToolUse": [{"matcher": "Bash|PowerShell", "hooks": [
        {"type": "command", "command": "python \"/nope/commit-guard.py\"", "timeout": 7},
        {"type": "prompt", "prompt": "not a command"}]}]}});
    let e = m.imported(&s);
    assert_eq!(e.len(), 2, "only command hooks are read, plus no-push");
    assert_eq!((e[0].id.as_str(), e[0].matcher.as_deref(), e[0].timeout_s), ("commit-guard", Some("Bash|PowerShell"), 7));
    let none = m.imported(&json!({"hooks": {"Stop": [{"hooks": [{"type": "command", "command": "python \"/nope/x.py\""}]}]}}));
    assert_eq!(none[0].timeout_s, 60, "Claude's own default when a hook names none");
}

// ---- matchers -----------------------------------------------------------------------------------

#[test]
fn a_matcher_is_an_exact_name_list_or_a_regex_as_in_claude() {
    assert!(matches(None, "Bash") && matches(Some(""), "Bash") && matches(Some("*"), "Read"));
    assert!(matches(Some("Bash|PowerShell"), "PowerShell") && !matches(Some("Bash|PowerShell"), "BashOutput"));
    assert!(matches(Some("Write|Edit"), "Edit") && !matches(Some("Write"), "Writer"));
    assert!(matches(Some("mcp__.*"), "mcp__cc_conductor__person") && !matches(Some("mcp__.*"), "Bash"));
    assert!(matches(Some("^(Write|Edit)$"), "Write") && !matches(Some("^(Write|Edit)$"), "MultiEdit"));
    assert!(!matches(Some("(unclosed"), "Bash"), "a matcher that is not a regex matches nothing");
}

// ---- running a hook the way the CLI does --------------------------------------------------------

#[tokio::test]
async fn exit_2_refuses_with_stderr_as_the_reason_and_the_payload_arrives_on_stdin() {
    let m = Machine::new(false);
    let dir = m.cwd.path().to_string_lossy().to_string();
    let e = plain_entry("cat > got.json; echo 'no dashes please' >&2; exit 2", 20);
    let r = run_command(&e, &json!({"tool_name": "Write", "tool_input": {"file_path": "a.rs"}}), &dir, &[("CC_SESSION_ID".into(), "s9".into())]).await;
    assert_eq!(r.exit, Some(2));
    assert_eq!(denied(&pre_decision(&r)), "no dashes please");
    let got = m.out("got.json");
    assert_eq!((got["tool_name"].as_str(), got["tool_input"]["file_path"].as_str()), (Some("Write"), Some("a.rs")));
    let envd = run_command(&plain_entry("printf %s \"$CC_SESSION_ID\"", 20), &json!({}), &dir, &[("CC_SESSION_ID".into(), "s9".into())]).await;
    assert_eq!(envd.stdout, "s9", "the chat's env reaches the hook");
}

#[test]
fn a_json_answer_denies_asks_or_says_nothing_and_a_hooks_own_allow_never_skips_the_card() {
    let out = |s: &str| HookResult { exit: Some(0), stdout: s.into(), stderr: String::new() };
    let deny = out(r#"{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"em dash"}}"#);
    assert_eq!(pre_decision(&deny), Decision::Deny("em dash".into()));
    let ask = out(r#"{"hookSpecificOutput":{"permissionDecision":"ask","permissionDecisionReason":"sure?"}}"#);
    assert_eq!(pre_decision(&ask), Decision::Ask("sure?".into()));
    let allow = out(r#"{"hookSpecificOutput":{"permissionDecision":"allow"}}"#);
    assert_eq!(pre_decision(&allow), Decision::None);
    assert_eq!(pre_decision(&out(r#"{"decision":"block","reason":"old form"}"#)), Decision::Deny("old form".into()));
    assert_eq!(pre_decision(&out("not json")), Decision::None);
    assert_eq!(pre_decision(&out("")), Decision::None);
}

#[tokio::test]
async fn a_crash_or_a_timeout_fails_open() {
    let m = Machine::new(false);
    let dir = m.cwd.path().to_string_lossy().to_string();
    let crash = run_command(&plain_entry("echo boom >&2; exit 1", 20), &json!({}), &dir, &[]).await;
    assert_eq!(crash.exit, Some(1));
    assert_eq!(pre_decision(&crash), Decision::None);
    assert_eq!(stop_block(&crash), None);
    let slow = run_command(&plain_entry("sleep 10", 1), &json!({}), &dir, &[]).await;
    assert_eq!(slow.exit, None, "a timed out hook has no exit");
    assert_eq!(pre_decision(&slow), Decision::None);
    let missing = run_command(&plain_entry("this-command-does-not-exist-h1", 20), &json!({}), &dir, &[]).await;
    assert_eq!(pre_decision(&missing), Decision::None, "exit 127 is not a refusal");
}

#[test]
fn stop_and_context_answers_read_as_the_cli_reads_them() {
    let out = |code: i32, s: &str, e: &str| HookResult { exit: Some(code), stdout: s.into(), stderr: e.into() };
    assert_eq!(stop_block(&out(0, r#"{"decision":"block","reason":"run the tests"}"#, "")), Some("run the tests".into()));
    assert_eq!(stop_block(&out(2, "", "carry on")), Some("carry on".into()));
    assert_eq!(stop_block(&out(0, r#"{"decision":"approve"}"#, "")), None);
    assert_eq!(stop_block(&out(0, "", "")), None);
    assert!(stop_block(&out(0, r#"{"decision":"block"}"#, "")).unwrap().contains("carry on"), "a block with no reason still says something");
    assert_eq!(context_of(&out(0, r#"{"hookSpecificOutput":{"additionalContext":"  ctx  "}}"#, "")), Some("ctx".into()));
    assert_eq!(context_of(&out(0, "plain text\n", "")), Some("plain text".into()));
    assert_eq!(context_of(&out(1, "plain text", "")), None);
    assert_eq!(context_of(&out(0, r#"{"decision":"block"}"#, "")), None);
}

// ---- the engine: a chat's rules at each point of a turn -----------------------------------------

#[tokio::test]
async fn a_guard_that_refuses_refuses_the_call_with_its_remedy_and_only_for_matching_tools() {
    let m = Machine::new(true);
    let guard = m.script("em-dash-guard", "cat > got.json; echo 'an em dash is in the text' >&2; exit 2");
    let rules = m.rules(&[("PreToolUse", Some("Write|Edit"), guard)]);

    let o = rules.pre_tool("Write", &json!({"file_path": "a.md", "content": "x"}), "c1").await;
    assert_eq!(denied(&o.decision), "an em dash is in the text");
    assert!(o.remedies.iter().any(|r| r.starts_with("Never write the em dash")), "{:?}", o.remedies);
    let got = m.out("got.json");
    assert_eq!(got["hook_event_name"], "PreToolUse");
    assert_eq!((got["tool_name"].as_str(), got["session_id"].as_str(), got["tool_use_id"].as_str()), (Some("Write"), Some("s1"), Some("c1")));
    assert_eq!(got["tool_input"]["file_path"], "a.md");
    assert_eq!(got["cwd"], m.cwd.path().to_string_lossy().as_ref());
    assert_eq!(got["transcript_path"], "T.jsonl");

    std::fs::remove_file(m.cwd.path().join("got.json")).unwrap();
    let other = rules.pre_tool("Read", &json!({}), "c2").await;
    assert_eq!(other.decision, Decision::None);
    assert!(!m.has_out("got.json"), "a hook whose matcher does not select the tool is not run");
}

/// A Python hook reads the payload from stdin in the machine's code page unless told otherwise (cp1252
/// on Windows), where an em dash arrives as three other characters and `em-dash-guard` finds none:
/// the g9b rig's `send_message` with an em dash was let through (2026-12-30).
#[tokio::test]
async fn a_python_guard_reads_the_payload_as_utf8_so_an_em_dash_is_found() {
    let m = Machine::new(true);
    let guard = m.script(
        "em-dash-guard",
        r#"python -c "import sys; sys.exit(2 if chr(0x2014) in sys.stdin.read() else 0)"; code=$?; [ $code = 2 ] && echo 'an em dash is in the text' >&2; exit $code"#,
    );
    let rules = m.rules(&[("PreToolUse", Some("^(mcp__cc_conductor__)?send_message$"), guard)]);
    let text = format!("alpha {} beta", '\u{2014}');
    let o = rules.pre_tool("mcp__cc_conductor__send_message", &json!({"kind": "answer", "text": text}), "c1").await;
    assert_eq!(denied(&o.decision), "an em dash is in the text");
    let clean = rules.pre_tool("mcp__cc_conductor__send_message", &json!({"kind": "answer", "text": "alpha - beta"}), "c2").await;
    assert_eq!(clean.decision, Decision::None);
}

#[tokio::test]
async fn a_refusal_beats_a_question_and_a_question_beats_nothing_and_an_allow_changes_nothing() {
    let m = Machine::new(true);
    let ask = m.script("destructive-command-guard", r#"cat >/dev/null; echo '{"hookSpecificOutput":{"permissionDecision":"ask","permissionDecisionReason":"really?"}}'"#);
    let deny = m.script("shell-content-write-guard", "cat >/dev/null; echo 'no shell writes' >&2; exit 2");
    let allow = m.script("dev-server-guard", r#"cat >/dev/null; echo '{"hookSpecificOutput":{"permissionDecision":"allow"}}'"#);
    let both = m.rules(&[("PreToolUse", Some("Bash"), ask.clone()), ("PreToolUse", Some("Bash"), deny)]);
    assert_eq!(denied(&both.pre_tool("Bash", &json!({"command": "ls"}), "c1").await.decision), "no shell writes");
    let asks = m.rules(&[("PreToolUse", Some("Bash"), ask)]);
    assert_eq!(asks.pre_tool("Bash", &json!({"command": "ls"}), "c1").await.decision, Decision::Ask("really?".into()));
    let allows = m.rules(&[("PreToolUse", Some("Bash"), allow)]);
    assert_eq!(allows.pre_tool("Bash", &json!({"command": "ls"}), "c1").await.decision, Decision::None);
}

#[tokio::test]
async fn a_rule_this_chat_cannot_check_is_said_once_not_every_call() {
    let m = Machine::new(true);
    let pr = m.script("pr-guard", "cat > got.json; exit 2");
    let rules = m.rules(&[("PreToolUse", Some("Bash"), pr)]);
    let first = rules.pre_tool("Bash", &json!({"command": "gh pr create"}), "c1").await;
    assert_eq!(first.decision, Decision::None, "a Warn rule lets the call go ahead");
    assert_eq!(first.notes.len(), 1, "{:?}", first.notes);
    assert!(first.notes[0].contains("pr-guard"), "{:?}", first.notes);
    let second = rules.pre_tool("Bash", &json!({"command": "gh pr create"}), "c2").await;
    assert!(second.notes.is_empty(), "said once per chat: {:?}", second.notes);
    assert!(!m.has_out("got.json"), "a hook that cannot run is never run");
}

#[tokio::test]
async fn a_rule_that_needs_a_claude_home_runs_with_one_and_warns_without() {
    for with_home in [true, false] {
        let m = Machine::new(with_home);
        let guard = m.script("commit-guard", "cat > got.json; echo 'raw commit' >&2; exit 2");
        let rules = m.rules(&[("PreToolUse", Some("Bash"), guard)]);
        let o = rules.pre_tool("Bash", &json!({"command": "git commit -m x"}), "c1").await;
        if with_home {
            assert_eq!(denied(&o.decision), "raw commit");
        } else {
            assert_eq!(o.decision, Decision::None);
            assert!(o.notes.iter().any(|n| n.contains("commit-guard")), "{:?}", o.notes);
            assert!(!m.has_out("got.json"));
        }
    }
}

#[tokio::test]
async fn deny_tool_refuses_the_tool_when_its_guard_cannot_run_and_skip_says_nothing() {
    let m = Machine::new(true);
    let pr = m.script("pr-guard", "exit 0");
    let agent = m.script("agent-todo-write-guard", "cat > got.json; exit 2");
    let mut rules = m.rules(&[("PreToolUse", Some("Bash"), pr), ("PreToolUse", Some("Bash"), agent)]);
    rules.set_unsupported("pr-guard", Unsupported::DenyTool);
    let o = rules.pre_tool("Bash", &json!({"command": "gh pr create"}), "c1").await;
    assert!(denied(&o.decision).contains("pr-guard (PreToolUse) cannot be checked in this chat"), "{:?}", o.decision);

    let m = Machine::new(true);
    let agent = m.script("agent-todo-write-guard", "cat > got.json; exit 2");
    let rules = m.rules(&[("PreToolUse", Some("Bash"), agent)]);
    let o = rules.pre_tool("Bash", &json!({}), "c1").await;
    assert_eq!((o.decision, o.notes.len()), (Decision::None, 0), "a Claude-only hook is skipped without a word");
    assert!(!m.has_out("got.json"));
}

#[tokio::test]
async fn an_after_tool_hook_sees_the_input_and_the_output_of_a_call_that_ran_and_only_that_one() {
    let m = Machine::new(true);
    let post = m.script("testing-floor-flag", "cat > post.json");
    let rules = m.rules(&[("PostToolUse", Some("Edit|Write"), post)]);
    rules.pre_tool("Edit", &json!({"file_path": "src/a.rs"}), "c1").await;
    rules.pre_tool("Edit", &json!({"file_path": "src/b.rs"}), "c2").await;
    rules.forget_call("c2");
    rules.post_tool("c2", "never ran").await;
    assert!(!m.has_out("post.json"), "a call that was refused or cut off has no after-tool run");
    rules.post_tool("c1", "The file was updated.").await;
    let got = m.out("post.json");
    assert_eq!(got["hook_event_name"], "PostToolUse");
    assert_eq!((got["tool_name"].as_str(), got["tool_input"]["file_path"].as_str()), (Some("Edit"), Some("src/a.rs")));
    assert_eq!(got["tool_response"]["output"], "The file was updated.");
    rules.post_tool("c1", "again").await;
}

#[tokio::test]
async fn session_start_prompt_and_stop_hooks_feed_context_and_blocks() {
    let m = Machine::new(true);
    let start = m.script("lessons-index", "cat > start.json; echo 'lessons: be kind'");
    let prompt = m.script("flagged-skill-mention", r#"cat > prompt.json; echo '{"hookSpecificOutput":{"hookEventName":"UserPromptSubmit","additionalContext":"flagged: x"}}'"#);
    let stop = m.script("testing-floor-guard", r#"cat > stop.json; echo '{"decision":"block","reason":"run the checks"}'"#);
    let rules = m.rules(&[("SessionStart", None, start), ("UserPromptSubmit", None, prompt), ("Stop", None, stop)]);

    assert_eq!(rules.session_start().await.as_deref(), Some("lessons: be kind"));
    assert_eq!(m.out("start.json")["source"], "startup");
    assert_eq!(rules.prompt_context("do the thing").await.as_deref(), Some("flagged: x"));
    assert_eq!(m.out("prompt.json")["prompt"], "do the thing");
    assert_eq!(rules.stop(false, "all done").await.as_deref(), Some("run the checks"));
    let got = m.out("stop.json");
    assert_eq!((got["stop_hook_active"].as_bool(), got["last_assistant_message"].as_str()), (Some(false), Some("all done")));
    rules.stop(true, "again").await;
    assert_eq!(m.out("stop.json")["stop_hook_active"], true, "the loop guard reaches the hook");
}

#[tokio::test]
async fn nothing_to_say_is_none_not_an_empty_context() {
    let m = Machine::new(true);
    let rules = m.rules(&[]);
    assert_eq!((rules.session_start().await, rules.prompt_context("x").await, rules.stop(false, "").await), (None, None, None));
}

// ---- the two generated texts --------------------------------------------------------------------

#[test]
fn the_rules_in_force_text_holds_the_remedy_of_every_hook_that_runs_and_none_that_does_not() {
    let with = Machine::new(true);
    let text = with.rules_of(&joes_settings(with.cfg.path())).rules_in_force();
    assert!(text.starts_with("# Rules in force"), "{text}");
    assert!(text.contains("Commit only through the commit skill (read "), "commit-guard runs here and its skill token is resolved: {text}");
    assert!(!text.contains("{{"), "no token is left in what the model reads: {text}");
    assert!(text.contains("Never write the em dash"), "{text}");
    assert_eq!(text.matches("Never write the em dash").count(), 1, "one line per distinct rule");
    let without = Machine::new(false);
    let none = without.rules_of(&joes_settings(without.cfg.path())).rules_in_force();
    assert!(!none.contains("Commit only through"), "commit-guard cannot run without a Claude home: {none}");
    let empty = Machine::new(false);
    assert_eq!(report::rules_in_force(&[], &Provides::harness(empty.home.path())), "");
}

#[test]
fn the_not_enforced_list_names_every_hook_that_cannot_run_and_each_reason() {
    let m = Machine::new(false);
    let entries = m.imported(&joes_settings(m.cfg.path()));
    let p = Provides::harness(m.home.path());
    let text = report::not_enforced(&entries, &p);    for e in entries.iter().filter(|e| !e.runs_on(&p)) {
        assert!(text.contains(&format!("`{}`", e.label())), "{} is missing from the list:\n{text}", e.label());
    }
    for e in entries.iter().filter(|e| e.runs_on(&p)) {
        let weaker = e.degraded.is_some();
        assert_eq!(text.contains(&format!("`{}`", e.label())), weaker, "{}: a runnable hook is listed only when it runs weaker", e.label());
    }
    assert!(text.contains("needs a dispatched subagent"), "{text}");
    assert!(text.contains("needs the Claude Code home folder"), "{text}");
    assert!(text.contains("pipes needs updatedInput"), "a degraded hook says how: {text}");
}

#[test]
fn a_chat_opens_the_hub_and_writes_its_generated_files_into_it() {
    let m = Machine::new(true);
    // One hook to import: a settings.json with no hooks imports nothing and leaves the hub unfrozen.
    let guard = m.script("x-guard", "exit 0");
    let rules = m.rules(&[("Stop", None, guard)]);
    let hub = m.hub.path();
    assert!(std::fs::read_to_string(hub.join("hooks").join("scripts").join("no-push.py")).unwrap().contains("git push is refused"));
    assert_eq!(std::fs::read_to_string(hub.join("NOT-ENFORCED.antigravity.md")).unwrap(), rules.not_enforced());
    assert!(hub.join("hooks").join("hooks.json").is_file() && hub.join("hub.json").is_file());
    assert!(rules.entries().iter().any(|e| e.id == "no-push"), "the hub's own refusal is always in the list");
    assert!(!m.cfg.path().join("harness-hooks").exists(), "nothing is written beside the account any more");
}

// ---- no-push ------------------------------------------------------------------------------------

#[tokio::test]
async fn a_git_push_is_refused_in_every_form_and_nothing_else_is() {
    let m = Machine::new(false);
    let rules = m.load();
    let refused = [
        "git push",
        "git push origin master",
        "git -C ../other push",
        "git -c user.name=x push --force",
        "cd src && git push",
        "git status; git push",
        "git.exe push",
        "Git.exe push origin master",
        "GIT push",
        "/usr/bin/git push",
        "bash -c 'git push origin x'",
        "powershell -Command \"git push\"",
        "FOO=1 git --no-pager push",
        "git \"push\" origin master",
        "git --git-dir ../x/.git push",
        "git --work-tree p --no-pager push origin",
    ];
    for command in refused {
        for tool in ["Bash", "PowerShell"] {
            let o = rules.pre_tool(tool, &json!({"command": command}), "c").await;
            let Decision::Deny(why) = &o.decision else { panic!("{tool}: {command} was not refused: {:?}", o.decision) };
            assert!(why.contains("git push is refused"), "{tool}: {command}: {why}");
            assert!(o.remedies.iter().any(|r| *r == m.told(NO_PUSH_REMEDY)), "{command}");
        }
    }
    // A long run of global flags that never reaches `push` must fail the pattern in linear
    // time: with overlapping alternatives it backtracked exponentially and froze the hook.
    let long_flags = format!("git {} status", (0..60).map(|i| format!("--flag-{i}")).collect::<Vec<_>>().join(" "));
    let fine = [
        "git status".to_string(),
        "git commit -m 'do not git push this'".to_string(),
        "git log --oneline -5".to_string(),
        "echo pushing the cart".to_string(),
        "git stash push -m x".to_string(),
        "pnpm run push-notes".to_string(),
        long_flags,
    ];
    for command in fine {
        let started = std::time::Instant::now();
        let o = rules.pre_tool("Bash", &json!({"command": command}), "c").await;
        assert_eq!(o.decision, Decision::None, "{command}");
        assert!(started.elapsed() < std::time::Duration::from_secs(5), "{command} took {:?}", started.elapsed());
    }
    let read = rules.pre_tool("Read", &json!({"command": "git push"}), "c").await;
    assert_eq!(read.decision, Decision::None, "only a shell tool is a push");
}

/// Without a script no push can be told apart, so the shim says so rather than pretending.
#[tokio::test]
async fn when_the_no_push_script_cannot_be_written_the_chat_says_the_rule_is_off() {
    let m = Machine::new(false);
    // A file where the scripts folder must go.
    std::fs::create_dir_all(m.hub.path()).unwrap();
    std::fs::write(m.hub.path().join("hooks"), "in the way").unwrap();
    let rules = m.load();
    let e = rules.entries().iter().find(|e| e.id == "no-push").unwrap();
    assert!(e.needs.contains(&Need::ScriptMissing));
    let o = rules.pre_tool("Bash", &json!({"command": "git push"}), "c").await;
    assert_eq!(o.decision, Decision::None);
    assert!(o.notes.iter().any(|n| n.contains("no-push")), "{:?}", o.notes);
}

#[test]
fn provides_of_a_claude_chat_covers_every_need_a_hook_can_name_but_the_importers_marks() {
    let all = [
        Need::AgentTool, Need::ToolSearch, Need::ScheduleTool, Need::UpdatedInput, Need::PostResultEdit, Need::CompactEvent,
        Need::NotificationEvent, Need::GroundCheck, Need::LiveToken, Need::ClaudeCodeOnly, Need::PostedByShim, Need::ClaudeHome,
    ];
    let claude = Provides::claude();
    assert!(all.iter().all(|n| claude.has(*n)));
    assert!(!claude.has(Need::ScriptMissing), "a missing script is never provided");
    let harness = Provides::harness(Machine::new(false).home.path());
    assert!(all.iter().all(|n| !harness.has(*n)));
}
