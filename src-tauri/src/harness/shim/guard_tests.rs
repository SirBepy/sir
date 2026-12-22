//! The subscription-only guard as the shim applies it: a refusal ends the chat
//! before `agy` exists, and no production file of the Harness adapter names a
//! metered auth method or endpoint.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::Value;
use tokio::process::Command;

use super::args::ShimArgs;
use super::out_stream::Out;
use super::{run_guarded, ShimEnv};
use crate::harness::acp::Timeouts;

#[derive(Clone)]
struct Buf(Arc<Mutex<Vec<u8>>>);

impl std::io::Write for Buf {
    fn write(&mut self, b: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(b);
        Ok(b.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

fn env_with(agent: Box<dyn Fn() -> Command + Send + Sync>) -> ShimEnv {
    let dir = tempfile::tempdir().unwrap().keep();
    ShimEnv {
        config_dir: dir.clone(),
        cwd: dir.clone(),
        hub_dir: dir.join("hub"),
        home: dir,
        agent,
        timeouts: Timeouts { setup: Duration::from_secs(5), cancel: Duration::from_secs(2) },
        daemon_port: Arc::new(|| None),
        cc_session_id: None,
        own_env: Vec::new(),
        is_sub: false,
    }
}

async fn run_with(guard: Result<(), String>, agent: Box<dyn Fn() -> Command + Send + Sync>) -> (i32, Vec<Value>) {
    let buf = Buf(Arc::new(Mutex::new(Vec::new())));
    let args = ShimArgs { session_id: Some("sess-g".into()), model: Some("m".into()), ..Default::default() };
    let code = run_guarded(args, env_with(agent), tokio::io::BufReader::new(&b""[..]), Out::new(Box::new(buf.clone())), guard).await;
    let text = String::from_utf8(buf.0.lock().unwrap().clone()).unwrap();
    (code, text.lines().map(|l| serde_json::from_str(l).unwrap()).collect())
}

#[tokio::test]
async fn a_refused_guard_ends_the_chat_with_an_error_result_and_never_builds_the_agent() {
    let agent: Box<dyn Fn() -> Command + Send + Sync> = Box::new(|| panic!("agy must not be started after a refusal"));
    let (code, lines) = run_with(Err("settings route to a metered provider".into()), agent).await;
    assert_eq!(code, 1);
    assert_eq!(lines.len(), 2, "an init line, then the result: {lines:?}");
    assert_eq!(lines[0]["type"], "system");
    assert_eq!(lines[1]["type"], "result");
    assert_eq!(lines[1]["is_error"], true);
    assert_eq!(lines[1]["result"], "settings route to a metered provider");
}

#[tokio::test]
async fn a_passing_guard_goes_on_to_start_the_agent() {
    let started = Arc::new(Mutex::new(false));
    let flag = started.clone();
    let agent: Box<dyn Fn() -> Command + Send + Sync> = Box::new(move || {
        *flag.lock().unwrap() = true;
        Command::new("cc-no-such-agy-binary-for-the-guard-test")
    });
    let (code, lines) = run_with(Ok(()), agent).await;
    assert!(*started.lock().unwrap(), "the agent command was never built");
    assert_eq!(code, 1, "the missing binary ends the chat");
    assert!(lines.last().unwrap()["result"].as_str().unwrap().contains("Could not start Antigravity"), "{lines:?}");
}

/// Files of the adapter that ship (no test files, no fake agent), as (path, text).
fn production_sources() -> Vec<(PathBuf, String)> {
    fn walk(dir: &Path, out: &mut Vec<(PathBuf, String)>) {
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                walk(&path, out);
                continue;
            }
            let name = path.file_name().unwrap().to_string_lossy().to_string();
            // Exact test-file shapes only: a production file with "test" inside its name stays scanned.
            let is_test_file = name == "tests.rs" || name.ends_with("_tests.rs") || name == "fake_agent.rs";
            if path.extension().is_some_and(|e| e == "rs") && !is_test_file {
                let text = std::fs::read_to_string(&path).unwrap();
                out.push((path, text));
            }
        }
    }
    let mut out = Vec::new();
    walk(&Path::new(env!("CARGO_MANIFEST_DIR")).join("src").join("harness"), &mut out);
    out
}

/// The ACP client never calls `authenticate` and never names an API-key or Cloud auth
/// method, a key field or a custom endpoint: `agy` keeps the login it already has, and the
/// only auth method on this path is the Google plan's `oauth-personal` that `agy` picks itself.
#[test]
fn no_production_file_of_the_adapter_names_a_metered_auth_method_or_endpoint() {
    let banned = ["authenticate", "gemini-api-key", "agent-platform", "cloud_code_endpoint", "apiKey", "api_key", "vertex"];
    let files = production_sources();
    assert!(files.len() > 5, "the scan found no sources: {}", files.len());
    for (path, text) in &files {
        for (n, line) in text.lines().enumerate() {
            if line.trim_start().starts_with("//") {
                continue;
            }
            for word in banned {
                assert!(!line.to_ascii_lowercase().contains(&word.to_ascii_lowercase()), "{}:{} names {word}: {line}", path.display(), n + 1);
            }
        }
    }
}
