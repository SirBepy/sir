//! Pins for `after_exit` (round K3b): the order of its effects as a recorded call log, and one
//! test per branch (interactive death, orphaned prompts, confirmed close, shutdown, a move in
//! flight, a non-interactive session).

use super::exit::{after_exit, ExitContext, ExitEffects};
use crate::daemon::subchats::turn_end::ExitInfo;
use std::sync::Mutex;

const GEN: u64 = 4;

/// Records every effect call in order and answers the reads from a script.
#[derive(Default)]
struct Recorder {
    log: Mutex<Vec<String>>,
    interactive: bool,
    busy: bool,
    /// What `is_moving` answers on its first call; `moving_later` answers every call after.
    moving_first: bool,
    moving_later: bool,
    moving_calls: Mutex<u32>,
    shutdown: bool,
    expired: usize,
    close_requested: bool,
    exit: Option<ExitInfo>,
}

impl Recorder {
    fn live() -> Self {
        Recorder { interactive: true, ..Default::default() }
    }
    fn note(&self, line: impl Into<String>) {
        self.log.lock().unwrap().push(line.into());
    }
    fn calls(&self) -> Vec<String> {
        self.log.lock().unwrap().clone()
    }
    fn pos(&self, name: &str) -> usize {
        self.calls()
            .iter()
            .position(|c| c.split('(').next() == Some(name))
            .unwrap_or_else(|| panic!("{name} never ran: {:?}", self.calls()))
    }
    fn ran(&self, name: &str) -> bool {
        self.calls().iter().any(|c| c.split('(').next() == Some(name))
    }
}

impl ExitEffects for Recorder {
    fn remove_from_session_map(&self) {
        self.note("remove_from_session_map");
    }
    fn compaction_on_child_exit(&self) {
        self.note("compaction_on_child_exit");
    }
    fn is_interactive(&self) -> bool {
        self.note("is_interactive");
        self.interactive
    }
    fn was_busy(&self) -> bool {
        self.note("was_busy");
        self.busy
    }
    fn is_moving(&self) -> bool {
        let mut n = self.moving_calls.lock().unwrap();
        *n += 1;
        let answer = if *n == 1 { self.moving_first } else { self.moving_later };
        self.note(format!("is_moving({answer})"));
        answer
    }
    async fn peek_shutdown(&self) -> bool {
        self.note(format!("peek_shutdown({})", self.shutdown));
        self.shutdown
    }
    fn clear_busy_if_gen(&self, gen: u64, shutdown: bool) {
        self.note(format!("clear_busy_if_gen({gen},{shutdown})"));
    }
    async fn expire_prompts(&self) -> usize {
        self.note("expire_prompts");
        self.expired
    }
    async fn clear_question_awaiting_if_no_others(&self) {
        self.note("clear_question_awaiting_if_no_others");
    }
    fn log_expired_prompts(&self, expired: usize) {
        self.note(format!("log_expired_prompts({expired})"));
    }
    async fn clear_step_comments(&self) {
        self.note("clear_step_comments");
    }
    fn release_commit_locks(&self) {
        self.note("release_commit_locks");
    }
    fn take_close_requested(&self) -> bool {
        self.note("take_close_requested");
        self.close_requested
    }
    fn finalize_close(&self) {
        self.note("finalize_close");
    }
    fn save_snapshot(&self) {
        self.note("save_snapshot");
    }
    fn on_process_exit(&self, shutdown: bool) {
        self.note(format!("on_process_exit({shutdown})"));
    }
    fn mark_ended_process_gone(&self) {
        self.note("mark_ended_process_gone");
    }
    fn publish_instances_changed(&self) {
        self.note("publish_instances_changed");
    }
    fn log_pump_exited(&self) {
        self.note("log_pump_exited");
    }
    fn remove_temp_files(&self) {
        self.note("remove_temp_files");
    }
    async fn reap_and_report(&self) -> Option<ExitInfo> {
        self.note("reap_and_report");
        self.exit.clone()
    }
    fn process_died(&self, was_busy: bool, exit: Option<ExitInfo>) {
        self.note(format!("process_died({was_busy},{:?})", exit.map(|e| e.code)));
    }
}

async fn run(fx: &Recorder) {
    after_exit(fx, &ExitContext { pump_turn_gen: GEN }).await;
}

#[tokio::test]
async fn an_interactive_death_runs_every_effect_in_the_recorded_order() {
    let fx = Recorder {
        busy: true,
        expired: 2,
        close_requested: true,
        exit: Some(ExitInfo { code: Some(1), stderr_tail: "boom".into(), in_turn: false }),
        ..Recorder::live()
    };
    run(&fx).await;
    let expected = [
        "remove_from_session_map",
        "compaction_on_child_exit",
        "is_interactive",
        "was_busy",
        "is_moving(false)",
        "peek_shutdown(false)",
        "clear_busy_if_gen(4,false)",
        "expire_prompts",
        "clear_question_awaiting_if_no_others",
        "log_expired_prompts(2)",
        "clear_step_comments",
        "release_commit_locks",
        "take_close_requested",
        "finalize_close",
        "save_snapshot",
        "is_moving(false)",
        "on_process_exit(false)",
        "publish_instances_changed",
        "log_pump_exited",
        "remove_temp_files",
        "reap_and_report",
        "process_died(true,Some(Some(1)))",
    ];
    assert_eq!(fx.calls(), expected);
}

#[tokio::test]
async fn the_ordering_pairs_the_daemon_relies_on_hold() {
    let fx = Recorder { busy: true, expired: 1, close_requested: true, ..Recorder::live() };
    run(&fx).await;
    // The row leaves the session map first, so the next send sees a missing session and respawns.
    assert_eq!(fx.pos("remove_from_session_map"), 0);
    // was_busy is read before the busy clear: it is what tells a mid-turn death from an idle one.
    assert!(fx.pos("was_busy") < fx.pos("clear_busy_if_gen"));
    // The exit code is peeked before it decides whether the persisted busy flag survives.
    assert!(fx.pos("peek_shutdown") < fx.pos("clear_busy_if_gen"));
    // Orphaned prompts are expired before the question awaiting they pinned is cleared.
    assert!(fx.pos("expire_prompts") < fx.pos("clear_question_awaiting_if_no_others"));
    // A confirmed close is honoured before a sub's accepted finish is committed.
    assert!(fx.pos("finalize_close") < fx.pos("on_process_exit"));
    assert!(fx.pos("finalize_close") < fx.pos("save_snapshot"));
    // The child is reaped before the death card, so the card can quote the stderr tail.
    assert!(fx.pos("reap_and_report") < fx.pos("process_died"));
    // The temp files go before the reap, which can wait on a lingering stderr.
    assert!(fx.pos("remove_temp_files") < fx.pos("reap_and_report"));
}

#[tokio::test]
async fn no_orphaned_prompt_means_the_question_awaiting_is_left_alone() {
    let fx = Recorder::live();
    run(&fx).await;
    assert!(fx.ran("expire_prompts"));
    assert!(!fx.ran("clear_question_awaiting_if_no_others"));
    assert!(!fx.ran("log_expired_prompts"));
}

#[tokio::test]
async fn no_confirmed_close_means_no_teardown_and_no_snapshot() {
    let fx = Recorder::live();
    run(&fx).await;
    assert!(fx.ran("take_close_requested"));
    assert!(!fx.ran("finalize_close"));
    assert!(!fx.ran("save_snapshot"));
}

#[tokio::test]
async fn a_shutdown_exit_hands_the_flag_to_the_busy_clear_and_the_finish() {
    let fx = Recorder { busy: true, shutdown: true, ..Recorder::live() };
    run(&fx).await;
    assert!(fx.calls().contains(&"clear_busy_if_gen(4,true)".to_string()));
    assert!(fx.calls().contains(&"on_process_exit(true)".to_string()));
}

#[tokio::test]
async fn a_chat_on_its_way_into_a_main_chat_raises_no_death_card() {
    let fx = Recorder { busy: true, moving_first: true, ..Recorder::live() };
    run(&fx).await;
    assert!(!fx.ran("process_died"));
}

#[tokio::test]
async fn a_move_accepted_during_the_awaits_still_suppresses_the_death_card() {
    // Not moving at the first read, moving at the second, which comes after the awaits.
    let fx = Recorder { busy: true, moving_later: true, ..Recorder::live() };
    run(&fx).await;
    assert!(!fx.ran("process_died"));
}

#[tokio::test]
async fn an_idle_death_still_reaches_the_death_check_with_was_busy_false() {
    let fx = Recorder::live();
    run(&fx).await;
    assert!(fx.calls().contains(&"process_died(false,None)".to_string()));
}

#[tokio::test]
async fn a_non_interactive_session_is_ended_and_none_of_the_interactive_cleanup_runs() {
    let fx = Recorder { busy: true, ..Default::default() };
    run(&fx).await;
    let expected = [
        "remove_from_session_map",
        "compaction_on_child_exit",
        "is_interactive",
        "was_busy",
        "is_moving(false)",
        "mark_ended_process_gone",
        "publish_instances_changed",
        "log_pump_exited",
        "remove_temp_files",
        "reap_and_report",
    ];
    assert_eq!(fx.calls(), expected);
}
