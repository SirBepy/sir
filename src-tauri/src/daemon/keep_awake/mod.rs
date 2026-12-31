//! Keeps the PC from idle-sleeping while a chat works or a schedule or reminder is about to fire.
//!
//! Chats run in this detached daemon, so a sleeping PC freezes every `claude` child and lets a scheduled
//! wake pass unnoticed. A 30 s tick reads what is running and what is due soon, [`decide`] turns that into
//! a reason to stay awake (or none), a [`Holder`] caps how long one reason may hold the PC, and the
//! [`Controller`] takes or drops the OS block ([`os`]) on a change. The reason is published as
//! `keep_awake_changed` and served by `get_keep_awake`, which is how the tray says why.
//!
//! The decision, the cap and the take/drop transitions are pure and tested here. The OS call itself
//! (`SetThreadExecutionState` on Windows, `caffeinate` on macOS) cannot be observed from a test.

mod os;

use crate::daemon::rpc::Router;
use crate::daemon::state::DaemonState;
use crate::sessions::scheduled_items::{ScheduledItem, ScheduledStatus};
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};
use std::time::Duration;

const TICK_SECS: u64 = 30;
/// How far ahead of a due time the PC is already held, so it is awake when the daemon's own 30 s tick
/// reaches the item.
const WAKE_LEAD_SECS: i64 = 5 * 60;
/// How long past its due time an item still holds the PC. One that is later than this and still pending
/// is waiting on a gate (a meeting, a busy chat), which must not keep the machine awake indefinitely.
const OVERDUE_SECS: i64 = 2 * 60;
/// The longest one unbroken hold may last. A chat counts as busy until the busy watchdog clears it
/// (`busy_watchdog.rs`: 20 to 45 minutes of silence), so this is the second line of defence for a flag
/// nothing clears: the hold drops, and is not retaken until the inputs have been empty once.
const MAX_HOLD_SECS: i64 = 6 * 3600;
/// Two steps this far apart (the tick is 30 s) mean the process was suspended, as in `busy_watchdog`.
const SUSPEND_GAP_SECS: i64 = 3 * 60;

/// What the tick saw.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Inputs {
    /// Live chats mid-turn or with a background task running.
    pub working_chats: usize,
    /// The nearest schedule or reminder due time, in seconds from now (negative when already due).
    pub soonest_schedule_secs: Option<i64>,
    pub soonest_reminder_secs: Option<i64>,
}

/// Why the PC is being held awake. Its text is what the tray shows, so it stays stable between ticks
/// (no countdown): a changing text would rebuild the tray menu every tick.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Reason {
    Working(usize),
    Schedule,
    Reminder,
}

impl Reason {
    pub fn text(self) -> String {
        match self {
            Reason::Working(1) => "1 chat working".to_string(),
            Reason::Working(n) => format!("{n} chats working"),
            Reason::Schedule => "a schedule fires soon".to_string(),
            Reason::Reminder => "a reminder is due soon".to_string(),
        }
    }
}

fn is_near(secs: Option<i64>) -> bool {
    secs.is_some_and(|s| (-OVERDUE_SECS..=WAKE_LEAD_SECS).contains(&s))
}

/// The reason the PC should be awake right now, if any. A working chat wins over a due item.
pub fn decide(inputs: &Inputs) -> Option<Reason> {
    if inputs.working_chats > 0 {
        return Some(Reason::Working(inputs.working_chats));
    }
    if is_near(inputs.soonest_schedule_secs) {
        return Some(Reason::Schedule);
    }
    if is_near(inputs.soonest_reminder_secs) {
        return Some(Reason::Reminder);
    }
    None
}

/// Applies the hold cap to what [`decide`] wants.
#[derive(Debug, Default)]
pub struct Holder {
    held_since: Option<i64>,
    last_step: Option<i64>,
    /// Set when the cap dropped a hold; cleared once nothing asks for one.
    capped: bool,
}

impl Holder {
    pub fn step(&mut self, wanted: Option<Reason>, now_secs: i64) -> Option<Reason> {
        // The tick is 30 s, so a far bigger gap means the machine slept (a lid closed on a busy chat) or the
        // clock jumped. The time asleep is not time held, so the cap restarts instead of firing on resume.
        if self.last_step.is_some_and(|last| now_secs - last > SUSPEND_GAP_SECS) {
            self.held_since = self.held_since.map(|_| now_secs);
        }
        self.last_step = Some(now_secs);
        let Some(reason) = wanted else {
            self.held_since = None;
            self.capped = false;
            return None;
        };
        if self.capped {
            return None;
        }
        let since = *self.held_since.get_or_insert(now_secs);
        if now_secs - since > MAX_HOLD_SECS {
            log::warn!("keep_awake: dropped a hold of over {}h (reason: {}); not retaken until idle", MAX_HOLD_SECS / 3600, reason.text());
            self.held_since = None;
            self.capped = true;
            return None;
        }
        Some(reason)
    }
}

/// The OS-level block. One implementation per platform in [`os`]; tests use a recording fake.
pub trait SleepBlock: Send {
    fn acquire(&mut self);
    fn release(&mut self);
    /// True when a block that was acquired has since lost its helper (the Windows thread ended, the
    /// `caffeinate` child exited) while nobody released it, so the machine may sleep despite the hold.
    /// The controller then acquires again. A block that never held, or was released, is not dead.
    fn is_dead(&mut self) -> bool;
}

/// Takes the block when a reason appears, drops it when the last one goes.
pub struct Controller {
    holder: Holder,
    block: Box<dyn SleepBlock>,
    reason: Option<String>,
}

impl Controller {
    pub fn new(block: Box<dyn SleepBlock>) -> Self {
        Self { holder: Holder::default(), block, reason: None }
    }

    /// One tick. Returns the new reason text, as `Some(new)`, only when it differs from the last tick's.
    pub fn step(&mut self, inputs: &Inputs, now_secs: i64) -> Option<Option<String>> {
        let next = self.holder.step(decide(inputs), now_secs).map(Reason::text);
        // Only while the hold is still wanted: a released or capped hold has dropped its block on purpose.
        if next.is_some() && self.reason.is_some() && self.block.is_dead() {
            log::warn!("keep_awake: the helper behind the hold ended; taking the block again");
            self.block.acquire();
        }
        if next == self.reason {
            return None;
        }
        match (&self.reason, &next) {
            (None, Some(_)) => self.block.acquire(),
            (Some(_), None) => self.block.release(),
            _ => {}
        }
        self.reason = next.clone();
        Some(next)
    }
}

/// The reason the tick last settled on, for `get_keep_awake` (the tray asks on connect, since it may
/// start after the hold began and the change event is not replayed).
static CURRENT: Mutex<Option<String>> = Mutex::new(None);

fn payload(reason: &Option<String>) -> Value {
    json!({ "held": reason.is_some(), "reason": reason })
}

fn pending_secs(items: &[ScheduledItem], now: chrono::DateTime<chrono::Utc>) -> Option<i64> {
    items
        .iter()
        .filter(|i| matches!(i.status, ScheduledStatus::Pending) && !i.is_paused())
        .filter_map(|i| chrono::DateTime::parse_from_rfc3339(&i.fire_at).ok())
        .map(|t| t.with_timezone(&chrono::Utc).signed_duration_since(now).num_seconds())
        // Items already past the overdue window are no longer "near"; skipping them here keeps a stale one
        // from masking a later, nearer item.
        .filter(|s| *s >= -OVERDUE_SECS)
        .min()
}

fn reminder_secs(due_ms: &[i64], now_ms: i64) -> Option<i64> {
    due_ms.iter().map(|d| (d - now_ms).div_euclid(1000)).filter(|s| *s >= -OVERDUE_SECS).min()
}

/// Live chats that are mid-turn or have a background task going (the `working` verdict outlives the turn
/// that started a subagent or build, and the PC must stay up for it).
fn count_working(instances: &[crate::types::Instance]) -> usize {
    instances
        .iter()
        .filter(|i| i.ended_at.is_none())
        .filter(|i| i.busy || i.local_task_running || i.awaiting.as_deref() == Some("working"))
        .count()
}

/// Reads the registry, the schedule store and the reminder store.
fn gather(state: &DaemonState, now: chrono::DateTime<chrono::Utc>) -> Inputs {
    Inputs {
        working_chats: count_working(&state.registry.list()),
        soonest_schedule_secs: pending_secs(&crate::sessions::scheduled_items::list(), now),
        soonest_reminder_secs: reminder_secs(&crate::daemon::reminders::pending_due_ms(), now.timestamp_millis()),
    }
}

/// Spawns the tick loop once at daemon start.
pub fn spawn(state: Arc<DaemonState>) {
    tokio::spawn(async move {
        let mut ctl = Controller::new(os::new_block());
        let mut ticker = tokio::time::interval(Duration::from_secs(TICK_SECS));
        loop {
            ticker.tick().await;
            let now = chrono::Utc::now();
            let inputs = gather(&state, now);
            if let Some(reason) = ctl.step(&inputs, now.timestamp()) {
                log::info!("keep_awake: {}", reason.as_deref().map_or("released".to_string(), |r| format!("holding ({r})")));
                *CURRENT.lock().unwrap_or_else(|e| e.into_inner()) = reason.clone();
                state.notifier.publish("keep_awake_changed", payload(&reason));
            }
        }
    });
}

/// `get_keep_awake`: desktop-pipe only (absent from `TRANSPORT_TABLE`), like the gaming-mode reads.
pub fn register(router: &mut Router) {
    router.register("get_keep_awake", move |_params, _ctx| async move {
        Ok(payload(&CURRENT.lock().unwrap_or_else(|e| e.into_inner())))
    });
}

#[cfg(test)]
mod tests;
