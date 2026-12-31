use super::*;
use std::sync::atomic::{AtomicUsize, Ordering};

#[derive(Clone, Default)]
struct Calls {
    acquired: Arc<AtomicUsize>,
    released: Arc<AtomicUsize>,
    /// Stands for the helper (thread or caffeinate) having ended; a fresh acquire revives it, a release clears it.
    dead: Arc<std::sync::atomic::AtomicBool>,
}

impl SleepBlock for Calls {
    fn acquire(&mut self) {
        self.acquired.fetch_add(1, Ordering::SeqCst);
        self.dead.store(false, Ordering::SeqCst);
    }
    fn release(&mut self) {
        self.released.fetch_add(1, Ordering::SeqCst);
        self.dead.store(false, Ordering::SeqCst);
    }
    fn is_dead(&mut self) -> bool {
        self.dead.load(Ordering::SeqCst)
    }
}

/// The real helper (a Win32 thread, a `caffeinate` child) cannot be killed from a test, so these use the
/// fake's dead flag; the OS-side `is_dead` checks in `os.rs` are not covered here.
#[test]
fn a_hold_whose_helper_died_takes_the_block_again() {
    let calls = Calls::default();
    let mut ctl = Controller::new(Box::new(calls.clone()));
    assert!(ctl.step(&busy(1), 0).is_some());
    assert_eq!(ctl.step(&busy(1), 30), None);
    assert_eq!(counts(&calls), (1, 0), "a live helper is left alone");
    calls.dead.store(true, Ordering::SeqCst);
    assert_eq!(ctl.step(&busy(1), 60), None, "the reason is unchanged, so nothing is published");
    assert_eq!(counts(&calls), (2, 0), "but the block is taken again");
    assert_eq!(ctl.step(&busy(1), 90), None);
    assert_eq!(counts(&calls), (2, 0), "and only once");
}

#[test]
fn a_released_or_capped_hold_is_not_restarted_when_the_helper_is_dead() {
    let calls = Calls::default();
    let mut ctl = Controller::new(Box::new(calls.clone()));
    assert!(ctl.step(&busy(1), 0).is_some());
    assert_eq!(ctl.step(&Inputs::default(), 30), Some(None));
    calls.dead.store(true, Ordering::SeqCst);
    assert_eq!(ctl.step(&Inputs::default(), 60), None);
    assert_eq!(counts(&calls), (1, 1), "released: a dead flag restarts nothing");

    let calls = Calls::default();
    let mut ctl = Controller::new(Box::new(calls.clone()));
    assert!(ctl.step(&busy(1), 0).is_some());
    let mut t = 0;
    while t + 30 <= MAX_HOLD_SECS {
        t += 30;
        ctl.step(&busy(1), t);
    }
    t += 30;
    assert_eq!(ctl.step(&busy(1), t), Some(None));
    calls.dead.store(true, Ordering::SeqCst);
    assert_eq!(ctl.step(&busy(1), t + 30), None);
    assert_eq!(counts(&calls), (1, 1), "capped: not retaken until idle");
}

fn busy(n: usize) -> Inputs {
    Inputs { working_chats: n, ..Default::default() }
}

fn counts(c: &Calls) -> (usize, usize) {
    (c.acquired.load(Ordering::SeqCst), c.released.load(Ordering::SeqCst))
}

#[test]
fn a_working_chat_holds_and_an_idle_machine_does_not() {
    assert_eq!(decide(&busy(2)), Some(Reason::Working(2)));
    assert_eq!(decide(&Inputs::default()), None);
}

#[test]
fn a_schedule_or_reminder_holds_only_inside_the_window() {
    let sched = |s| Inputs { soonest_schedule_secs: Some(s), ..Default::default() };
    assert_eq!(decide(&sched(WAKE_LEAD_SECS)), Some(Reason::Schedule));
    assert_eq!(decide(&sched(0)), Some(Reason::Schedule));
    assert_eq!(decide(&sched(-OVERDUE_SECS)), Some(Reason::Schedule));
    assert_eq!(decide(&sched(WAKE_LEAD_SECS + 1)), None, "far off: the PC may sleep");
    assert_eq!(decide(&sched(-OVERDUE_SECS - 1)), None, "stuck behind a gate: not held forever");
    let rem = Inputs { soonest_reminder_secs: Some(60), ..Default::default() };
    assert_eq!(decide(&rem), Some(Reason::Reminder));
}

#[test]
fn a_working_chat_is_named_before_a_due_item() {
    let both = Inputs { working_chats: 1, soonest_schedule_secs: Some(10), soonest_reminder_secs: Some(10) };
    assert_eq!(decide(&both), Some(Reason::Working(1)));
}

#[test]
fn reason_texts_are_stable_between_ticks() {
    assert_eq!(Reason::Working(1).text(), "1 chat working");
    assert_eq!(Reason::Working(3).text(), "3 chats working");
    assert_eq!(Reason::Schedule.text(), "a schedule fires soon");
    assert_eq!(Reason::Reminder.text(), "a reminder is due soon");
}

#[test]
fn the_block_is_taken_once_and_dropped_once() {
    let calls = Calls::default();
    let mut ctl = Controller::new(Box::new(calls.clone()));
    assert_eq!(ctl.step(&busy(1), 0), Some(Some("1 chat working".to_string())));
    assert_eq!(ctl.step(&busy(1), 30), None, "same reason: no change, no second acquire");
    assert_eq!(counts(&calls), (1, 0));
    assert_eq!(ctl.step(&busy(2), 60), Some(Some("2 chats working".to_string())), "a new text is published");
    assert_eq!(counts(&calls), (1, 0), "but the block is not retaken");
    assert_eq!(ctl.step(&Inputs::default(), 90), Some(None));
    assert_eq!(counts(&calls), (1, 1));
    assert_eq!(ctl.step(&Inputs::default(), 120), None);
    assert_eq!(counts(&calls), (1, 1), "idle stays released");
}

#[test]
fn a_stuck_busy_flag_cannot_hold_the_pc_past_the_cap() {
    let calls = Calls::default();
    let mut ctl = Controller::new(Box::new(calls.clone()));
    assert!(ctl.step(&busy(1), 0).is_some());
    // Real 30 s ticks: a bigger gap would read as a suspend and restart the cap.
    let mut t = 0;
    while t + 30 <= MAX_HOLD_SECS {
        t += 30;
        assert_eq!(ctl.step(&busy(1), t), None, "inside the cap it keeps holding (t={t})");
    }
    assert_eq!(counts(&calls), (1, 0));
    t += 30;
    assert_eq!(ctl.step(&busy(1), t), Some(None), "past the cap the hold drops");
    assert_eq!(counts(&calls), (1, 1));
    assert_eq!(ctl.step(&busy(1), t + 30), None, "and a still-busy flag does not retake it");
    assert_eq!(counts(&calls), (1, 1));
    // Once nothing asks for a hold, a fresh one may start again.
    ctl.step(&Inputs::default(), t + 60);
    assert!(ctl.step(&busy(1), t + 90).is_some());
    assert_eq!(counts(&calls), (2, 1));
}

/// A lid closed on a busy chat: the next tick is hours later, and that sleep is not time held.
#[test]
fn a_sleep_gap_between_ticks_does_not_burn_the_cap() {
    let calls = Calls::default();
    let mut ctl = Controller::new(Box::new(calls.clone()));
    assert!(ctl.step(&busy(1), 0).is_some());
    assert_eq!(ctl.step(&busy(1), MAX_HOLD_SECS + 100), None, "woke from a long sleep: still held");
    assert_eq!(ctl.step(&busy(1), MAX_HOLD_SECS + 130), None);
    assert_eq!(counts(&calls), (1, 0));
    // The cap still applies to ticks that really ran: 30 s steps until it is exceeded.
    let mut t = MAX_HOLD_SECS + 130;
    let mut dropped = false;
    while t < 2 * MAX_HOLD_SECS + 1000 {
        t += 30;
        if ctl.step(&busy(1), t).is_some() {
            dropped = true;
            break;
        }
    }
    assert!(dropped, "a hold that keeps ticking is still capped");
    assert_eq!(counts(&calls), (1, 1));
}

#[test]
fn only_pending_unpaused_items_inside_the_window_count() {
    use crate::sessions::scheduled_items::ScheduledKind;
    let now = chrono::Utc::now();
    let item = |offset: i64, status: ScheduledStatus, paused: bool| {
        let mut i = ScheduledItem::new(ScheduledKind::JarvisHygiene, "x".into(), (now + chrono::Duration::seconds(offset)).to_rfc3339(), None);
        i.status = status;
        i.paused = paused.then_some(true);
        i
    };
    assert_eq!(pending_secs(&[], now), None);
    assert_eq!(pending_secs(&[item(120, ScheduledStatus::Sent, false)], now), None, "a sent one is done");
    assert_eq!(pending_secs(&[item(120, ScheduledStatus::Pending, true)], now), None, "a paused one never fires");
    assert_eq!(pending_secs(&[item(-3600, ScheduledStatus::Pending, false)], now), None, "long overdue is skipped");
    let near = pending_secs(&[item(-3600, ScheduledStatus::Pending, false), item(120, ScheduledStatus::Pending, false)], now).unwrap();
    assert!((118..=120).contains(&near), "a stale item must not mask a nearer one: {near}");
}

#[test]
fn reminder_seconds_come_from_due_times() {
    assert_eq!(reminder_secs(&[], 1_000), None);
    assert_eq!(reminder_secs(&[61_000, 500_000], 1_000), Some(60));
    assert_eq!(reminder_secs(&[1_000 - 3_600_000], 1_000), None, "an old pending one is not near");
}

#[test]
fn a_chat_with_a_busy_flag_counts_and_an_ended_one_does_not() {
    use crate::daemon::session::new_session_map;
    use crate::daemon::settings_cache::SettingsCache;
    use crate::types::Settings;
    let state = DaemonState::new(new_session_map(), SettingsCache::new(Settings::default()));
    let settings = std::sync::Mutex::new(Settings::default());
    for id in ["a", "b", "c"] {
        state.registry.record_interactive_session(id, std::path::Path::new("/tmp/x"), &settings, "2026-08-01T00:00:00Z");
    }
    state.registry.set_busy("a", true);
    state.registry.set_busy("b", true);
    state.registry.mark_ended("b", crate::types::EndReason::Manual, "2026-08-01T01:00:00Z");
    assert_eq!(count_working(&state.registry.list()), 1, "only the live busy chat counts");
    state.registry.set_busy("a", false);
    state.registry.set_awaiting("c", Some("working".into()));
    assert_eq!(count_working(&state.registry.list()), 1, "a background run on an idle chat still counts");
    state.registry.set_awaiting("c", Some("question".into()));
    assert_eq!(count_working(&state.registry.list()), 0, "a chat waiting on a question holds nothing");
}
