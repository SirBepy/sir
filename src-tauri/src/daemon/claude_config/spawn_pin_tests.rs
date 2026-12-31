//! Pin of what a Subscription (Claude) chat's spawn is made of: the `claude` argv,
//! the child env mutation and the `--settings` file, for a plain chat and for a
//! sub. Written before the Google (Harness) spawn existed, green on HEAD, so
//! "Claude chats run byte for byte as they did" is a test and not a promise: a
//! Harness change that bleeds into this path (an allowlist applied to every
//! chat, a flag added to the argv, a hook dropped from the settings) fails here.
//!
//! The expected values are written out in full on purpose. The two long prompt
//! texts (`TURN_STATUS_PROMPT`, `PRETRUSTED_TOOLS`) are referenced by name: they
//! are Claude-chat content that is edited on its own, and what this pin guards is
//! which flags carry them and in which order.

use std::path::Path;

use serde_json::{json, Value};

use super::args::TURN_STATUS_PROMPT;
use super::{endpoint_trim, PRETRUSTED_TOOLS};
use crate::accounts::env::SpawnEnv;

fn s(v: &[&str]) -> Vec<String> {
    v.iter().map(|x| x.to_string()).collect()
}

/// The five flags every chat starts with, then the session flags the caller names, then the common tail.
fn argv(session_flags: &[&str], disallowed: &str) -> Vec<String> {
    let mut a = s(&["-p", "--input-format=stream-json", "--output-format=stream-json", "--verbose", "--include-partial-messages"]);
    a.extend(s(session_flags));
    a.extend(s(&["--model", "opus", "--effort", "high", "--append-system-prompt"]));
    a.push(TURN_STATUS_PROMPT.to_string());
    a.extend(s(&["--disallowedTools", disallowed, "--allowedTools"]));
    a.push(PRETRUSTED_TOOLS.to_string());
    a
}

#[test]
fn a_claude_chats_argv_is_the_plain_one_for_a_new_chat_a_resume_and_a_fork() {
    // chat_args(resume_id, session_id, model, effort, fork, endpoint, is_sub)
    let new = endpoint_trim::chat_args(None, "sid", "opus", "high", false, false, false);
    assert_eq!(new, argv(&["--session-id", "sid"], "AskUserQuestion"));

    let resume = endpoint_trim::chat_args(Some("sid"), "sid", "opus", "high", false, false, false);
    assert_eq!(resume, argv(&["--resume", "sid"], "AskUserQuestion"));

    let fork = endpoint_trim::chat_args(Some("old"), "new", "opus", "high", true, false, false);
    assert_eq!(fork, argv(&["--resume", "old", "--fork-session", "--session-id", "new"], "AskUserQuestion"));
}

#[test]
fn a_claude_subs_argv_adds_only_the_three_denied_tools() {
    let sub = endpoint_trim::chat_args(None, "sid", "opus", "high", false, false, true);
    assert_eq!(sub, argv(&["--session-id", "sid"], "AskUserQuestion Workflow ScheduleWakeup ReportFindings"));
}

#[test]
fn a_claude_chats_child_env_is_the_config_dir_two_git_flags_and_the_three_scrubbed_vars() {
    let env = SpawnEnv::for_account(Path::new("/acct/.claude-x"));
    let set: Vec<(&str, &str)> = env.set.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
    assert_eq!(set, [("CLAUDE_CONFIG_DIR", "/acct/.claude-x"), ("GIT_TERMINAL_PROMPT", "0"), ("GCM_INTERACTIVE", "never")]);
    assert_eq!(env.unset, ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN"]);
}

/// A Claude chat inherits the daemon's whole env (its tools need the user's PATH, tokens and tool homes): only
/// the scrub list and the set list change it. Pinned because the Google chat's allowlist must never be applied here.
#[test]
fn a_claude_chat_keeps_the_rest_of_the_daemons_env() {
    let ambient: Vec<(String, String)> = [
        ("PATH", "/bin"),
        ("GH_TOKEN", "gh-secret"),
        ("CARGO_HOME", "/cargo"),
        ("GEMINI_API_KEY", "g-key"),
        ("OPENAI_API_KEY", "o-key"),
        ("ANTHROPIC_API_KEY", "sk-stray"),
        ("CLAUDE_CODE_OAUTH_TOKEN", "oat-stray"),
        ("CLAUDE_CONFIG_DIR", "/elsewhere"),
    ]
    .iter()
    .map(|(k, v)| (k.to_string(), v.to_string()))
    .collect();
    let eff = SpawnEnv::for_account(Path::new("/acct/.claude-x")).effective_env(ambient);
    let got: Vec<(&str, &str)> = eff.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
    assert_eq!(
        got,
        [
            ("CARGO_HOME", "/cargo"),
            ("CLAUDE_CONFIG_DIR", "/acct/.claude-x"),
            ("GCM_INTERACTIVE", "never"),
            ("GEMINI_API_KEY", "g-key"),
            ("GH_TOKEN", "gh-secret"),
            ("GIT_TERMINAL_PROMPT", "0"),
            ("OPENAI_API_KEY", "o-key"),
            ("PATH", "/bin"),
        ]
    );
}

/// `write_hook_settings` as `spawn_session` calls it, with no skill scope, no brain: the file text and its parsed value.
fn written(sub: bool, answer_only: bool) -> (String, Value) {
    static CALLS: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
    let turn = format!("spawn-pin-{}-{}", std::process::id(), CALLS.fetch_add(1, std::sync::atomic::Ordering::SeqCst));
    let path = super::write_hook_settings(&turn, "pin-chat", serde_json::Map::new(), sub, answer_only, false, false).expect("settings file written");
    let text = std::fs::read_to_string(&path).unwrap();
    let _ = std::fs::remove_file(&path);
    let v = serde_json::from_str(&text).unwrap();
    (text, v)
}

fn curl(max_time: u32, connect: u32, retry: &str, port: u16, path: &str) -> String {
    format!(
        "curl -s --connect-timeout {connect} --max-time {max_time}{retry} -X POST -H \"Content-Type: application/json\" --data-binary @- {url}",
        url = if path.contains('?') { format!("\"http://127.0.0.1:{port}{path}\"") } else { format!("http://127.0.0.1:{port}{path}") }
    )
}

/// What the settings file of a plain Claude chat holds, spelled out by hand.
fn expected_settings(port: u16, sub: bool, answer_only: bool) -> Value {
    let mut pre = vec![
        json!({"matcher": "AskUserQuestion", "hooks": [{"type": "command", "timeout": 3660,
            "command": curl(3660, 10, " --retry 2 --retry-delay 1", port, "/hooks/ask-question")}]}),
        json!({"matcher": "Bash", "hooks": [{"type": "command", "if": "Bash(git *)", "timeout": 140,
            "command": curl(130, 10, " --retry 1 --retry-delay 1", port, "/hooks/commit-lock-request")}]}),
    ];
    if sub {
        let (matcher, command) = if answer_only {
            (
                "*",
                format!(
                    "{} || {{ echo \"The tool guard could not be reached, so this call is refused.\" >&2; exit 2; }}",
                    curl(10, 5, "", port, "/hooks/sub-write-guard").replacen("curl -s ", "curl -sf ", 1)
                ),
            )
        } else {
            ("Edit|Write|NotebookEdit|MultiEdit|Bash|PowerShell|Monitor", curl(10, 5, "", port, "/hooks/sub-write-guard"))
        };
        pre.push(json!({"matcher": matcher, "hooks": [{"type": "command", "timeout": 15, "command": command}]}));
    }
    json!({
        "bashOutputMaxChars": 12000,
        "env": {"CC_PROVENANCE_URL": format!("http://127.0.0.1:{port}/hooks/provenance?session_id=pin-chat")},
        "hooks": {
            "UserPromptSubmit": [{"hooks": [{"type": "command", "timeout": 20,
                "command": curl(15, 5, "", port, "/hooks/prompt-submit?session_id=pin-chat")}]}],
            "PreToolUse": pre,
            "PostToolUse": [{"matcher": "Bash", "hooks": [{"type": "command", "if": "Bash(git *)", "timeout": 15,
                "command": curl(10, 10, "", port, "/hooks/commit-lock-release")}]}],
            "PostToolBatch": [{"hooks": [{"type": "command", "timeout": 10,
                "command": curl(8, 3, "", port, "/hooks/tool-batch?session_id=pin-chat")}]}],
            "SubagentStart": [{"hooks": [{"type": "command", "timeout": 8,
                "command": curl(5, 3, "", port, "/hooks/subagent-start?session_id=pin-chat")}]}],
            "SubagentStop": [{"hooks": [{"type": "command", "timeout": 8,
                "command": curl(5, 3, "", port, "/hooks/subagent-stop?session_id=pin-chat")}]}],
        }
    })
}

#[test]
fn a_claude_chats_settings_file_is_the_hook_set_byte_for_byte_for_a_plain_chat_a_sub_and_an_answer_round() {
    // A data folder of its own, held under the shared env lock so the port file the hooks name is stable.
    let _data = crate::daemon::subchats::TempDataDir::new();
    let port = super::daemon_hook_port();
    for (sub, answer_only) in [(false, false), (true, false), (true, true)] {
        let (text, value) = written(sub, answer_only);
        let expected = expected_settings(port, sub, answer_only);
        assert_eq!(value, expected, "sub={sub} answer_only={answer_only}");
        assert_eq!(text, serde_json::to_string(&expected).unwrap(), "the file text, sub={sub} answer_only={answer_only}");
    }
}

/// The shell Claude Code runs a hook command in: Git for Windows' bash on Windows, `sh` elsewhere.
fn hook_shell() -> Option<std::path::PathBuf> {
    #[cfg(windows)]
    let candidates: Vec<std::path::PathBuf> = std::env::var_os("CLAUDE_CODE_GIT_BASH_PATH")
        .map(std::path::PathBuf::from)
        .into_iter()
        .chain(["C:\\Program Files\\Git\\bin\\bash.exe", "C:\\Program Files (x86)\\Git\\bin\\bash.exe"].map(std::path::PathBuf::from))
        .collect();
    #[cfg(not(windows))]
    let candidates = vec![std::path::PathBuf::from("/bin/sh")];
    candidates.into_iter().find(|p| p.is_file())
}

/// One HTTP answer, `status` and `body`, to the first request on a fresh loopback port.
fn answer_once(status: &'static str, body: &'static str) -> u16 {
    use std::io::{Read, Write};
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    std::thread::spawn(move || {
        if let Ok((mut conn, _)) = listener.accept() {
            let mut buf = [0u8; 4096];
            let _ = conn.read(&mut buf);
            let reply = format!("HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
            let _ = conn.write_all(reply.as_bytes());
        }
    });
    port
}

/// A locked sub's every-tool guard is the only thing holding it to its tool list, so a guard that
/// cannot be asked must refuse the call: exit 2 is the CLI's refusal, any other failed exit is a
/// non-blocking hook error after which the call runs.
#[test]
fn a_locked_subs_guard_refuses_the_call_when_the_daemon_does_not_answer() {
    let _data = crate::daemon::subchats::TempDataDir::new();
    let port = super::daemon_hook_port();
    let (_, settings) = written(true, true);
    let command = settings["hooks"]["PreToolUse"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["matcher"] == "*")
        .and_then(|e| e["hooks"][0]["command"].as_str())
        .expect("the every-tool guard")
        .to_string();
    let Some(shell) = hook_shell() else {
        eprintln!("no POSIX shell on this machine, skipping");
        return;
    };
    let run = |to: u16| {
        let out = std::process::Command::new(&shell)
            .arg("-c")
            .arg(command.replace(&format!("127.0.0.1:{port}/"), &format!("127.0.0.1:{to}/")))
            .stdin(std::process::Stdio::null())
            .output()
            .unwrap();
        (out.status.code(), String::from_utf8_lossy(&out.stdout).into_owned(), String::from_utf8_lossy(&out.stderr).into_owned())
    };
    let closed = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    let (code, _, err) = run(closed);
    assert_eq!(code, Some(2), "nobody listening: {err}");
    assert!(err.contains("could not be reached"), "{err}");
    let (code, _, err) = run(answer_once("500 Internal Server Error", "oops"));
    assert_eq!(code, Some(2), "an error page: {err}");
    // The guard's own answer passes through as it was.
    let (code, out, err) = run(answer_once("200 OK", "{}"));
    assert_eq!((code, out.trim()), (Some(0), "{}"), "{err}");
}
