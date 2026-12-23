//! A scheduled mode ("Sleep 01:30", "Normal 09:00"): the fire path of `ScheduledKind::SetMode`
//! (docs/design/jarvis-dashboard/plan.md sections 4 and 6).
//!
//! The item stores only a mode id. The flags come from `ModeRequest::for_mode_id`, the in-app
//! definitions, so an item restored from a backup or edited by hand cannot carry an acting flag.
//! Plan rule 4: a schedule starts Sleep ACTING only while the daemon sees Joe away. When the idle
//! signal cannot be read (every platform but Windows today) or he is at the machine, Sleep starts
//! prompt-only, and one quiet card in the Jarvis chat offers to let it answer; unanswered, it stays
//! prompt-only, so a forgotten Sleep never acts.

use super::{apply, current, ModeRequest, AWAY, GAMING, NORMAL, SLEEP};
use crate::daemon::state::DaemonState;
use crate::daemon::subchats::cards::{raise_tiny_card, CardAnswer, CardOption, RaisedCard};
use chrono::Utc;
use serde_json::json;
use std::sync::Arc;

/// The `set_by` a scheduled mode carries. A scheduled "Normal" clears only a mode with this label.
pub const SET_BY: &str = "schedule";

/// How long Joe must have been away from the keyboard for a schedule to start Sleep acting.
pub const AWAY_SECS: u64 = 15 * 60;

/// The confirm card's two answers.
pub const LET_ANSWER: &str = "Let Sleep answer final stamps";
pub const PROMPT_ONLY: &str = "Keep it prompt-only";

/// Seconds idle, or `None` when this platform has no idle signal (`idle::idle_secs` returns 0 there,
/// which cannot be told apart from "at the keyboard").
fn idle_reading() -> Option<u64> {
    cfg!(windows).then(crate::daemon::idle::idle_secs)
}

/// Whether a scheduled Sleep may start acting. Pure over the idle reading.
pub(crate) fn may_act(idle: Option<u64>) -> bool {
    idle.is_some_and(|s| s >= AWAY_SECS)
}

/// What a schedule may do while `mode` is on: it never replaces a mode Joe set by hand, and a scheduled
/// "Normal" clears only a mode a schedule set. `Err` is the plain reason it was skipped.
pub(crate) fn skip_reason(current: &super::ModeState, wanted: &str) -> Option<String> {
    let on = current.mode.is_some() && !current.is_expired(Utc::now());
    let by_schedule = current.set_by.as_deref() == Some(SET_BY);
    match (on, wanted) {
        (false, NORMAL) => Some("skipped: no mode is on".into()),
        (true, NORMAL) if !by_schedule => Some("skipped: the mode that is on was set by hand, not by a schedule".into()),
        (true, _) if !by_schedule && current.mode.as_deref() != Some(wanted) => Some("skipped: a mode set by hand is on".into()),
        _ => None,
    }
}

/// Fires one scheduled mode. `Err` is the reason it did nothing; the schedule's outcome row shows it.
pub(crate) async fn fire(state: &Arc<DaemonState>, mode: &str) -> Result<Option<String>, String> {
    if !matches!(mode, NORMAL | GAMING | SLEEP | AWAY) {
        return Err(format!("a scheduled mode must be one of normal, gaming, sleep or away, not \"{mode}\""));
    }
    let now = tokio::task::spawn_blocking(current).await.map_err(|e| e.to_string())?;
    if let Some(why) = skip_reason(&now, mode) {
        return Err(why);
    }
    let acting = mode == SLEEP && may_act(idle_reading());
    let req = ModeRequest::for_mode_id(mode, None, acting, SET_BY).ok_or("no such mode")?;
    apply(state, req).await?;
    if mode == SLEEP && !acting {
        offer_acting(state).await;
    }
    Ok(None)
}

/// A quiet card in the Jarvis chat's Feed: Sleep started prompt-only, let it answer stamps? A chat that is
/// not there leaves the card out and Sleep prompt-only.
async fn offer_acting(state: &Arc<DaemonState>) {
    let Some(chat) = state.settings.snapshot().jarvis_session_id.filter(|id| state.registry.get(id).is_some_and(|i| i.ended_at.is_none())) else {
        log::info!("modes: a scheduled Sleep started prompt-only and there is no Jarvis chat to ask in");
        return;
    };
    let set_at = tokio::task::spawn_blocking(current).await.ok().and_then(|m| m.set_at);
    let card = RaisedCard {
        kind: "scheduled_sleep",
        display_session_id: chat,
        sub_id: None,
        header: "Sleep started".into(),
        question: "Sleep started on schedule, but Conductor cannot tell you are away. Should it answer the final stamps you allowed while you sleep?".into(),
        options: vec![CardOption::new(LET_ANSWER, "Only the projects you ticked, only a final stamp with Good"), CardOption::new(PROMPT_ONLY, "Sleep keeps chats moving and holds every question")],
        domain: None,
    };
    let Ok(handle) = raise_tiny_card(state, card, json!({ "tiny_choices": [LET_ANSWER, PROMPT_ONLY] })).await else { return };
    let state = state.clone();
    handle.on_answer(move |answer| async move {
        if !matches!(&answer, CardAnswer::Picked(l) if l == LET_ANSWER) {
            return;
        }
        // Only the Sleep this card is about: a later mode, or a Sleep Joe started by hand, is left alone.
        let still = tokio::task::spawn_blocking(current).await.ok();
        let same = still.is_some_and(|m| m.mode.as_deref() == Some(SLEEP) && m.set_by.as_deref() == Some(SET_BY) && m.set_at == set_at && !m.is_expired(Utc::now()));
        if same {
            if let Some(req) = ModeRequest::for_mode_id(SLEEP, None, true, SET_BY) {
                if let Err(e) = apply(&state, req).await {
                    log::warn!("modes: the scheduled Sleep could not be upgraded to acting: {e}");
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::daemon::modes::{ModeState, AUTO_GOOD_STAMPS, HOLD_QUESTIONS};

    fn on(mode: &str, by: &str) -> ModeState {
        ModeState { mode: Some(mode.into()), set_by: Some(by.into()), ..Default::default() }
    }

    #[test]
    fn a_schedule_acts_only_when_the_idle_signal_reads_away() {
        assert!(!may_act(None), "an unreadable signal never acts");
        assert!(!may_act(Some(0)));
        assert!(!may_act(Some(AWAY_SECS - 1)));
        assert!(may_act(Some(AWAY_SECS)));
    }

    #[test]
    fn a_scheduled_sleep_never_carries_an_acting_flag_unless_the_idle_check_passed() {
        let quiet = ModeRequest::for_mode_id(SLEEP, None, false, SET_BY).unwrap();
        assert!(!quiet.flags.iter().any(|f| f == HOLD_QUESTIONS || f == AUTO_GOOD_STAMPS));
        let acting = ModeRequest::for_mode_id(SLEEP, None, true, SET_BY).unwrap();
        assert!(acting.flags.iter().any(|f| f == AUTO_GOOD_STAMPS));
        assert!(acting.in_app, "only the in-app path may carry an acting flag");
    }

    #[test]
    fn a_schedule_never_replaces_a_mode_set_by_hand_and_clears_only_its_own() {
        assert!(skip_reason(&on("gaming", "joe"), SLEEP).unwrap().contains("by hand"));
        assert!(skip_reason(&on("sleep", "joe"), NORMAL).unwrap().contains("by hand"));
        assert!(skip_reason(&ModeState::default(), NORMAL).unwrap().contains("no mode"));
        assert_eq!(skip_reason(&on("sleep", SET_BY), NORMAL), None);
        assert_eq!(skip_reason(&ModeState::default(), SLEEP), None);
        assert_eq!(skip_reason(&on("sleep", "joe"), SLEEP), None, "the same mode set by hand is not replaced either way");
    }

    #[test]
    fn an_expired_mode_counts_as_off() {
        let mut m = on("sleep", "joe");
        m.until = Some("2000-01-01T00:00:00Z".into());
        assert_eq!(skip_reason(&m, SLEEP), None);
    }
}
