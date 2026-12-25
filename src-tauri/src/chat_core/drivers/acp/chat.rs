//! A core Google chat's turn loop (K8c), which replaced the retired `--acp-shim` process's.
//!
//! [`AcpChat`] owns an opened `agy acp` session and runs its turns the way the shim did, step for
//! step: the riders and Joe's startup hooks in front of the user's words, the permission relay on
//! every request, the one Stop follow-up, the interrupt, a mode switch ending the chat, a kill
//! mid-turn told to the model next time. The difference is the output. The shim writes
//! Claude-format lines for a pump; the core reports CCP events (one stream for the pump, through
//! [`AcpEvents`]) and records the chat in its journal (`record::Recorder` shapes what is written),
//! so history, the context percent and the facts scan read a core chat without a Claude
//! transcript. Prompts, interrupts and a close come in through [`AcpDriver`], the write half.
//!
//! Not here: the daemon's session and pump wiring that hands the two halves to `Session`.

use std::collections::VecDeque;
use std::io;
use std::sync::{Arc, Mutex};
use std::time::Instant;

use serde_json::{json, Value};
use tokio::sync::mpsc::{self, UnboundedReceiver, UnboundedSender};
use tokio::task::JoinHandle;

use super::decode::AcpDecoder;
use super::env::AcpEnv;
use super::open::{open, OpenError, OpenParams, Opened};
use super::record::Recorder;
use crate::chat_core::drivers::{Driver, DriverEvents, Incoming, Prompt, EXIT_AGENT_LOST};
use crate::chat_core::event::{CcpEvent, TokenUsage};
use crate::chat_core::hooks::TurnHooks;
use crate::chat_core::journal::JournalWriter;
use crate::chat_core::policy::TurnPolicy;
use crate::harness::acp::wire::{image_block, McpServer, PromptResult, SessionUpdate, Update, Usage};
use crate::harness::acp::{AcpError, AcpErrorKind};
use crate::harness::rules::Rules;
use crate::harness::shim::permission::PermissionRelay;
use crate::harness::shim::{completed_output, finished_call, UserImage};

/// What the driver is asked to do, in order.
pub enum Cmd {
    Prompt(UserTurn),
    /// Stops the running turn. With no turn running it is answered and starts nothing.
    Interrupt { request_id: String },
    /// Ends the chat once the turn in flight has its end.
    Close,
}

/// One user message to run as a turn.
#[derive(Debug, Clone, Default)]
pub struct UserTurn {
    /// What the model reads (the daemon's sentinels and mention block included).
    pub wire: String,
    /// What the journal records: the text without the sentinels.
    pub clean: String,
    pub is_meta: bool,
    pub author: Option<String>,
    pub images: Vec<UserImage>,
}

/// What a core chat is started from.
pub struct StartParams<H> {
    /// The Conductor chat id: the session map's and the journal's key.
    pub session_id: String,
    pub resume: bool,
    pub model: Option<String>,
    pub effort: Option<String>,
    /// The system prompt append (`inputs::system_prompt`).
    pub append: String,
    pub mcp: Vec<McpServer>,
    /// The MCP server names handed to agy, for splitting `mcp_<server>_<tool>`.
    pub servers: Vec<String>,
    /// The daemon's guards and card for this chat (`InProcessHooks` in the daemon).
    pub hooks: H,
    /// Joe's hook rules for this chat (`policy::open_rules`).
    pub rules: Arc<Rules>,
    /// The chat's journal (`journal::shared_writer`); `None` writes none.
    pub journal: Option<Arc<Mutex<JournalWriter>>>,
}

/// Where the chat's events go: the live stream and the journal. Shared with the Codex chat
/// (`drivers::codex::chat`), which writes the same journal and feeds the same pump.
pub(crate) struct Out {
    pub(crate) recorder: Recorder,
    journal: Option<Arc<Mutex<JournalWriter>>>,
    events: Option<UnboundedSender<CcpEvent>>,
}

impl Out {
    pub(crate) fn new(journal: Option<Arc<Mutex<JournalWriter>>>) -> Out {
        Out { recorder: Recorder::new(), journal, events: None }
    }

    /// The stream the pump reads; events before it is set go to the journal only.
    pub(crate) fn attach(&mut self, tx: UnboundedSender<CcpEvent>) {
        self.events = Some(tx);
    }

    /// A live event: to the pump, and its journal shape to the journal.
    pub(crate) fn emit(&mut self, ev: CcpEvent) {
        for j in self.recorder.record(&ev) {
            self.write(j);
        }
        if let Some(tx) = &self.events {
            let _ = tx.send(ev);
        }
    }

    pub(crate) fn emit_all(&mut self, evs: Vec<CcpEvent>) {
        for ev in evs {
            self.emit(ev);
        }
    }

    /// An event only the journal holds (the user's message: the pump never sees one).
    pub(crate) fn write(&self, ev: CcpEvent) {
        let Some(journal) = &self.journal else { return };
        // Sync I/O under a std mutex, never held across an await.
        let mut w = journal.lock().unwrap_or_else(|e| e.into_inner());
        if let Err(e) = w.append(ev) {
            log::warn!("acp driver: cannot write the journal {}: {e}", w.path().display());
        }
    }
}

pub struct AcpChat<H> {
    session_id: String,
    opened: Opened,
    decoder: AcpDecoder,
    policy: TurnPolicy<H>,
    /// What the permission relay says about a refusal (agy's reject option has no room for it).
    notes: UnboundedReceiver<String>,
    out: Out,
    /// A note for the model, put ahead of the next prompt.
    pending_note: Option<String>,
    /// User turns that arrived during a turn: agy queues a second prompt and never steers.
    queued: VecDeque<UserTurn>,
    /// The mode agy announced it had switched to, when it is not `default`.
    drift: Option<String>,
}

impl<H: TurnHooks + Clone> AcpChat<H> {
    /// Opens the session (guarded spawn, resume or load or new, mode pinned to `default`) with the
    /// permission relay answering every request. Joe's startup hooks run once it is open.
    pub async fn start(env: &AcpEnv, p: StartParams<H>) -> Result<AcpChat<H>, OpenError> {
        let (notes_tx, notes) = mpsc::unbounded_channel();
        let mut policy = TurnPolicy::new(p.hooks, p.rules.clone());
        let handler = PermissionRelay {
            servers: p.servers.clone(),
            notes: notes_tx,
            hooks: policy.hooks().clone(),
            rules: p.rules,
            refusals: policy.refusals(),
        }
        .handler();
        let params = OpenParams {
            session_id: &p.session_id,
            resume: p.resume,
            model: p.model.as_deref(),
            effort: p.effort.as_deref(),
            append: &p.append,
            mcp: &p.mcp,
        };
        let mut opened = open(env, params, handler).await?;
        policy.begin().await;
        let pending_note = opened.note.take().map(str::to_string);
        Ok(AcpChat {
            session_id: p.session_id,
            decoder: AcpDecoder::new(p.servers).for_model(p.model.as_deref()),
            opened,
            policy,
            notes,
            out: Out::new(p.journal),
            pending_note,
            queued: VecDeque::new(),
            drift: None,
        })
    }

    /// Runs the chat on its own task and hands back its two halves.
    pub fn spawn(mut self) -> CoreChat {
        let (events_tx, events_rx) = mpsc::unbounded_channel();
        let (cmd_tx, cmd_rx) = mpsc::unbounded_channel();
        self.out.attach(events_tx);
        let task = tokio::spawn(self.run(cmd_rx));
        CoreChat { driver: AcpDriver::new(cmd_tx), events: AcpEvents::new(events_rx), task }
    }

    /// Runs until the commands end or the agent is gone. The exit code is 0 for a clean end and
    /// [`EXIT_AGENT_LOST`] for an agent lost mid-turn.
    pub async fn run(mut self, mut cmds: UnboundedReceiver<Cmd>) -> i32 {
        if let Some(commands) = self.opened.commands.take() {
            let u = SessionUpdate { session_id: self.opened.agy_session_id.clone(), update: Update::AvailableCommands { commands } };
            let evs = self.decoder.update(u);
            self.out.emit_all(evs);
        }
        for note in std::mem::take(&mut self.opened.config_notes) {
            self.out.emit(CcpEvent::Notification { kind: note.subtype.to_string(), body: note.text });
        }
        let mut closed = false;
        let code = loop {
            let next = match self.queued.pop_front() {
                Some(t) => t,
                None if closed => {
                    self.opened.client.kill().await;
                    break 0;
                }
                None => match cmds.recv().await {
                    None | Some(Cmd::Close) => {
                        self.opened.client.kill().await;
                        break 0;
                    }
                    // Nothing runs, but the daemon waits for the answer all the same.
                    Some(Cmd::Interrupt { request_id }) => {
                        self.out.emit(CcpEvent::InterruptAck { request_id, ok: true });
                        continue;
                    }
                    Some(Cmd::Prompt(t)) => t,
                },
            };
            if !self.turn(next, &mut cmds, &mut closed).await {
                break EXIT_AGENT_LOST;
            }
        };
        // The chat's own SessionEnd, which `claude` fires as it exits.
        self.policy.end().await;
        self.out.emit(CcpEvent::SessionEnded { exit_code: Some(code), timestamp: now_ms() });
        code
    }

    /// One turn. False when the agent is gone and the chat must end.
    async fn turn(&mut self, user: UserTurn, cmds: &mut UnboundedReceiver<Cmd>, closed: &mut bool) -> bool {
        let started = Instant::now();
        self.out.write(Recorder::user(&user.clean, user.is_meta, user.author.as_deref(), now_ms()));
        self.opened.mark_turn(true);
        let begun = self.decoder.begin_turn();
        self.out.emit_all(begun);

        let note = self.pending_note.take();
        // The riders go in front of the user's words and never into the journal (history would
        // show them as something Joe typed). A failed fetch is no riders.
        let (rider, interrupted) = reading_cmds(self.policy.riders_for(&user.wire), &mut self.out, &mut self.queued, cmds, closed).await;
        let prompt = TurnPolicy::<H>::prompt(note.as_deref(), rider.as_deref(), &user.wire);
        let mut blocks = vec![json!({"type": "text", "text": prompt})];
        blocks.extend(user.images.iter().map(|i| image_block(&i.data, &i.mime)));
        // An interrupt during the riders still sends the prompt, cancelled at once: agy keeps the
        // user's words, as `claude` keeps a message interrupted right after it was sent.
        let mut cancelled = interrupted;
        let mut reply = self.run_prompt(blocks, cmds, closed, &mut cancelled).await;

        // What an earlier round of this turn used: a Stop block makes a second prompt.
        let mut earlier: Option<Usage> = None;
        let mut followed_up = false;
        // The calls Joe's rules refused this turn, told to the model once the turn ends. Taken
        // whether or not a follow-up follows, so a refusal of an interrupted turn does not leak
        // into the next one.
        let refused = self.policy.take_refusals();
        // Stop is not asked of a turn that was interrupted, failed, or that ends the chat.
        let first_usage = reply.as_ref().ok().map(|r| r.usage.clone());
        if let Some(first) = first_usage {
            if !cancelled && self.drift.is_none() {
                let last = self.out.recorder.pending_text().to_string();
                let (follow_up, interrupted) = reading_cmds(self.policy.follow_up(&last, &refused), &mut self.out, &mut self.queued, cmds, closed).await;
                // An interrupt during Joe's Stop hook ends the turn as it stands: no follow-up.
                cancelled = interrupted;
                if let Some(follow_up) = follow_up.filter(|_| !interrupted) {
                    earlier = first;
                    followed_up = true;
                    self.close_round();
                    reply = self.run_prompt(vec![json!({"type": "text", "text": follow_up})], cmds, closed, &mut cancelled).await;
                    // The loop guard: the Stop after a block is told so, and its answer is not read.
                    if reply.is_ok() && !cancelled && self.drift.is_none() {
                        let last = self.out.recorder.pending_text().to_string();
                        reading_cmds(self.policy.close_stop(&last), &mut self.out, &mut self.queued, cmds, closed).await;
                    }
                }
            }
        }

        let ms = started.elapsed().as_millis() as u64;
        if let Some(mode) = self.drift.take() {
            let text = format!(
                "Antigravity switched itself to its `{mode}` mode, in which it can run edits and commands without asking, so Conductor ended this chat."
            );
            let evs = self.decoder.finish_turn_with_error_text(text, ms);
            self.out.emit_all(evs);
            // The open flag stays set, as for a dead agent: the turn did not finish cleanly.
            self.opened.client.kill().await;
            return false;
        }
        match reply {
            Ok(mut r) => {
                if let Some(e) = &earlier {
                    r.usage = Some(add_usage(e, &r.usage));
                }
                let evs = self.decoder.finish_turn(Ok(r), ms);
                self.out.emit_all(evs);
                self.opened.mark_turn(false);
                true
            }
            Err(e) => {
                let fatal = e.kind == AcpErrorKind::Died || e.timed_out;
                let mut evs = self.decoder.finish_turn(Err(e), ms);
                // What an earlier round used was still spent when a Stop follow-up fails.
                if let Some(e) = &earlier {
                    for ev in &mut evs {
                        if let CcpEvent::TurnEnd(end) = ev {
                            end.usage = token_usage(&Some(e.clone()));
                        }
                    }
                }
                self.out.emit_all(evs);
                if fatal {
                    // The open flag stays set: agy lost this turn's partial answer.
                    self.opened.client.kill().await;
                    return false;
                }
                // A retry resends the user message: the note and the riders it carried go with it.
                // Only when the failed prompt was the first: after a Stop follow-up the riders and
                // note were already delivered by round 1.
                if !followed_up {
                    self.pending_note = note;
                    self.policy.keep_rider(rider);
                }
                self.opened.mark_turn(false);
                true
            }
        }
    }

    /// Closes the text of a round that a follow-up prompt ends: the journal keeps it as a message
    /// and the next round's closing text stands alone, as the shim's `emit_segment` did.
    fn close_round(&mut self) {
        if let Some(m) = self.out.recorder.flush_text(now_ms()) {
            self.out.write(m);
        }
        self.decoder.close_text();
    }

    /// One prompt to agy and everything it sends back until it answers: the updates become CCP
    /// events, commands are read for an interrupt, a mode switch kills agy at once.
    async fn run_prompt(
        &mut self,
        blocks: Vec<Value>,
        cmds: &mut UnboundedReceiver<Cmd>,
        closed: &mut bool,
        cancelled: &mut bool,
    ) -> Result<PromptResult, AcpError> {
        let agy = self.opened.agy_session_id.clone();
        let client = &self.opened.client;
        let updates = &mut self.opened.updates;
        let (decoder, out, policy, notes, queued, drift) =
            (&mut self.decoder, &mut self.out, &self.policy, &mut self.notes, &mut self.queued, &mut self.drift);
        let fut = client.prompt_blocks(&agy, blocks);
        tokio::pin!(fut);
        let mut killed = false;
        let mut gone = false;
        // A turn interrupted before its prompt went out (during the riders) is cancelled as soon
        // as the prompt is registered.
        let mut cancel_now = *cancelled;
        let reply = loop {
            // Biased: the prompt is polled first, so it is registered before any cancel (a
            // cancel sent ahead of it starts no clock).
            tokio::select! {
                biased;
                r = &mut fut => break r,
                _ = std::future::ready(()), if cancel_now => {
                    cancel_now = false;
                    client.cancel(&agy);
                }
                Some(u) = updates.recv() => {
                    take_update(decoder, out, policy, drift, u).await;
                    // Cancelling would leave agy 15 s to ignore us while its calls skip the relay:
                    // the chat ends either way, so stop the process now.
                    if drift.is_some() && !killed {
                        killed = true;
                        client.kill().await;
                    }
                }
                Some(n) = notes.recv() => log::info!("acp driver: {n}"),
                cmd = cmds.recv(), if !gone => {
                    if take_cmd(cmd, out, queued, closed, &mut gone) && !*cancelled {
                        *cancelled = true;
                        client.cancel(&agy);
                    }
                }
            }
        };
        // Updates the agent sent before its reply are already queued.
        while let Ok(u) = updates.try_recv() {
            take_update(decoder, out, policy, drift, u).await;
        }
        while let Ok(n) = notes.try_recv() {
            log::info!("acp driver: {n}");
        }
        // A call that never ended must not leave its card spinning, or its lock held.
        let open = decoder.close_open_tools();
        out.emit_all(open);
        policy.hooks().release_all().await;
        reply
    }

    pub fn session_id(&self) -> &str {
        &self.session_id
    }
}

/// A command that came in while a turn runs. True for an interrupt, whose ack is already out: the
/// pump reads it ahead of the end the stop causes. Still read after a close, so an interrupt sent
/// behind it is answered.
pub(crate) fn take_cmd(cmd: Option<Cmd>, out: &mut Out, queued: &mut VecDeque<UserTurn>, closed: &mut bool, gone: &mut bool) -> bool {
    match cmd {
        Some(Cmd::Interrupt { request_id }) => {
            out.emit(CcpEvent::InterruptAck { request_id, ok: true });
            return true;
        }
        // After a close nothing new starts.
        Some(Cmd::Prompt(t)) => {
            if !*closed {
                queued.push_back(t);
            }
        }
        // Asked to close: the turn still ends with its result.
        Some(Cmd::Close) => *closed = true,
        // The sender is gone: no command can follow, and polling it again would spin.
        None => {
            *closed = true;
            *gone = true;
        }
    }
    false
}

/// Awaits one of Joe's hooks inside a turn (a prompt rider, a Stop check), which takes as long as
/// his script does, while still reading the commands, so an interrupt is acked at once rather
/// than once the hook is done. True when an interrupt came in. Shared with the Codex chat.
pub(crate) async fn reading_cmds<T>(
    hook: impl std::future::Future<Output = T>,
    out: &mut Out,
    queued: &mut VecDeque<UserTurn>,
    cmds: &mut UnboundedReceiver<Cmd>,
    closed: &mut bool,
) -> (T, bool) {
    tokio::pin!(hook);
    let (mut interrupted, mut gone) = (false, false);
    loop {
        tokio::select! {
            biased;
            v = &mut hook => return (v, interrupted),
            cmd = cmds.recv(), if !gone => interrupted |= take_cmd(cmd, out, queued, closed, &mut gone),
        }
    }
}

/// One update from agy: its events out, and the bookkeeping a finished call or a mode switch needs.
/// The same for an update read as the prompt runs and one read after its reply, since the prompt is
/// polled first and a call's last update can sit behind the reply.
async fn take_update<H: TurnHooks>(decoder: &mut AcpDecoder, out: &mut Out, policy: &TurnPolicy<H>, drift: &mut Option<String>, u: SessionUpdate) {
    let ended = finished_call(&u);
    // Joe's after-tool hooks read what the call reported, only for a call that worked.
    let worked = completed_output(&u);
    let evs = decoder.update(u);
    out.emit_all(evs);
    // The call is over, so a commit lock it took is given back now.
    if let Some(id) = ended {
        policy.hooks().release(&id).await;
        match worked {
            Some(text) => policy.rules().post_tool(&id, &text).await,
            None => policy.rules().forget_call(&id),
        }
    }
    if let Some(mode) = decoder.take_mode_drift() {
        *drift = Some(mode);
    }
}

/// A running core chat: the write half, the read half and the task that drives both.
pub struct CoreChat {
    pub driver: AcpDriver,
    pub events: AcpEvents,
    pub task: JoinHandle<i32>,
}

/// The write half: prompts, interrupts and the close, handed to the chat's task in order.
#[derive(Clone)]
pub struct AcpDriver {
    tx: UnboundedSender<Cmd>,
}

impl AcpDriver {
    pub(crate) fn new(tx: UnboundedSender<Cmd>) -> AcpDriver {
        AcpDriver { tx }
    }

    /// A turn with its images, which `Driver::send_prompt` has no room for.
    pub fn send_turn(&self, turn: UserTurn) -> io::Result<()> {
        self.tx.send(Cmd::Prompt(turn)).map_err(|_| ended())
    }

    /// An interrupt under an id the caller chose, so it can flag the id before the chat answers it
    /// (`InterruptAck` carries the id back to the pump).
    pub fn interrupt_with(&self, request_id: String) -> io::Result<()> {
        self.tx.send(Cmd::Interrupt { request_id }).map_err(|_| ended())
    }
}

fn ended() -> io::Error {
    io::Error::new(io::ErrorKind::BrokenPipe, "the chat has ended")
}

impl Driver for AcpDriver {
    async fn send_prompt(&self, prompt: Prompt<'_>) -> io::Result<()> {
        self.send_turn(UserTurn {
            wire: prompt.wire.to_string(),
            clean: prompt.clean.to_string(),
            is_meta: prompt.is_meta,
            author: prompt.author.map(str::to_string),
            images: Vec::new(),
        })
    }

    async fn send_bare(&self, _text: &str) -> io::Result<()> {
        Err(io::Error::new(io::ErrorKind::Unsupported, "this chat has no slash commands the daemon can issue"))
    }

    async fn interrupt(&self) -> io::Result<()> {
        self.interrupt_with(format!("interrupt-{}", uuid::Uuid::new_v4()))
    }

    async fn close_input(&self) -> io::Result<()> {
        self.tx.send(Cmd::Close).map_err(|_| ended())
    }
}

/// The read half: what the chat reports, one CCP event per read.
pub struct AcpEvents {
    rx: UnboundedReceiver<CcpEvent>,
}

impl AcpEvents {
    pub(crate) fn new(rx: UnboundedReceiver<CcpEvent>) -> AcpEvents {
        AcpEvents { rx }
    }
}

impl DriverEvents for AcpEvents {
    /// Cancel safe: the one await is a channel receive.
    async fn next_event(&mut self) -> io::Result<Option<Incoming>> {
        Ok(self.rx.recv().await.map(|ev| Incoming { events: vec![ev], trust_prompt: false, line: Vec::new() }))
    }
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

fn add_usage(a: &Usage, b: &Option<Usage>) -> Usage {
    let b = b.clone().unwrap_or_default();
    let sum = |x: Option<u64>, y: Option<u64>| Some(x.unwrap_or(0) + y.unwrap_or(0));
    Usage {
        input_tokens: sum(a.input_tokens, b.input_tokens),
        output_tokens: sum(a.output_tokens, b.output_tokens),
        cached_read_tokens: sum(a.cached_read_tokens, b.cached_read_tokens),
        cached_write_tokens: sum(a.cached_write_tokens, b.cached_write_tokens),
        thought_tokens: sum(a.thought_tokens, b.thought_tokens),
        total_tokens: sum(a.total_tokens, b.total_tokens),
    }
}

fn token_usage(u: &Option<Usage>) -> TokenUsage {
    let u = u.clone().unwrap_or_default();
    TokenUsage {
        input: u.input_tokens.unwrap_or(0),
        output: u.output_tokens.unwrap_or(0),
        cache_creation: u.cached_write_tokens.unwrap_or(0),
        cache_read: u.cached_read_tokens.unwrap_or(0),
    }
}

#[cfg(test)]
#[path = "chat_tests.rs"]
mod tests;
