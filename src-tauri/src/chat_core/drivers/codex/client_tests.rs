//! The app-server client against the fake app-server (the lib test binary re-run into
//! `fake_server_child`, so no Codex, Node or network), and the safety pins: every thread and
//! turn carries a policy and the workspace-write sandbox, and no method outside the allowed
//! list, no shell command and no policy that never asks is ever sent.

use std::path::Path;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};
use tempfile::TempDir;
use tokio::process::Command;
use tokio::sync::mpsc::UnboundedReceiver;

use super::client::{decline_all, AppServerClient, ApprovalFuture, ApprovalHandler, Notification, Timeouts};
use super::error::CodexErrorKind;
use super::fake_server::{self, LOG_ENV, SCENARIO_ENV};
use super::wire::{text_input, ApprovalDecision, ApprovalKind, ApprovalPolicy, ThreadParams, TurnParams, ALLOWED_METHODS};

const ME: &str = "chat_core::drivers::codex::client_tests";

/// Not a test of its own: the lib test binary spawned as the server runs the fake here and
/// exits.
#[test]
pub(crate) fn fake_server_child() {
    // `--exact` is on the child's argv only: a bare env check would otherwise exit the whole
    // test run from a thread if another test set the variable in the parent.
    if !std::env::args().any(|a| a == "--exact") {
        return;
    }
    if let Ok(path) = std::env::var(SCENARIO_ENV) {
        println!();
        std::process::exit(fake_server::run(&path));
    }
}

static SCENARIOS: AtomicU32 = AtomicU32::new(0);

struct Rig {
    dir: TempDir,
}

impl Rig {
    fn new() -> Rig {
        Rig { dir: tempfile::tempdir().unwrap() }
    }

    fn log_path(&self) -> std::path::PathBuf {
        self.dir.path().join("log.jsonl")
    }

    /// A server that answers `account/read` as a ChatGPT sign-in before every thread step, which
    /// is what the client now asks first.
    fn command(&self, steps: Vec<Value>) -> Command {
        self.command_raw(with_account_reads(steps))
    }

    fn command_raw(&self, steps: Vec<Value>) -> Command {
        let n = SCENARIOS.fetch_add(1, Ordering::Relaxed);
        let scenario = self.dir.path().join(format!("scenario-{n}.json"));
        std::fs::write(&scenario, json!({"steps": steps}).to_string()).unwrap();
        let mut cmd = Command::new(std::env::current_exe().unwrap());
        cmd.args(["--exact", &format!("{ME}::fake_server_child"), "--nocapture", "--test-threads=1"])
            .env(SCENARIO_ENV, &scenario)
            .env(LOG_ENV, self.log_path());
        cmd
    }

    fn start(&self, steps: Vec<Value>, handler: ApprovalHandler) -> (AppServerClient, UnboundedReceiver<Notification>) {
        self.start_with(self.command(steps), handler)
    }

    /// The scenario exactly as written: no `account/read` step is added.
    fn start_raw(&self, steps: Vec<Value>) -> (AppServerClient, UnboundedReceiver<Notification>) {
        self.start_with(self.command_raw(steps), decline_all())
    }

    fn start_with(&self, cmd: Command, handler: ApprovalHandler) -> (AppServerClient, UnboundedReceiver<Notification>) {
        let timeouts = Timeouts { request: Duration::from_secs(10) };
        AppServerClient::spawn(cmd, handler, timeouts).expect("the fake server starts")
    }

    /// Every message the fake read, in order, and every check it failed.
    fn log(&self) -> Vec<Value> {
        std::fs::read_to_string(self.log_path())
            .unwrap_or_default()
            .lines()
            .filter_map(|l| serde_json::from_str(l).ok())
            .collect()
    }

    /// The requests and notifications the client sent: lines with a method.
    fn sent(&self) -> Vec<Value> {
        self.log().into_iter().filter(|m| m.get("method").is_some()).collect()
    }

    fn methods(&self) -> Vec<String> {
        self.sent().iter().filter_map(|m| m["method"].as_str().map(str::to_string)).collect()
    }

    fn failures(&self) -> Vec<String> {
        self.log().iter().filter_map(|m| m.get("failure").and_then(Value::as_str).map(str::to_string)).collect()
    }

    /// The client's answers to server requests: lines with an id and no method.
    fn answers(&self) -> Vec<Value> {
        self.log().into_iter().filter(|m| m.get("method").is_none() && m.get("id").is_some()).collect()
    }

    async fn wait_answers(&self, n: usize) {
        for _ in 0..500 {
            if self.answers().len() >= n {
                return;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        panic!("the client sent {} answers, expected {n}: {:?}", self.answers().len(), self.log());
    }
}

fn account_step(account: Value) -> Value {
    json!({"expect": "account/read", "expect_params": {"refreshToken": false}, "reply": {"account": account, "requiresOpenaiAuth": true}})
}

fn chatgpt_step() -> Value {
    account_step(json!({"type": "chatgpt", "email": "a@b.c", "planType": "plus"}))
}

/// The scenario with a ChatGPT `account/read` step in front of every `thread/start` and
/// `thread/resume` step.
fn with_account_reads(steps: Vec<Value>) -> Vec<Value> {
    let mut out = Vec::new();
    for s in steps {
        if matches!(s["expect"].as_str(), Some("thread/start" | "thread/resume")) {
            out.push(chatgpt_step());
        }
        out.push(s);
    }
    out
}

fn init_steps() -> Vec<Value> {
    vec![json!({"expect": "initialize", "reply": {"userAgent": "fake"}}), json!({"expect": "initialized"})]
}

/// The step also demands the sandbox, so every test that uses it fails when the client leaves
/// it out (the fake answers an unmatched request `-32601`).
fn thread_step(method: &str) -> Value {
    json!({"expect": method, "expect_params": {"sandbox": "workspace-write"}, "reply": {"thread": {"id": "thr-1"}}})
}

fn turn_step() -> Value {
    json!({"expect": "turn/start", "expect_params": {"sandboxPolicy": {"type": "workspaceWrite"}},
        "reply": {"turn": {"id": "turn-1", "status": "inProgress"}}})
}

fn thread_params(cwd: &str) -> ThreadParams<'_> {
    ThreadParams { cwd, model: Some("gpt-x"), approval: ApprovalPolicy::OnRequest, ..Default::default() }
}

fn turn_params(cwd: &str) -> TurnParams<'_> {
    TurnParams { cwd, model: Some("gpt-x"), effort: Some("high"), approval: ApprovalPolicy::OnRequest }
}

fn handler(f: impl Fn(super::wire::ApprovalRequest) -> ApprovalDecision + Send + Sync + 'static) -> ApprovalHandler {
    Arc::new(move |req| {
        let d = f(req);
        Box::pin(async move { d })
    })
}

// ---- the handshake and the thread calls ---------------------------------------------------

#[tokio::test]
async fn initialize_is_followed_by_the_initialized_notification() {
    let rig = Rig::new();
    let mut steps = init_steps();
    steps.push(thread_step("thread/start"));
    let (client, _notes) = rig.start(steps, decline_all());
    client.initialize().await.unwrap();
    client.thread_start(&thread_params("/w")).await.unwrap();
    assert_eq!(rig.methods(), ["initialize", "initialized", "account/read", "thread/start"]);
    let init = &rig.sent()[0];
    assert_eq!(init["params"]["clientInfo"]["name"], "claude-conductor");
    assert!(rig.failures().is_empty(), "{:?}", rig.failures());
}

/// The fake answers `-32601` to a thread call that lacks the policy or the sandbox, so the call
/// succeeding is the proof.
#[tokio::test]
async fn a_thread_start_sends_the_policy_and_the_workspace_write_sandbox() {
    let rig = Rig::new();
    let steps = vec![json!({"expect": "thread/start",
        "expect_params": {"cwd": "/w", "model": "gpt-x", "approvalPolicy": "on-request", "sandbox": "workspace-write"},
        "reply": {"thread": {"id": "thr-7"}, "model": "gpt-x"}})];
    let (client, _n) = rig.start(steps, decline_all());
    let opened = client.thread_start(&thread_params("/w")).await.unwrap();
    assert_eq!(opened.thread_id, "thr-7");
    assert_eq!(opened.raw["model"], "gpt-x");
}

#[tokio::test]
async fn the_untrusted_policy_is_sent_as_given() {
    let rig = Rig::new();
    let steps = vec![json!({"expect": "thread/start", "expect_params": {"approvalPolicy": "untrusted", "sandbox": "workspace-write"},
        "reply": {"thread": {"id": "thr-1"}}})];
    let (client, _n) = rig.start(steps, decline_all());
    let p = ThreadParams { approval: ApprovalPolicy::Untrusted, ..thread_params("/w") };
    client.thread_start(&p).await.unwrap();
}

#[tokio::test]
async fn a_thread_resume_sends_the_policy_and_the_sandbox_again() {
    let rig = Rig::new();
    let steps = vec![json!({"expect": "thread/resume",
        "expect_params": {"threadId": "thr-9", "approvalPolicy": "on-request", "sandbox": "workspace-write"},
        "reply": {"thread": {"id": "thr-9"}}})];
    let (client, _n) = rig.start(steps, decline_all());
    assert_eq!(client.thread_resume("thr-9", &thread_params("/w")).await.unwrap().thread_id, "thr-9");
}

#[tokio::test]
async fn a_thread_reply_without_an_id_is_an_error_for_a_start_and_keeps_the_id_for_a_resume() {
    let rig = Rig::new();
    let steps = vec![json!({"expect": "thread/start", "reply": {}}), json!({"expect": "thread/resume", "reply": {}})];
    let (client, _n) = rig.start(steps, decline_all());
    let err = client.thread_start(&thread_params("/w")).await.unwrap_err();
    assert!(err.message.contains("names no thread"), "{err}");
    assert_eq!(client.thread_resume("thr-3", &thread_params("/w")).await.unwrap().thread_id, "thr-3");
}

#[tokio::test]
async fn an_error_reply_is_a_typed_error_and_an_overloaded_server_is_transient() {
    let rig = Rig::new();
    let steps = vec![
        json!({"expect": "thread/start", "error": {"code": -32001, "message": "Server overloaded; retry later"}}),
        json!({"expect": "thread/start", "error": {"code": -32603, "message": "boom"}}),
    ];
    let (client, _n) = rig.start(steps, decline_all());
    let a = client.thread_start(&thread_params("/w")).await.unwrap_err();
    assert_eq!((a.kind, a.code), (CodexErrorKind::Transient, Some(-32001)));
    let b = client.thread_start(&thread_params("/w")).await.unwrap_err();
    assert_eq!((b.kind, b.message.as_str()), (CodexErrorKind::Other, "boom"));
}

// ---- turns and notifications --------------------------------------------------------------

#[tokio::test]
async fn a_turn_start_sends_the_policy_and_the_sandbox_policy_and_returns_the_turn_id() {
    let rig = Rig::new();
    let steps = vec![json!({"expect": "turn/start",
        "expect_params": {"threadId": "thr-1", "input": [{"type": "text", "text": "hi"}], "cwd": "/w", "model": "gpt-x", "effort": "high",
            "approvalPolicy": "on-request", "sandboxPolicy": {"type": "workspaceWrite"}},
        "reply": {"turn": {"id": "turn-5"}}})];
    let (client, _n) = rig.start(steps, decline_all());
    let started = client.turn_start("thr-1", &[text_input("hi")], &turn_params("/w")).await.unwrap();
    assert_eq!(started.turn_id, "turn-5");
}

#[tokio::test]
async fn notifications_arrive_in_the_order_the_server_sent_them() {
    let rig = Rig::new();
    let n = |m: &str| json!({"op": "notify", "method": m, "params": {"threadId": "thr-1"}});
    let steps = vec![json!({"expect": "turn/start", "ops": [n("turn/started")], "reply": {"turn": {"id": "turn-1"}},
        "after": [n("item/agentMessage/delta"), n("turn/completed")]})];
    let (client, mut notes) = rig.start(steps, decline_all());
    client.turn_start("thr-1", &[text_input("go")], &turn_params("/w")).await.unwrap();
    let mut got = Vec::new();
    for _ in 0..3 {
        got.push(tokio::time::timeout(Duration::from_secs(10), notes.recv()).await.expect("a notification").unwrap().method);
    }
    assert_eq!(got, ["turn/started", "item/agentMessage/delta", "turn/completed"]);
}

#[tokio::test]
async fn a_line_that_is_not_json_is_skipped() {
    let rig = Rig::new();
    let steps = vec![json!({"expect": "thread/start", "ops": [{"op": "raw", "line": "WARN something on stdout"}], "reply": {"thread": {"id": "t"}}})];
    let (client, _n) = rig.start(steps, decline_all());
    assert_eq!(client.thread_start(&thread_params("/w")).await.unwrap().thread_id, "t");
}

// ---- approvals ------------------------------------------------------------------------------

fn approval_request(id: Value, method: &str, params: Value, expect: Value) -> Value {
    json!({"op": "request", "id": id, "method": method, "params": params, "expect_result": expect})
}

/// The three requests, each answered by kind, and a string id echoed back as a string.
#[tokio::test]
async fn the_three_approval_requests_reach_the_handler_and_are_answered_by_kind() {
    let rig = Rig::new();
    let ids = json!({"threadId": "thr-1", "turnId": "turn-1"});
    let with = |extra: Value| {
        let mut p = ids.clone();
        p.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        p
    };
    let steps = vec![
        json!({"expect": "turn/start", "reply": {"turn": {"id": "turn-1"}}, "after": [
            approval_request(json!(41), "item/commandExecution/requestApproval", with(json!({"itemId": "c1", "command": "ls"})), json!({"decision": "accept"})),
            approval_request(json!("srv-42"), "item/fileChange/requestApproval", with(json!({"itemId": "f1"})), json!({"decision": "decline"})),
            approval_request(json!(43), "item/permissions/requestApproval", with(json!({"itemId": "p1", "permissions": {"network": {"enabled": true}}})),
                json!({"permissions": {"network": {"enabled": true}}, "scope": "turn"})),
        ]}),
        json!({"expect": "thread/start", "reply": {"thread": {"id": "t"}}}),
    ];
    let seen = Arc::new(std::sync::Mutex::new(Vec::new()));
    let seen2 = seen.clone();
    let h = handler(move |req| {
        seen2.lock().unwrap().push((req.kind, req.item_id.clone(), req.thread_id.clone()));
        match req.kind {
            ApprovalKind::Command | ApprovalKind::Permissions => ApprovalDecision::Accept,
            ApprovalKind::FileChange => ApprovalDecision::Decline,
        }
    });
    let (client, _n) = rig.start(steps, h);
    client.turn_start("thr-1", &[text_input("go")], &turn_params("/w")).await.unwrap();
    rig.wait_answers(3).await;
    // The queue is empty again once the server read a later request: a sync point for the log.
    client.thread_start(&thread_params("/w")).await.unwrap();
    assert!(rig.failures().is_empty(), "{:?}", rig.failures());
    assert_eq!(
        *seen.lock().unwrap(),
        [
            (ApprovalKind::Command, "c1".to_string(), "thr-1".to_string()),
            (ApprovalKind::FileChange, "f1".to_string(), "thr-1".to_string()),
            (ApprovalKind::Permissions, "p1".to_string(), "thr-1".to_string()),
        ]
    );
    let answers = rig.answers();
    assert_eq!(answers[1]["id"], json!("srv-42"), "a string id is echoed back as a string");
    assert_eq!(answers[0]["result"], json!({"decision": "accept"}));
}

#[tokio::test]
async fn a_refused_permissions_request_grants_nothing() {
    let rig = Rig::new();
    let ask = json!({"op": "request", "id": 9, "method": "item/permissions/requestApproval",
        "params": {"threadId": "thr-1", "permissions": {"network": {"enabled": true}}}, "expect_result": {"scope": "turn"}});
    let steps = vec![json!({"expect": "turn/start", "reply": {"turn": {"id": "u"}}, "after": [ask]})];
    let (client, _n) = rig.start(steps, decline_all());
    client.turn_start("thr-1", &[text_input("go")], &turn_params("/w")).await.unwrap();
    rig.wait_answers(1).await;
    assert_eq!(rig.answers()[0]["result"], json!({"permissions": {}, "scope": "turn"}));
}

#[tokio::test]
async fn a_server_request_the_client_does_not_implement_is_answered_method_not_found() {
    let rig = Rig::new();
    let ask = json!({"op": "request", "id": 5, "method": "item/tool/call", "params": {}, "expect_error_code": -32601});
    let steps = vec![json!({"expect": "turn/start", "reply": {"turn": {"id": "u"}}, "after": [ask]}), thread_step("thread/start")];
    let (client, _n) = rig.start(steps, decline_all());
    client.turn_start("thr-1", &[text_input("go")], &turn_params("/w")).await.unwrap();
    rig.wait_answers(1).await;
    client.thread_start(&thread_params("/w")).await.unwrap();
    assert!(rig.failures().is_empty(), "{:?}", rig.failures());
}

#[tokio::test]
async fn a_panicking_handler_answers_cancel_instead_of_leaving_the_server_waiting() {
    let rig = Rig::new();
    let ask = approval_request(json!(3), "item/commandExecution/requestApproval", json!({"threadId": "thr-1"}), json!({"decision": "cancel"}));
    let steps = vec![json!({"expect": "turn/start", "reply": {"turn": {"id": "u"}}, "after": [ask]}), thread_step("thread/start")];
    let h: ApprovalHandler = Arc::new(|_req| -> ApprovalFuture { panic!("the card handler broke") });
    let (client, _n) = rig.start(steps, h);
    client.turn_start("thr-1", &[text_input("go")], &turn_params("/w")).await.unwrap();
    rig.wait_answers(1).await;
    client.thread_start(&thread_params("/w")).await.unwrap();
    assert!(rig.failures().is_empty(), "{:?}", rig.failures());
}

/// An interrupt answers the card still open `cancel`, so the server is never left waiting on a
/// card nobody can answer (the fake server is blocked on it, and answers the interrupt only
/// after the cancel arrives).
#[tokio::test]
async fn an_interrupt_cancels_the_card_that_is_still_open() {
    let rig = Rig::new();
    let ask = approval_request(json!(11), "item/commandExecution/requestApproval", json!({"threadId": "thr-1", "turnId": "turn-1"}), json!({"decision": "cancel"}));
    let steps = vec![
        json!({"expect": "turn/start", "reply": {"turn": {"id": "turn-1"}}, "after": [ask]}),
        json!({"expect": "turn/interrupt", "expect_params": {"threadId": "thr-1", "turnId": "turn-1"}, "reply": {}}),
    ];
    let (open_tx, mut open_rx) = tokio::sync::mpsc::unbounded_channel();
    let h: ApprovalHandler = Arc::new(move |_req| -> ApprovalFuture {
        let _ = open_tx.send(());
        Box::pin(std::future::pending::<ApprovalDecision>())
    });
    let (client, _n) = rig.start(steps, h);
    client.turn_start("thr-1", &[text_input("go")], &turn_params("/w")).await.unwrap();
    tokio::time::timeout(Duration::from_secs(10), open_rx.recv()).await.expect("the handler ran").unwrap();
    client.turn_interrupt("thr-1", "turn-1").await.unwrap();
    assert!(rig.failures().is_empty(), "{:?}", rig.failures());
    assert_eq!(rig.answers()[0]["result"], json!({"decision": "cancel"}));
    assert_eq!(rig.methods(), ["turn/start", "turn/interrupt"]);
}

#[tokio::test]
async fn an_interrupt_leaves_a_card_of_another_thread_open() {
    let rig = Rig::new();
    let ask = approval_request(json!(12), "item/commandExecution/requestApproval", json!({"threadId": "other"}), json!({"decision": "accept"}));
    let steps = vec![
        json!({"expect": "turn/start", "reply": {"turn": {"id": "turn-1"}}, "after": [ask]}),
        json!({"expect": "turn/interrupt", "reply": {}}),
    ];
    let (go_tx, go_rx) = tokio::sync::oneshot::channel::<()>();
    let go_rx = Arc::new(tokio::sync::Mutex::new(Some(go_rx)));
    let (open_tx, mut open_rx) = tokio::sync::mpsc::unbounded_channel();
    let h: ApprovalHandler = Arc::new(move |_req| -> ApprovalFuture {
        let _ = open_tx.send(());
        let go_rx = go_rx.clone();
        Box::pin(async move {
            if let Some(rx) = go_rx.lock().await.take() {
                let _ = rx.await;
            }
            ApprovalDecision::Accept
        })
    });
    let (client, _n) = rig.start(steps, h);
    client.turn_start("thr-1", &[text_input("go")], &turn_params("/w")).await.unwrap();
    open_rx.recv().await.unwrap();
    // The fake server is blocked on the card until it is answered, so the interrupt only
    // completes after the handler is let go. The handler is let go once the server has READ
    // the interrupt: the cancel marker was set before that request was written, so a card
    // the interrupt would cancel has been cancelled by then.
    let release = async {
        for _ in 0..500 {
            if rig.methods().iter().any(|m| m == "turn/interrupt") {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
        let _ = go_tx.send(());
    };
    let (interrupted, ()) = tokio::join!(client.turn_interrupt("thr-1", "turn-1"), release);
    interrupted.unwrap();
    rig.wait_answers(1).await;
    assert_eq!(rig.answers()[0]["result"], json!({"decision": "accept"}));
    assert!(rig.failures().is_empty(), "{:?}", rig.failures());
}

/// A card that names no thread cannot be matched to the interrupted one, so it is cancelled.
#[tokio::test]
async fn an_interrupt_cancels_a_card_that_names_no_thread() {
    let rig = Rig::new();
    let ask = approval_request(json!(13), "item/fileChange/requestApproval", json!({}), json!({"decision": "cancel"}));
    let steps = vec![
        json!({"expect": "turn/start", "reply": {"turn": {"id": "turn-1"}}, "after": [ask]}),
        json!({"expect": "turn/interrupt", "reply": {}}),
    ];
    let (open_tx, mut open_rx) = tokio::sync::mpsc::unbounded_channel();
    let h: ApprovalHandler = Arc::new(move |_req| -> ApprovalFuture {
        let _ = open_tx.send(());
        Box::pin(std::future::pending::<ApprovalDecision>())
    });
    let (client, _n) = rig.start(steps, h);
    client.turn_start("thr-1", &[text_input("go")], &turn_params("/w")).await.unwrap();
    open_rx.recv().await.unwrap();
    client.turn_interrupt("thr-1", "turn-1").await.unwrap();
    assert!(rig.failures().is_empty(), "{:?}", rig.failures());
}

struct DropFlag(tokio::sync::mpsc::UnboundedSender<()>);

impl Drop for DropFlag {
    fn drop(&mut self) {
        let _ = self.0.send(());
    }
}

/// The handler is the future that waits on a card in the window: when the server dies, it must
/// be dropped, not left running.
#[tokio::test]
async fn a_handler_still_waiting_is_dropped_when_the_server_dies() {
    let rig = Rig::new();
    let ask = json!({"op": "request", "id": 21, "method": "item/commandExecution/requestApproval", "params": {"threadId": "thr-1"}, "no_wait": true});
    let steps = vec![json!({"expect": "turn/start", "reply": {"turn": {"id": "turn-1"}},
        "after": [ask, {"op": "delay_ms", "ms": 400}, {"op": "die", "code": 3}]})];
    let (open_tx, mut open_rx) = tokio::sync::mpsc::unbounded_channel();
    let (dropped_tx, mut dropped_rx) = tokio::sync::mpsc::unbounded_channel();
    let h: ApprovalHandler = Arc::new(move |_req| -> ApprovalFuture {
        let _ = open_tx.send(());
        let flag = DropFlag(dropped_tx.clone());
        Box::pin(async move {
            let _flag = flag;
            std::future::pending::<ApprovalDecision>().await
        })
    });
    let (client, _n) = rig.start(steps, h);
    client.turn_start("thr-1", &[text_input("go")], &turn_params("/w")).await.unwrap();
    tokio::time::timeout(Duration::from_secs(10), open_rx.recv()).await.expect("the handler ran").unwrap();
    tokio::time::timeout(Duration::from_secs(10), dropped_rx.recv()).await.expect("the handler was dropped after the server died").unwrap();
    assert!(client.thread_start(&thread_params("/w")).await.is_err());
}

// ---- the server going away ------------------------------------------------------------------

#[tokio::test]
async fn a_server_that_dies_fails_the_pending_request_and_every_later_one_with_its_last_words() {
    let rig = Rig::new();
    let steps = vec![json!({"expect": "thread/start", "ops": [{"op": "stderr", "text": "error: bad config"}, {"op": "die", "code": 3}]})];
    let (client, _n) = rig.start(steps, decline_all());
    let err = client.thread_start(&thread_params("/w")).await.unwrap_err();
    assert_eq!(err.kind, CodexErrorKind::Died);
    assert!(err.message.contains("bad config"), "{err}");
    assert!(client.is_dead());
    let again = client.thread_start(&thread_params("/w")).await.unwrap_err();
    assert_eq!(again.kind, CodexErrorKind::Died);
}

#[tokio::test]
async fn a_request_the_server_never_answers_times_out() {
    let rig = Rig::new();
    let steps = vec![json!({"expect": "thread/start", "no_reply": true})];
    let timeouts = Timeouts { request: Duration::from_millis(300) };
    let (client, _n) = AppServerClient::spawn(rig.command(steps), decline_all(), timeouts).unwrap();
    let err = client.thread_start(&thread_params("/w")).await.unwrap_err();
    assert_eq!(err.kind, CodexErrorKind::Timeout);
    client.kill().await;
}

/// Only the top process is observable here; the tree kill itself (cmd, node, native) needs a real
/// `codex.cmd` and is part of the live proof.
#[tokio::test]
async fn a_client_dropped_with_a_running_server_ends_the_server() {
    let rig = Rig::new();
    let steps = vec![json!({"expect": "thread/start", "no_reply": true})];
    let (client, _n) = rig.start(steps, decline_all());
    let pid = client.server_pid().expect("the server runs");
    assert!(crate::util::process::pid_process_name(pid).is_some());
    drop(client);
    let mut gone = false;
    for _ in 0..50 {
        if crate::util::process::pid_process_name(pid).is_none() {
            gone = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    assert!(gone, "the server outlived its client");
}

#[test]
fn a_missing_binary_is_a_spawn_error() {
    let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    let _guard = rt.enter();
    let cmd = Command::new("cc-no-such-codex-binary-for-the-client-test");
    assert!(AppServerClient::spawn(cmd, decline_all(), Timeouts::default()).is_err());
}

// ---- the pins: what is never sent -----------------------------------------------------------

/// A whole session through every public method, then the log: each thread and turn request
/// carries a policy other than the one that never asks and the workspace-write sandbox, and
/// nothing but the allowed methods (and the `initialized` notification) ever left the client.
#[tokio::test]
async fn a_whole_session_sends_only_allowed_methods_and_every_thread_and_turn_carries_policy_and_sandbox() {
    let rig = Rig::new();
    let mut steps = init_steps();
    steps.extend([
        thread_step("thread/start"),
        thread_step("thread/resume"),
        turn_step(),
        turn_step(),
        json!({"expect": "turn/interrupt", "reply": {}}),
    ]);
    let (client, _n) = rig.start(steps, decline_all());
    client.initialize().await.unwrap();
    client.thread_start(&thread_params("/w")).await.unwrap();
    client.thread_resume("thr-1", &ThreadParams { approval: ApprovalPolicy::Untrusted, ..thread_params("/w") }).await.unwrap();
    client.turn_start("thr-1", &[text_input("a")], &turn_params("/w")).await.unwrap();
    client.turn_start("thr-1", &[text_input("b")], &TurnParams { approval: ApprovalPolicy::Untrusted, ..turn_params("/w") }).await.unwrap();
    client.turn_interrupt("thr-1", "turn-1").await.unwrap();

    assert!(rig.failures().is_empty(), "{:?}", rig.failures());
    let sent = rig.sent();
    assert_eq!(sent.len(), 9, "{sent:?}");
    let mut thread_and_turn = 0;
    for m in &sent {
        let method = m["method"].as_str().unwrap();
        assert!(method == "initialized" || ALLOWED_METHODS.contains(&method), "{method} is not allowed");
        assert!(!method.contains("shell") && !method.contains("Shell"), "{method} runs a command");
        let p = &m["params"];
        match method {
            "thread/start" | "thread/resume" => {
                thread_and_turn += 1;
                assert_eq!(p["sandbox"], "workspace-write", "{method}");
                assert!(["untrusted", "on-request"].contains(&p["approvalPolicy"].as_str().unwrap()), "{method}: {p}");
            }
            "turn/start" => {
                thread_and_turn += 1;
                assert_eq!(p["sandboxPolicy"], json!({"type": "workspaceWrite"}));
                assert!(["untrusted", "on-request"].contains(&p["approvalPolicy"].as_str().unwrap()), "{method}: {p}");
            }
            _ => {}
        }
    }
    assert_eq!(thread_and_turn, 4);
    let text = serde_json::to_string(&sent).unwrap();
    assert!(!text.contains(concat!("\"ne", "ver\"")), "a policy that never asks was sent: {text}");
}

/// The client refuses a method outside the list before it is written, so even a later caller
/// inside this module cannot reach the shell-command request.
#[tokio::test]
async fn a_method_outside_the_allowed_list_is_refused_and_never_written() {
    let rig = Rig::new();
    let steps = vec![thread_step("thread/start")];
    let (client, _n) = rig.start(steps, decline_all());
    for method in [concat!("thread/shell", "Command"), "turn/steer", "account/login/start", "fs/writeFile"] {
        let err = client.call_for_test(method, json!({"threadId": "thr-1", "command": "rm -rf /"})).await.unwrap_err();
        assert!(err.message.contains("does not send"), "{method}: {err}");
    }
    client.thread_start(&thread_params("/w")).await.unwrap();
    assert_eq!(rig.methods(), ["account/read", "thread/start"], "a refused method was written");
}

/// Even an allowed method is refused, unwritten, when its params lack the policy or the sandbox:
/// the typed methods always carry them, and nothing else can reach the wire.
#[tokio::test]
async fn a_thread_or_turn_request_without_the_policy_or_the_sandbox_is_refused_and_never_written() {
    let rig = Rig::new();
    let (client, _n) = rig.start(vec![thread_step("thread/start")], decline_all());
    let bare = json!({"cwd": "/w"});
    let open = json!({"cwd": "/w", "approvalPolicy": concat!("ne", "ver"), "sandbox": "workspace-write"});
    for (method, params) in [("thread/start", &bare), ("thread/resume", &bare), ("turn/start", &bare), ("thread/start", &open)] {
        let err = client.call_for_test(method, params.clone()).await.unwrap_err();
        assert!(err.message.contains("was refused"), "{method}: {err}");
    }
    client.thread_start(&thread_params("/w")).await.unwrap();
    assert_eq!(rig.methods(), ["account/read", "thread/start"], "a refused request was written");
}

// ---- the account gate: nothing runs on a login that is not the ChatGPT plan -----------------

/// The account is read before every thread call, resumes included, not once per client.
#[tokio::test]
async fn account_read_comes_before_every_thread_start_and_resume() {
    let rig = Rig::new();
    let steps = vec![thread_step("thread/start"), thread_step("thread/resume"), thread_step("thread/start")];
    let (client, _n) = rig.start(steps, decline_all());
    client.thread_start(&thread_params("/w")).await.unwrap();
    client.thread_resume("thr-1", &thread_params("/w")).await.unwrap();
    client.thread_start(&thread_params("/w")).await.unwrap();
    assert_eq!(rig.methods(), ["account/read", "thread/start", "account/read", "thread/resume", "account/read", "thread/start"]);
    assert!(rig.failures().is_empty(), "{:?}", rig.failures());
}

/// The reply of a ChatGPT sign-in is returned to the caller as the account.
#[tokio::test]
async fn account_read_returns_the_chatgpt_account_and_never_asks_for_a_refresh() {
    let rig = Rig::new();
    let (client, _n) = rig.start_raw(vec![chatgpt_step()]);
    let account = client.account_read().await.unwrap();
    assert_eq!((account.email.as_deref(), account.plan.as_deref()), (Some("a@b.c"), Some("plus")));
    assert_eq!(rig.sent()[0]["params"], json!({"refreshToken": false}));
}

/// Signed out, an API key, Bedrock, gcp and a type this client has never heard of: each refuses
/// with the auth kind, and the thread request behind it is never written.
#[tokio::test]
async fn a_thread_call_on_any_account_but_chatgpt_is_refused_and_the_thread_is_never_written() {
    for (what, account, said) in [
        ("signed out", Value::Null, "not signed in"),
        ("api key", json!({"type": "apiKey"}), "apiKey"),
        ("bedrock", json!({"type": "amazonBedrock"}), "amazonBedrock"),
        ("gcp", json!({"type": "gcp"}), "gcp"),
        ("a new type", json!({"type": "somethingNew"}), "somethingNew"),
        ("no type", json!({}), "unknown"),
    ] {
        let rig = Rig::new();
        // Only the two reads are scripted: a thread request that was written would be an
        // unmatched step, answered -32601 and listed in the log.
        let (client, _n) = rig.start_raw(vec![account_step(account.clone()), account_step(account)]);
        let a = client.thread_start(&thread_params("/w")).await.unwrap_err();
        assert_eq!(a.kind, CodexErrorKind::Auth, "{what}: {a}");
        assert!(a.message.contains(said), "{what}: {a}");
        let b = client.thread_resume("thr-1", &thread_params("/w")).await.unwrap_err();
        assert_eq!(b.kind, CodexErrorKind::Auth, "{what}: {b}");
        assert_eq!(rig.methods(), ["account/read", "account/read"], "{what}: a thread request was written");
    }
}

/// A server with no `account` key at all is as signed out as an explicit null.
#[tokio::test]
async fn a_reply_without_an_account_key_is_signed_out() {
    let rig = Rig::new();
    let (client, _n) = rig.start_raw(vec![json!({"expect": "account/read", "reply": {"requiresOpenaiAuth": true}}), thread_step("thread/start")]);
    let err = client.thread_start(&thread_params("/w")).await.unwrap_err();
    assert_eq!(err.kind, CodexErrorKind::Auth);
    assert_eq!(rig.methods(), ["account/read"]);
}

/// An `account/read` the server fails keeps that failure's own kind: it is not turned into a
/// pass, and the thread is not written.
#[tokio::test]
async fn an_account_read_that_fails_stops_the_thread_call() {
    let rig = Rig::new();
    let (client, _n) = rig.start_raw(vec![json!({"expect": "account/read", "error": {"code": -32603, "message": "boom"}}), thread_step("thread/start")]);
    let err = client.thread_start(&thread_params("/w")).await.unwrap_err();
    assert_eq!((err.kind, err.message.as_str()), (CodexErrorKind::Other, "boom"));
    assert_eq!(rig.methods(), ["account/read"]);
}

/// pc-2040: a dev run can read the wire. Both directions land in the named file, the server's
/// line byte for byte (a non-ASCII answer is the bytes it sent, not a decoded copy), and a
/// client with no log named writes none.
#[tokio::test]
async fn the_wire_log_holds_every_line_both_ways_and_the_servers_bytes_as_sent() {
    let rig = Rig::new();
    let wire = rig.dir.path().join("wire.log");
    let steps = vec![json!({"expect": "initialize", "reply": {"userAgent": "fake \u{2019}s"}}), json!({"expect": "initialized"})];
    let (client, _n) = AppServerClient::spawn_logged(rig.command_raw(steps), decline_all(), Timeouts { request: Duration::from_secs(10) }, Some(&wire)).unwrap();
    client.initialize().await.unwrap();
    // The `initialized` notification goes out after the reply is read.
    for _ in 0..100 {
        if std::fs::read_to_string(&wire).unwrap_or_default().contains("\"initialized\"") {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let text = std::fs::read_to_string(&wire).unwrap();
    let lines: Vec<&str> = text.lines().collect();
    assert!(lines.iter().any(|l| l.contains(" -> ") && l.contains("\"initialize\"")), "{text}");
    assert!(lines.iter().any(|l| l.contains(" <- ") && l.contains("fake \u{2019}s")), "the server's own bytes: {text}");
    assert!(lines.iter().any(|l| l.contains(" -> ") && l.contains("\"initialized\"")), "{text}");
}

#[test]
fn the_wire_log_is_off_unless_its_env_names_a_file() {
    let _guard = crate::util::env_lock();
    std::env::remove_var(super::client::WIRE_LOG_ENV);
    assert_eq!(super::client::wire_log_from_env(), None);
    std::env::set_var(super::client::WIRE_LOG_ENV, "");
    assert_eq!(super::client::wire_log_from_env(), None, "an empty value names nothing");
    // A client another test starts meanwhile writes here, never outside the test's own folder.
    let dir = tempfile::tempdir().unwrap();
    let named = dir.path().join("wire.log");
    std::env::set_var(super::client::WIRE_LOG_ENV, &named);
    assert_eq!(super::client::wire_log_from_env(), Some(named));
    std::env::remove_var(super::client::WIRE_LOG_ENV);
}

fn item_started(id: &str) -> Value {
    json!({"threadId": "t", "turnId": "u", "item": {"type": "fileChange", "id": id, "changes": [], "status": "inProgress"}})
}

/// pc-2042 item 4: at the cap the whole book was emptied, so the item an approval request was
/// about to name (the latest one) was gone too and the card showed only the folder.
#[test]
fn a_full_book_of_open_items_drops_the_oldest_and_keeps_the_latest() {
    use super::client::{OpenItems, MAX_OPEN_ITEMS};
    let mut open = OpenItems::default();
    for n in 0..MAX_OPEN_ITEMS {
        open.track("item/started", &item_started(&format!("i{n}")));
    }
    open.track("item/started", &item_started("latest"));
    assert!(open.get("latest").is_some());
    assert!(open.get(&format!("i{}", MAX_OPEN_ITEMS - 1)).is_some(), "the one before it is kept");
    assert!(open.get("i0").is_none(), "only the oldest went");
    open.track("item/completed", &json!({"item": {"id": "latest"}}));
    assert!(open.get("latest").is_none());
}

/// A patch that starts with no changes gets them in `item/fileChange/patchUpdated` (codex-cli
/// 0.180.0 schema), and the approval request after it carries them.
#[test]
fn a_patch_update_fills_in_the_changes_an_open_item_started_without() {
    use super::client::OpenItems;
    let mut open = OpenItems::default();
    open.track("item/started", &item_started("p1"));
    let changes = json!([{"path": "/w/a.txt", "kind": {"type": "add"}, "diff": "hi"}]);
    open.track("item/fileChange/patchUpdated", &json!({"threadId": "t", "turnId": "u", "itemId": "p1", "changes": changes}));
    assert_eq!(open.get("p1").unwrap()["changes"], changes);
    // An update for an item that is not open adds nothing.
    open.track("item/fileChange/patchUpdated", &json!({"itemId": "p9", "changes": changes}));
    assert!(open.get("p9").is_none());
}

/// The production files of the driver name no command-runner request, no policy that never
/// asks, no full-access sandbox and no metered credential.
#[test]
fn no_production_file_of_the_driver_names_a_shell_request_an_open_policy_or_a_metered_key() {
    let banned = [
        concat!("shell", "Command"),
        concat!("\"ne", "ver\""),
        concat!("danger", "-full-access"),
        concat!("danger", "FullAccess"),
        "apikey",
        "api_key",
        "openai_api_key",
    ];
    // Only these exact files are test code; a later production file may sit in a subfolder or
    // be named anything, and is scanned. The runtime gate (`check_pinned`) covers a value
    // built from pieces, which a text scan cannot see.
    const TEST_FILES: [&str; 4] = ["client_tests.rs", "wire_tests.rs", "fake_server.rs", "launch_tests.rs"];
    fn walk(dir: &Path, out: &mut Vec<std::path::PathBuf>) {
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                walk(&path, out);
            } else if path.extension().is_some_and(|e| e == "rs") {
                out.push(path);
            }
        }
    }
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("src").join("chat_core").join("drivers").join("codex");
    let mut files = Vec::new();
    walk(&dir, &mut files);
    let mut scanned = 0;
    for path in files {
        let name = path.file_name().unwrap().to_string_lossy().to_string();
        if TEST_FILES.contains(&name.as_str()) {
            continue;
        }
        scanned += 1;
        for (n, line) in std::fs::read_to_string(&path).unwrap().lines().enumerate() {
            if line.trim_start().starts_with("//") {
                continue;
            }
            for word in banned {
                assert!(!line.to_ascii_lowercase().contains(&word.to_ascii_lowercase()), "{}:{} names {word}: {line}", path.display(), n + 1);
            }
        }
    }
    assert!(scanned >= 4, "the scan found no sources: {scanned}");
}
