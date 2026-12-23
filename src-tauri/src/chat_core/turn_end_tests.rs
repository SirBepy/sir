//! Pins for `after_turn` (round K3a): the order of its effects as a recorded call log, and one
//! test per group of effects (finish commit, wake drain, turn slot, close_session).

use super::ext::TurnEnd;
use super::turn_end::{after_turn, TurnContext, TurnEffects};
use crate::daemon::pump::turn_boundary::{TurnAction, TurnBoundary};
use crate::daemon::subchats::compaction::Finished;
use crate::sessions::registry_turn::{ReportedStatus, TurnActivity};
use std::sync::Mutex;

const GEN: u64 = 7;

/// Records every effect call in order and answers the reads from a script.
#[derive(Default)]
struct Recorder {
    log: Mutex<Vec<String>>,
    interrupted: bool,
    reported: Mutex<Option<ReportedStatus>>,
    compaction: Mutex<Option<Finished>>,
    jarvis: bool,
    close_requested: bool,
    activity: Option<TurnActivity>,
    sound_due: bool,
}

impl Recorder {
    fn note(&self, line: impl Into<String>) {
        self.log.lock().unwrap().push(line.into());
    }
    fn calls(&self) -> Vec<String> {
        self.log.lock().unwrap().clone()
    }
    fn names(&self) -> Vec<String> {
        self.calls().iter().map(|c| c.split('(').next().unwrap().to_string()).collect()
    }
    fn pos(&self, name: &str) -> usize {
        self.names().iter().position(|n| n == name).unwrap_or_else(|| panic!("{name} never ran: {:?}", self.calls()))
    }
    fn ran(&self, name: &str) -> bool {
        self.names().iter().any(|n| n == name)
    }
}

impl TurnEffects for Recorder {
    fn clear_streaming(&self) {
        self.note("clear_streaming");
    }
    fn push_preview(&self, slug: String, _html: String) {
        self.note(format!("push_preview({slug})"));
    }
    fn take_acked_interrupt(&self) -> bool {
        self.note("take_acked_interrupt");
        self.interrupted
    }
    fn take_reported_status(&self, gen: u64) -> Option<ReportedStatus> {
        self.note(format!("take_reported_status({gen})"));
        self.reported.lock().unwrap().take()
    }
    fn publish_waiting_on(&self, target: &serde_json::Value) {
        self.note(format!("publish_waiting_on({target})"));
    }
    fn settle_no_stop_hook(&self, awaiting: Option<String>, _end: &TurnEnd, ended_cleanly: bool) -> Option<String> {
        self.note(format!("settle_no_stop_hook({awaiting:?},{ended_cleanly})"));
        awaiting
    }
    fn harness_card(&self, end: &TurnEnd, good: bool) {
        self.note(format!("harness_card(good={good},kind={:?},interrupted={})", end.error_kind, end.interrupted));
    }
    fn take_compaction_end(&self) -> Option<Finished> {
        self.note("take_compaction_end");
        self.compaction.lock().unwrap().take()
    }
    fn turn_ending(&self) {
        self.note("turn_ending");
    }
    fn should_notify_turn_sound(&self, awaiting: Option<&str>) -> bool {
        self.note(format!("should_notify_turn_sound({awaiting:?})"));
        self.sound_due
    }
    fn turn_sound(&self, kind: &'static str, _awaiting: Option<&str>) {
        self.note(format!("turn_sound({kind})"));
    }
    fn clear_rate_limit(&self) {
        self.note("clear_rate_limit");
    }
    fn turn_activity(&self) -> TurnActivity {
        self.note("turn_activity");
        self.activity.unwrap_or(TurnActivity::Unknown)
    }
    fn note_status_corrected(&self, reported: Option<&str>, _activity: TurnActivity, corrected: Option<&str>) {
        self.note(format!("note_status_corrected({reported:?}->{corrected:?})"));
    }
    async fn settled_awaiting(&self, awaiting: Option<String>) -> Option<String> {
        self.note(format!("settled_awaiting({awaiting:?})"));
        awaiting
    }
    fn set_awaiting_if_gen(&self, awaiting: Option<String>, gen: u64) {
        self.note(format!("set_awaiting_if_gen({awaiting:?},{gen})"));
    }
    fn wake_jarvis_for_worker(&self, awaiting: Option<&str>) {
        self.note(format!("wake_jarvis_for_worker({awaiting:?})"));
    }
    fn log_turn_end(&self, _gen: u64, action: TurnAction, interrupted: bool) {
        self.note(format!("log_turn_end({action:?},{interrupted})"));
    }
    fn joe_unlock_end_turn(&self) {
        self.note("joe_unlock_end_turn");
    }
    fn clear_busy_if_gen(&self, gen: u64) {
        self.note(format!("clear_busy_if_gen({gen})"));
    }
    fn net_retry_after_turn(&self, transient: Option<&str>, skip: bool, gen: u64) {
        self.note(format!("net_retry_after_turn({transient:?},{skip},{gen})"));
    }
    fn release_turn_slot(&self) {
        self.note("release_turn_slot");
    }
    fn compaction_note_live_turn_end(&self) {
        self.note("compaction_note_live_turn_end");
    }
    fn compaction_deliver_held(&self, held: Vec<String>) {
        self.note(format!("compaction_deliver_held({held:?})"));
    }
    fn compaction_after_save(&self) {
        self.note("compaction_after_save");
    }
    fn compaction_after_turn(&self) {
        self.note("compaction_after_turn");
    }
    fn context_nudge_after_turn(&self) {
        self.note("context_nudge_after_turn");
    }
    fn is_jarvis(&self) -> bool {
        self.note("is_jarvis");
        self.jarvis
    }
    fn drain_jarvis(&self) {
        self.note("drain_jarvis");
    }
    fn drain_repo_channel(&self) {
        self.note("drain_repo_channel");
    }
    fn nudge_api_credit(&self) {
        self.note("nudge_api_credit");
    }
    fn nudge_provider_usage(&self) {
        self.note("nudge_provider_usage");
    }
    fn set_autopilot(&self, active: bool) {
        self.note(format!("set_autopilot({active})"));
    }
    fn take_close_requested(&self) -> bool {
        self.note("take_close_requested");
        self.close_requested
    }
    fn finalize_close(&self) {
        self.note("finalize_close");
    }
    async fn finish_commit(&self, pump_turn_gen: u64) {
        self.note(format!("finish_commit({pump_turn_gen})"));
    }
    fn save_snapshot(&self) {
        self.note("save_snapshot");
    }
    fn publish_instances_changed(&self) {
        self.note("publish_instances_changed");
    }
}

fn end(awaiting: Option<&str>) -> TurnEnd {
    TurnEnd {
        stop_reason: Default::default(),
        usage: Default::default(),
        is_error: false,
        ok_stated: true,
        error_kind: None,
        interrupted: false,
        awaiting: awaiting.map(str::to_string),
        autopilot_changed: None,
        has_thinking: false,
        cost_usd: 0.0,
        duration_ms: 0,
        result_text: "done".into(),
        timestamp: 0,
    }
}

fn ctx(text: &str) -> TurnContext<'_> {
    TurnContext { turn_text: text, rejected: false, rejection_reset: None, pump_turn_gen: GEN }
}

/// A turn boundary that has seen the turn's first stream event, so its result line is live.
fn live() -> TurnBoundary {
    let mut t = TurnBoundary::new(false);
    t.on_stream_event();
    t
}

/// A `--resume` child's replayed history result line: not a live turn.
fn replayed() -> TurnBoundary {
    TurnBoundary::new(true)
}

fn reported(status: &str, waiting_on: Option<serde_json::Value>) -> ReportedStatus {
    ReportedStatus { turn_gen: GEN, status: status.into(), title: None, waiting_on }
}

#[tokio::test]
async fn a_live_turn_end_runs_every_effect_in_the_recorded_order() {
    let fx = Recorder {
        reported: Mutex::new(Some(reported("question", Some(serde_json::json!({"label": "Joe"}))))),
        sound_due: true,
        ..Default::default()
    };
    after_turn(&fx, &mut live(), end(Some("done")), &ctx("plain text")).await;
    let expected = [
        "clear_streaming",
        "take_acked_interrupt",
        "take_reported_status(7)",
        "publish_waiting_on({\"label\":\"Joe\"})",
        "settle_no_stop_hook(Some(\"question\"),true)",
        "harness_card(good=true,kind=None,interrupted=false)",
        "take_compaction_end",
        "turn_ending",
        "should_notify_turn_sound(Some(\"question\"))",
        "turn_sound(question)",
        "clear_rate_limit",
        "turn_activity",
        "settled_awaiting(Some(\"question\"))",
        "set_awaiting_if_gen(Some(\"question\"),7)",
        "wake_jarvis_for_worker(Some(\"question\"))",
        "log_turn_end(TurnEnded,false)",
        "joe_unlock_end_turn",
        "clear_busy_if_gen(7)",
        "net_retry_after_turn(None,false,7)",
        "release_turn_slot",
        "compaction_note_live_turn_end",
        "compaction_after_turn",
        "context_nudge_after_turn",
        "is_jarvis",
        "drain_repo_channel",
        "nudge_api_credit",
        "nudge_provider_usage",
        "take_close_requested",
        "finish_commit(7)",
        "save_snapshot",
        "publish_instances_changed",
    ];
    assert_eq!(fx.calls(), expected);
}

#[tokio::test]
async fn the_ordering_pairs_the_daemon_relies_on_hold() {
    let fx = Recorder {
        reported: Mutex::new(Some(reported("done", Some(serde_json::json!("x"))))),
        jarvis: true,
        close_requested: true,
        ..Default::default()
    };
    after_turn(&fx, &mut live(), end(None), &ctx("")).await;
    // The waiting_on notice is published before the status is written, while the turn's chip is current.
    assert!(fx.pos("publish_waiting_on") < fx.pos("set_awaiting_if_gen"));
    // Joe's unlock window closes ahead of the busy clear, so a message he writes right after cannot be closed.
    assert!(fx.pos("joe_unlock_end_turn") < fx.pos("clear_busy_if_gen"));
    // The close tears the session down before the sub's finish commit looks at it, and the snapshot comes last.
    assert!(fx.pos("finalize_close") < fx.pos("finish_commit"));
    assert!(fx.pos("finish_commit") < fx.pos("save_snapshot"));
    // The status is stamped before a worker's wake and before Jarvis's own drain.
    assert!(fx.pos("set_awaiting_if_gen") < fx.pos("wake_jarvis_for_worker"));
    assert!(fx.pos("wake_jarvis_for_worker") < fx.pos("drain_jarvis"));
    assert_eq!(fx.names().last().map(String::as_str), Some("publish_instances_changed"));
}

#[tokio::test]
async fn the_finish_commit_runs_for_a_live_turn_with_its_gen_and_never_for_a_replayed_line() {
    let fx = Recorder::default();
    after_turn(&fx, &mut live(), end(None), &ctx("")).await;
    assert!(fx.calls().contains(&"finish_commit(7)".to_string()));
    assert_eq!(fx.calls().iter().filter(|c| c.starts_with("finish_commit")).count(), 1);

    let replay = Recorder::default();
    after_turn(&replay, &mut replayed(), end(None), &ctx("")).await;
    assert!(!replay.ran("finish_commit"));
    assert!(!replay.ran("save_snapshot"), "a replayed line persists nothing unless a close was confirmed");
}

#[tokio::test]
async fn the_wake_drains_run_for_jarvis_and_every_session_but_a_replay_wakes_no_worker() {
    let jarvis = Recorder { jarvis: true, ..Default::default() };
    after_turn(&jarvis, &mut live(), end(None), &ctx("")).await;
    assert!(jarvis.ran("drain_jarvis") && jarvis.ran("drain_repo_channel") && jarvis.ran("wake_jarvis_for_worker"));

    let plain = Recorder::default();
    after_turn(&plain, &mut live(), end(None), &ctx("")).await;
    assert!(!plain.ran("drain_jarvis"), "a chat that is not Jarvis drains no Jarvis queue");
    assert!(plain.ran("drain_repo_channel"));

    // The repo channel still drains on a replayed line (its own guards make it a no-op); the worker
    // wake needs a live turn's status.
    let replay = Recorder { jarvis: true, ..Default::default() };
    after_turn(&replay, &mut replayed(), end(None), &ctx("")).await;
    assert!(replay.ran("drain_repo_channel") && replay.ran("drain_jarvis"));
    assert!(!replay.ran("wake_jarvis_for_worker"));
}

#[tokio::test]
async fn the_turn_slot_is_freed_by_a_live_turn_only() {
    let fx = Recorder::default();
    after_turn(&fx, &mut live(), end(None), &ctx("")).await;
    assert!(fx.ran("release_turn_slot"));
    assert!(fx.pos("clear_busy_if_gen") < fx.pos("release_turn_slot"));

    let replay = Recorder::default();
    after_turn(&replay, &mut replayed(), end(None), &ctx("")).await;
    assert!(!replay.ran("release_turn_slot") && !replay.ran("clear_busy_if_gen") && !replay.ran("joe_unlock_end_turn"));
}

#[tokio::test]
async fn a_confirmed_close_tears_down_and_persists_even_on_a_replayed_line() {
    let fx = Recorder { close_requested: true, ..Default::default() };
    after_turn(&fx, &mut replayed(), end(None), &ctx("")).await;
    assert!(fx.ran("finalize_close"));
    assert!(fx.ran("save_snapshot"));
    assert!(!fx.ran("finish_commit"));

    let open = Recorder::default();
    after_turn(&open, &mut live(), end(None), &ctx("")).await;
    assert!(!open.ran("finalize_close"), "no close was requested");
}

#[tokio::test]
async fn the_daemons_own_compaction_end_keeps_the_prior_status_and_rings_nothing() {
    let fx = Recorder {
        compaction: Mutex::new(Some(Finished {
            was_compaction: true,
            prior_awaiting: Some("waiting".into()),
            held: vec!["typed meanwhile".into()],
        })),
        sound_due: true,
        ..Default::default()
    };
    after_turn(&fx, &mut live(), end(Some("done")), &ctx("")).await;
    assert!(fx.calls().contains(&"set_awaiting_if_gen(Some(\"waiting\"),7)".to_string()));
    assert!(!fx.ran("turn_sound"));
    assert!(fx.calls().contains(&"compaction_deliver_held([\"typed meanwhile\"])".to_string()));
    assert!(fx.pos("compaction_deliver_held") < fx.pos("compaction_after_save"));
    assert!(!fx.ran("compaction_after_turn") && !fx.ran("context_nudge_after_turn"));
}

#[tokio::test]
async fn a_rejected_or_interrupted_turn_is_marked_and_keeps_its_blocks() {
    let rejected = Recorder::default();
    let mut refused = end(None);
    refused.is_error = true;
    let c = TurnContext { turn_text: "", rejected: true, rejection_reset: Some(99), pump_turn_gen: GEN };
    after_turn(&rejected, &mut live(), refused, &c).await;
    assert!(rejected.calls().contains(&"harness_card(good=false,kind=Some(UsageLimit { reset: Some(99) }),interrupted=false)".to_string()));
    assert!(!rejected.ran("clear_rate_limit"), "a refused turn ran nothing, so the account stays blocked");
    assert!(rejected.calls().contains(&"net_retry_after_turn(None,true,7)".to_string()));

    let stopped = Recorder { interrupted: true, ..Default::default() };
    after_turn(&stopped, &mut live(), end(None), &ctx("")).await;
    assert!(stopped.calls().contains(&"harness_card(good=false,kind=None,interrupted=true)".to_string()));
    assert!(stopped.calls().contains(&"log_turn_end(TurnEnded,true)".to_string()));
    assert!(stopped.calls().contains(&"net_retry_after_turn(None,true,7)".to_string()));
    // Not an error end, so the rejection marker is not stamped on it.
    let ok_rejected = Recorder::default();
    after_turn(&ok_rejected, &mut live(), end(None), &c).await;
    assert!(ok_rejected.calls().contains(&"harness_card(good=false,kind=None,interrupted=false)".to_string()));
}

#[tokio::test]
async fn a_preview_sentinel_in_the_turn_text_is_pushed_after_the_stream_is_cleared() {
    let fx = Recorder::default();
    after_turn(&fx, &mut live(), end(None), &ctx("hi <cc-preview:my-slug>\n<p>x</p>\n</cc-preview> bye")).await;
    assert_eq!(fx.calls()[0], "clear_streaming");
    assert!(fx.calls().contains(&"push_preview(my-slug)".to_string()), "{:?}", fx.calls());
    assert!(fx.pos("clear_streaming") < fx.pos("push_preview"));
}

#[tokio::test]
async fn the_activity_verdict_overrides_a_reported_working_status_once() {
    let fx = Recorder { activity: Some(TurnActivity::Idle), ..Default::default() };
    after_turn(&fx, &mut live(), end(Some("working")), &ctx("")).await;
    assert!(fx.calls().contains(&"note_status_corrected(Some(\"working\")->None)".to_string()));
    assert!(fx.calls().contains(&"set_awaiting_if_gen(None,7)".to_string()));
}
