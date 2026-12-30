//! Reminders: a message scheduled TO Joe (PLAN-topic-cards.md round 13). A chat makes one with the
//! `remind_me` tool when Joe says "remind me about this tomorrow"; nothing else creates one (no menu
//! entry, no composer command). The daemon's own timer fires it: it flips the stored reminder to
//! `Fired` and the Feed draws it as a Reminder card. No Claude turn is started and no chat is written
//! into, so a reminder never bills a token (the `schedule` tool, which wakes a chat with a prompt, stays
//! as it is and shares nothing with this but the wall-clock time parser).
//!
//! The store is one file, `<data>/reminders.json` (`store.rs`). A reminder that came due while the app
//! was closed fires on the first tick after the daemon starts, once: `Fired` is persisted, so a second
//! start finds nothing left to fire.
//!
//! * `book.rs`   the pure state machine (add, fire, done, snooze, undo), no files, no clock.
//! * `store.rs`  the file: load (an unreadable file is kept as `.bad`), save, the serializing lock.
//! * `timer.rs`  the tick loop the daemon spawns at boot.
//! * `rpc.rs`    the Feed's reads and card actions, and the `remind_me` tool's entry point.

mod book;
mod rpc;
mod store;
mod timer;

pub(crate) use rpc::{create_from_tool, register_reminders};
pub use timer::spawn;

/// The due times (ms) of the reminders still waiting, for `daemon::keep_awake` to hold the PC up before one.
pub(crate) fn pending_due_ms() -> Vec<i64> {
    store::read().reminders.iter().filter(|r| r.state == ReminderState::Pending).map(|r| r.due_ms).collect()
}

use serde::{Deserialize, Serialize};

/// Where a reminder is in its life. `Pending` waits for its time, `Fired` is the card on the Feed,
/// `Done` is a card Joe cleared (it stays a while for its History line and for Ctrl+Z).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "lowercase")]
#[ts(export_to = "../../src/types/ipc.generated.ts")]
pub enum ReminderState {
    #[default]
    Pending,
    Fired,
    Done,
}

/// What `reminder_undo` puts back: the state a Done or a Snooze replaced, with its times.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export_to = "../../src/types/ipc.generated.ts")]
pub struct ReminderUndo {
    #[serde(default)]
    pub state: ReminderState,
    #[serde(default)]
    #[ts(type = "number")]
    pub due_ms: i64,
    #[serde(default)]
    #[ts(type = "number")]
    pub fired_ms: i64,
}

/// One reminder. Every field has `#[serde(default)]`: a file written by an older build that lacks a
/// newer field must still load whole, never fail the file.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export_to = "../../src/types/ipc.generated.ts")]
pub struct Reminder {
    #[serde(default)]
    pub id: String,
    /// The chat whose Feed shows the card: the asking chat, or its main chat when a sub asked.
    #[serde(default)]
    pub session_id: String,
    /// What Joe is reminded of, written by the chat so it stands alone when he reads it later.
    #[serde(default)]
    pub text: String,
    /// An optional short label of what it is about ("the Stripe thread"), shown under the text.
    #[serde(default)]
    pub topic: String,
    #[serde(default)]
    #[ts(type = "number")]
    pub due_ms: i64,
    #[serde(default)]
    #[ts(type = "number")]
    pub created_ms: i64,
    #[serde(default)]
    pub state: ReminderState,
    /// When the timer fired it (0 while pending).
    #[serde(default)]
    #[ts(type = "number")]
    pub fired_ms: i64,
    /// When Joe cleared it (0 unless Done).
    #[serde(default)]
    #[ts(type = "number")]
    pub done_ms: i64,
    /// The one step Ctrl+Z can take back.
    #[serde(default)]
    pub undo: Option<ReminderUndo>,
}

/// Every reminder that is showing (state `Fired`) in any chat: the attention queue
/// (`daemon::attention`) reads Joe's open reminders across chats in one pass.
pub fn all_fired() -> Vec<Reminder> {
    store::read().reminders.into_iter().filter(|r| r.state == ReminderState::Fired).collect()
}

/// Hands `old`'s reminders to `new` on a respawn, so a successor chat keeps showing them. Same
/// moment `ask::answer_state::move_to` runs.
pub fn move_to(old: &str, new: &str) {
    if old == new {
        return;
    }
    if let Err(e) = store::update(|book| {
        let moves = book.reminders.iter().any(|r| r.session_id == old);
        book.move_chat(old, new);
        ((), moves)
    }) {
        log::warn!("reminders: moving {old} to {new} failed: {e}");
    }
}
