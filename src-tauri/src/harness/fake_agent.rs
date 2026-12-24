//! A scenario-driven fake ACP agent, so the client, the core driver and the spawn
//! branch are tested with no Node, no network and no `agy` (CI runs
//! `cargo test --lib` on Windows and macOS). It is NOT started by tests
//! directly: the daemon executables run it as `<exe> acp` when the env var
//! `CC_FAKE_ACP_SCENARIO` names a scenario file (see `harness::entry`), and
//! the lib tests re-run their own test binary into it.
//!
//! A scenario is JSON: `{"steps": [Step, ...]}`. Each step waits for the next
//! request or notification, which must be the step's `expect` method (an
//! unexpected request is answered `-32601` and the step stays current; an
//! unexpected notification is dropped). Then it runs the step's `ops` in
//! order and finally answers with `reply`, or `error`, or nothing for a
//! notification or `no_reply`. Blocking std I/O on purpose: it is a tiny
//! single-threaded server.
//!
//! ```json
//! {"steps": [
//!   {"expect": "initialize", "reply": {"protocolVersion": 1}},
//!   {"expect": "session/prompt", "expect_params": {"sessionId": "s1"},
//!    "ops": [{"op": "update", "update": {"sessionUpdate": "agent_message_chunk",
//!             "content": {"type": "text", "text": "hi"}}},
//!            {"op": "wait_for", "method": "session/cancel"},
//!            {"op": "die", "code": 3}],
//!    "reply": {"stopReason": "end_turn"}}
//! ]}
//! ```
//!
//! A step may also list `expect_absent` keys that the request's `params` must not carry.
//!
//! Ops: `update` (a `session/update` notification, sessionId copied from the
//! request), `permission` (a `session/request_permission` request with the
//! given `id`, string or number, `tool_call` and `options`; waits for the
//! answer and fails the step with error `-32099` when `expect_outcome` is not
//! a subset of the answer's result), `request` (any server request; checks
//! `expect_error_code`), `wait_for` (blocks until that notification arrives),
//! `delay_ms`, `stderr`, `raw` (a line sent as is, not JSON), `orphan` (start
//! a grandchild that keeps the stdout pipe open), `die` (exit with that code
//! at once).

use std::collections::VecDeque;
use std::io::{BufRead, Write};

use serde::Deserialize;
use serde_json::{json, Value};

use super::acp::wire::{error_line, notification_line, result_line};

const FAKE_SESSION: &str = "fake-session";
/// Exit code when the scenario file cannot be read or parsed.
pub const EXIT_BAD_SCENARIO: i32 = 2;
/// Exit code when stdin closed in the middle of an op.
pub const EXIT_UNEXPECTED_EOF: i32 = 4;

#[derive(Debug, Deserialize)]
struct Scenario {
    steps: Vec<Step>,
}

#[derive(Debug, Deserialize)]
#[serde(default)]
struct Step {
    expect: String,
    expect_params: Option<Value>,
    /// Top-level `params` keys the request must NOT carry (a step is skipped
    /// when one is present), for "this resume sent no `_meta`" checks.
    expect_absent: Vec<String>,
    ops: Vec<Op>,
    reply: Option<Value>,
    error: Option<Value>,
    no_reply: bool,
}

impl Default for Step {
    fn default() -> Self {
        Step { expect: String::new(), expect_params: None, expect_absent: Vec::new(), ops: Vec::new(), reply: None, error: None, no_reply: false }
    }
}

#[derive(Debug, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
enum Op {
    Update { update: Value },
    Permission {
        id: Value,
        #[serde(default)]
        tool_call: Value,
        #[serde(default)]
        options: Value,
        #[serde(default)]
        expect_outcome: Option<Value>,
    },
    Request {
        id: Value,
        method: String,
        #[serde(default)]
        params: Value,
        #[serde(default)]
        expect_error_code: Option<i64>,
    },
    WaitFor { method: String },
    DelayMs { ms: u64 },
    Stderr { text: String },
    Raw { line: String },
    /// Starts a grandchild that inherits stdout and keeps running, the way a
    /// launcher's helper process does. Put `die` after it: the agent is then
    /// gone while the pipe stays open, so only an exit watcher can notice.
    Orphan {
        command: Vec<String>,
        #[serde(default)]
        env: std::collections::HashMap<String, String>,
    },
    Die { code: i32 },
}

enum Flow {
    Continue,
    Exit(i32),
}

/// Run the scenario in `path` against stdin and stdout; returns the exit code.
pub fn run(path: &str) -> i32 {
    let scenario: Scenario = match std::fs::read_to_string(path)
        .map_err(|e| e.to_string())
        .and_then(|t| serde_json::from_str(&t).map_err(|e| e.to_string()))
    {
        Ok(s) => s,
        Err(e) => {
            eprintln!("fake acp agent: cannot load scenario {path}: {e}");
            return EXIT_BAD_SCENARIO;
        }
    };
    Agent { queue: VecDeque::new(), stdin: std::io::stdin().lock() }.serve(&scenario)
}

struct Agent<R: BufRead> {
    /// Messages read while waiting for something else, kept in arrival order.
    queue: VecDeque<Value>,
    stdin: R,
}

impl<R: BufRead> Agent<R> {
    fn serve(&mut self, scenario: &Scenario) -> i32 {
        let mut next = 0;
        while let Some(msg) = self.next_message() {
            let Some(method) = msg.get("method").and_then(Value::as_str).map(str::to_string) else { continue };
            let id = msg.get("id").cloned();
            let step = scenario.steps.get(next);
            let params = msg.get("params").cloned().unwrap_or(Value::Null);
            let params_ok = step.map_or(false, |s| {
                s.expect_params.as_ref().map_or(true, |e| subset(e, &params))
                    && s.expect_absent.iter().all(|k| params.get(k).is_none())
            });
            match step {
                Some(s) if s.expect == method && params_ok => {
                    next += 1;
                    if let Flow::Exit(code) = self.run_step(s, id, &params) {
                        return code;
                    }
                }
                _ => {
                    if let Some(id) = id {
                        let want = step.map_or("nothing more".to_string(), |s| s.expect.clone());
                        write_line(&error_line(&id, -32601, &format!("fake agent: unexpected {method} (expected {want})")));
                    }
                }
            }
        }
        0
    }

    fn run_step(&mut self, step: &Step, id: Option<Value>, params: &Value) -> Flow {
        let session = params.get("sessionId").and_then(Value::as_str).unwrap_or(FAKE_SESSION).to_string();
        let mut failure: Option<String> = None;
        for op in &step.ops {
            match op {
                Op::Update { update } => {
                    write_line(&notification_line("session/update", json!({"sessionId": session, "update": update})));
                }
                Op::Raw { line } => write_line(line),
                Op::Stderr { text } => eprintln!("{text}"),
                Op::DelayMs { ms } => std::thread::sleep(std::time::Duration::from_millis(*ms)),
                Op::Die { code } => return Flow::Exit(*code),
                Op::Orphan { command, env } => {
                    let Some((exe, args)) = command.split_first() else { continue };
                    let spawned = std::process::Command::new(exe)
                        .args(args)
                        .envs(env)
                        .env_remove(super::entry::FAKE_SCENARIO_ENV)
                        .stdin(std::process::Stdio::null())
                        .stderr(std::process::Stdio::null())
                        .spawn();
                    if let Err(e) = spawned {
                        failure.get_or_insert(format!("fake agent: orphan did not start: {e}"));
                    }
                }
                Op::WaitFor { method } => {
                    let want = method.clone();
                    if self.take_matching(|m| m.get("id").is_none() && m.get("method").and_then(Value::as_str) == Some(&want)).is_none() {
                        return Flow::Exit(EXIT_UNEXPECTED_EOF);
                    }
                }
                Op::Permission { id: rid, tool_call, options, expect_outcome } => {
                    let req = json!({"jsonrpc": "2.0", "id": rid, "method": "session/request_permission",
                        "params": {"sessionId": session, "toolCall": tool_call, "options": options}});
                    write_line(&req.to_string());
                    let Some(resp) = self.take_response(rid) else { return Flow::Exit(EXIT_UNEXPECTED_EOF) };
                    let result = resp.get("result").cloned().unwrap_or(Value::Null);
                    if let Some(want) = expect_outcome {
                        if !subset(want, &result) {
                            failure.get_or_insert(format!("fake agent: permission answered {result}, expected {want}"));
                        }
                    }
                }
                Op::Request { id: rid, method, params, expect_error_code } => {
                    let req = json!({"jsonrpc": "2.0", "id": rid, "method": method, "params": params});
                    write_line(&req.to_string());
                    let Some(resp) = self.take_response(rid) else { return Flow::Exit(EXIT_UNEXPECTED_EOF) };
                    let code = resp.pointer("/error/code").and_then(Value::as_i64);
                    if code != *expect_error_code {
                        failure.get_or_insert(format!("fake agent: {method} got error code {code:?}, expected {expect_error_code:?}"));
                    }
                }
            }
        }
        if let Some(id) = id {
            if let Some(msg) = failure {
                write_line(&error_line(&id, -32099, &msg));
            } else if let Some(err) = &step.error {
                let code = err.get("code").and_then(Value::as_i64).unwrap_or(-32603);
                let message = err.get("message").and_then(Value::as_str).unwrap_or("fake agent error");
                write_line(&error_line(&id, code, message));
            } else if !step.no_reply {
                write_line(&result_line(&id, step.reply.clone().unwrap_or_else(|| json!({}))));
            }
        }
        Flow::Continue
    }

    fn take_response(&mut self, id: &Value) -> Option<Value> {
        self.take_matching(|m| m.get("method").is_none() && m.get("id") == Some(id))
    }

    /// The first message, queued or newly read, that `pred` accepts; the
    /// others stay queued in order for the main loop.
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

    /// The next JSON line on stdin; a line that is not JSON is skipped.
    fn read_json(&mut self) -> Option<Value> {
        loop {
            let mut line = String::new();
            match self.stdin.read_line(&mut line) {
                Ok(0) | Err(_) => return None,
                Ok(_) => {}
            }
            if let Ok(v) = serde_json::from_str::<Value>(line.trim()) {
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

/// Every key of `want` is in `have` with a matching value (objects recurse,
/// arrays must match element by element, anything else must be equal).
pub fn subset(want: &Value, have: &Value) -> bool {
    match (want, have) {
        (Value::Object(w), Value::Object(h)) => w.iter().all(|(k, wv)| h.get(k).map_or(false, |hv| subset(wv, hv))),
        (Value::Array(w), Value::Array(h)) => w.len() == h.len() && w.iter().zip(h).all(|(a, b)| subset(a, b)),
        _ => want == have,
    }
}
