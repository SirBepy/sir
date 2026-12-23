//! `after_turn`: everything that happens when a turn's `TurnEnd` arrives, in one function.
//!
//! Round K3a of `docs/design/acp-core/plan.md`. The stdout pump used to carry this inline,
//! after it had broadcast the turn's closing events. The order of the steps below is the
//! contract (a message of Joe's written after the busy clear must not be closed by this
//! turn's end, the `waiting_on` notice must precede the awaiting write, and so on), so it is
//! pinned by a recorded call-log test in `turn_end_tests.rs`.
//!
//! Every step goes through [`TurnEffects`], which the daemon implements over its registry,
//! notifier and subchat code (`daemon/pump/turn_effects.rs`) and the tests implement as a
//! recorder. A step decides nothing the function does not: the effect methods are the
//! existing daemon calls, unchanged.

use crate::chat_core::ext::{ErrorKind, TurnEnd};
use crate::daemon::pump::turn_boundary::{TurnAction, TurnBoundary};
use crate::daemon::subchats::compaction::Finished;
use crate::sessions::registry_turn::{ReportedStatus, TurnActivity};
use std::future::Future;

/// What the pump knows about the turn that its `TurnEnd` does not carry.
pub(crate) struct TurnContext<'a> {
    /// The raw text of every `AssistantDelta` this turn, scanned for a `<cc-preview:..>` push.
    pub turn_text: &'a str,
    /// The turn was refused for the plan's usage limit (the rate-limit event came on an
    /// earlier line, so the decoder cannot know).
    pub rejected: bool,
    /// The rejection's `resetsAt`, for the `ErrorKind::UsageLimit` of this end.
    pub rejection_reset: Option<i64>,
    /// The generation of the turn being ended, handed over by whoever opened it.
    pub pump_turn_gen: u64,
}

/// The daemon calls a turn end makes, one method each, in the words of the old pump block.
/// Sync unless the call awaits.
pub(crate) trait TurnEffects {
    /// Drop the shared stream accumulator so an attach between turns gets no stale resync.
    fn clear_streaming(&self);
    /// Re-emit a `<cc-preview:..>` push; the same slug iterates the panel entry in place.
    fn push_preview(&self, slug: String, html: String);
    /// Only an interrupt the child acknowledged counts; consumed by this call.
    fn take_acked_interrupt(&self) -> bool;
    /// `report_turn_status`' verdict for the turn of `gen`, taken once.
    fn take_reported_status(&self, gen: u64) -> Option<ReportedStatus>;
    /// Publish the registry-carried waiting target as a `waiting_on` notification.
    fn publish_waiting_on(&self, target: &serde_json::Value);
    /// A Google chat's fallback verdict when no Stop hook ruled on the turn.
    fn settle_no_stop_hook(&self, awaiting: Option<String>, end: &TurnEnd, ended_cleanly: bool) -> Option<String>;
    /// A Google chat's expired-login card (or its first good turn after one).
    fn harness_card(&self, end: &TurnEnd, good: bool);
    /// `Some` when this turn was the daemon's own compaction or save turn.
    fn take_compaction_end(&self) -> Option<Finished>;
    /// The notify gate learns the turn is over.
    fn turn_ending(&self);
    /// Whether the chat's turn sound should ring for this status (it dedupes repeats).
    fn should_notify_turn_sound(&self, awaiting: Option<&str>) -> bool;
    /// Ring the "done" or "question" sound.
    fn turn_sound(&self, kind: &'static str, awaiting: Option<&str>);
    /// A completed turn ends whatever rate-limit window the account had recorded.
    fn clear_rate_limit(&self);
    /// What the turn's Stop hook saw running.
    fn turn_activity(&self) -> TurnActivity;
    /// Note that the self-reported status was overridden by the activity verdict.
    fn note_status_corrected(&self, reported: Option<&str>, activity: TurnActivity, corrected: Option<&str>);
    /// A question card still open turns a "done" into a question.
    fn settled_awaiting(&self, awaiting: Option<String>) -> impl Future<Output = Option<String>> + Send;
    /// Stamp the status on the registry, only if no newer turn started.
    fn set_awaiting_if_gen(&self, awaiting: Option<String>, gen: u64);
    /// A worker of Jarvis's fleet that hit a terminal state tells Jarvis.
    fn wake_jarvis_for_worker(&self, awaiting: Option<&str>);
    /// The turn-end log line.
    fn log_turn_end(&self, pump_turn_gen: u64, action: TurnAction, interrupted: bool);
    /// Joe's unlock window for the chat closes; ahead of the busy clear.
    fn joe_unlock_end_turn(&self);
    /// Clear `busy` (and its chat-state mirror) when the turn's gen is still current.
    fn clear_busy_if_gen(&self, gen: u64);
    /// A network-error end opens or extends the retry run; a good end closes it.
    fn net_retry_after_turn(&self, transient: Option<&str>, skip: bool, gen: u64);
    /// A turn a spawned sub ran frees its parent's spawn slot.
    fn release_turn_slot(&self);
    /// The compaction manager's note that a live turn ended on this child.
    fn compaction_note_live_turn_end(&self);
    /// What Joe typed during a compaction goes out as his next turn.
    fn compaction_deliver_held(&self, held: Vec<String>);
    /// The end of a save-step turn starts the compaction it was for.
    fn compaction_after_save(&self);
    /// An ordinary turn owes the compaction check.
    fn compaction_after_turn(&self);
    /// An ordinary turn owes the context nudge.
    fn context_nudge_after_turn(&self);
    /// Whether this session is Jarvis.
    fn is_jarvis(&self) -> bool;
    /// Flush Jarvis's queued wakes.
    fn drain_jarvis(&self);
    /// Flush the repo coordination channel's queue for this session.
    fn drain_repo_channel(&self);
    /// Re-read an API-credit account's Console balance.
    fn nudge_api_credit(&self);
    /// Re-read a provider account's balance or key cap.
    fn nudge_provider_usage(&self);
    /// A `<cc-autopilot:..>` marker flips the chat's autopilot.
    fn set_autopilot(&self, active: bool);
    /// `close_session` set `close_requested` on the registry before this turn's end.
    fn take_close_requested(&self) -> bool;
    /// Tear the session down (mark ended, kill the child).
    fn finalize_close(&self);
    /// A sub's turn is over: commit a `finish_subchat` it called, or send the one nudge.
    fn finish_commit(&self, pump_turn_gen: u64) -> impl Future<Output = ()> + Send;
    /// Persist so a daemon restart keeps each chat's last status.
    fn save_snapshot(&self);
    /// Tell the paired machines the instance list changed.
    fn publish_instances_changed(&self);
}

/// Run every effect a turn's end owes, in the order the daemon has always run them.
///
/// `end` is the decoded turn end; `turn` is the pump's boundary tracker, which says whether
/// the end closes a live turn (a `--resume` replay's result line shares the live turn's gen,
/// so the gen guards alone cannot reject it).
pub(crate) async fn after_turn<E: TurnEffects>(fx: &E, turn: &mut TurnBoundary, mut end: TurnEnd, ctx: &TurnContext<'_>) {
    let awaiting = end.awaiting.clone();
    fx.clear_streaming();
    if let Some((slug, html)) = crate::chat::parser::extract_cc_preview_push(ctx.turn_text) {
        fx.push_preview(slug, html);
    }
    // Only an interrupt claude has acknowledged counts: a `result` read before the ack is a
    // replayed line of a resumed child, even when Stop was already clicked, and leaves the
    // unacknowledged entry for the ack still to come.
    let interrupted = fx.take_acked_interrupt();
    end.interrupted = interrupted;
    let action = if interrupted { turn.on_interrupted_result_line() } else { turn.on_result_line() };
    let live_turn = action == TurnAction::TurnEnded;
    // The decoder cannot know a turn was refused for the plan's limit: the rate-limit event
    // came on an earlier line.
    if ctx.rejected && end.is_error {
        end.error_kind = Some(ErrorKind::UsageLimit { reset: ctx.rejection_reset });
    }
    // report_turn_status is authoritative for a live turn; a replayed history line keeps the
    // legacy marker scan.
    let taken_report = if live_turn { fx.take_reported_status(ctx.pump_turn_gen) } else { None };
    // Published while activeTurnChipKey still points at THIS turn.
    if let Some(target) = taken_report.as_ref().and_then(|r| r.waiting_on.as_ref()) {
        fx.publish_waiting_on(target);
    }
    let awaiting = if live_turn { taken_report.map(|r| r.status).or(awaiting) } else { awaiting };
    let awaiting = if live_turn {
        fx.settle_no_stop_hook(awaiting, &end, !interrupted && !ctx.rejected)
    } else {
        awaiting
    };
    // Read off every result line, not only a live turn's: a chat that fails to start answers
    // with a result and no turn.
    fx.harness_card(&end, live_turn && !interrupted && !ctx.rejected);
    // The end of the daemon's own `/compact` reports no status, so the chat keeps the one it
    // had and nothing rings.
    let compaction_end = if live_turn { fx.take_compaction_end() } else { None };
    let awaiting = crate::daemon::subchats::compaction::status_after_turn(compaction_end.as_ref(), awaiting);
    if live_turn {
        fx.turn_ending();
    }
    // Guarded on live_turn so replayed history result lines don't each ring.
    if live_turn
        && !compaction_end.as_ref().is_some_and(|e| e.was_compaction)
        && fx.should_notify_turn_sound(awaiting.as_deref())
    {
        let kind = if awaiting.as_deref() == Some("done") { "done" } else { "question" };
        fx.turn_sound(kind, awaiting.as_deref());
    }
    // A rejected turn's result line ran nothing, so it keeps the block.
    if live_turn && !ctx.rejected {
        fx.clear_rate_limit();
    }
    // Only a LIVE turn's result may update the self-reported status, and only if no newer
    // turn started meanwhile; otherwise a replayed or cancelled turn's result stamps a stale
    // "question" over the current turn's state (the "Input needed while busy" bug).
    if live_turn {
        let activity = fx.turn_activity();
        let reported = awaiting.clone();
        let awaiting = activity.correct(awaiting);
        if reported != awaiting {
            fx.note_status_corrected(reported.as_deref(), activity, awaiting.as_deref());
        }
        let awaiting = fx.settled_awaiting(awaiting).await;
        fx.set_awaiting_if_gen(awaiting.clone(), ctx.pump_turn_gen);
        fx.wake_jarvis_for_worker(awaiting.as_deref());
    }
    fx.log_turn_end(ctx.pump_turn_gen, action, interrupted);
    // Ahead of the busy clear, so a message of Joe's written right after it cannot be closed
    // by this turn's end.
    if live_turn {
        fx.joe_unlock_end_turn();
    }
    // Latches for the watchdog if a turn ever dies without a result line.
    if live_turn {
        fx.clear_busy_if_gen(ctx.pump_turn_gen);
    }
    if live_turn {
        fx.net_retry_after_turn(
            crate::daemon::net_retry::classify::transient_from_turn_end(&end).as_deref(),
            ctx.rejected || interrupted,
            ctx.pump_turn_gen,
        );
        fx.release_turn_slot();
        fx.compaction_note_live_turn_end();
        let ordinary = crate::daemon::subchats::compaction::is_ordinary_turn_end(compaction_end.as_ref());
        if let Some(finished) = compaction_end {
            fx.compaction_deliver_held(finished.held);
            fx.compaction_after_save();
        }
        // A stale entry's held message comes back with an ordinary turn's end, which still
        // owes the compaction check and the context nudge.
        if ordinary {
            fx.compaction_after_turn();
            fx.context_nudge_after_turn();
        }
    }
    // This session IS Jarvis and just went idle: flush what queued while it was mid-turn. A
    // no-op for every other session and for a replayed line that cleared nothing.
    if fx.is_jarvis() {
        fx.drain_jarvis();
    }
    // Any session can be woken by a peer's `post_message`, so each one that goes idle gets its
    // queue flushed.
    fx.drain_repo_channel();
    if live_turn {
        fx.nudge_api_credit();
        fx.nudge_provider_usage();
    }
    if let Some(active) = end.autopilot_changed {
        fx.set_autopilot(active);
    }
    // The explicit `close_requested` signal confirms the close; the tool call is a tool_use
    // the model awaits, so it always lands before the turn's final result line.
    let close_confirmed = fx.take_close_requested();
    if close_confirmed {
        fx.finalize_close();
    }
    if live_turn {
        fx.finish_commit(ctx.pump_turn_gen).await;
    }
    if live_turn || close_confirmed {
        fx.save_snapshot();
    }
    fx.publish_instances_changed();
}
