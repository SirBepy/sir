//! The save step before a compaction (docs/forever-chat-plan.md B1 and section 5).
//!
//! A forever chat never reaches rule 12's close, so what it learned (a memory, a
//! todo, its retro) would live only in a summary the CLI writes of it. Before the
//! daemon sends `/compact` it therefore gives the chat one ordinary turn to save
//! that (`~/.claude/refs/save-step.md`, "whenever the app asks for it before a
//! compaction") and writes its retro, then compacts when that turn ends.
//!
//! The turn is bounded, because a compaction must never wait on a chat that will
//! not finish: [`SAVE_LIMIT`] after the ask the idle sweep interrupts it, and the
//! turn's end starts the compaction either way. An ask is not repeated within
//! [`SAVE_FRESH`], so a save that was cut short, or a compaction skipped behind it
//! (a card opened meanwhile), never costs a second turn. An API-credit account and
//! Jarvis skip the step: the first pays full price for every extra turn and cannot
//! afford even this one, the second is a router, not a chat that does work to save.

use super::{
    chats, compacting_in, restage, run_after, saving_in, Facts, Saving, Skip, Trigger, IDLE_FLOOR_TOKENS, IN_FLIGHT_LIMIT, SETTLE,
};
use crate::daemon::state::DaemonState;
use std::sync::Arc;
use std::time::{Duration, Instant};

/// How long the save turn may run before the idle sweep interrupts it. A turn
/// that writes a few memory and todo files takes well under this.
#[cfg(not(test))]
pub const SAVE_LIMIT: Duration = Duration::from_secs(5 * 60);
/// Short in a test build: tests backdate an `Instant` by it and an `Instant`
/// counts from boot.
#[cfg(test)]
pub const SAVE_LIMIT: Duration = Duration::from_secs(50);

/// A save asked this recently counts as done: the next compaction goes straight
/// out.
pub const SAVE_FRESH: Duration = Duration::from_secs(30 * 60);

/// Whether a chat whose last ask was `since_last` ago is due another one.
pub fn due(since_last: Option<Duration>) -> bool {
    since_last.is_none_or(|d| d >= SAVE_FRESH)
}

/// What the chat is told. Built by the daemon alone, so it may travel as an
/// `is_meta` turn (no byte of it comes from a sub or a peer). `retro` is false
/// for a chat `main_chat_retro` refuses.
pub fn ask_text(retro: bool) -> String {
    let mut text = String::from(
        "The app is about to compact this chat in place, so everything not saved by the end of this turn survives only as a summary. Do the save step now: follow ~/.claude/refs/save-step.md if it exists (memory, then todos), and otherwise save any lasting fact, correction or deferred work from this chat that is not saved yet. A chat with nothing new since its last save step skips it silently.",
    );
    if retro {
        text.push_str(" Then write this chat's retro with the main_chat_retro tool; a chat that is compacted instead of closed never reaches rule 12's close, and every call is saved as its own file.");
    }
    // The Stop hook still wants a status report from every turn; the wake stamp on the
    // turn ([`begin_save`]) lifts its send_message duty, so naming the report is
    // what stops a "send Joe a message" block against the "no message" line below.
    text.push_str(&format!(
        " End the turn with report_turn_status set to done. Start no new work, send Joe no message and ask him nothing. Keep this turn short: it is cut off after {} and the compaction goes ahead either way.",
        super::super::idle_freeze::describe(SAVE_LIMIT)
    ));
    text
}

/// Whether the compaction a save turn was asked for still goes ahead once that
/// turn ended. The trigger's own quiet-time test is not repeated, since the save
/// turn itself was the chat's last activity; its size test is, because the CLI may
/// have compacted the chat meanwhile.
pub fn decide_after_save(f: &Facts, trigger: Trigger) -> Result<(), Skip> {
    if !f.main_chat {
        return Err(Skip::NotMainChat);
    }
    if f.harness {
        return Err(Skip::HarnessAccount);
    }
    if trigger == Trigger::PutAway {
        super::decide::put_away_size_gate(f)?;
    } else if trigger != Trigger::Manual {
        let threshold = f.threshold.filter(|t| t.on).ok_or(Skip::Off)?;
        let occupancy = f.occupancy.ok_or(Skip::NoUsageYet)?;
        let floor = if trigger == Trigger::Idle { IDLE_FLOOR_TOKENS } else { threshold.tokens };
        if occupancy < floor {
            return Err(Skip::BelowThreshold);
        }
        if f.retry_at.is_some_and(|at| occupancy < at) {
            return Err(Skip::RecentlyFailed);
        }
    }
    if trigger == Trigger::Idle && f.api_credit {
        return Err(Skip::ApiCreditAccount);
    }
    super::ready(f)
}

/// Gives `session_id` its save-step turn ([`save_step`]) before the compaction
/// `trigger` asked for. The chat is busy for it like for any turn, so every
/// sender sees it mid-turn; what Joe types is held ([`hold_typed`]) and goes out as
/// his next turn at its end, since the chat was told to start no new work. That end
/// then starts the compaction ([`after_save`]), unless the delivered message made the
/// chat busy again, in which case the next trigger compacts without another save.
pub(super) async fn begin_save(
    state: &Arc<DaemonState>,
    session_id: &str,
    session: &Arc<crate::daemon::session::Session>,
    trigger: Trigger,
) -> Result<(), Skip> {
    let retro = crate::sessions::chat_config::get(session_id).is_some_and(|c| c.subchats_on);
    // The same race as `run_after`'s busy re-read: nothing awaits from here to the
    // busy flag.
    {
        let inst = state.registry.get(session_id).ok_or(Skip::Unavailable)?;
        if inst.busy {
            return Err(Skip::Busy);
        }
        let mut all = chats();
        let chat = all.entry(session_id.to_string()).or_default();
        if chat.incarnation != session.incarnation {
            return Err(Skip::FirstAfterRestart);
        }
        if compacting_in(chat) || saving_in(chat) {
            return Err(Skip::AlreadyCompacting);
        }
        // A flight past the limit never ended; its entry would make this save turn's
        // end look like a compaction's.
        chat.in_flight = None;
        chat.saving = Some(Saving { incarnation: session.incarnation, started: Instant::now(), prior_awaiting: inst.awaiting, trigger, cut_off: false });
        chat.last_save = Some(Instant::now());
        // Opened by the daemon, not by Joe: the Stop hook then asks no send_message of a
        // turn that was told to send Joe nothing.
        state.registry.set_busy_from_wake(session_id);
    }
    crate::sessions::chat_state::set_busy(session_id, true);
    crate::daemon::machines::publish_instances_changed(state);
    log::info!("compaction: session {session_id} asked to run its save step first ({trigger:?} trigger)");
    // `send_message` stores its text as the prompt a rate-limit replay resends; the ask must
    // never be replayed hours later on a chat that was not compacted. Joe's previous prompt
    // was answered long ago, so it is no better: blank, the replay says "continue".
    let sent = crate::daemon::lifecycle::send_message(session, &ask_text(retro), true).await;
    if let Ok(mut prompt) = session.last_prompt.lock() {
        prompt.clear();
    }
    if let Err(e) = sent {
        log::warn!("compaction: session {session_id} save-step ask failed: {e}");
        abandon_save(state, session_id, session.incarnation);
        return Err(Skip::NoLiveChild);
    }
    Ok(())
}

/// Undoes [`begin_save`]'s bookkeeping when the ask could not be written. What Joe
/// typed while the write was in flight was held ([`hold_typed`] counts the save as
/// running from the moment it is set), so it goes out the usual way instead of
/// waiting on a turn that never started.
pub(super) fn abandon_save(state: &Arc<DaemonState>, session_id: &str, incarnation: u64) {
    let held = {
        let mut all = chats();
        // A respawn meanwhile replaced the chat's state and already handed its held list
        // back; what is there now belongs to the new child.
        let Some(chat) = all.get_mut(session_id).filter(|c| c.incarnation == incarnation) else { return };
        chat.saving = None;
        chat.last_save = None;
        std::mem::take(&mut chat.held)
    };
    state.registry.set_busy(session_id, false);
    crate::sessions::chat_state::set_busy(session_id, false);
    crate::daemon::machines::publish_instances_changed(state);
    restage(state, session_id, held);
}

/// The pump's hook at a quiet turn end: when it was a save-step turn, the
/// compaction it was asked for goes ahead a few seconds later, unless the chat
/// is no longer ready for one (a card opened, the CLI compacted it meanwhile);
/// then the next trigger takes it, without another save turn
/// ([`SAVE_FRESH`]). Detached, as [`after_turn`] is.
pub fn after_save(state: &Arc<DaemonState>, session_id: &str) {
    let Some(trigger) = chats().get_mut(session_id).and_then(|c| {
        let trigger = c.saved_for.take();
        c.after_save_pending |= trigger.is_some();
        trigger
    }) else {
        return;
    };
    let state = state.clone();
    let session_id = session_id.to_string();
    tokio::spawn(async move {
        tokio::time::sleep(SETTLE).await;
        let outcome = run_after(&state, &session_id, trigger, true).await;
        // After the run: a started compaction is `in_flight` by then, so the chat never
        // reads as idle in between.
        if let Some(chat) = chats().get_mut(&session_id) {
            chat.after_save_pending = false;
        }
        if let Err(skip) = outcome {
            log::info!("compaction: session {session_id} saved, not compacted now: {}", skip.reason());
        }
    });
}

/// Hands what Joe typed during a save turn whose end never reached the pump to the
/// chat's held queue. Past [`IN_FLIGHT_LIMIT`] the entry no longer counts as running
/// ([`saving_in`]), and the only other way out for `held` is the next turn's end
/// ([`take_finished`]), which a chat that stays quiet never produces.
fn drain_stale_saves(state: &Arc<DaemonState>) {
    let stale: Vec<(String, Vec<String>)> = chats()
        .iter_mut()
        .filter(|(_, c)| c.saving.as_ref().is_some_and(|s| s.started.elapsed() >= IN_FLIGHT_LIMIT) && !c.held.is_empty() && !compacting_in(c))
        .map(|(id, c)| {
            c.saving = None;
            (id.clone(), std::mem::take(&mut c.held))
        })
        .collect();
    for (id, held) in stale {
        log::warn!("compaction: session {id} save step never ended, handing {} typed message(s) to the held queue", held.len());
        restage(state, &id, held);
    }
}

/// Interrupts each save-step turn that has run past [`SAVE_LIMIT`], once.
/// The interrupt ends the turn, and that end starts the compaction, so a chat that
/// cannot finish its save never holds the compaction off. A turn whose end never
/// comes at all is forgotten after [`IN_FLIGHT_LIMIT`], and what Joe typed meanwhile
/// goes out ([`drain_stale_saves`]).
pub(super) async fn cut_off_overdue_saves(state: &Arc<DaemonState>) {
    drain_stale_saves(state);
    let overdue: Vec<String> = chats()
        .iter_mut()
        .filter_map(|(id, c)| {
            let saving = c.saving.as_mut()?;
            let age = saving.started.elapsed();
            // A turn past [`IN_FLIGHT_LIMIT`] is [`saving_in`]'s stale case: nothing to interrupt.
            (!saving.cut_off && age >= SAVE_LIMIT && age < IN_FLIGHT_LIMIT).then(|| {
                saving.cut_off = true;
                id.clone()
            })
        })
        .collect();
    for id in overdue {
        log::warn!("compaction: session {id} save step ran past {:?}, interrupting it", SAVE_LIMIT);
        if let Err(e) = crate::daemon::lifecycle::cancel_turn(&state.sessions, &id).await {
            log::warn!("compaction: session {id} save step interrupt failed: {e}");
            // Tried again on the next tick, until the turn ends or goes stale.
            if let Some(saving) = chats().get_mut(&id).and_then(|c| c.saving.as_mut()) {
                saving.cut_off = false;
            }
        }
    }
}
