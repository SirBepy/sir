//! Session-lifecycle RPCs: mark-ended, externalize, set-effort, set-model,
//! freeze, unfreeze. Distinct from the top-level `daemon::methods::lifecycle`
//! module - this is `daemon::methods::registry::lifecycle`.

use crate::daemon::rpc::{Router, RpcError};
use crate::daemon::state::DaemonState;
use crate::daemon::subchats::close_log::{log_close_request, CloseParams};
use crate::types::EndReason;
use serde_json::{json, Value};
use std::sync::Arc;

/// Kill+respawn `session_id` so a launch-only swap applies now instead of
/// waiting for a natural restart. The account is a launch-only setting, the
/// `CLAUDE_CONFIG_DIR` the child is spawned under, so `move_session_to_account`
/// shares this; a model or effort pick reaches here only when the child cannot
/// switch in place (`lifecycle::try_live_switch`). Resumes
/// a busy/blocked session with "continue"; no-ops (returns `false`) if the
/// session isn't live (e.g. a not-yet-started draft, or a rate-limited chat
/// whose child is already gone).
pub(crate) async fn restart_live_session(state: &Arc<DaemonState>, caller: &str, session_id: &str) -> bool {
    if state.sessions.get(session_id).is_none() {
        return false;
    }
    // Before the kill, so a pair the spawn would refuse leaves the chat working on
    // the one it has instead of dead with nothing to start.
    if let Some(inst) = state.registry.get(session_id) {
        if let Some(refused) = crate::daemon::lifecycle::launch_pair_refusal(state, session_id, &inst.model, &inst.effort) {
            log::warn!("{caller}: not restarting {session_id}, its launch would be refused: {refused}");
            return false;
        }
    }
    let was_busy = is_working(state, session_id);
    let was_asked = crate::daemon::lifecycle::has_open_prompt(state, session_id).await;
    match crate::daemon::lifecycle::restart_session(state, session_id).await {
        Ok(_) => {
            if was_busy || was_asked {
                if let Err(e) = crate::daemon::lifecycle::send_message_with_respawn(
                    state, session_id, "continue", false,
                ).await {
                    log::warn!("{caller}: auto-continue failed for {session_id}: {e}");
                    tell_main_chat_it_stopped(state, session_id, "was restarted but its interrupted turn was not continued");
                }
            }
            true
        }
        Err(e) => {
            log::warn!("{caller}: restart failed for {session_id}: {e}");
            // The kill already cut the turn, so the chat sits childless: the dead sweep
            // would only say so after its grace and two sweeps.
            tell_main_chat_it_stopped(state, session_id, "was stopped for the change and could not be started again");
            false
        }
    }
}

/// A sub that stopped working because of a restart it did not choose has no one
/// watching its row: its main chat is woken at once with a fixed sentence (the
/// sub's name kept to plain characters, no byte a sub wrote). Any other chat is
/// Joe's own, so its row already shows he made the change.
fn tell_main_chat_it_stopped(state: &Arc<DaemonState>, session_id: &str, what: &str) {
    let Some(inst) = state.registry.get(session_id) else { return };
    if !crate::daemon::subchats::is_sub(&inst) {
        return;
    }
    let Some(parent) = inst.subchat_of.clone() else { return };
    let (short, shown) = crate::daemon::subchats::wake::short_and_shown(inst.name.as_deref().unwrap_or(""), session_id);
    let notice = format!(
        "Sub \"{shown}\" (id {short}) {what}, so it is not working now. Send it a message to carry on, or read it with the subchat tool: action status, sub \"{shown}\"."
    );
    crate::daemon::subchats::wake::wake_main_chat(state, &parent, notice);
}

/// Whether the chat is doing work a kill cuts off: a turn running, or its own
/// background task (a build, a poller) between turns. `busy` is false for the
/// second, so on `busy` alone a pick waits for the next send, whose stale-launch
/// respawn kills the task and sends no "continue" (pc-2035).
fn is_working(state: &DaemonState, session_id: &str) -> bool {
    crate::daemon::lifecycle::is_busy(state, session_id)
        || state.registry.get(session_id).is_some_and(|i| i.local_task_running)
}

/// A model/effort pick on a live chat. A `claude` child takes it through control
/// requests at once, mid-turn included, with no respawn (`lifecycle::try_live_switch`).
/// A chat that cannot switch in place falls back to the respawn path: only one
/// actively working (mid-turn or waiting on its own background task, no question
/// card open) is respawned now and nudged with "continue", since its work dies
/// with the child. An idle chat, or one parked on a question card (the child is
/// just waiting, nothing is running), keeps its child: the pick is already in the
/// registry and `lifecycle::refresh_stale_launch` applies it when Joe next sends,
/// so no unwanted "continue" turn is spent on it. Returns whether it respawned.
pub(crate) async fn apply_launch_change(state: &Arc<DaemonState>, caller: &str, session_id: &str) -> bool {
    if crate::daemon::lifecycle::try_live_switch(state, session_id).await {
        return false;
    }
    let working = is_working(state, session_id);
    let has_prompt = working && crate::daemon::lifecycle::has_open_prompt(state, session_id).await;
    crate::daemon::lifecycle::respawn_would_kill_a_turn(working, has_prompt)
        && restart_live_session(state, caller, session_id).await
}

pub fn register_lifecycle(router: &mut Router, state: Arc<DaemonState>) {
    #[derive(serde::Deserialize)]
    struct SessionId { session_id: String }
    #[derive(serde::Deserialize)]
    struct EffortParams { session_id: String, effort: String }
    #[derive(serde::Deserialize)]
    struct ModelParams { session_id: String, model: String }

    {
        let state = state.clone();
        router.register("mark_session_ended", move |params, ctx| {
            let state = state.clone();
            async move {
                let p: CloseParams = serde_json::from_value(params.unwrap_or(Value::Null))
                    .map_err(|e| RpcError::invalid_params(e.to_string()))?;
                // The second half of a close: held exactly when `end_session` was.
                let outcome = crate::daemon::subchats::closing::close_outcome(&state, &p.session_id);
                log_close_request("mark_session_ended", &p, &ctx, outcome);
                match outcome {
                    crate::daemon::subchats::closing::CloseOutcome::Proceed => {}
                    crate::daemon::subchats::closing::CloseOutcome::Held => return Ok(json!({"ok": true, "held": true})),
                    crate::daemon::subchats::closing::CloseOutcome::PutAway => {
                        return Ok(json!({"ok": true, "held": true, "put_away": true}));
                    }
                }
                // A sub closed from the UI ends the way the daemon's own "End it"
                // does (writer slot, held queue, worktree and its closed mark,
                // cards): a bare `mark_ended` left its tree on disk with no card.
                let is_sub = state.registry.get(&p.session_id).is_some_and(|i| crate::daemon::subchats::is_sub(&i));
                if is_sub {
                    // The row is marked ended before this answers; the rest of the
                    // close (cards, family, snapshot) runs detached so the tray's x
                    // never waits on it, and the process stop and worktree removal
                    // inside `end_sub` are detached already.
                    crate::daemon::subchats::end_sub(&state, &p.session_id);
                    let id = p.session_id.clone();
                    tokio::spawn(async move { crate::daemon::subchats::auto_close::finish_close(&state, &id).await });
                    return Ok(json!({"ok": true}));
                } else {
                    let now = chrono::Utc::now().to_rfc3339();
                    state.registry.mark_ended(&p.session_id, EndReason::Manual, &now);
                }
                crate::daemon::subchats::closing::settle_family(&state, &p.session_id).await;
                // Fallback close path (External sessions, or end_session already
                // gone) - drop here too so it isn't the only route that leaks.
                crate::ask::store::drop_for_chat(&p.session_id);
                crate::daemon::secret_target::temporary_secrets().sweep_session(&p.session_id);
                crate::daemon::machines::publish_instances_changed(&state);
                crate::sessions::persistence::save_snapshot_default(&state.registry);
                Ok(json!({"ok": true}))
            }
        });
    }
    {
        let state = state.clone();
        router.register("externalize_session", move |params, _ctx| {
            let state = state.clone();
            async move {
                let p: SessionId = serde_json::from_value(params.unwrap_or(Value::Null))
                    .map_err(|e| RpcError::invalid_params(e.to_string()))?;
                state.registry.externalize_session(&p.session_id);
                crate::daemon::machines::publish_instances_changed(&state);
                // Now External: drop it from the Interactive snapshot so a daemon
                // restart doesn't resurrect it as a ghost Interactive entry.
                crate::sessions::persistence::save_snapshot_default(&state.registry);
                Ok(json!({"ok": true}))
            }
        });
    }
    {
        let state = state.clone();
        router.register("set_session_effort", move |params, _ctx| {
            let state = state.clone();
            async move {
                let p: EffortParams = serde_json::from_value(params.unwrap_or(Value::Null))
                    .map_err(|e| RpcError::invalid_params(e.to_string()))?;
                // Refused before it is recorded: a pick no spawn accepts would be
                // applied by a kill that then cannot start the chat again.
                let model = state.registry.get(&p.session_id).map(|i| i.model).unwrap_or_default();
                if let Some(refused) = crate::daemon::lifecycle::launch_pair_refusal(&state, &p.session_id, &model, &p.effort) {
                    return Err(RpcError::invalid_params(refused.to_string()));
                }
                state.registry.set_effort(&p.session_id, &p.effort);
                crate::sessions::chat_config::record(&p.session_id, "", &p.effort);

                // Applied in place when the child can take a control request,
                // else by a respawn - now if mid-turn, else at the next send.
                let restarted = apply_launch_change(&state, "set_session_effort", &p.session_id).await;

                crate::daemon::machines::publish_instances_changed(&state);
                crate::sessions::persistence::save_snapshot_default(&state.registry);
                Ok(json!({"ok": true, "restarted": restarted}))
            }
        });
    }
    {
        let state = state.clone();
        router.register("set_session_model", move |params, _ctx| {
            let state = state.clone();
            async move {
                let p: ModelParams = serde_json::from_value(params.unwrap_or(Value::Null))
                    .map_err(|e| RpcError::invalid_params(e.to_string()))?;
                let effort = state.registry.get(&p.session_id).map(|i| i.effort).unwrap_or_default();
                if let Some(refused) = crate::daemon::lifecycle::launch_pair_refusal(&state, &p.session_id, &p.model, &effort) {
                    return Err(RpcError::invalid_params(refused.to_string()));
                }
                state.registry.set_model(&p.session_id, &p.model);
                crate::sessions::chat_config::record(&p.session_id, &p.model, "");

                let restarted = apply_launch_change(&state, "set_session_model", &p.session_id).await;

                crate::daemon::machines::publish_instances_changed(&state);
                crate::sessions::persistence::save_snapshot_default(&state.registry);
                Ok(json!({"ok": true, "restarted": restarted}))
            }
        });
    }
    // The desktop's send path calls this before writing, so it can re-attach
    // its chat bridge when the respawn moved the child to a new broadcast channel.
    {
        let state = state.clone();
        router.register("refresh_stale_launch", move |params, _ctx| {
            let state = state.clone();
            async move {
                let p: SessionId = serde_json::from_value(params.unwrap_or(Value::Null))
                    .map_err(|e| RpcError::invalid_params(e.to_string()))?;
                let restarted = crate::daemon::lifecycle::refresh_stale_launch(&state, &p.session_id).await;
                if restarted {
                    crate::daemon::machines::publish_instances_changed(&state);
                }
                Ok(json!({"ok": true, "restarted": restarted}))
            }
        });
    }
    // The composer's "Enable here" (ipc::enable_skill_here): the per-chat
    // skill scope lives in the `--settings` file, read only at spawn.
    {
        let state = state.clone();
        router.register("restart_session_process", move |params, _ctx| {
            let state = state.clone();
            async move {
                let p: SessionId = serde_json::from_value(params.unwrap_or(Value::Null))
                    .map_err(|e| RpcError::invalid_params(e.to_string()))?;
                let restarted = restart_live_session(&state, "restart_session_process", &p.session_id).await;
                Ok(json!({"ok": true, "restarted": restarted}))
            }
        });
    }
    // Chat menu's "Freeze chat": force-kills the live child (if any) and
    // flips the frozen flag - never marks the session ended, so it keeps its
    // sidebar slot (new Frozen segment). Interactive-only; External/Automated
    // no-op + log, same shape as `externalize_session`'s guards.
    {
        let state = state.clone();
        router.register("freeze_session", move |params, _ctx| {
            let state = state.clone();
            async move {
                let p: SessionId = serde_json::from_value(params.unwrap_or(Value::Null))
                    .map_err(|e| RpcError::invalid_params(e.to_string()))?;
                let Some(inst) = state.registry.get(&p.session_id) else {
                    return Err(RpcError::invalid_params(format!("session {} not found", p.session_id)));
                };
                if !matches!(inst.kind, crate::sessions::kinds::InstanceKind::Interactive) {
                    log::warn!("freeze_session: {} is not Interactive (kind={:?}) - ignoring", p.session_id, inst.kind);
                    return Ok(json!({"ok": false}));
                }
                if inst.frozen {
                    return Ok(json!({"ok": true}));
                }
                // Same busy/asked signal `restart_live_session` uses to decide the
                // kill cancelled real work, not just an already-idle process -
                // remembered so unfreeze knows to auto-continue. A card counts
                // here (unlike a model pick) because freezing drops the parked
                // question with the process, and so does the chat's own background
                // task (a build, a poller), which dies with it between turns.
                let was_busy = inst.busy || inst.local_task_running;
                let was_asked = crate::daemon::lifecycle::has_open_prompt(&state, &p.session_id).await;
                crate::daemon::lifecycle::kill_and_wait_for_teardown(&state, &p.session_id).await;
                // A killed child sends no Stop hook, so a background task would stay
                // recorded on the row and hold sleep-when-done for it.
                state.registry.set_turn_activity(&p.session_id, crate::sessions::registry_turn::TurnActivity::Unknown);
                state.registry.set_frozen(&p.session_id, true);
                state.registry.set_frozen_needs_continue(&p.session_id, was_busy || was_asked);
                crate::daemon::machines::publish_instances_changed(&state);
                crate::sessions::persistence::save_snapshot_default(&state.registry);
                Ok(json!({"ok": true}))
            }
        });
    }
    // Chat menu's "Unfreeze chat": clears frozen, then auto-sends "continue"
    // if a turn/prompt was cancelled by the freeze, so interrupted work
    // resumes. Clears frozen BEFORE that send - it may respawn, and
    // `spawn_session`'s frozen guard would otherwise refuse its own respawn.
    // `skip_continue` is the unfreeze ahead of a message the caller sends next.
    {
        let state = state.clone();
        router.register("unfreeze_session", move |params, _ctx| {
            let state = state.clone();
            async move {
                let params = params.unwrap_or(Value::Null);
                let skip_continue = params.get("skip_continue").and_then(Value::as_bool).unwrap_or(false);
                let p: SessionId = serde_json::from_value(params)
                    .map_err(|e| RpcError::invalid_params(e.to_string()))?;
                let Some(inst) = state.registry.get(&p.session_id) else {
                    return Err(RpcError::invalid_params(format!("session {} not found", p.session_id)));
                };
                if !matches!(inst.kind, crate::sessions::kinds::InstanceKind::Interactive) {
                    log::warn!("unfreeze_session: {} is not Interactive (kind={:?}) - ignoring", p.session_id, inst.kind);
                    return Ok(json!({"ok": false}));
                }
                // A frozen member of a put-away family stays frozen: the unfreeze would
                // clear the freeze and send "continue".
                crate::daemon::lifecycle::refuse_if_put_away(&state, &p.session_id)
                    .map_err(|e| RpcError::invalid_params(e.to_string()))?;
                if skip_continue {
                    crate::daemon::lifecycle::unfreeze_for_send(&state, &p.session_id).await;
                } else {
                    crate::daemon::lifecycle::unfreeze_and_continue(&state, &p.session_id).await;
                }
                Ok(json!({"ok": true}))
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::daemon::rpc::{ConnectionContext, Request, Router};
    use crate::daemon::session::new_session_map;
    use crate::daemon::settings_cache::SettingsCache;
    use serde_json::json;

    fn dummy_ctx() -> ConnectionContext {
        let (tx, _rx) = tokio::sync::mpsc::channel(16);
        ConnectionContext::new(tx)
    }

    fn dummy_state() -> Arc<DaemonState> {
        DaemonState::new(new_session_map(), SettingsCache::new(crate::types::Settings::default()))
    }

    /// Runs `apply_launch_change` on a live chat whose registry pick differs from
    /// the pair its child launched with, and returns whether it tried to respawn:
    /// `expected_exit` is set before the kill. The respawn itself cannot finish
    /// here (it would start `claude`), so the return value is `false` either way.
    #[cfg(windows)]
    async fn picks_a_model_on(busy: bool, card: bool) -> bool {
        let state = dummy_state();
        let (_child, session) =
            crate::daemon::lifecycle::probe::live_session(&state, "s", ("opus", "high"), ("sonnet", "low"));
        state.registry.set_busy("s", busy);
        if card {
            state.add_prompt("p1", "question-requested", json!({"session_id": "s", "seq": 1}), false).await;
        }
        apply_launch_change(&state, "test", "s").await;
        session.expected_exit.load(std::sync::atomic::Ordering::SeqCst)
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn a_model_pick_on_an_idle_chat_keeps_its_child_for_the_next_send() {
        assert!(!picks_a_model_on(false, false).await);
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn a_model_pick_on_a_chat_parked_on_a_question_card_keeps_its_child() {
        assert!(!picks_a_model_on(true, true).await, "the card's answer must not be lost to a respawn");
        assert!(!picks_a_model_on(false, true).await);
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn a_model_pick_mid_turn_respawns_the_chat_at_once() {
        assert!(picks_a_model_on(true, false).await, "the running turn is dead either way, so apply it now");
    }

    /// pc-2035: a sub between turns with its own background task running (`busy`
    /// false) is working too. The pick respawns it now, so the "continue" follows,
    /// and the task the kill took is no longer shown as running.
    #[cfg(windows)]
    #[tokio::test]
    async fn a_model_pick_on_a_chat_waiting_on_its_background_task_respawns_it() {
        use crate::sessions::registry_turn::TurnActivity;
        let _data = crate::daemon::subchats::TempDataDir::new();
        let state = dummy_state();
        let (_child, session) =
            crate::daemon::lifecycle::probe::live_session(&state, "bg", ("opus", "high"), ("sonnet", "low"));
        state.registry.set_turn_activity("bg", TurnActivity::WaitingOnProcess);
        assert!(!state.registry.get("bg").unwrap().busy);
        assert!(is_working(&state, "bg"), "the restart owes it a continue");
        // Plays the pump: the killed child leaves the map, so the restart gets past
        // its kill wait (a child that never leaves keeps its activity on purpose).
        let reaper = {
            let state = state.clone();
            let session = session.clone();
            tokio::spawn(async move {
                // Bounded, so a pick that never kills fails the assert below instead of hanging.
                let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
                while !session.expected_exit.load(std::sync::atomic::Ordering::SeqCst)
                    && std::time::Instant::now() < deadline
                {
                    tokio::time::sleep(std::time::Duration::from_millis(20)).await;
                }
                state.sessions.remove("bg");
            })
        };

        apply_launch_change(&state, "test", "bg").await;
        reaper.await.unwrap();
        assert!(session.expected_exit.load(std::sync::atomic::Ordering::SeqCst), "the pick was left for a kill with no continue");
        assert!(!state.registry.get("bg").unwrap().local_task_running, "the task died with the child");
    }

    /// A scheduled wake leaves nothing running on this machine: still idle.
    #[tokio::test]
    async fn a_chat_waiting_on_a_scheduled_wake_is_not_working() {
        use crate::sessions::registry_turn::TurnActivity;
        let state = dummy_state();
        state.registry.upsert_interactive("sched", std::path::Path::new("."), "proj", "2026-12-25T00:00:00Z");
        state.registry.set_turn_activity("sched", TurnActivity::WaitingOnSchedule);
        assert!(!is_working(&state, "sched"));
        state.registry.set_turn_activity("sched", TurnActivity::WaitingOnProcess);
        assert!(is_working(&state, "sched"));
    }

    /// pc-2035: a pick no spawn accepts used to be recorded, then applied by a kill
    /// whose respawn was refused, leaving a working chat dead (grey icon, no turn).
    #[tokio::test]
    async fn a_model_no_spawn_accepts_is_refused_and_never_recorded() {
        let _data = crate::daemon::subchats::TempDataDir::new();
        let state = dummy_state();
        state.registry.upsert_interactive("pick", std::path::Path::new("."), "proj", "2026-12-24T00:00:00Z");
        state.registry.set_model_effort("pick", "opus", "high");
        let mut r = Router::new();
        register_lifecycle(&mut r, state.clone());
        let mut set = |method: &str, params: serde_json::Value| {
            r.dispatch(Request { jsonrpc: "2.0".into(), id: json!(1), method: method.into(), params: Some(params) }, dummy_ctx())
        };

        let bad = set("set_session_model", json!({"session_id": "pick", "model": "bad id;rm"})).await;
        assert!(bad.error.is_some(), "an id no spawn accepts is refused");
        let bad_effort = set("set_session_effort", json!({"session_id": "pick", "effort": "ultra"})).await;
        assert!(bad_effort.error.is_some());
        let row = state.registry.get("pick").unwrap();
        assert_eq!((row.model.as_str(), row.effort.as_str()), ("opus", "high"), "a refused pick changes nothing");

        let good = set("set_session_model", json!({"session_id": "pick", "model": "sonnet"})).await;
        assert!(good.error.is_none(), "{:?}", good.error);
        assert_eq!(state.registry.get("pick").unwrap().model, "sonnet");
    }

    /// A pair the spawn would refuse never kills the live child: the chat keeps
    /// working on the pair it has.
    #[cfg(windows)]
    #[tokio::test]
    async fn a_restart_for_a_pair_the_spawn_refuses_keeps_the_child() {
        let state = dummy_state();
        let (_child, session) =
            crate::daemon::lifecycle::probe::live_session(&state, "s", ("opus", "high"), ("bad id;rm", "high"));
        state.registry.set_busy("s", true);
        assert!(!restart_live_session(&state, "test", "s").await);
        assert!(!session.expected_exit.load(std::sync::atomic::Ordering::SeqCst), "the child was not killed");
        assert!(state.sessions.get("s").is_some());
    }

    /// A sub whose restart failed after the kill is idle with its turn cut off: the
    /// main chat is told at once, not after the dead sweep's grace.
    #[cfg(windows)]
    #[tokio::test]
    async fn a_sub_that_could_not_be_restarted_wakes_its_main_chat() {
        let _data = crate::daemon::subchats::TempDataDir::new();
        let state = dummy_state();
        state.registry.upsert_interactive("main-x", std::path::Path::new("."), "proj", "2026-12-24T00:00:00Z");
        // The probe's folder does not exist, so the respawn after the kill fails.
        let (_child, _session) =
            crate::daemon::lifecycle::probe::live_session(&state, "sub-x", ("opus", "high"), ("sonnet", "high"));
        state.registry.set_subchat_of("sub-x", Some("main-x".to_string()));
        state.registry.set_busy("sub-x", true);

        assert!(!restart_live_session(&state, "test", "sub-x").await);
        let queues = state.repo_channel_wakes.lock().unwrap();
        let lines = queues.get("main-x").expect("the main chat has a notice");
        assert!(lines.iter().any(|l| l.code_built && l.text.contains("not working now")), "{:?}", lines.iter().map(|l| &l.text).collect::<Vec<_>>());
    }

    /// Joe's own chat needs no notice: its row shows the change he made.
    #[cfg(windows)]
    #[tokio::test]
    async fn a_plain_chat_that_could_not_be_restarted_wakes_nobody() {
        let _data = crate::daemon::subchats::TempDataDir::new();
        let state = dummy_state();
        let (_child, _session) =
            crate::daemon::lifecycle::probe::live_session(&state, "plain", ("opus", "high"), ("sonnet", "high"));
        state.registry.set_busy("plain", true);
        assert!(!restart_live_session(&state, "test", "plain").await);
        assert!(state.repo_channel_wakes.lock().unwrap().values().all(|q| q.is_empty()));
    }

    /// Closing a sub from the UI (the X, "Close session", the sub card's Close)
    /// ends it like "End it": a sub still queued for its start loses its recipe, so
    /// it can never launch later, and a second close of it changes nothing.
    #[tokio::test]
    async fn mark_session_ended_on_a_sub_ends_it_like_end_it() {
        use crate::daemon::subchats::held;
        let _data = crate::daemon::subchats::TempDataDir::new();
        let state = dummy_state();
        let (main, sub) = ("close-sub-main", "close-sub-sub");
        for id in [main, sub] {
            state.registry.upsert_interactive(id, std::path::Path::new("."), "proj", "2026-11-14T00:00:00Z");
        }
        state.registry.set_subchat_of(sub, Some(main.to_string()));
        held::hold(
            &state,
            held::Held {
                sub_id: sub.into(),
                reason: "waiting for a sub".into(),
                after: Some("nobody".into()),
                after_name: "nobody".into(),
                cleared: Vec::new(),
                launch: held::LaunchSpec {
                    cwd: std::path::PathBuf::from("."),
                    model: "sonnet".into(),
                    effort: "high".into(),
                    account_id: None,
                    first_message: "go".into(),
                },
            },
        )
        .unwrap();
        assert!(held::is_held(sub));

        let mut r = Router::new();
        register_lifecycle(&mut r, state.clone());
        for _ in 0..2 {
            let resp = r.dispatch(Request {
                jsonrpc: "2.0".into(), id: json!(1),
                method: "mark_session_ended".into(),
                params: Some(json!({"session_id": sub})),
            }, dummy_ctx()).await;
            assert!(resp.error.is_none(), "got {:?}", resp.error);
        }
        assert!(state.registry.get(sub).unwrap().ended_at.is_some());
        assert!(!held::is_held(sub), "its recipe goes with it, so it never starts later");
    }

    /// pc-1806 step 2: Joe's unfreeze on a sub of a put-away chat is refused whole, so
    /// the freeze, the idle-freeze mark and the "continue" stay as they were.
    #[tokio::test]
    async fn unfreeze_session_on_a_put_away_member_is_refused_and_keeps_the_freeze() {
        let _data = crate::daemon::subchats::TempDataDir::new();
        let state = dummy_state();
        state.registry.upsert_interactive("away-main", std::path::Path::new("."), "proj", "2026-11-21T00:00:00Z");
        state.registry.upsert_interactive("away-sub", std::path::Path::new("."), "proj", "2026-11-21T00:00:00Z");
        state.registry.set_subchat_of("away-sub", Some("away-main".into()));
        state.registry.set_frozen("away-sub", true);
        state.registry.set_auto_frozen("away-sub", true);
        assert!(crate::daemon::subchats::idle_freeze::mark("away-sub"));
        crate::daemon::subchats::put_away::put_away(&state, "away-main", Vec::new(), "2026-11-21T01:00:00Z").unwrap();

        let mut r = Router::new();
        register_lifecycle(&mut r, state.clone());
        let resp = r.dispatch(Request {
            jsonrpc: "2.0".into(), id: json!(1),
            method: "unfreeze_session".into(),
            params: Some(json!({"session_id": "away-sub"})),
        }, dummy_ctx()).await;

        let err = resp.error.expect("refused");
        assert!(err.message.starts_with(crate::daemon::subchats::put_away::REFUSAL_PREFIX), "{}", err.message);
        let row = state.registry.get("away-sub").unwrap();
        assert!(row.frozen && row.auto_frozen);
        assert!(crate::daemon::subchats::idle_freeze::is_marked("away-sub"));
    }

    /// A freeze kills a chat's own background task with its child, so the unfreeze has
    /// to tell it to carry on although no turn was running.
    #[tokio::test]
    async fn freeze_session_on_a_chat_waiting_on_its_background_task_continues_it_later() {
        use crate::sessions::registry_turn::TurnActivity;
        let _data = crate::daemon::subchats::TempDataDir::new();
        let state = dummy_state();
        for (id, activity) in [("bg-f", TurnActivity::WaitingOnProcess), ("quiet-f", TurnActivity::Idle)] {
            state.registry.upsert_interactive(id, std::path::Path::new("."), "proj", "2026-11-14T00:00:00Z");
            state.registry.set_turn_activity(id, activity);
        }

        let mut r = Router::new();
        register_lifecycle(&mut r, state.clone());
        for (id, needs_continue) in [("bg-f", true), ("quiet-f", false)] {
            let resp = r.dispatch(Request {
                jsonrpc: "2.0".into(), id: json!(1),
                method: "freeze_session".into(),
                params: Some(json!({"session_id": id})),
            }, dummy_ctx()).await;
            assert!(resp.error.is_none(), "got {:?}", resp.error);
            let row = state.registry.get(id).unwrap();
            assert!(row.frozen);
            assert_eq!(row.frozen_needs_continue, needs_continue, "{id}");
            assert!(!row.local_task_running, "{id}: the task died with the process");
        }
    }

    /// The unfreeze ahead of a typed message sends no "continue" of its own, and
    /// spends the mark so no later unfreeze sends one either. Resume still does.
    #[cfg(windows)]
    #[tokio::test]
    async fn unfreezing_for_a_send_starts_no_continue_turn() {
        use crate::types::chat::ChatEvent;
        let _data = crate::daemon::subchats::TempDataDir::new();
        let state = dummy_state();
        for (id, skip, continues) in [("for-send", true, false), ("resume", false, true)] {
            let (_child, session) =
                crate::daemon::lifecycle::probe::live_session(&state, id, ("sonnet", "low"), ("sonnet", "low"));
            state.registry.set_frozen(id, true);
            state.registry.set_frozen_needs_continue(id, true);
            let mut events = session.events.subscribe();

            let mut r = Router::new();
            register_lifecycle(&mut r, state.clone());
            let resp = r.dispatch(Request {
                jsonrpc: "2.0".into(), id: json!(1),
                method: "unfreeze_session".into(),
                params: Some(json!({"session_id": id, "skip_continue": skip})),
            }, dummy_ctx()).await;
            assert!(resp.error.is_none(), "got {:?}", resp.error);

            let mut sent = false;
            while let Ok(ev) = events.try_recv() {
                sent |= matches!(ev, ChatEvent::UserMessage { .. });
            }
            assert_eq!(sent, continues, "{id}");
            assert!(!state.registry.get(id).unwrap().frozen, "{id}");
            assert!(!state.registry.take_frozen_needs_continue(id), "{id}: the mark is spent");
        }
    }

    /// A desktop unfreeze ends the idle-freeze record: a stored mark left behind would
    /// make a later usage-limit freeze on the chat read as idle (it would then be woken
    /// by any daemon-side send, into a refused turn).
    #[tokio::test]
    async fn unfreeze_session_forgets_the_idle_freeze_mark_and_marker() {
        let _data = crate::daemon::subchats::TempDataDir::new();
        let state = dummy_state();
        state.registry.upsert_interactive("idle-u", std::path::Path::new("."), "proj", "2026-11-14T00:00:00Z");
        state.registry.set_frozen("idle-u", true);
        state.registry.set_auto_frozen("idle-u", true);
        state.registry.set_idle_frozen("idle-u", true);
        assert!(crate::daemon::subchats::idle_freeze::mark("idle-u"));

        let mut r = Router::new();
        register_lifecycle(&mut r, state.clone());
        let resp = r.dispatch(Request {
            jsonrpc: "2.0".into(), id: json!(1),
            method: "unfreeze_session".into(),
            params: Some(json!({"session_id": "idle-u"})),
        }, dummy_ctx()).await;
        assert!(resp.error.is_none(), "got {:?}", resp.error);

        let row = state.registry.get("idle-u").unwrap();
        assert!(!row.frozen && !row.auto_frozen);
        assert_eq!(row.idle_frozen, None);
        assert!(!crate::daemon::subchats::idle_freeze::is_marked("idle-u"));
    }

    #[tokio::test]
    async fn mark_session_ended_drops_the_closed_chats_ask_threads() {
        // The ask store lives under the data dir, which other tests repoint.
        let _data = crate::daemon::subchats::TempDataDir::new();
        let sid = "lifecycle-test-ask-drop-4b7e";
        let thread = crate::ask::store::AskThread::new("t1".into(), 1);
        crate::ask::store::save(sid, &[thread]).unwrap();
        assert!(!crate::ask::store::load(sid).is_empty());

        let mut r = Router::new();
        register_lifecycle(&mut r, dummy_state());
        let resp = r.dispatch(Request {
            jsonrpc: "2.0".into(), id: json!(1),
            method: "mark_session_ended".into(),
            params: Some(json!({"session_id": sid})),
        }, dummy_ctx()).await;
        assert!(resp.error.is_none(), "got {:?}", resp.error);

        assert!(crate::ask::store::load(sid).is_empty(), "ask threads must be dropped on intentional close");
    }

    /// The fallback close path (a chat with no live child, so `end_session` is
    /// never reached) still removes the chat's temporary secrets.
    #[tokio::test]
    async fn mark_session_ended_sweeps_the_closed_chats_temporary_secrets() {
        let sid = "lifecycle-test-temp-secret-sweep-8c1d";
        let tmp = tempfile::tempdir().unwrap();
        let cwd = std::fs::canonicalize(tmp.path()).unwrap();
        let file = cwd.join("secrets.env");
        std::fs::write(&file, "OTHER=1\nAPI_KEY=sk-abc\n").unwrap();
        crate::daemon::secret_target::temporary_secrets().record(crate::daemon::secret_target::TempSecret {
            session_id: sid.into(),
            file: file.clone(),
            key: "API_KEY".into(),
            created_file: false,
            cwd,
        });

        let mut r = Router::new();
        register_lifecycle(&mut r, dummy_state());
        let resp = r.dispatch(Request {
            jsonrpc: "2.0".into(), id: json!(1),
            method: "mark_session_ended".into(),
            params: Some(json!({"session_id": sid})),
        }, dummy_ctx()).await;
        assert!(resp.error.is_none(), "got {:?}", resp.error);

        assert_eq!(std::fs::read_to_string(&file).unwrap(), "OTHER=1\n");
        assert_eq!(crate::daemon::secret_target::temporary_secrets().live_for(sid), 0);
    }

    // Crash/restart paths (pump/exit.rs's ProcessGone, hooks_server's
    // HookSessionEnd) call registry.mark_ended directly, never through this
    // RPC handler - so a crashed chat must keep its Ask threads.
    #[tokio::test]
    async fn registry_mark_ended_alone_does_not_touch_ask_threads() {
        let _data = crate::daemon::subchats::TempDataDir::new();
        let sid = "lifecycle-test-ask-keep-crash-2f9a";
        let thread = crate::ask::store::AskThread::new("t1".into(), 1);
        crate::ask::store::save(sid, &[thread]).unwrap();

        let state = dummy_state();
        state.registry.mark_ended(sid, crate::types::EndReason::ProcessGone, "2026-01-01T00:00:00Z");

        assert!(!crate::ask::store::load(sid).is_empty(), "crash path must not drop ask threads");
        crate::ask::store::drop_for_chat(sid);
    }
}
