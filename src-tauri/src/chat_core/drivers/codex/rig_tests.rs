//! A fake app-server for the tests that open a thread or run a chat: a scenario file the lib test
//! binary replays (`client_tests::fake_server_child`), its log, and the steps every open needs.

use std::path::Path;
use std::sync::atomic::{AtomicU32, Ordering};

use serde_json::{json, Value};
use tempfile::TempDir;
use tokio::process::Command;

use super::env::CodexEnv;
use super::fake_server::{LOG_ENV, SCENARIO_ENV};

const FAKE_CHILD: &str = "chat_core::drivers::codex::client_tests::fake_server_child";

static SCENARIOS: AtomicU32 = AtomicU32::new(0);

/// A scenario file, a log, a config folder and a working folder, all temporary.
pub(crate) struct Rig {
    pub dir: TempDir,
    pub cfg: TempDir,
    pub cwd: TempDir,
}

impl Rig {
    pub fn new() -> Rig {
        Rig { dir: tempfile::tempdir().unwrap(), cfg: tempfile::tempdir().unwrap(), cwd: tempfile::tempdir().unwrap() }
    }

    pub fn log_path(&self) -> std::path::PathBuf {
        self.dir.path().join("log.jsonl")
    }

    /// An env whose server plays `steps`.
    pub fn env(&self, steps: Vec<Value>) -> CodexEnv {
        scenario_env(self.dir.path(), steps, self.cfg.path().to_path_buf(), self.cwd.path().to_path_buf())
    }

    /// Every request and notification the client sent, in order.
    pub fn sent(&self) -> Vec<Value> {
        self.lines().into_iter().filter(|m| m.get("method").is_some()).collect()
    }

    pub fn failures(&self) -> Vec<String> {
        self.lines().into_iter().filter_map(|m| m.get("failure").and_then(Value::as_str).map(str::to_string)).collect()
    }

    pub fn methods(&self) -> Vec<String> {
        self.sent().iter().filter_map(|m| m["method"].as_str().map(str::to_string)).collect()
    }

    fn lines(&self) -> Vec<Value> {
        std::fs::read_to_string(self.log_path())
            .unwrap_or_default()
            .lines()
            .filter_map(|l| serde_json::from_str::<Value>(l).ok())
            .collect()
    }

    /// The params of the one request of `method` the client sent.
    pub fn params_of(&self, method: &str) -> Value {
        let all: Vec<Value> = self.sent().into_iter().filter(|m| m["method"] == method).collect();
        assert_eq!(all.len(), 1, "{method} was sent {} times", all.len());
        all[0]["params"].clone()
    }
}

/// An env for `config_dir` and `cwd` whose server plays `steps` and logs into `dir/log.jsonl`.
pub(crate) fn scenario_env(dir: &Path, steps: Vec<Value>, config_dir: std::path::PathBuf, cwd: std::path::PathBuf) -> CodexEnv {
    let n = SCENARIOS.fetch_add(1, Ordering::Relaxed);
    let scenario = dir.join(format!("scenario-{n}.json"));
    std::fs::write(&scenario, json!({"steps": steps}).to_string()).unwrap();
    let log = dir.join("log.jsonl");
    CodexEnv::with_command(config_dir, cwd, Box::new(move || fake_command(&scenario, &log)))
}

fn fake_command(scenario: &Path, log: &Path) -> Command {
    let mut cmd = Command::new(std::env::current_exe().unwrap());
    cmd.args(["--exact", FAKE_CHILD, "--nocapture", "--test-threads=1"]).env(SCENARIO_ENV, scenario).env(LOG_ENV, log);
    cmd
}

pub(crate) fn init_steps() -> Vec<Value> {
    vec![json!({"expect": "initialize", "reply": {"userAgent": "fake"}}), json!({"expect": "initialized"})]
}

pub(crate) fn chatgpt_step() -> Value {
    json!({"expect": "account/read", "expect_params": {"refreshToken": false},
        "reply": {"account": {"type": "chatgpt", "email": "a@b.c", "planType": "plus"}, "requiresOpenaiAuth": true}})
}

/// A thread call the fake accepts only with the sandbox, after the account check.
pub(crate) fn thread_steps(method: &str, thread_id: &str) -> Vec<Value> {
    vec![
        chatgpt_step(),
        json!({"expect": method, "expect_params": {"sandbox": "workspace-write"}, "reply": {"thread": {"id": thread_id}}}),
    ]
}

/// The steps of a chat's open: initialize, the account check, a new thread.
pub(crate) fn open_steps(thread_id: &str) -> Vec<Value> {
    let mut steps = init_steps();
    steps.extend(thread_steps("thread/start", thread_id));
    steps
}

/// A `turn/start` the fake answers with turn `turn_id`, then plays `after`.
pub(crate) fn turn_steps(turn_id: &str, after: Vec<Value>) -> Value {
    json!({"expect": "turn/start", "expect_params": {"sandboxPolicy": {"type": "workspaceWrite"}},
        "reply": {"turn": {"id": turn_id, "status": "inProgress"}}, "after": after})
}

pub(crate) fn notify(method: &str, params: Value) -> Value {
    json!({"op": "notify", "method": method, "params": params})
}

pub(crate) fn turn_completed(turn_id: &str, status: &str) -> Value {
    notify("turn/completed", json!({"threadId": "thr-1", "turn": {"id": turn_id, "status": status, "items": []}}))
}

pub(crate) fn text_delta(item: &str, text: &str) -> Value {
    notify("item/agentMessage/delta", json!({"threadId": "thr-1", "turnId": "t1", "itemId": item, "delta": text}))
}
