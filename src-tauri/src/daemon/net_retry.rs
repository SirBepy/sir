//! A chat or sub whose turn ended on a transport blip (no DNS, a reset
//! connection, a 5xx, "overloaded") goes on by itself instead of sitting idle. The
//! CLI gives up after its own few retries and ends the turn with an error `result`
//! line; nothing else notices, because an errored turn runs no Stop hook, so a sub
//! sat dead for hours (2026-12-16, a release gate: "API Error: Can't reach the API
//! server ... (ENOTFOUND)").
//!
//! The pump hands each live turn end to [`after_turn`]. A transient error
//! ([`classify`]) schedules a resend after a backoff ([`delay_for`]: 5 s, 20 s, 60 s,
//! then every 5 minutes, [`MAX_ATTEMPTS`] tries, about half an hour); a turn that
//! ends without one forgets the retry. While one is waiting the row carries
//! `Instance.reconnecting`, the chat's one quiet marker: no message row and no Feed
//! card per attempt. Only when the tries run out does [`give_up`] raise ONE card
//! (start again or drop it) and, for a sub, wake its main chat as plumbing.
//!
//! What is resent: the turn reached the CLI (its `result` line is how we know), so
//! its prompt is already in the conversation. Resending it would put a second copy
//! in front of the model, so the resend is the bare "Continue" the interrupted-turn
//! resume uses, announced to the provenance ledger as `continue`. A retry is dropped
//! when anything else moved the chat first (Joe typed, a wake started a turn, the
//! chat froze or ended): [`run_attempt`] re-reads the row after the sleep and sends
//! only into the same idle turn it was scheduled for.
//!
//! In memory on purpose: a restart cuts the wait, and [`sweep`] finds the
//! errored-and-idle sub again from its transcript (it also covers a sub whose child
//! died or a turn this daemon never saw end).

use crate::daemon::provenance::Source;
use crate::daemon::state::DaemonState;
use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

mod card;
pub(crate) mod classify;
mod sweep;
#[cfg(test)]
mod tests;

pub(crate) use sweep::sweep;

/// What the resend says. The turn's own prompt is already in the conversation.
pub(crate) const RETRY_TEXT: &str = "Continue from where you left off.";

/// Tries before the card: 5 s, 20 s, 60 s, then six waits of 5 minutes, 31 minutes in all.
pub(crate) const MAX_ATTEMPTS: u32 = 9;

/// Longest a resend (which may respawn the child) may take before it counts as a failed try.
const SEND_TIMEOUT: Duration = Duration::from_secs(180);

/// The wait before try number `attempt` (1-based); `None` past [`MAX_ATTEMPTS`].
pub(crate) fn delay_for(attempt: u32) -> Option<Duration> {
    match attempt {
        1 => Some(Duration::from_secs(5)),
        2 => Some(Duration::from_secs(20)),
        3 => Some(Duration::from_secs(60)),
        4..=MAX_ATTEMPTS => Some(Duration::from_secs(300)),
        _ => None,
    }
}

type SendFuture = Pin<Box<dyn Future<Output = Result<(), String>> + Send>>;
/// How the resend is written; a test swaps it for a recorder.
pub(crate) type Sender = Arc<dyn Fn(Arc<DaemonState>, String) -> SendFuture + Send + Sync>;

pub(crate) fn real_sender() -> Sender {
    Arc::new(|state, id| {
        Box::pin(async move {
            // Named, so the resend never reads as a message Joe typed (`daemon::provenance`).
            crate::daemon::provenance::announce_source(&id, RETRY_TEXT, Source::Continue);
            crate::daemon::lifecycle::send_message_with_respawn(&state, &id, RETRY_TEXT, false)
                .await
                .map_err(|e| e.to_string())
        })
    })
}

struct Entry {
    /// Tries made or scheduled in this run of failures.
    attempt: u32,
    /// The turn the failure ended: a retry sends only while the row is still at it.
    gen: u64,
    /// Names the scheduled task; a newer schedule supersedes an older one.
    token: u64,
    /// A resend is scheduled and not written yet.
    waiting: bool,
}

#[derive(Default)]
struct Book {
    retries: HashMap<String, Entry>,
    /// Chats the tries ran out for, until something new happens on them: the sweep
    /// must not start the same run again and raise a second card.
    gave_up: HashSet<String>,
}

static BOOK: Mutex<Option<Book>> = Mutex::new(None);
static NEXT_TOKEN: AtomicU64 = AtomicU64::new(1);

fn with_book<R>(f: impl FnOnce(&mut Book) -> R) -> R {
    f(BOOK.lock().unwrap_or_else(|p| p.into_inner()).get_or_insert_with(Book::default))
}

/// A resend is scheduled for this chat and has not gone out. The stall sweeps and the
/// nudge leave such a chat alone: it is not stuck, it is reconnecting.
pub(crate) fn is_retrying(session_id: &str) -> bool {
    with_book(|b| b.retries.get(session_id).is_some_and(|e| e.waiting))
}

/// The tries ran out for this chat and Joe has not decided yet.
pub(crate) fn has_given_up(session_id: &str) -> bool {
    with_book(|b| b.gave_up.contains(session_id))
}

/// The stall sweeps and the nudge leave this chat alone: it is reconnecting, or Joe holds
/// the one card about it (a stuck card or a nudge beside it would be a second voice).
pub(crate) fn holds_off_stall_checks(session_id: &str) -> bool {
    with_book(|b| b.gave_up.contains(session_id) || b.retries.get(session_id).is_some_and(|e| e.waiting))
}

/// Whether the daemon may write into this chat on its own account.
fn eligible(state: &DaemonState, session_id: &str) -> bool {
    // Test daemons (wdio, daemon_client tests) must never spend a real turn.
    if std::env::var_os("CC_DAEMON_NO_AUTOSTART").is_some() {
        return false;
    }
    let Some(inst) = state.registry.get(session_id) else { return false };
    inst.ended_at.is_none()
        && !inst.frozen
        && inst.machine.is_none()
        // A finished sub's only turn is an answer round; a resend would restart its job.
        && !(crate::daemon::subchats::is_sub(&inst) && inst.subchat_finished)
        && !crate::daemon::subchats::put_away::is_gated(state, session_id)
        && !crate::daemon::subchats::pause::is_paused(&inst, chrono::Utc::now().timestamp())
}

fn set_marker(state: &Arc<DaemonState>, session_id: &str, on: bool) {
    if state.registry.set_reconnecting(session_id, on) {
        crate::daemon::machines::publish_instances_changed(state);
    }
}

/// The pump's call at a live turn's end. `error` is the transient error the turn's
/// `result` line carried, if any; `skip` is a turn a usage limit rejected or Joe
/// interrupted, which `rate_limit` and `resume_interrupted` own (it only ends the run
/// of failures here). A plain `fn` that spawns: the resend
/// can respawn the child, whose future leads back to the pump calling this
/// (`jarvis_wake::spawn_drain` documents the cycle).
pub(crate) fn after_turn(state: &Arc<DaemonState>, session_id: &str, error: Option<&str>, skip: bool, turn_gen: u64) {
    if skip {
        // A limit rejection or an interrupt ended the retried turn: that run of failures
        // is over (a stale count must not make a later blip start at try 5).
        on_ok_turn(state, session_id);
        return;
    }
    match error {
        Some(error) => on_failed(state, session_id, error, turn_gen, real_sender()),
        None => on_ok_turn(state, session_id),
    }
}

/// A turn ended with no transient error: the connection works, so the run of failures is over.
pub(crate) fn on_ok_turn(state: &Arc<DaemonState>, session_id: &str) {
    let had = with_book(|b| b.retries.remove(session_id).is_some() | b.gave_up.remove(session_id));
    if had {
        set_marker(state, session_id, false);
    }
}

/// The child streamed output again, so it reached the API: the marker goes, the
/// count stays until a turn ends well (a connection that drops mid-stream again and
/// again must still run out of tries).
pub(crate) fn on_stream_started(state: &Arc<DaemonState>, session_id: &str) {
    let (marked, forgot) = with_book(|b| (b.retries.contains_key(session_id), b.gave_up.remove(session_id)));
    if marked || forgot {
        set_marker(state, session_id, false);
    }
}

/// A turn ended on a transient error: schedule the next try, or give up when none is left.
pub(crate) fn on_failed(state: &Arc<DaemonState>, session_id: &str, error: &str, turn_gen: u64, sender: Sender) {
    if !eligible(state, session_id) {
        on_ok_turn(state, session_id);
        return;
    }
    let (attempt, token) = with_book(|b| {
        let e = b.retries.entry(session_id.to_string()).or_insert(Entry { attempt: 0, gen: turn_gen, token: 0, waiting: false });
        e.attempt += 1;
        e.gen = turn_gen;
        e.token = NEXT_TOKEN.fetch_add(1, Ordering::Relaxed);
        e.waiting = e.attempt <= MAX_ATTEMPTS;
        (e.attempt, e.token)
    });
    let Some(delay) = delay_for(attempt) else {
        give_up(state, session_id, error);
        return;
    };
    log::info!("net_retry: {session_id} ended a turn on a transport error, try {attempt}/{MAX_ATTEMPTS} in {}s: {error}", delay.as_secs());
    set_marker(state, session_id, true);
    let (state, id, error) = (state.clone(), session_id.to_string(), error.to_string());
    tokio::spawn(async move { run_attempt(state, id, error, token, delay, sender).await });
}

async fn run_attempt(state: Arc<DaemonState>, id: String, error: String, token: u64, delay: Duration, sender: Sender) {
    tokio::time::sleep(delay).await;
    let gen = with_book(|b| b.retries.get(&id).filter(|e| e.token == token).map(|e| e.gen));
    let Some(gen) = gen else { return };
    // The chat moved on by itself (Joe typed, a wake started a turn, it froze or ended):
    // its newer turn is the one that matters, and a resend would be a second copy.
    let moved = state.registry.get(&id).is_none_or(|i| i.busy) || state.registry.current_turn_gen(&id) != gen;
    if moved || !eligible(&state, &id) || crate::daemon::lifecycle::has_open_prompt(&state, &id).await {
        log::info!("net_retry: {id} moved on before the retry, dropped");
        on_ok_turn(&state, &id);
        return;
    }
    // `waiting` stays set while the write is in flight (a respawn can be slow): the
    // sweeps and the nudge must not start a second run beside it.
    // Bounded, so a respawn that never returns cannot keep the chat "retrying" for good.
    let sent = match tokio::time::timeout(SEND_TIMEOUT, sender(state.clone(), id.clone())).await {
        Ok(r) => r,
        Err(_) => Err("the resend did not finish in time".to_string()),
    };
    match sent {
        Ok(()) => {
            log::info!("net_retry: {id} resent after a transport error");
            // Only this try's own entry: the resent turn may already have failed again
            // and scheduled the next try under a new token.
            with_book(|b| {
                if let Some(e) = b.retries.get_mut(&id).filter(|e| e.token == token) {
                    e.waiting = false;
                }
            });
        }
        Err(e) => {
            // No child, a refused send: the same wait as a failed turn.
            log::warn!("net_retry: resend to {id} failed: {e}");
            on_failed(&state, &id, &error, gen, sender);
        }
    }
}

/// The tries ran out. One card, once per run of failures, and a sub's main chat is told as plumbing.
fn give_up(state: &Arc<DaemonState>, session_id: &str, error: &str) {
    let first = with_book(|b| {
        b.retries.remove(session_id);
        b.gave_up.insert(session_id.to_string())
    });
    set_marker(state, session_id, false);
    if !first {
        return;
    }
    log::warn!("net_retry: {session_id} still cannot reach the API after {MAX_ATTEMPTS} tries, raising the card: {error}");
    let (state, id, error) = (state.clone(), session_id.to_string(), error.to_string());
    tokio::spawn(async move {
        if !card::raise(&state, &id, &error).await {
            // No card means nobody is deciding: the chat is not parked, so the sweep may try again.
            with_book(|b| b.gave_up.remove(&id));
        }
    });
}

/// Joe's "Start again": a fresh run of tries, the first of them in 5 seconds.
pub(crate) fn start_again(state: &Arc<DaemonState>, session_id: &str, sender: Sender) {
    with_book(|b| {
        b.gave_up.remove(session_id);
        b.retries.remove(session_id);
    });
    let gen = state.registry.current_turn_gen(session_id);
    on_failed(state, session_id, "started again", gen, sender);
}
