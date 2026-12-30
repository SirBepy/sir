//! The daemon's side of a turn end: [`TurnEffects`] over one session's registry, notifier and
//! subchat code. Each method is the call the pump used to make inline; the order they run in
//! is `chat_core::turn_end::after_turn`'s.

use crate::chat_core::ext::TurnEnd;
use crate::chat_core::turn_end::TurnEffects;
use crate::daemon::broadcast;
use crate::daemon::pump::close::finalize_close;
use crate::daemon::pump::no_stop_hook;
use crate::daemon::pump::turn_boundary::TurnAction;
use crate::daemon::session::Session;
use crate::daemon::state::DaemonState;
use crate::daemon::subchats::compaction::{self, Finished};
use crate::sessions::registry_turn::{ReportedStatus, TurnActivity};
use crate::types::chat::ChatEvent;
use std::sync::Arc;

pub(crate) struct DaemonTurnEffects<'a> {
    pub state: &'a Arc<DaemonState>,
    pub session: &'a Arc<Session>,
}

impl DaemonTurnEffects<'_> {
    fn id(&self) -> &str {
        &self.session.session_id
    }
}

impl TurnEffects for DaemonTurnEffects<'_> {
    fn clear_streaming(&self) {
        self.session.streaming.lock().unwrap().clear();
    }

    fn push_preview(&self, slug: String, html: String) {
        let title = crate::chat::parser::preview_title_from_slug(&slug);
        if let Err(e) = crate::daemon::preview::push_and_notify(
            self.state,
            title,
            Some(slug),
            html,
            "chat".to_string(),
            Some(self.id().to_string()),
        ) {
            log::warn!("daemon: session {} chat preview push rejected: {e}", self.id());
        }
    }

    fn take_acked_interrupt(&self) -> bool {
        self.session.take_acked_interrupt()
    }

    fn take_reported_status(&self, gen: u64) -> Option<ReportedStatus> {
        self.state.registry.take_reported_status_if_gen(self.id(), gen)
    }

    // A generic Notification, not a new ChatEvent variant (types/chat.rs is owned elsewhere).
    fn publish_waiting_on(&self, target: &serde_json::Value) {
        log::info!("daemon: session {} waiting on: {target}", self.id());
        crate::daemon::subchats::stale_waiting::note_target(self.id(), target);
        broadcast::publish(self.session, ChatEvent::Notification {
            kind: "waiting_on".to_string(),
            body: target.to_string(),
        });
    }

    fn settle_no_stop_hook(&self, awaiting: Option<String>, end: &TurnEnd, ended_cleanly: bool) -> Option<String> {
        no_stop_hook::settle(self.session, awaiting, end, ended_cleanly)
    }

    fn harness_card(&self, end: &TurnEnd, good: bool) {
        if crate::daemon::lifecycle::harness_cards::interested(&self.session.account_id, end) {
            crate::daemon::lifecycle::harness_cards::enqueue(
                self.state,
                &self.session.account_id,
                self.id(),
                end,
                good,
            );
        }
    }

    fn take_compaction_end(&self) -> Option<Finished> {
        compaction::take_finished(self.id(), self.session.incarnation)
    }

    fn turn_ending(&self) {
        self.state.notify_gate.turn_ending(self.id());
    }

    fn should_notify_turn_sound(&self, awaiting: Option<&str>) -> bool {
        self.state.registry.should_notify_turn_sound(self.id(), awaiting)
    }

    // The in-app chat's turn completion is not covered by the global Stop/Notification hooks
    // (those drive skill-usage and external sessions), so the sound fires from here.
    fn turn_sound(&self, kind: &'static str, awaiting: Option<&str>) {
        crate::daemon::notify_gate::sound(
            self.state,
            self.id(),
            kind,
            crate::daemon::notify_gate::turn_of(self.state, self.id()),
            serde_json::json!({
                "session_id": self.id(),
                "cwd": self.session.cwd.to_string_lossy(),
                "awaiting": awaiting,
            }),
        );
    }

    fn clear_rate_limit(&self) {
        self.state.registry.clear_rate_limit_for_account(&self.session.account_id);
    }

    fn turn_activity(&self) -> TurnActivity {
        self.state.registry.turn_activity(self.id())
    }

    fn note_status_corrected(&self, reported: Option<&str>, activity: TurnActivity, corrected: Option<&str>) {
        log::info!(
            "daemon: session {} status corrected: reported={reported:?} activity={activity:?} -> {corrected:?}",
            self.id(),
        );
    }

    async fn settled_awaiting(&self, awaiting: Option<String>) -> Option<String> {
        self.state.settled_awaiting_for(self.id(), awaiting).await
    }

    fn set_awaiting_if_gen(&self, awaiting: Option<String>, gen: u64) {
        self.state.registry.set_awaiting_if_gen(self.id(), awaiting, gen);
    }

    // The decision (worker? wake-worthy state?) and line formatting live in
    // `jarvis_wake::worker_terminal_wake`. Dispatched detached: this task lives inside
    // `spawn_session`'s spawn of `run_stdout_pump`, and `drain` can loop back into
    // `spawn_session` on a respawn (see `jarvis_wake::spawn_drain`'s doc for the Send cycle).
    fn wake_jarvis_for_worker(&self, awaiting: Option<&str>) {
        let Some(inst) = self.state.registry.get(self.id()) else { return };
        let display_name = inst.name.clone().unwrap_or_else(|| self.id().to_string());
        if let Some((jarvis_id, line)) = crate::daemon::jarvis_wake::worker_terminal_wake(
            inst.worker_of.as_deref(),
            self.id(),
            &display_name,
            awaiting,
        ) {
            crate::daemon::jarvis_wake::enqueue(self.state, &jarvis_id, line);
            crate::daemon::jarvis_wake::spawn_drain(self.state, &jarvis_id);
        }
    }

    fn log_turn_end(&self, pump_turn_gen: u64, action: TurnAction, interrupted: bool) {
        log::info!(
            "daemon: session {} turn end: pump_turn_gen={pump_turn_gen} registry_turn_gen={} action={action:?} interrupted={interrupted}",
            self.id(),
            self.state.registry.current_turn_gen(self.id())
        );
    }

    fn joe_unlock_end_turn(&self) {
        crate::daemon::subchats::joe_unlock::end_turn(self.id());
    }

    fn clear_busy_if_gen(&self, gen: u64) {
        if self.state.registry.set_busy_false_if_gen(self.id(), gen) {
            crate::sessions::chat_state::set_busy(self.id(), false);
        }
    }

    // A turn the CLI ended on a network error runs no Stop hook, so nothing else would notice it.
    fn net_retry_after_turn(&self, transient: Option<&str>, skip: bool, gen: u64) {
        crate::daemon::net_retry::after_turn(self.state, self.id(), transient, skip, gen);
    }

    fn release_turn_slot(&self) {
        crate::daemon::methods::spawn_chat::release_turn_slot(self.id());
    }

    fn compaction_note_live_turn_end(&self) {
        compaction::note_live_turn_end(self.id(), self.session.incarnation);
    }

    fn compaction_deliver_held(&self, held: Vec<String>) {
        compaction::deliver_held(self.state, self.id(), held);
    }

    fn compaction_after_save(&self) {
        compaction::after_save(self.state, self.id());
    }

    fn compaction_after_turn(&self) {
        compaction::after_turn(self.state, self.id());
    }

    fn context_nudge_after_turn(&self) {
        crate::daemon::subchats::context_nudge::after_turn(self.state, self.id());
    }

    fn is_jarvis(&self) -> bool {
        self.state.registry.get(self.id()).map(|i| i.jarvis).unwrap_or(false)
    }

    fn drain_jarvis(&self) {
        crate::daemon::jarvis_wake::spawn_drain(self.state, self.id());
    }

    fn drain_repo_channel(&self) {
        crate::daemon::repo_channel_wake::spawn_drain(self.state, self.id());
    }

    fn nudge_api_credit(&self) {
        crate::daemon::api_credit::nudge_after_turn(self.state, &self.session.account_id);
    }

    fn nudge_provider_usage(&self) {
        crate::daemon::provider_usage::nudge_after_turn(self.state, &self.session.account_id);
    }

    fn set_autopilot(&self, active: bool) {
        self.state.registry.set_autopilot(self.id(), active);
    }

    fn take_close_requested(&self) -> bool {
        self.state.registry.take_close_requested(self.id())
    }

    fn finalize_close(&self) {
        finalize_close(self.state, self.session);
    }

    async fn finish_commit(&self, pump_turn_gen: u64) {
        crate::daemon::subchats::turn_end::on_turn_end(self.state, self.session, pump_turn_gen).await;
    }

    fn save_snapshot(&self) {
        crate::sessions::persistence::save_snapshot_default(&self.state.registry);
    }

    fn publish_instances_changed(&self) {
        crate::daemon::machines::publish_instances_changed(self.state);
    }
}
