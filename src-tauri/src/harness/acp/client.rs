//! Hand-rolled JSON-RPC 2.0 client for ACP over a child's stdio.
//!
//! One reader task sorts every stdout line (response, agent request, update
//! notification), one writer task owns stdin. Our ids are numbers; the agent's
//! ids are kept as received and echoed back with the same type (agy sends
//! strings). A permission request runs in its own task so the reader never
//! blocks on a card while a cancel or an update is waiting behind it.

use std::collections::{HashMap, VecDeque};
use std::future::Future;
use std::pin::Pin;
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, Weak};
use std::time::Duration;

use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, Command};
use tokio::sync::{mpsc, oneshot, watch};
use tokio::task::JoinHandle;

use super::errors::AcpError;
use super::wire::{
    error_line, notification_line, request_line, result_line, Incoming, InitializeResult, McpServer,
    PermissionKind, PermissionOutcome, PermissionRequest, PromptResult, SessionSetup, SessionUpdate, Update, ConfigOption,
};

const METHOD_NOT_FOUND: i64 = -32601;
/// Stderr lines kept for the "agent process ended" message.
const STDERR_TAIL_LINES: usize = 20;
/// How long the reader waits for the stderr pipe to drain once stdout closed,
/// so the death message carries the agent's last words.
const STDERR_DRAIN: Duration = Duration::from_millis(500);
/// How often the exit watcher checks the child.
const EXIT_POLL: Duration = Duration::from_millis(200);

pub type PermissionFuture = Pin<Box<dyn Future<Output = PermissionOutcome> + Send>>;
/// Answers a `session/request_permission`. `Selected` carries an option id the
/// request offered; the handler decides, the client never auto-answers.
pub type PermissionHandler = Arc<dyn Fn(PermissionRequest) -> PermissionFuture + Send + Sync>;

#[derive(Debug, Clone, Copy)]
pub struct Timeouts {
    /// `initialize`, `session/new`, `session/resume`, `session/load`.
    pub setup: Duration,
    /// How long a prompt may take to end after `cancel`, before it fails as
    /// timed out and the caller kills the process tree.
    pub cancel: Duration,
}

impl Default for Timeouts {
    fn default() -> Self {
        Self { setup: Duration::from_secs(90), cancel: Duration::from_secs(15) }
    }
}

type Reply = Result<Value, AcpError>;

struct State {
    pending: HashMap<u64, oneshot::Sender<Reply>>,
    /// Set once the agent is gone; every later request fails with it at once.
    dead: Option<AcpError>,
}

struct Inner {
    out_tx: mpsc::UnboundedSender<String>,
    state: Mutex<State>,
    next_id: AtomicU64,
    /// Set by `cancel` to (counter, session); a pending prompt of that session starts its 15 s clock.
    cancel_tx: watch::Sender<(u64, String)>,
    timeouts: Timeouts,
}

impl Inner {
    fn send(&self, line: String) {
        let _ = self.out_tx.send(line);
    }

    fn fail_all(&self, err: AcpError) {
        let pending = {
            let mut st = self.state.lock().unwrap();
            st.dead.get_or_insert_with(|| err.clone());
            std::mem::take(&mut st.pending)
        };
        for (_, tx) in pending {
            let _ = tx.send(Err(err.clone()));
        }
    }

    fn register(&self, method: &str, params: Value) -> Result<(u64, oneshot::Receiver<Reply>), AcpError> {
        let (tx, rx) = oneshot::channel();
        let id = self.next_id.fetch_add(1, Ordering::Relaxed) + 1;
        {
            let mut st = self.state.lock().unwrap();
            if let Some(dead) = &st.dead {
                return Err(dead.clone());
            }
            st.pending.insert(id, tx);
        }
        self.send(request_line(id, method, params));
        Ok((id, rx))
    }

    fn forget(&self, id: u64) {
        self.state.lock().unwrap().pending.remove(&id);
    }

    async fn finish(&self, id: u64, rx: oneshot::Receiver<Reply>, wait: Option<Duration>, what: &str) -> Reply {
        let outcome = match wait {
            Some(d) => match tokio::time::timeout(d, rx).await {
                Ok(r) => r,
                Err(_) => {
                    self.forget(id);
                    return Err(AcpError::timeout(what, d));
                }
            },
            None => rx.await,
        };
        outcome.unwrap_or_else(|_| Err(AcpError::died("agent connection dropped")))
    }
}

pub struct AcpClient {
    inner: Arc<Inner>,
    child: Arc<tokio::sync::Mutex<Child>>,
}

impl AcpClient {
    /// Spawn the agent from a ready-built command (the caller owns argv, env
    /// and cwd) and start talking to it. Returns the client and the stream of
    /// `session/update` notifications.
    pub fn spawn(
        mut cmd: Command,
        on_permission: PermissionHandler,
        timeouts: Timeouts,
    ) -> std::io::Result<(AcpClient, mpsc::UnboundedReceiver<SessionUpdate>)> {
        cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
        let mut child = cmd.spawn()?;
        let mut stdin = child.stdin.take().expect("stdin was piped");
        let stdout = child.stdout.take().expect("stdout was piped");
        let stderr = child.stderr.take().expect("stderr was piped");

        let (out_tx, mut out_rx) = mpsc::unbounded_channel::<String>();
        let (updates_tx, updates_rx) = mpsc::unbounded_channel();
        let (cancel_tx, _) = watch::channel((0u64, String::new()));
        let inner = Arc::new(Inner {
            out_tx,
            state: Mutex::new(State { pending: HashMap::new(), dead: None }),
            next_id: AtomicU64::new(0),
            cancel_tx,
            timeouts,
        });

        let tail = Arc::new(Mutex::new(VecDeque::<String>::new()));
        let stderr_task = tokio::spawn(drain_stderr(stderr, tail.clone()));

        let writer_inner = inner.clone();
        tokio::spawn(async move {
            while let Some(line) = out_rx.recv().await {
                let io = async {
                    stdin.write_all(line.as_bytes()).await?;
                    stdin.write_all(b"\n").await?;
                    stdin.flush().await
                };
                if let Err(e) = io.await {
                    writer_inner.fail_all(AcpError::died(format!("could not write to the agent: {e}")));
                    break;
                }
            }
        });

        tokio::spawn(read_loop(inner.clone(), stdout, updates_tx, on_permission, stderr_task, tail));

        let child = Arc::new(tokio::sync::Mutex::new(child));
        tokio::spawn(watch_exit(Arc::downgrade(&inner), Arc::downgrade(&child)));
        Ok((AcpClient { inner, child }, updates_rx))
    }

    /// Kill the agent process. The caller does this after a timeout.
    pub async fn kill(&self) {
        let mut child = self.child.lock().await;
        let _ = child.kill().await;
    }

    /// True once the agent's output closed.
    pub fn is_dead(&self) -> bool {
        self.inner.state.lock().unwrap().dead.is_some()
    }

    async fn call(&self, method: &str, params: Value, wait: Option<Duration>) -> Reply {
        let (id, rx) = self.inner.register(method, params)?;
        self.inner.finish(id, rx, wait, method).await
    }

    async fn call_typed<T: serde::de::DeserializeOwned>(&self, method: &str, params: Value, wait: Option<Duration>) -> Result<T, AcpError> {
        let v = self.call(method, params, wait).await?;
        serde_json::from_value(v).map_err(|e| AcpError::other(format!("{method}: unreadable result: {e}")))
    }

    pub async fn initialize(&self) -> Result<InitializeResult, AcpError> {
        let params = json!({
            "protocolVersion": 1,
            "clientCapabilities": {"fs": {"readTextFile": false, "writeTextFile": false}, "terminal": false},
            "clientInfo": {"name": "claude-conductor", "version": env!("CARGO_PKG_VERSION")},
        });
        self.call_typed("initialize", params, Some(self.inner.timeouts.setup)).await
    }

    pub async fn new_session(&self, cwd: &str, mcp: &[McpServer], meta: Option<Value>) -> Result<SessionSetup, AcpError> {
        let params = session_params(None, cwd, mcp, meta);
        self.call_typed("session/new", params, Some(self.inner.timeouts.setup)).await
    }

    /// Cheap resume: no replay of the history.
    pub async fn resume_session(&self, session_id: &str, cwd: &str, mcp: &[McpServer], meta: Option<Value>) -> Result<SessionSetup, AcpError> {
        let params = session_params(Some(session_id), cwd, mcp, meta);
        let mut setup: SessionSetup = self.call_typed("session/resume", params, Some(self.inner.timeouts.setup)).await?;
        if setup.session_id.is_empty() {
            setup.session_id = session_id.to_string();
        }
        Ok(setup)
    }

    /// Resume that replays the whole history as updates.
    pub async fn load_session(&self, session_id: &str, cwd: &str, mcp: &[McpServer], meta: Option<Value>) -> Result<SessionSetup, AcpError> {
        let params = session_params(Some(session_id), cwd, mcp, meta);
        let mut setup: SessionSetup = self.call_typed("session/load", params, Some(self.inner.timeouts.setup)).await?;
        if setup.session_id.is_empty() {
            setup.session_id = session_id.to_string();
        }
        Ok(setup)
    }

    /// Run one turn. No deadline of its own (a turn can run for minutes);
    /// `cancel` starts a `Timeouts::cancel` clock, and a dead agent ends it
    /// with `AcpErrorKind::Died`. Every update the agent sent before its
    /// reply is already on the update stream when this returns (the reader
    /// queues updates first), so a `try_recv` loop after it sees them all.
    /// Call `cancel` only while the prompt is running: one sent before
    /// `prompt` registers starts no clock.
    pub async fn prompt(&self, session_id: &str, text: &str) -> Result<PromptResult, AcpError> {
        self.prompt_blocks(session_id, vec![json!({"type": "text", "text": text})]).await
    }

    /// `prompt` with the ACP content blocks given (text and image blocks, S2c).
    pub async fn prompt_blocks(&self, session_id: &str, blocks: Vec<Value>) -> Result<PromptResult, AcpError> {
        let mut cancel_rx = self.inner.cancel_tx.subscribe();
        cancel_rx.borrow_and_update();
        let params = json!({"sessionId": session_id, "prompt": blocks});
        let (id, mut rx) = self.inner.register("session/prompt", params)?;
        let reply = loop {
            tokio::select! {
                r = &mut rx => break r.unwrap_or_else(|_| Err(AcpError::died("agent connection dropped"))),
                changed = cancel_rx.changed() => {
                    if changed.is_err() || cancel_rx.borrow_and_update().1 != session_id {
                        continue;
                    }
                    break self.inner.finish(id, rx, Some(self.inner.timeouts.cancel), "session/cancel").await;
                }
            }
        };
        serde_json::from_value(reply?).map_err(|e| AcpError::other(format!("session/prompt: unreadable result: {e}")))
    }

    /// Ask the agent to stop the running turn; the pending `prompt` then ends
    /// `cancelled`, or fails as timed out after `Timeouts::cancel`. One watch
    /// channel serves every session and keeps only the latest cancel, so two
    /// cancels for different sessions in the same instant can hide the first
    /// from its waiter: a client runs one session at a time (S1 is one chat
    /// per agent process), so that case is not handled.
    pub fn cancel(&self, session_id: &str) {
        self.inner.cancel_tx.send_modify(|v| *v = (v.0 + 1, session_id.to_string()));
        self.inner.send(notification_line("session/cancel", json!({"sessionId": session_id})));
    }

    /// Returns the full option list as the agent reports it after the change.
    pub async fn set_config_option(&self, session_id: &str, config_id: &str, value: &str) -> Result<Vec<ConfigOption>, AcpError> {
        let params = json!({"sessionId": session_id, "configId": config_id, "value": value});
        let setup: SessionSetup = self.call_typed("session/set_config_option", params, Some(self.inner.timeouts.setup)).await?;
        Ok(setup.config_options)
    }

    /// agy answers an empty result: read the mode back from `set_config_option`.
    pub async fn set_mode(&self, session_id: &str, mode_id: &str) -> Result<(), AcpError> {
        self.call("session/set_mode", json!({"sessionId": session_id, "modeId": mode_id}), Some(self.inner.timeouts.setup)).await.map(|_| ())
    }

    pub async fn close_session(&self, session_id: &str) -> Result<(), AcpError> {
        self.call("session/close", json!({"sessionId": session_id}), Some(self.inner.timeouts.setup)).await.map(|_| ())
    }
}

/// `_meta` that appends text to the session's system prompt (S1-0 check 3).
pub fn system_prompt_meta(append: &str) -> Value {
    json!({"antigravity": {"systemPrompt": {"append": append}}})
}

fn session_params(session_id: Option<&str>, cwd: &str, mcp: &[McpServer], meta: Option<Value>) -> Value {
    let mut p = json!({"cwd": cwd, "mcpServers": mcp});
    if let Some(id) = session_id {
        p["sessionId"] = json!(id);
    }
    if let Some(m) = meta {
        p["_meta"] = m;
    }
    p
}

/// Run the handler and turn whatever it does into a safe answer: a cancel of
/// the session drops the handler and answers `cancelled` (ACP's rule for a
/// cancelled turn), a panicking handler answers `cancelled` instead of
/// leaving the agent blocked, and an answer that names an option the agent
/// never offered, or an `allow_always` one, is `cancelled` too (a persistent
/// allow is never granted from here).
async fn answer_permission(
    handler: &PermissionHandler,
    req: PermissionRequest,
    cancel_rx: &mut watch::Receiver<(u64, String)>,
) -> PermissionOutcome {
    let session = req.session_id.clone();
    let options = req.options.clone();
    // The handler closure runs inside the task too, so a panic before it
    // returns its future is caught the same way.
    let handler = handler.clone();
    let mut task = tokio::spawn(async move { handler(req).await });
    let outcome = loop {
        tokio::select! {
            r = &mut task => break r.unwrap_or(PermissionOutcome::Cancelled),
            changed = cancel_rx.changed() => {
                if changed.is_err() {
                    break (&mut task).await.unwrap_or(PermissionOutcome::Cancelled);
                }
                if cancel_rx.borrow_and_update().1 == session {
                    task.abort();
                    break PermissionOutcome::Cancelled;
                }
            }
        }
    };
    match outcome {
        PermissionOutcome::Selected(id) => match options.iter().find(|o| o.option_id == id) {
            Some(o) if o.kind != PermissionKind::AllowAlways => PermissionOutcome::Selected(id),
            _ => PermissionOutcome::Cancelled,
        },
        cancelled => cancelled,
    }
}

/// Fails every request when the agent process exits, even if a grandchild
/// still holds the stdout pipe open (so the reader never sees EOF). Holds the
/// client only weakly: dropping the client ends this task and kills the child.
async fn watch_exit(inner: Weak<Inner>, child: Weak<tokio::sync::Mutex<Child>>) {
    loop {
        tokio::time::sleep(EXIT_POLL).await;
        let (Some(inner), Some(child)) = (inner.upgrade(), child.upgrade()) else { return };
        if inner.state.lock().unwrap().dead.is_some() {
            return;
        }
        let status = child.lock().await.try_wait();
        if let Ok(Some(status)) = status {
            // Let the reader's own EOF path win when it can: it carries stderr.
            tokio::time::sleep(STDERR_DRAIN + EXIT_POLL).await;
            inner.fail_all(AcpError::died(format!("the agent process exited ({status})")));
            return;
        }
    }
}

async fn drain_stderr(stderr: tokio::process::ChildStderr, tail: Arc<Mutex<VecDeque<String>>>) {
    let mut lines = BufReader::new(stderr).lines();
    while let Ok(Some(line)) = lines.next_line().await {
        let mut t = tail.lock().unwrap();
        if t.len() == STDERR_TAIL_LINES {
            t.pop_front();
        }
        t.push_back(line);
    }
}

async fn read_loop(
    inner: Arc<Inner>,
    stdout: tokio::process::ChildStdout,
    updates_tx: mpsc::UnboundedSender<SessionUpdate>,
    on_permission: PermissionHandler,
    stderr_task: JoinHandle<()>,
    tail: Arc<Mutex<VecDeque<String>>>,
) {
    let mut reader = BufReader::new(stdout);
    let mut buf = Vec::new();
    // Dropping the set when the agent is gone aborts cards nobody can answer.
    let mut cards = tokio::task::JoinSet::new();
    loop {
        buf.clear();
        match reader.read_until(b'\n', &mut buf).await {
            Ok(0) | Err(_) => break,
            Ok(_) => {}
        }
        let line = String::from_utf8_lossy(&buf);
        let Some(msg) = Incoming::parse(&line) else { continue };
        match msg {
            Incoming::Response { id, result } => {
                let tx = inner.state.lock().unwrap().pending.remove(&id);
                if let Some(tx) = tx {
                    let _ = tx.send(result.map_err(|e| AcpError::from_rpc(&e)));
                }
            }
            Incoming::Notification { method, params } => {
                if method == "session/update" {
                    let session_id = params.get("sessionId").and_then(Value::as_str).unwrap_or("").to_string();
                    let update = Update::from_value(params.get("update").unwrap_or(&Value::Null));
                    let _ = updates_tx.send(SessionUpdate { session_id, update });
                }
            }
            Incoming::Request { id, method, params } if method == "session/request_permission" => {
                let req = PermissionRequest::from_params(id.clone(), &params);
                let handler = on_permission.clone();
                let inner = inner.clone();
                // Subscribed here, before the task runs, so a cancel that lands
                // between this parse and the task's first poll is still seen.
                let mut cancel_rx = inner.cancel_tx.subscribe();
                cancel_rx.borrow_and_update();
                while cards.try_join_next().is_some() {}
                cards.spawn(async move {
                    let outcome = answer_permission(&handler, req, &mut cancel_rx).await;
                    inner.send(result_line(&id, outcome.to_result()));
                });
            }
            Incoming::Request { id, method, .. } => {
                inner.send(error_line(&id, METHOD_NOT_FOUND, &format!("client does not implement {method}")));
            }
        }
    }
    let _ = tokio::time::timeout(STDERR_DRAIN, stderr_task).await;
    let last_words = tail.lock().unwrap().iter().cloned().collect::<Vec<_>>().join("\n");
    let message = if last_words.is_empty() {
        "the agent process ended".to_string()
    } else {
        format!("the agent process ended: {last_words}")
    };
    inner.fail_all(AcpError::died(message));
}
