//! The `codex app-server` client: JSON-RPC over a child's stdio, one JSON object per line.
//!
//! One reader task sorts every stdout line (reply, server request, notification), one writer
//! task owns stdin. Server requests are the three approval requests; each runs in its own task
//! so the reader never blocks on a card while an interrupt or a notification is waiting behind
//! it. The shape follows `harness::acp::client`, the ACP client of the Gemini shim, but the
//! dialect differs (no `jsonrpc` header, threads and turns instead of sessions and prompts), so
//! it is its own client and shares only the line parser and the error object.
//!
//! The client sends a fixed set of methods ([`ALLOWED_METHODS`]) and every thread and turn
//! carries an approval policy and the workspace-write sandbox (see `wire`).

use std::collections::{HashMap, VecDeque};
use std::future::Future;
use std::io::Write;
use std::path::{Path, PathBuf};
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

use super::catalog::{model_list_params, parse_model_page, parse_rate_limits, rate_limits_params, CodexModel, RateLimits, MAX_MODEL_PAGES};
use super::error::CodexError;
use super::wire::{
    account_read_params, check_pinned, chatgpt_account, error_line, initialize_params, notification_line, request_line, result_line, thread_id_of,
    thread_resume_params, thread_start_params, turn_id_of, turn_start_params, AccountProblem, ApprovalDecision, ApprovalKind, ApprovalRequest,
    ChatGptAccount, ThreadParams, TurnParams, ALLOWED_METHODS,
};
use crate::harness::acp::wire::Incoming;

const METHOD_NOT_FOUND: i64 = -32601;
/// Stderr lines kept for the "process ended" message.
const STDERR_TAIL_LINES: usize = 20;
/// How long the reader waits for the stderr pipe to drain once stdout closed, so the death
/// message carries the server's last words.
const STDERR_DRAIN: Duration = Duration::from_millis(500);
/// How often the exit watcher checks the child.
const EXIT_POLL: Duration = Duration::from_millis(200);

/// A dev switch for reading a live run on the wire: naming a file here makes every line to and
/// from the app-server be appended to it, the server's as the raw bytes it sent, before any
/// decoding (a patch approval that never completed, pc-2040; text that came back as mojibake,
/// pc-2041). Unset, nothing is written. The app never sets it; the file holds what the account
/// read answers (the sign-in's email), so it is for a dev machine only.
pub const WIRE_LOG_ENV: &str = "CC_CODEX_WIRE_LOG";

/// The file [`WIRE_LOG_ENV`] names, when one is named.
pub fn wire_log_from_env() -> Option<PathBuf> {
    std::env::var_os(WIRE_LOG_ENV).filter(|v| !v.is_empty()).map(PathBuf::from)
}

/// One app-server's lines in the wire log, each `<ms> <pid> <-|-> <line>`: `<-` from the server.
#[derive(Clone, Default)]
struct WireLog {
    file: Option<Arc<Mutex<std::fs::File>>>,
    pid: u32,
}

impl WireLog {
    fn open(path: Option<&Path>, pid: u32) -> WireLog {
        let file = path.and_then(|p| match std::fs::OpenOptions::new().create(true).append(true).open(p) {
            Ok(f) => Some(Arc::new(Mutex::new(f))),
            Err(e) => {
                log::warn!("codex client: cannot open the wire log {}: {e}", p.display());
                None
            }
        });
        WireLog { file, pid }
    }

    fn line(&self, dir: &str, bytes: &[u8]) {
        let Some(file) = &self.file else { return };
        let bytes = bytes.strip_suffix(b"\n").unwrap_or(bytes);
        let bytes = bytes.strip_suffix(b"\r").unwrap_or(bytes);
        let mut f = file.lock().unwrap_or_else(|p| p.into_inner());
        let head = format!("{} {} {dir} ", chrono::Utc::now().timestamp_millis(), self.pid);
        let _ = f.write_all(head.as_bytes()).and_then(|_| f.write_all(bytes)).and_then(|_| f.write_all(b"\n"));
    }
}

pub type ApprovalFuture = Pin<Box<dyn Future<Output = ApprovalDecision> + Send>>;
/// Answers an approval request. The handler decides; the client never answers one itself.
pub type ApprovalHandler = Arc<dyn Fn(ApprovalRequest) -> ApprovalFuture + Send + Sync>;

/// Declines every approval request: nothing is approved before the in-process permission relay
/// (C2b) takes the requests.
pub fn decline_all() -> ApprovalHandler {
    Arc::new(|_req| Box::pin(async { ApprovalDecision::Decline }))
}

#[derive(Debug, Clone, Copy)]
pub struct Timeouts {
    /// Every request: `initialize`, the thread calls, `turn/start` (which answers at once, the
    /// turn's end is a notification) and `turn/interrupt`.
    pub request: Duration,
}

impl Default for Timeouts {
    fn default() -> Self {
        Self { request: Duration::from_secs(90) }
    }
}

/// A server notification (`turn/started`, `item/*`, `turn/completed`, ...), not decoded: the
/// decoder is C2b.
#[derive(Debug, Clone, PartialEq)]
pub struct Notification {
    pub method: String,
    pub params: Value,
}

/// A thread that is open.
#[derive(Debug, Clone, PartialEq)]
pub struct ThreadOpened {
    pub thread_id: String,
    /// The whole reply, for the fields C2 reads (model, effort, the effective sandbox).
    pub raw: Value,
}

/// A turn that was accepted. Its end arrives as a `turn/completed` notification.
#[derive(Debug, Clone, PartialEq)]
pub struct TurnStarted {
    pub turn_id: String,
    pub raw: Value,
}

type Reply = Result<Value, CodexError>;

struct State {
    pending: HashMap<u64, oneshot::Sender<Reply>>,
    /// Set once the server is gone; every later request fails with it at once.
    dead: Option<CodexError>,
}

struct Inner {
    out_tx: mpsc::UnboundedSender<String>,
    state: Mutex<State>,
    next_id: AtomicU64,
    /// Set by `interrupt` to (counter, thread): a card of that thread that is still open is
    /// answered `cancel`.
    cancel_tx: watch::Sender<(u64, String)>,
    timeouts: Timeouts,
}

impl Inner {
    fn send(&self, line: String) {
        let _ = self.out_tx.send(line);
    }

    fn fail_all(&self, err: CodexError) {
        let pending = {
            let mut st = self.state.lock().unwrap();
            st.dead.get_or_insert_with(|| err.clone());
            std::mem::take(&mut st.pending)
        };
        for (_, tx) in pending {
            let _ = tx.send(Err(err.clone()));
        }
    }

    fn register(&self, method: &str, params: Value) -> Result<(u64, oneshot::Receiver<Reply>), CodexError> {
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

    async fn finish(&self, id: u64, rx: oneshot::Receiver<Reply>, what: &str) -> Reply {
        let wait = self.timeouts.request;
        match tokio::time::timeout(wait, rx).await {
            Ok(r) => r.unwrap_or_else(|_| Err(CodexError::died("the app-server connection dropped"))),
            Err(_) => {
                self.forget(id);
                Err(CodexError::timeout(what, wait))
            }
        }
    }
}

pub struct AppServerClient {
    inner: Arc<Inner>,
    child: Arc<tokio::sync::Mutex<Child>>,
}

impl AppServerClient {
    /// Spawns the server from a ready-built command (the caller owns argv, env and cwd) and
    /// starts talking to it. Returns the client and the stream of server notifications.
    pub fn spawn(
        cmd: Command,
        on_approval: ApprovalHandler,
        timeouts: Timeouts,
    ) -> std::io::Result<(AppServerClient, mpsc::UnboundedReceiver<Notification>)> {
        Self::spawn_logged(cmd, on_approval, timeouts, wire_log_from_env().as_deref())
    }

    /// [`Self::spawn`] with the wire log at `wire_log` (`None`: none).
    pub(super) fn spawn_logged(
        mut cmd: Command,
        on_approval: ApprovalHandler,
        timeouts: Timeouts,
        wire_log: Option<&Path>,
    ) -> std::io::Result<(AppServerClient, mpsc::UnboundedReceiver<Notification>)> {
        cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
        let mut child = cmd.spawn()?;
        let mut stdin = child.stdin.take().expect("stdin was piped");
        let stdout = child.stdout.take().expect("stdout was piped");
        let stderr = child.stderr.take().expect("stderr was piped");
        let wire = WireLog::open(wire_log, child.id().unwrap_or(0));

        let (out_tx, mut out_rx) = mpsc::unbounded_channel::<String>();
        let (notes_tx, notes_rx) = mpsc::unbounded_channel();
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
        let writer_wire = wire.clone();
        tokio::spawn(async move {
            while let Some(line) = out_rx.recv().await {
                writer_wire.line("->", line.as_bytes());
                let io = async {
                    stdin.write_all(line.as_bytes()).await?;
                    stdin.write_all(b"\n").await?;
                    stdin.flush().await
                };
                if let Err(e) = io.await {
                    writer_inner.fail_all(CodexError::died(format!("could not write to the app-server: {e}")));
                    break;
                }
            }
        });

        tokio::spawn(read_loop(inner.clone(), stdout, notes_tx, on_approval, stderr_task, tail, wire));

        let child = Arc::new(tokio::sync::Mutex::new(child));
        tokio::spawn(watch_exit(Arc::downgrade(&inner), Arc::downgrade(&child)));
        Ok((AppServerClient { inner, child }, notes_rx))
    }

    /// Kills the server process and everything it started. On Windows the server is `codex.cmd`
    /// (cmd, then node, then the native binary), so ending the top process alone would leave the
    /// rest running and holding the account's folder. The caller does this after a timeout.
    pub async fn kill(&self) {
        let mut child = self.child.lock().await;
        crate::util::kill::kill_child_tree(&mut child).await;
    }

    /// True once the server's output closed.
    pub fn is_dead(&self) -> bool {
        self.inner.state.lock().unwrap().dead.is_some()
    }

    #[cfg(test)]
    pub(super) fn server_pid(&self) -> Option<u32> {
        self.child.try_lock().ok()?.id()
    }

    /// Ends the tree of a server that is still running, without awaiting: the sync half of `kill`.
    /// A dropped client (a chat task aborted mid-turn) would otherwise end only the top process
    /// through `kill_on_drop`, leaving `codex.cmd`'s node and native children running.
    fn kill_tree_now(&self) {
        let Ok(mut child) = self.child.try_lock() else { return };
        // A child that already exited has a pid the system may have given to another process.
        if !matches!(child.try_wait(), Ok(None)) {
            return;
        }
        if let Some(pid) = child.id() {
            crate::util::kill::kill_tree(pid);
        }
    }

    /// One request, refused before it is written when the method is not in [`ALLOWED_METHODS`]
    /// or a thread or turn call lacks the approval policy or the sandbox (`wire::check_pinned`).
    /// Private: only the typed methods below reach it, so the check holds for every caller.
    async fn call(&self, method: &str, params: Value) -> Reply {
        if !ALLOWED_METHODS.contains(&method) {
            return Err(CodexError::other(format!("the app-server client does not send {method}")));
        }
        check_pinned(method, &params).map_err(CodexError::other)?;
        let (id, rx) = self.inner.register(method, params)?;
        self.inner.finish(id, rx, method).await
    }

    /// The tests' way in to `call`, for the refusal cases the typed methods cannot produce.
    #[cfg(test)]
    pub(super) async fn call_for_test(&self, method: &str, params: Value) -> Reply {
        self.call(method, params).await
    }

    /// `initialize`, then the `initialized` notification the server waits for.
    pub async fn initialize(&self) -> Result<Value, CodexError> {
        let result = self.call("initialize", initialize_params()).await?;
        self.inner.send(notification_line("initialized"));
        Ok(result)
    }

    /// Who is signed in: `account/read`, never asking for a refresh. Ok only for a ChatGPT
    /// account; a signed-out server or any other account type is an [`CodexErrorKind::Auth`]
    /// error, because a thread under it would not bill the ChatGPT plan.
    pub async fn account_read(&self) -> Result<ChatGptAccount, CodexError> {
        let reply = self.call("account/read", account_read_params()).await?;
        chatgpt_account(&reply).map_err(|problem| match problem {
            AccountProblem::SignedOut => CodexError::auth("Codex is not signed in with ChatGPT for this account."),
            AccountProblem::NotChatGpt(kind) => CodexError::auth(format!(
                "Codex is signed in with a {kind} account, not ChatGPT, so no chat runs on it: only a ChatGPT sign-in bills your ChatGPT plan."
            )),
        })
    }

    /// The models the account may run, with the efforts each takes (`model/list`), every page.
    /// Read-only: it starts no thread, so it needs no sandbox and no policy.
    pub async fn model_list(&self) -> Result<Vec<CodexModel>, CodexError> {
        let mut models = Vec::new();
        let mut cursor: Option<String> = None;
        for _ in 0..MAX_MODEL_PAGES {
            let reply = self.call("model/list", model_list_params(cursor.as_deref())).await?;
            let (page, next) = parse_model_page(&reply);
            models.extend(page);
            match next {
                Some(n) if cursor.as_deref() != Some(n.as_str()) => cursor = Some(n),
                _ => break,
            }
        }
        Ok(models)
    }

    /// The account's plan limits (`account/rateLimits/read`). An error when the reply has no
    /// window: nothing is then drawn as a limit.
    pub async fn rate_limits_read(&self) -> Result<RateLimits, CodexError> {
        let reply = self.call("account/rateLimits/read", rate_limits_params()).await?;
        parse_rate_limits(&reply).ok_or_else(|| CodexError::other("account/rateLimits/read: the reply names no usage window"))
    }

    /// Opens a new thread in the sandbox, with the approval policy. `account/read` runs first,
    /// on this server, every time: a thread never opens under a sign-in that is not ChatGPT.
    pub async fn thread_start(&self, p: &ThreadParams<'_>) -> Result<ThreadOpened, CodexError> {
        self.account_read().await?;
        let raw = self.call("thread/start", thread_start_params(p)).await?;
        let thread_id = thread_id_of(&raw).ok_or_else(|| CodexError::other("thread/start: the reply names no thread"))?;
        Ok(ThreadOpened { thread_id, raw })
    }

    /// Reopens a thread; the sandbox and the policy are sent again, since a resumed thread
    /// would otherwise keep whatever its last run set. Checks the account first, like a start.
    pub async fn thread_resume(&self, thread_id: &str, p: &ThreadParams<'_>) -> Result<ThreadOpened, CodexError> {
        self.account_read().await?;
        let raw = self.call("thread/resume", thread_resume_params(thread_id, p)).await?;
        let thread_id = thread_id_of(&raw).unwrap_or_else(|| thread_id.to_string());
        Ok(ThreadOpened { thread_id, raw })
    }

    /// Starts a turn. It answers at once; the turn's end is a `turn/completed` notification.
    pub async fn turn_start(&self, thread_id: &str, input: &[Value], p: &TurnParams<'_>) -> Result<TurnStarted, CodexError> {
        let raw = self.call("turn/start", turn_start_params(thread_id, input, p)).await?;
        let turn_id = turn_id_of(&raw).ok_or_else(|| CodexError::other("turn/start: the reply names no turn"))?;
        Ok(TurnStarted { turn_id, raw })
    }

    /// Stops the running turn. A card of the thread that is still open is answered `cancel`,
    /// so the server is not left waiting on the client.
    pub async fn turn_interrupt(&self, thread_id: &str, turn_id: &str) -> Result<(), CodexError> {
        self.inner.cancel_tx.send_modify(|v| *v = (v.0 + 1, thread_id.to_string()));
        self.call("turn/interrupt", json!({"threadId": thread_id, "turnId": turn_id})).await.map(|_| ())
    }
}

/// Runs the handler and turns whatever it does into a safe answer: an interrupt of the thread
/// drops the handler and answers `cancel`, and a panicking handler answers `cancel` instead of
/// leaving the server blocked.
async fn answer_approval(handler: &ApprovalHandler, req: ApprovalRequest, cancel_rx: &mut watch::Receiver<(u64, String)>) -> ApprovalDecision {
    let thread = req.thread_id.clone();
    // The closure runs inside the task too, so a panic before it returns its future is caught
    // the same way.
    let handler = handler.clone();
    let mut task = AbortOnDrop(tokio::spawn(async move { handler(req).await }));
    loop {
        tokio::select! {
            r = &mut task.0 => break r.unwrap_or(ApprovalDecision::Cancel),
            changed = cancel_rx.changed() => {
                if changed.is_err() {
                    break (&mut task.0).await.unwrap_or(ApprovalDecision::Cancel);
                }
                // A card that names no thread is cancelled by any interrupt: the client runs
                // one chat per server, so it can only belong to the interrupted turn.
                let interrupted = cancel_rx.borrow_and_update().1.clone();
                if thread.is_empty() || interrupted == thread {
                    task.0.abort();
                    break ApprovalDecision::Cancel;
                }
            }
        }
    }
}

/// Aborts the handler's task when the card's own task ends or is dropped. Dropping a join
/// handle alone would leave the handler running, and in C2b it is the future that waits on a
/// card in the window: a dead server must not leave one open.
struct AbortOnDrop(JoinHandle<ApprovalDecision>);

impl Drop for AppServerClient {
    fn drop(&mut self) {
        self.kill_tree_now();
    }
}

impl Drop for AbortOnDrop {
    fn drop(&mut self) {
        self.0.abort();
    }
}

/// Most open items kept for approval requests: a turn has a handful, so a bigger book means a
/// server that never completes its items, and the oldest go first rather than the book grow.
pub(super) const MAX_OPEN_ITEMS: usize = 256;

/// The items that have started and not completed, oldest first.
#[derive(Default)]
pub(super) struct OpenItems {
    items: HashMap<String, Value>,
    order: VecDeque<String>,
}

impl OpenItems {
    pub(super) fn get(&self, id: &str) -> Option<&Value> {
        self.items.get(id)
    }

    pub(super) fn track(&mut self, method: &str, params: &Value) {
        match method {
            "item/started" => {
                let Some(item) = params.get("item") else { return };
                let Some(id) = item.get("id").and_then(Value::as_str) else { return };
                // Only the oldest go: the item an approval request is about to name is almost
                // always one of the latest, and emptying the whole book dropped it too.
                while self.items.len() >= MAX_OPEN_ITEMS {
                    let Some(old) = self.order.pop_front() else { break };
                    self.items.remove(&old);
                }
                if self.items.insert(id.to_string(), item.clone()).is_none() {
                    self.order.push_back(id.to_string());
                }
            }
            "item/completed" => {
                let Some(id) = params.pointer("/item/id").and_then(Value::as_str) else { return };
                if self.items.remove(id).is_some() {
                    self.order.retain(|i| i != id);
                }
            }
            // A patch can start with no changes and get them here, so the approval request that
            // follows names the files it writes instead of only the folder.
            "item/fileChange/patchUpdated" => {
                let (Some(id), Some(changes)) = (params.get("itemId").and_then(Value::as_str), params.get("changes")) else { return };
                if let Some(item) = self.items.get_mut(id) {
                    item["changes"] = changes.clone();
                }
            }
            _ => {}
        }
    }
}

/// Fails every request when the server process exits, even if a grandchild still holds the
/// stdout pipe open (so the reader never sees EOF). Holds the client only weakly: dropping the
/// client ends this task and kills the child.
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
            inner.fail_all(CodexError::died(format!("the app-server process exited ({status})")));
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
    notes_tx: mpsc::UnboundedSender<Notification>,
    on_approval: ApprovalHandler,
    stderr_task: JoinHandle<()>,
    tail: Arc<Mutex<VecDeque<String>>>,
    wire: WireLog,
) {
    let mut reader = BufReader::new(stdout);
    let mut buf = Vec::new();
    // Dropping the set when the server is gone aborts cards nobody can answer.
    let mut cards = tokio::task::JoinSet::new();
    // The items that have started and not completed, so an approval request can carry its item
    // (the request names only an id). Filled here, in line order, before a later request line
    // is read, which the decoder's own channel could not promise.
    let mut open_items = OpenItems::default();
    loop {
        buf.clear();
        match reader.read_until(b'\n', &mut buf).await {
            Ok(0) | Err(_) => break,
            Ok(_) => {}
        }
        wire.line("<-", &buf);
        let line = String::from_utf8_lossy(&buf);
        let Some(msg) = Incoming::parse(&line) else { continue };
        match msg {
            Incoming::Response { id, result } => {
                let tx = inner.state.lock().unwrap().pending.remove(&id);
                if let Some(tx) = tx {
                    let _ = tx.send(result.map_err(|e| CodexError::from_rpc(&e)));
                }
            }
            Incoming::Notification { method, params } => {
                open_items.track(&method, &params);
                let _ = notes_tx.send(Notification { method, params });
            }
            Incoming::Request { id, method, params } => match ApprovalKind::from_method(&method) {
                Some(kind) => {
                    let mut req = ApprovalRequest::parse(id.clone(), kind, params);
                    req.item = open_items.get(&req.item_id).cloned();
                    let handler = on_approval.clone();
                    let inner = inner.clone();
                    // Subscribed here, before the task runs, so an interrupt that lands between
                    // this parse and the task's first poll is still seen.
                    let mut cancel_rx = inner.cancel_tx.subscribe();
                    cancel_rx.borrow_and_update();
                    while cards.try_join_next().is_some() {}
                    cards.spawn(async move {
                        let raw = req.params.clone();
                        let decision = answer_approval(&handler, req, &mut cancel_rx).await;
                        inner.send(result_line(&id, decision.result(kind, &raw)));
                    });
                }
                None => inner.send(error_line(&id, METHOD_NOT_FOUND, &format!("client does not implement {method}"))),
            },
        }
    }
    let _ = tokio::time::timeout(STDERR_DRAIN, stderr_task).await;
    let last_words = tail.lock().unwrap().iter().cloned().collect::<Vec<_>>().join("\n");
    let message = if last_words.is_empty() {
        "the app-server process ended".to_string()
    } else {
        format!("the app-server process ended: {last_words}")
    };
    inner.fail_all(CodexError::died(message));
}
