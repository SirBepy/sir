//! `after_exit`: everything that happens when a chat's process is gone, in one function.
//!
//! Round K3b of `docs/design/acp-core/plan.md`, the exit-side twin of `turn_end::after_turn`.
//! `run_pump_exit` used to carry this inline once stdout hit EOF or a read error. The order of
//! the steps below is the contract (the registry row is gone from the session map before any
//! effect reads it, `was_busy` is read before the busy clear, a confirmed close is honoured
//! before a sub's finish is committed, the death card comes after the child was reaped so it
//! can quote the stderr tail), so it is pinned by a recorded call-log test in `exit_tests.rs`.
//!
//! Every step goes through [`ExitEffects`], which the daemon implements over its registry,
//! prompt store and subchat code (`daemon/pump/exit.rs`) and the tests implement as a recorder.
//! A step decides nothing the function does not: the effect methods are the existing daemon
//! calls, unchanged.

use crate::daemon::subchats::turn_end::ExitInfo;
use std::future::Future;

/// What the pump knows about the exit that the effects do not.
pub(crate) struct ExitContext {
    /// The generation of the turn the pump last saw, for the busy clear.
    pub pump_turn_gen: u64,
}

/// The daemon calls a process exit makes, one method each. Sync unless the call awaits.
pub(crate) trait ExitEffects {
    /// Take the session out of the live session map: the next send finds it missing and respawns.
    fn remove_from_session_map(&self);
    /// A compaction this child was running is over; messages Joe typed meanwhile go to the held queue.
    fn compaction_on_child_exit(&self);
    /// Interactive sessions keep their registry row across a death; every other kind ends.
    fn is_interactive(&self) -> bool;
    /// The row's busy flag, read before the clear below to tell a sub that died mid-turn from an idle one.
    fn was_busy(&self) -> bool;
    /// The row is a chat still on its way into a main chat, so its exit is no sub's death.
    fn is_moving(&self) -> bool;
    /// Whether the exit is the machine or the daemon going down rather than the chat dying.
    /// Reads the child's exit code, bounded, so a child that lingers does not hold the cleanup.
    fn peek_shutdown(&self) -> impl Future<Output = bool> + Send;
    /// Clear `busy` when the turn's gen is still current; the persisted flag stays on a `shutdown`
    /// so the next boot continues the cut-off turn.
    fn clear_busy_if_gen(&self, gen: u64, shutdown: bool);
    /// Expire the prompts still recorded for the session; returns how many were.
    fn expire_prompts(&self) -> impl Future<Output = usize> + Send;
    /// Clear a question awaiting that only an expired prompt held up, when no other is open.
    fn clear_question_awaiting_if_no_others(&self) -> impl Future<Output = ()> + Send;
    /// The log line for expired prompts.
    fn log_expired_prompts(&self, expired: usize);
    /// Drop the turn-scoped `write_plan` step comments the dead turn left.
    fn clear_step_comments(&self) -> impl Future<Output = ()> + Send;
    /// A process that died mid-commit never reaches its PostToolUse release.
    fn release_commit_locks(&self);
    /// `close_session` set `close_requested` on the registry before the process died.
    fn take_close_requested(&self) -> bool;
    /// Tear the session down (mark ended, kill the child).
    fn finalize_close(&self);
    /// Persist so a daemon restart keeps each chat's last status.
    fn save_snapshot(&self);
    /// A sub's accepted `finish_subchat` and a pending move stand even though the result line never flushed.
    fn on_process_exit(&self, shutdown: bool);
    /// A non-interactive session's exit really ends it.
    fn mark_ended_process_gone(&self);
    /// Tell the paired machines the instance list changed.
    fn publish_instances_changed(&self);
    /// The pump-exited log line.
    fn log_pump_exited(&self);
    /// Delete the per-session mcp and hook settings temp files.
    fn remove_temp_files(&self);
    /// Reap the child and, for a nonzero unasked exit, replay its stderr tail as a notification.
    fn reap_and_report(&self) -> impl Future<Output = Option<ExitInfo>> + Send;
    /// A hidden sub has no row and no reader, so a death nothing else surfaces gets a card.
    fn process_died(&self, was_busy: bool, exit: Option<ExitInfo>);
}

/// Run every effect a process exit owes, in the order the daemon has always run them.
pub(crate) async fn after_exit<E: ExitEffects>(fx: &E, ctx: &ExitContext) {
    fx.remove_from_session_map();
    // A compaction this child was running is over, and messages Joe typed meanwhile move to the
    // held queue instead of dying with it.
    fx.compaction_on_child_exit();
    // Interactive sessions: the child lives across turns, so reaching here means it died (crash,
    // kill, freeze, daemon shutdown). The registry entry stays live so the sidebar keeps showing
    // the session, and the next send finds it missing from the session map and respawns with
    // `--resume`. For every other kind a process exit really does mean the session is gone.
    let is_interactive = fx.is_interactive();
    // Read before the clear below: a sub that died mid-turn is told apart from one that died
    // idle by this.
    let was_busy = fx.was_busy();
    // Read before anything can complete the move: a chat still on its way into a main chat ran
    // this child as a plain chat.
    let mut was_moving = fx.is_moving();
    if is_interactive {
        // The registry flag always clears, since this run has no child for it. The persisted one
        // stays when the machine or the daemon is going down: that turn was cut off, and the next
        // boot's `resume_interrupted` reads it to continue the turn.
        let shutdown = fx.peek_shutdown().await;
        fx.clear_busy_if_gen(ctx.pump_turn_gen, shutdown);
        // An open prompt can only exist mid-turn, so any still recorded now is orphaned: its hook
        // curl died with the process. Left alone it keeps resurrecting the card and pins
        // awaiting == "question" forever.
        let expired = fx.expire_prompts().await;
        if expired > 0 {
            // Gated on no OTHER open question: a durable AskUserQuestion card for this session
            // survives on purpose, and a blind clear would hide it behind a falsely settled row.
            fx.clear_question_awaiting_if_no_others().await;
            fx.log_expired_prompts(expired);
        }
        // A step comment still unclaimed belongs to a plan that is over; its key is only
        // meaningful within the turn that declared it.
        fx.clear_step_comments().await;
        fx.release_commit_locks();
        // A close can take the child down BEFORE its result line flushes, so a close the
        // `close_session` tool confirmed must also be honoured on EOF. Idempotent with the
        // result-line path: whichever takes `close_requested` first tears down.
        if fx.take_close_requested() {
            fx.finalize_close();
            fx.save_snapshot();
        }
        // A move can be accepted during the awaits above, while the row still reads busy.
        was_moving |= fx.is_moving();
        // The same race for a sub's `finish_subchat`: the process died before its result line
        // flushed, and the finish it accepted still stands.
        fx.on_process_exit(shutdown);
    } else {
        fx.mark_ended_process_gone();
    }
    fx.publish_instances_changed();
    fx.log_pump_exited();
    fx.remove_temp_files();
    let exit = fx.reap_and_report().await;
    // After the reap so the card can quote the last error.
    if is_interactive && !was_moving {
        fx.process_died(was_busy, exit);
    }
}
