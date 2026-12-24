//! OS notification for the when-done countdown and give-up, raised from Rust.
//!
//! A production build starts tray-only (`bootstrap.rs`), so no page is loaded
//! and `src/shared/when-done-cards.ts` cannot draw its toast or call the web
//! `Notification` API. This listener watches the same `when-done-state` event
//! and notifies natively, but only while no window is visible: with a window
//! up, the page's own card already says it and a second alert would be noise.

use super::{ProtocolPhase, ProtocolState, TerminalAction};
use std::sync::Mutex;
use tauri::{AppHandle, Listener, Manager};
use tauri_plugin_notification::NotificationExt;

/// What the notification says. Wording mirrors `cardModel` in when-done-cards.ts.
#[derive(Debug, PartialEq, Eq)]
pub(super) struct Notice {
    pub title: String,
    pub body: String,
}

fn verb(action: TerminalAction) -> (&'static str, &'static str) {
    match action {
        TerminalAction::Sleep => ("Sleeping", "Sleep"),
        TerminalAction::Shutdown => ("Shutting down", "Shutdown"),
    }
}

/// The notice for a state change from `prev` to `next`, or `None`. Fires once
/// per phase entry (the engine re-emits every tick, so a repeat of the same
/// phase must stay silent).
pub(super) fn notice_for(prev: Option<ProtocolPhase>, next: &ProtocolState) -> Option<Notice> {
    if prev == Some(next.phase) {
        return None;
    }
    let action = next.action?;
    let (ing, noun) = verb(action);
    match next.phase {
        ProtocolPhase::CountingDown => {
            let secs = next.countdown_remaining_secs?;
            let why = if next.forced {
                "It is the off time"
            } else if next.nightly {
                "All chats are done and you are away"
            } else {
                "All chats are done"
            };
            let rehearsal = if next.rehearsal { "Rehearsal: the PC will stay on. " } else { "" };
            Some(Notice {
                title: format!("{ing} in {secs}s"),
                body: format!("{rehearsal}{why}. Open the app to postpone."),
            })
        }
        ProtocolPhase::GaveUp => Some(Notice {
            title: format!("{noun} gave up"),
            body: next
                .gave_up_reason
                .clone()
                .unwrap_or_else(|| "Chats stayed busy, so the PC stays on.".to_string()),
        }),
        _ => None,
    }
}

fn any_window_visible(app: &AppHandle) -> bool {
    app.webview_windows()
        .values()
        .any(|w| w.is_visible().unwrap_or(false))
}

/// Subscribes to `when-done-state` for the life of the app.
pub fn spawn(app: AppHandle) {
    let prev: Mutex<Option<ProtocolPhase>> = Mutex::new(None);
    let handle = app.clone();
    app.listen("when-done-state", move |event| {
        let Ok(state) = serde_json::from_str::<ProtocolState>(event.payload()) else {
            return;
        };
        let before = {
            let mut guard = prev.lock().unwrap_or_else(|p| p.into_inner());
            std::mem::replace(&mut *guard, Some(state.phase))
        };
        let Some(notice) = notice_for(before, &state) else {
            return;
        };
        if any_window_visible(&handle) {
            return;
        }
        if let Err(e) = handle
            .notification()
            .builder()
            .title(notice.title)
            .body(notice.body)
            .show()
        {
            log::warn!("when-done OS notification failed: {e}");
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn state(phase: ProtocolPhase) -> ProtocolState {
        ProtocolState {
            action: Some(TerminalAction::Sleep),
            phase,
            countdown_remaining_secs: Some(30),
            ..ProtocolState::disarmed()
        }
    }

    #[test]
    fn entering_the_countdown_notifies_once() {
        let s = state(ProtocolPhase::CountingDown);
        let n = notice_for(Some(ProtocolPhase::Watching), &s).expect("notice");
        assert_eq!(n.title, "Sleeping in 30s");
        assert!(n.body.starts_with("All chats are done"));
        // The engine re-emits each tick: the same phase must stay silent.
        assert_eq!(notice_for(Some(ProtocolPhase::CountingDown), &s), None);
    }

    #[test]
    fn a_nightly_and_a_rehearsal_countdown_say_so() {
        let mut s = state(ProtocolPhase::CountingDown);
        s.nightly = true;
        s.rehearsal = true;
        let n = notice_for(None, &s).expect("notice");
        assert!(n.body.starts_with("Rehearsal: the PC will stay on. All chats are done and you are away"));
    }

    #[test]
    fn giving_up_carries_the_reason() {
        let mut s = state(ProtocolPhase::GaveUp);
        s.action = Some(TerminalAction::Shutdown);
        s.gave_up_reason = Some("no progress for 10 minutes".into());
        let n = notice_for(Some(ProtocolPhase::Watching), &s).expect("notice");
        assert_eq!(n.title, "Shutdown gave up");
        assert_eq!(n.body, "no progress for 10 minutes");
    }

    #[test]
    fn watching_firing_and_disarmed_stay_silent() {
        for phase in [ProtocolPhase::Watching, ProtocolPhase::Firing, ProtocolPhase::Disarmed] {
            assert_eq!(notice_for(None, &state(phase)), None, "{phase:?}");
        }
    }

    #[test]
    fn a_state_with_no_action_stays_silent() {
        let mut s = state(ProtocolPhase::CountingDown);
        s.action = None;
        assert_eq!(notice_for(None, &s), None);
    }
}
