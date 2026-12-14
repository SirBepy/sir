//! The reminders' clock: a daemon tick that fires what is due and says so on the notifier. It writes the
//! store and publishes one event; it starts no session, sends no prompt and touches no chat, which is the
//! whole point (a reminder costs no tokens).

use super::store;
use crate::daemon::state::DaemonState;
use std::sync::Arc;
use std::time::Duration;

/// Short enough that a reminder is at most this late; the same cadence the scheduler ticks at.
const TICK_SECS: u64 = 30;
/// Sleeps in steps rather than once, so a system resume is noticed within a step instead of after a
/// whole tick (same rationale as `daemon::schedule`).
const SLEEP_CHUNK_SECS: u64 = 15;

pub(crate) fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

/// Spawns the tick loop once at daemon start. The first tick runs at once, so a reminder that came due
/// while the app was closed shows on this start and not 30 s after it.
pub fn spawn(state: Arc<DaemonState>) {
    tokio::spawn(async move {
        loop {
            tick(&state, now_ms());
            let mut left = TICK_SECS;
            while left > 0 {
                let step = left.min(SLEEP_CHUNK_SECS);
                tokio::time::sleep(Duration::from_secs(step)).await;
                left -= step;
            }
        }
    });
}

/// One tick at `now`: fires every due reminder and publishes `reminders_changed` naming the chats whose
/// Feed gained a card (and nothing when nothing fired). Returns those chats.
pub(super) fn tick(state: &DaemonState, now: i64) -> Vec<String> {
    let chats = match store::update(|book| {
        let chats = book.fire_due(now);
        let pruned = book.prune(now);
        (chats.clone(), !chats.is_empty() || pruned)
    }) {
        Ok(chats) => chats,
        Err(e) => {
            log::warn!("reminders: tick failed: {e}");
            return Vec::new();
        }
    };
    if !chats.is_empty() {
        state.notifier.publish("reminders_changed", serde_json::json!({ "session_ids": chats }));
    }
    chats
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::daemon::reminders::rpc::create_from_tool;
    use crate::daemon::reminders::{store, ReminderState};
    use crate::daemon::session::new_session_map;
    use crate::daemon::settings_cache::SettingsCache;
    use crate::daemon::subchats::TempDataDir;
    use crate::types::Settings;
    use std::path::Path;

    fn world() -> Arc<DaemonState> {
        let st = DaemonState::new(new_session_map(), SettingsCache::new(Settings::default()));
        st.registry.upsert_interactive("rem-chat", Path::new("."), "proj", "2026-12-14T00:00:00Z");
        st
    }

    /// The point of the whole feature: a due reminder is written as a card by the daemon's own clock, and no
    /// session is started, no chat is written into and nothing is queued on the scheduler (which would wake
    /// Claude and bill a turn).
    #[test]
    fn a_due_reminder_is_written_as_a_card_and_no_session_is_started() {
        let _data = TempDataDir::new();
        let st = world();
        let mut events = st.notifier.subscribe();
        let sessions = st.sessions.len();
        let chats = st.registry.list().len();

        let made = create_from_tool(&st, "rem-chat", "Check the Stripe invoice", "the invoice", Some(5), None);
        assert_eq!(made["ok"], true, "{made}");
        assert!(tick(&st, now_ms()).is_empty(), "not due yet: no card, no event");
        assert!(events.try_recv().is_err(), "a quiet tick publishes nothing");

        let fired = tick(&st, now_ms() + 6 * 60_000);
        assert_eq!(fired, ["rem-chat"]);
        let shown = store::read().for_chat("rem-chat");
        assert_eq!((shown.len(), shown[0].state, shown[0].text.as_str()), (1, ReminderState::Fired, "Check the Stripe invoice"));
        let frame = events.try_recv().expect("the Feed is told");
        assert_eq!((frame["method"].as_str(), frame["params"]["session_ids"][0].as_str()), (Some("reminders_changed"), Some("rem-chat")));

        assert_eq!(st.sessions.len(), sessions, "no claude process was started");
        assert_eq!(st.registry.list().len(), chats, "no chat was spawned or written into");
        assert!(crate::sessions::scheduled_items::list().is_empty(), "nothing was queued on the prompt scheduler");
    }

    /// A reminder that came due while the app was closed shows once on the first tick after the next start, and a
    /// second start (a new daemon over the same file) finds nothing left to fire.
    #[test]
    fn a_reminder_due_while_the_app_was_closed_shows_once_on_the_next_start() {
        let _data = TempDataDir::new();
        let now = now_ms();
        // Written as an earlier run of the daemon left it: pending, due two days ago.
        store::update(|b| (b.add("rem-old".into(), "rem-chat", "Renew the domain", "", now + 60_000, now).unwrap(), true)).unwrap();
        store::update(|b| {
            b.reminders[0].due_ms = now - 2 * 24 * 3600 * 1000;
            ((), true)
        })
        .unwrap();

        let boot = world();
        assert_eq!(tick(&boot, now), ["rem-chat"], "the first tick after the start shows it");
        assert_eq!(store::read().for_chat("rem-chat").len(), 1);
        let again = world();
        assert!(tick(&again, now + 30_000).is_empty(), "shown once: the next start fires nothing");
        assert_eq!(store::read().for_chat("rem-chat").len(), 1);
    }
}
