//! A core Codex chat's turn loop (C2b): the in-process counterpart of `acp::chat::AcpChat`, step
//! for step, over the app-server's turn model.
//!
//! [`CodexChat`] owns an opened thread and runs its turns the way the Google chat does: the riders
//! and Joe's startup hooks in front of the user's words, the approval relay on every request, the
//! one Stop follow-up, the interrupt, a kill mid-turn told to the model next time. The output is
//! the same too: CCP events for the pump (through the `acp` driver's halves, so the daemon's
//! `Session` and pump run unchanged) and the chat's journal (`acp::record::Recorder` shapes it).
//!
//! What differs from Google, because Codex works differently: a turn is `turn/start` then a stream
//! of notifications that ends in `turn/completed` (there is no prompt reply to await), an
//! interrupt is `turn/interrupt` (the open approval cards are answered `cancel` by the client),
//! and there is no mode that can drift.

use std::collections::VecDeque;
use std::time::Instant;

use serde_json::{json, Value};
use tokio::sync::mpsc::{self, UnboundedReceiver};

use super::approval::CodexRelay;
use super::decode::{Completed, CodexDecoder};
use super::env::CodexEnv;
use super::error::CodexErrorKind;
use super::inputs::mcp_config;
use super::open::{open, OpenError, OpenParams, Opened};
use super::wire::{text_input, ApprovalPolicy, TurnParams};
use crate::chat_core::drivers::acp::chat::{reading_cmds, take_cmd, AcpDriver, AcpEvents, Cmd, CoreChat, Out, UserTurn};
use crate::chat_core::drivers::acp::record::Recorder;
use crate::chat_core::drivers::EXIT_AGENT_LOST;
use crate::chat_core::event::CcpEvent;
use crate::chat_core::ext::ErrorKind;
use crate::chat_core::hooks::TurnHooks;
use crate::chat_core::policy::TurnPolicy;
use crate::harness::acp::wire::McpServer;
use crate::harness::rules::Rules;
use std::sync::{Arc, Mutex};

/// What a Codex chat is started from.
pub struct StartParams<H> {
    /// The Conductor chat id: the session map's and the journal's key.
    pub session_id: String,
    pub resume: bool,
    pub model: Option<String>,
    pub effort: Option<String>,
    /// The developer instructions (`inputs::developer_instructions`).
    pub instructions: String,
    pub mcp: Vec<McpServer>,
    /// The daemon's guards and card for this chat (`InProcessHooks` in the daemon).
    pub hooks: H,
    /// Joe's hook rules for this chat (`policy::open_rules`).
    pub rules: Arc<Rules>,
    /// The chat's journal (`journal::shared_writer`); `None` writes none.
    pub journal: Option<Arc<Mutex<crate::chat_core::journal::JournalWriter>>>,
    /// `Untrusted` for a sub (its write guard then sees every write), `OnRequest` otherwise.
    pub approval: ApprovalPolicy,
}

pub struct CodexChat<H> {
    session_id: String,
    opened: Opened,
    decoder: CodexDecoder,
    policy: TurnPolicy<H>,
    /// What the approval relay says about a refusal (Codex's decline carries no reason).
    notes: UnboundedReceiver<String>,
    out: Out,
    /// A note for the model, put ahead of the next prompt.
    pending_note: Option<String>,
    /// User turns that arrived during a turn: a second prompt waits for the turn, never steers it.
    queued: VecDeque<UserTurn>,
    cwd: String,
    model: Option<String>,
    effort: Option<String>,
    approval: ApprovalPolicy,
}

/// A round that did not end with a `turn/completed`: the text the chat shows, and whether the
/// server is gone, which ends the chat.
struct RoundFailed {
    text: String,
    kind: Option<ErrorKind>,
    fatal: bool,
}

impl<H: TurnHooks + Clone> CodexChat<H> {
    /// Opens the thread (guarded spawn, account check, resume or start) with the approval relay
    /// answering every request. Joe's startup hooks run once it is open.
    pub async fn start(env: &CodexEnv, p: StartParams<H>) -> Result<CodexChat<H>, OpenError> {
        let (notes_tx, notes) = mpsc::unbounded_channel();
        let mut policy = TurnPolicy::new(p.hooks, p.rules.clone());
        let handler = CodexRelay { notes: notes_tx, hooks: policy.hooks().clone(), rules: p.rules, refusals: policy.refusals() }.handler();
        let config = mcp_config(&p.mcp);
        let params = OpenParams {
            session_id: &p.session_id,
            resume: p.resume,
            model: p.model.as_deref(),
            instructions: &p.instructions,
            config: config.as_ref(),
            approval: p.approval,
        };
        let mut opened = open(env, params, handler).await?;
        policy.begin().await;
        let pending_note = opened.note.take().map(str::to_string);
        Ok(CodexChat {
            session_id: p.session_id,
            opened,
            decoder: CodexDecoder::new(),
            policy,
            notes,
            out: Out::new(p.journal),
            pending_note,
            queued: VecDeque::new(),
            cwd: env.cwd.to_string_lossy().into_owned(),
            model: p.model.filter(|m| !m.is_empty() && m != "default"),
            effort: p.effort.filter(|e| !e.is_empty() && e != "default"),
            approval: p.approval,
        })
    }

    /// Runs the chat on its own task and hands back its two halves (the same ones the Google
    /// chat hands the session and the pump).
    pub fn spawn(mut self) -> CoreChat {
        let (events_tx, events_rx) = mpsc::unbounded_channel();
        let (cmd_tx, cmd_rx) = mpsc::unbounded_channel();
        self.out.attach(events_tx);
        let task = tokio::spawn(self.run(cmd_rx));
        CoreChat { driver: AcpDriver::new(cmd_tx), events: AcpEvents::new(events_rx), task }
    }

    /// Runs until the commands end or the server is gone. The exit code is 0 for a clean end and
    /// [`EXIT_AGENT_LOST`] for a server lost mid-turn.
    pub async fn run(mut self, mut cmds: UnboundedReceiver<Cmd>) -> i32 {
        let mut closed = false;
        let code = loop {
            // A close ends the chat at the turn it was sent in: a prompt that waited behind that
            // turn is dropped with it, never run after the daemon asked the chat to end.
            if closed {
                self.opened.client.kill().await;
                break 0;
            }
            let next = match self.queued.pop_front() {
                Some(t) => t,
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

    /// One turn. False when the server is gone and the chat must end.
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
        let mut input = vec![text_input(&prompt)];
        // UNVERIFIED shape until C4: the schema's `image` input takes a url, and a data url is one.
        input.extend(user.images.iter().map(|i| json!({"type": "image", "url": format!("data:{};base64,{}", i.mime, i.data)})));
        // An interrupt during the riders still starts the turn, interrupted at once: Codex keeps
        // the user's words, as `claude` keeps a message interrupted right after it was sent.
        let mut cancelled = interrupted;
        let mut round = self.run_round(input, cmds, closed, &mut cancelled).await;

        let mut followed_up = false;
        // The calls Joe's rules refused this turn, told to the model once the turn ends. Taken
        // whether or not a follow-up follows, so a refusal of an interrupted turn does not leak
        // into the next one.
        let refused = self.policy.take_refusals();
        // Stop is not asked of a turn that was interrupted or failed.
        if matches!(&round, Ok(c) if c.status == super::decode::Status::Completed) && !cancelled {
            let last = self.out.recorder.pending_text().to_string();
            let (follow_up, interrupted) = reading_cmds(self.policy.follow_up(&last, &refused), &mut self.out, &mut self.queued, cmds, closed).await;
            // An interrupt during Joe's Stop hook ends the turn as it stands: no follow-up.
            cancelled = interrupted;
            if let Some(follow_up) = follow_up.filter(|_| !interrupted) {
                followed_up = true;
                self.close_round();
                round = self.run_round(vec![text_input(&follow_up)], cmds, closed, &mut cancelled).await;
                // The loop guard: the Stop after a block is told so, and its answer is not read.
                if matches!(&round, Ok(c) if c.status == super::decode::Status::Completed) && !cancelled {
                    let last = self.out.recorder.pending_text().to_string();
                    reading_cmds(self.policy.close_stop(&last), &mut self.out, &mut self.queued, cmds, closed).await;
                }
            }
        }

        let ms = started.elapsed().as_millis() as u64;
        match round {
            Ok(done) => {
                let evs = self.decoder.finish_turn(done, ms);
                self.out.emit_all(evs);
                self.opened.mark_turn(false);
                true
            }
            Err(f) => {
                let evs = self.decoder.finish_turn_with_error_text(f.text, f.kind, ms);
                self.out.emit_all(evs);
                if f.fatal {
                    // The open flag stays set: Codex lost this turn's partial answer.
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
    /// and the next round's closing text stands alone.
    fn close_round(&mut self) {
        if let Some(m) = self.out.recorder.flush_text(now_ms()) {
            self.out.write(m);
        }
        self.decoder.close_text();
    }

    /// One `turn/start` and everything the server sends until `turn/completed`: the notifications
    /// become CCP events, commands are read for an interrupt.
    async fn run_round(
        &mut self,
        input: Vec<Value>,
        cmds: &mut UnboundedReceiver<Cmd>,
        closed: &mut bool,
        cancelled: &mut bool,
    ) -> Result<Completed, RoundFailed> {
        let thread = self.opened.thread_id.clone();
        let params = TurnParams { cwd: &self.cwd, model: self.model.as_deref(), effort: self.effort.as_deref(), approval: self.approval };
        let turn = match self.opened.client.turn_start(&thread, &input, &params).await {
            Ok(t) => t,
            Err(e) => return Err(failure_of(&e)),
        };
        let client = &self.opened.client;
        // A turn interrupted before it started (during the riders) is stopped as soon as it has an id.
        if *cancelled {
            if let Err(e) = client.turn_interrupt(&thread, &turn.turn_id).await {
                log::warn!("codex driver: turn/interrupt failed: {}", e.message);
            }
        }
        let notifications = &mut self.opened.notifications;
        let (decoder, out, policy, notes, queued) = (&mut self.decoder, &mut self.out, &self.policy, &mut self.notes, &mut self.queued);
        let mut gone = false;
        // The reader never ends while a grandchild of a dead server holds stdout open (the Windows
        // `codex.cmd` chain), so the notification channel alone cannot report that death.
        let mut alive_check = tokio::time::interval(std::time::Duration::from_millis(500));
        let result = loop {
            tokio::select! {
                biased;
                n = notifications.recv() => {
                    let Some(n) = n else {
                        break Err(RoundFailed { text: "The Codex app-server stopped unexpectedly.".to_string(), kind: None, fatal: true });
                    };
                    // A late end of an earlier turn is not this turn's.
                    if n.method == "turn/completed" && n.params.pointer("/turn/id").and_then(Value::as_str).is_some_and(|id| id != turn.turn_id) {
                        continue;
                    }
                    if let Some(done) = take_notification(decoder, out, policy, &n.method, &n.params).await {
                        break Ok(done);
                    }
                }
                Some(n) = notes.recv() => log::info!("codex driver: {n}"),
                // After the notifications, so what the server sent before it died is still read.
                _ = alive_check.tick() => {
                    if client.is_dead() {
                        break Err(RoundFailed { text: "The Codex app-server stopped unexpectedly.".to_string(), kind: None, fatal: true });
                    }
                }
                cmd = cmds.recv(), if !gone => {
                    if take_cmd(cmd, out, queued, closed, &mut gone) && !*cancelled {
                        *cancelled = true;
                        if let Err(e) = client.turn_interrupt(&thread, &turn.turn_id).await {
                            log::warn!("codex driver: turn/interrupt failed: {}", e.message);
                        }
                    }
                }
            }
        };
        while let Ok(n) = notes.try_recv() {
            log::info!("codex driver: {n}");
        }
        // A call that never ended must not leave its card spinning, or its lock held.
        let open = decoder.close_open_tools();
        out.emit_all(open);
        policy.hooks().release_all().await;
        result
    }

    pub fn session_id(&self) -> &str {
        &self.session_id
    }
}

/// One notification: its events out, the bookkeeping a finished call needs, and the turn's end
/// when it is one. The call is over, so a commit lock it took is given back now, and Joe's
/// after-tool hooks read what it reported (only for a call that worked).
async fn take_notification<H: TurnHooks>(
    decoder: &mut CodexDecoder,
    out: &mut Out,
    policy: &TurnPolicy<H>,
    method: &str,
    params: &Value,
) -> Option<Completed> {
    let d = decoder.notification(method, params);
    out.emit_all(d.events);
    for f in d.finished {
        policy.hooks().release(&f.item_id).await;
        match f.output {
            Some(text) => policy.rules().post_tool(&f.item_id, &text).await,
            None => policy.rules().forget_call(&f.item_id),
        }
    }
    d.completed
}

/// What a failed call to the server is shown as.
fn failure_of(e: &super::CodexError) -> RoundFailed {
    let fatal = matches!(e.kind, CodexErrorKind::Died | CodexErrorKind::Timeout);
    let (text, kind) = match e.kind {
        CodexErrorKind::Auth => (e.message.clone(), Some(ErrorKind::Auth)),
        CodexErrorKind::Transient => (super::decode::transient_wording(&e.message), Some(ErrorKind::Transient)),
        _ => (e.message.clone(), None),
    };
    RoundFailed { text, kind, fatal }
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

#[cfg(test)]
#[path = "chat_tests.rs"]
mod tests;
