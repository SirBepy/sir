//! A scenario-driven fake `codex app-server`, so the client is tested with no Codex, no Node and
//! no network. Test-only: a test re-runs its own binary into [`run`] (see `client_tests`),
//! the way `harness::fake_agent` does for ACP, and the real dialect is spoken on the wire (no
//! `jsonrpc` header).
//!
//! A scenario is JSON: `{"steps": [Step, ...]}`. Each step waits for the next request or
//! notification, which must be the step's `expect` method (an unexpected request is answered
//! `-32601` and the step stays current). Then it runs `ops`, answers with `reply` or `error`
//! (nothing for a notification or `no_reply`), then runs `after`. Every message read is
//! appended to the file named by [`LOG_ENV`], and every check that fails is appended there as
//! `{"failure": ...}`, so a test can assert on what the client sent and that no check failed.
//!
//! Ops: `notify` (a server notification), `request` (a server request; waits for the answer and
//! fails the check when `expect_result` is not a subset of it, or `expect_error_code` differs;
//! `no_wait` skips the wait and the checks),
//! `wait_for` (blocks until that notification arrives), `delay_ms`, `stderr`, `raw` (a line
//! sent as is), `die` (exit with that code at once).

use std::collections::VecDeque;
use std::io::{BufRead, Write};

use serde::Deserialize;
use serde_json::{json, Value};

use super::wire::{error_line, result_line};
use crate::harness::fake_agent::subset;

pub const SCENARIO_ENV: &str = "CC_FAKE_CODEX_SCENARIO";
pub const LOG_ENV: &str = "CC_FAKE_CODEX_LOG";
const EXIT_BAD_SCENARIO: i32 = 2;
const EXIT_UNEXPECTED_EOF: i32 = 4;

#[derive(Debug, Deserialize)]
struct Scenario {
    steps: Vec<Step>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct Step {
    expect: String,
    expect_params: Option<Value>,
    ops: Vec<Op>,
    reply: Option<Value>,
    error: Option<Value>,
    no_reply: bool,
    after: Vec<Op>,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
enum Op {
    Notify {
        method: String,
        #[serde(default)]
        params: Value,
    },
    Request {
        id: Value,
        method: String,
        #[serde(default)]
        params: Value,
        #[serde(default)]
        expect_result: Option<Value>,
        #[serde(default)]
        expect_error_code: Option<i64>,
        /// Sends the request and goes on without waiting for the answer.
        #[serde(default)]
        no_wait: bool,
    },
    WaitFor { method: String },
    DelayMs { ms: u64 },
    Stderr { text: String },
    Raw { line: String },
    Die { code: i32 },
}

enum Flow {
    Continue,
    Exit(i32),
}

/// Runs the scenario in `path` against stdin and stdout; returns the exit code.
pub fn run(path: &str) -> i32 {
    let scenario: Scenario = match std::fs::read_to_string(path)
        .map_err(|e| e.to_string())
        .and_then(|t| serde_json::from_str(&t).map_err(|e| e.to_string()))
    {
        Ok(s) => s,
        Err(e) => {
            eprintln!("fake app-server: cannot load scenario {path}: {e}");
            return EXIT_BAD_SCENARIO;
        }
    };
    Server { queue: VecDeque::new(), stdin: std::io::stdin().lock() }.serve(&scenario)
}

struct Server<R: BufRead> {
    /// Messages read while waiting for something else, in arrival order.
    queue: VecDeque<Value>,
    stdin: R,
}

impl<R: BufRead> Server<R> {
    fn serve(&mut self, scenario: &Scenario) -> i32 {
        let mut next = 0;
        while let Some(msg) = self.next_message() {
            let Some(method) = msg.get("method").and_then(Value::as_str).map(str::to_string) else { continue };
            let id = msg.get("id").cloned();
            let params = msg.get("params").cloned().unwrap_or(Value::Null);
            let step = scenario.steps.get(next);
            let params_ok = step.is_some_and(|s| s.expect_params.as_ref().is_none_or(|e| subset(e, &params)));
            match step {
                Some(s) if s.expect == method && params_ok => {
                    next += 1;
                    if let Flow::Exit(code) = self.run_step(s, id) {
                        return code;
                    }
                }
                _ => {
                    let want = step.map_or("nothing more".to_string(), |s| s.expect.clone());
                    log(&json!({"failure": format!("unexpected {method} {params} (expected {want})")}));
                    if let Some(id) = id {
                        write_line(&error_line(&id, -32601, &format!("fake app-server: unexpected {method} (expected {want})")));
                    }
                }
            }
        }
        0
    }

    fn run_step(&mut self, step: &Step, id: Option<Value>) -> Flow {
        if let Flow::Exit(code) = self.run_ops(&step.ops) {
            return Flow::Exit(code);
        }
        if let Some(id) = id {
            if let Some(err) = &step.error {
                let code = err.get("code").and_then(Value::as_i64).unwrap_or(-32603);
                let message = err.get("message").and_then(Value::as_str).unwrap_or("fake app-server error");
                write_line(&error_line(&id, code, message));
            } else if !step.no_reply {
                write_line(&result_line(&id, step.reply.clone().unwrap_or_else(|| json!({}))));
            }
        }
        self.run_ops(&step.after)
    }

    fn run_ops(&mut self, ops: &[Op]) -> Flow {
        for op in ops {
            match op {
                Op::Notify { method, params } => write_line(&json!({"method": method, "params": params}).to_string()),
                Op::Raw { line } => write_line(line),
                Op::Stderr { text } => eprintln!("{text}"),
                Op::DelayMs { ms } => std::thread::sleep(std::time::Duration::from_millis(*ms)),
                Op::Die { code } => return Flow::Exit(*code),
                Op::WaitFor { method } => {
                    let want = method.clone();
                    if self.take_matching(|m| m.get("id").is_none() && m.get("method").and_then(Value::as_str) == Some(&want)).is_none() {
                        return Flow::Exit(EXIT_UNEXPECTED_EOF);
                    }
                }
                Op::Request { id, method, params, expect_result, expect_error_code, no_wait } => {
                    write_line(&json!({"id": id, "method": method, "params": params}).to_string());
                    if *no_wait {
                        continue;
                    }
                    let Some(resp) = self.take_matching(|m| m.get("method").is_none() && m.get("id") == Some(id)) else {
                        return Flow::Exit(EXIT_UNEXPECTED_EOF);
                    };
                    let result = resp.get("result").cloned().unwrap_or(Value::Null);
                    let code = resp.pointer("/error/code").and_then(Value::as_i64);
                    if code != *expect_error_code {
                        log(&json!({"failure": format!("{method} got error code {code:?}, expected {expect_error_code:?}")}));
                    }
                    if let Some(want) = expect_result {
                        if !subset(want, &result) {
                            log(&json!({"failure": format!("{method} was answered {result}, expected {want}")}));
                        }
                    }
                }
            }
        }
        Flow::Continue
    }

    /// The first message, queued or newly read, that `pred` accepts; the others stay queued in
    /// order for the main loop.
    fn take_matching(&mut self, pred: impl Fn(&Value) -> bool) -> Option<Value> {
        if let Some(pos) = self.queue.iter().position(&pred) {
            return self.queue.remove(pos);
        }
        loop {
            let m = self.read_json()?;
            if pred(&m) {
                return Some(m);
            }
            self.queue.push_back(m);
        }
    }

    fn next_message(&mut self) -> Option<Value> {
        self.queue.pop_front().or_else(|| self.read_json())
    }

    /// The next JSON line on stdin, logged; a line that is not JSON is skipped.
    fn read_json(&mut self) -> Option<Value> {
        loop {
            let mut line = String::new();
            match self.stdin.read_line(&mut line) {
                Ok(0) | Err(_) => return None,
                Ok(_) => {}
            }
            if let Ok(v) = serde_json::from_str::<Value>(line.trim()) {
                log(&v);
                return Some(v);
            }
        }
    }
}

fn write_line(line: &str) {
    let mut out = std::io::stdout().lock();
    let _ = writeln!(out, "{line}");
    let _ = out.flush();
}

fn log(v: &Value) {
    let Ok(path) = std::env::var(LOG_ENV) else { return };
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
        let _ = writeln!(f, "{v}");
    }
}
