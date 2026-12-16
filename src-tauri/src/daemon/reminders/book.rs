//! The reminders' state machine, pure: every method takes the clock as an argument and touches no
//! file, so a test needs neither a data dir nor a daemon.

use super::{Reminder, ReminderState, ReminderUndo};
use serde::{Deserialize, Serialize};

/// A reminder's text is a sentence or two for Joe to read later; the cap stops a pasted log from living in
/// the store and on a card.
pub const TEXT_MAX: usize = 600;
pub const TOPIC_MAX: usize = 120;
/// Open reminders one chat may hold. A chat that loops on `remind_me` hits this, not the disk.
pub const OPEN_PER_CHAT_MAX: usize = 50;
/// A cleared reminder stays this long, so its History line and its undo outlive a restart.
pub const DONE_KEEP_MS: i64 = 30 * 24 * 3600 * 1000;
/// The longest a reminder may be set ahead or snoozed. A typo'd year must not hide a card for a decade.
pub const HORIZON_MS: i64 = 366 * 24 * 3600 * 1000;

/// The whole file.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Book {
    #[serde(default)]
    pub reminders: Vec<Reminder>,
}

fn clean(s: &str, max: usize) -> String {
    let t = s.trim();
    match t.char_indices().nth(max) {
        Some((i, _)) => t[..i].to_string(),
        None => t.to_string(),
    }
}

impl Book {
    /// Adds a pending reminder. Refuses an empty text, a time in the past or beyond the horizon, and a chat
    /// that already holds `OPEN_PER_CHAT_MAX` open ones, each with the fix named.
    pub fn add(&mut self, id: String, session_id: &str, text: &str, topic: &str, due_ms: i64, now: i64) -> Result<Reminder, String> {
        let text = clean(text, TEXT_MAX);
        if text.is_empty() {
            return Err("text is empty: say what Joe is being reminded of, so it stands alone when he reads it later".into());
        }
        if session_id.trim().is_empty() {
            return Err("no chat to show the reminder in".into());
        }
        if due_ms <= now {
            return Err("that time is not in the future: give in_minutes of at least 1, or a later `at`".into());
        }
        if due_ms - now > HORIZON_MS {
            return Err("that is more than a year away: give a nearer time".into());
        }
        let open = self.reminders.iter().filter(|r| r.session_id == session_id && r.state != ReminderState::Done).count();
        if open >= OPEN_PER_CHAT_MAX {
            return Err(format!("this chat already holds {OPEN_PER_CHAT_MAX} open reminders: wait for Joe to clear some"));
        }
        let r = Reminder {
            id,
            session_id: session_id.to_string(),
            text,
            topic: clean(topic, TOPIC_MAX),
            due_ms,
            created_ms: now,
            ..Reminder::default()
        };
        self.reminders.push(r.clone());
        Ok(r)
    }

    /// Fires every pending reminder whose time has come (once: `Fired` is never fired again) and returns
    /// the chats whose Feed gained a card. A reminder due while the app was closed is simply overdue here.
    pub fn fire_due(&mut self, now: i64) -> Vec<String> {
        let mut chats: Vec<String> = Vec::new();
        for r in self.reminders.iter_mut().filter(|r| r.state == ReminderState::Pending && r.due_ms <= now) {
            r.state = ReminderState::Fired;
            r.fired_ms = now;
            r.undo = None;
            if !chats.contains(&r.session_id) {
                chats.push(r.session_id.clone());
            }
        }
        chats
    }

    fn fired_mut(&mut self, id: &str) -> Result<&mut Reminder, String> {
        let r = self.reminders.iter_mut().find(|r| r.id == id).ok_or_else(|| {
            format!("no reminder has the id {id:?}: it may be gone already, or the id is wrong. Take the id from the card in the Feed")
        })?;
        if r.state != ReminderState::Fired {
            return Err(format!("the reminder {id:?} is not on the Feed now (it is {}): only a card that is showing can be cleared or snoozed", state_word(r.state)));
        }
        Ok(r)
    }

    /// Done: the card is cleared and kept for its History line. `undo` takes it back.
    pub fn done(&mut self, id: &str, now: i64) -> Result<Reminder, String> {
        let r = self.fired_mut(id)?;
        r.undo = Some(ReminderUndo { state: r.state, due_ms: r.due_ms, fired_ms: r.fired_ms });
        r.state = ReminderState::Done;
        r.done_ms = now;
        Ok(r.clone())
    }

    /// Snooze: the card leaves and comes back at `until_ms`, as a pending reminder.
    pub fn snooze(&mut self, id: &str, until_ms: i64, now: i64) -> Result<Reminder, String> {
        if until_ms <= now {
            return Err("snooze needs a time in the future: give minutes of at least 1".into());
        }
        if until_ms - now > HORIZON_MS {
            return Err("that is more than a year away: give a nearer time".into());
        }
        let r = self.fired_mut(id)?;
        r.undo = Some(ReminderUndo { state: r.state, due_ms: r.due_ms, fired_ms: r.fired_ms });
        r.state = ReminderState::Pending;
        r.due_ms = until_ms;
        r.fired_ms = 0;
        Ok(r.clone())
    }

    /// Takes back the last Done or Snooze of one reminder: the card stands again as it was, with its own
    /// due time. Nothing to take back is a refusal, never a silent success.
    pub fn undo(&mut self, id: &str) -> Result<Reminder, String> {
        let r = self.reminders.iter_mut().find(|r| r.id == id).ok_or_else(|| format!("no reminder has the id {id:?}"))?;
        let Some(u) = r.undo.take() else {
            return Err(format!("nothing to undo on the reminder {id:?}: it was not cleared or snoozed, or it was already undone"));
        };
        r.state = u.state;
        r.due_ms = u.due_ms;
        r.fired_ms = u.fired_ms;
        r.done_ms = 0;
        Ok(r.clone())
    }

    /// The chat a reminder shows in, for a caller that must check the chat before acting on the id.
    pub fn session_of(&self, id: &str) -> Option<&str> {
        self.reminders.iter().find(|r| r.id == id).map(|r| r.session_id.as_str())
    }

    /// What a chat's Feed reads: its cards (`Fired`) and its cleared ones (`Done`, for History). A pending
    /// reminder is not shown: it is not due.
    pub fn for_chat(&self, session_id: &str) -> Vec<Reminder> {
        self.reminders.iter().filter(|r| r.session_id == session_id && r.state != ReminderState::Pending).cloned().collect()
    }

    /// Drops cleared reminders past `DONE_KEEP_MS`. A reminder that is not cleared is never dropped.
    pub fn prune(&mut self, now: i64) -> bool {
        let before = self.reminders.len();
        self.reminders.retain(|r| r.state != ReminderState::Done || now - r.done_ms < DONE_KEEP_MS);
        self.reminders.len() != before
    }

    /// A respawn: `old`'s reminders show in `new` from now on.
    pub fn move_chat(&mut self, old: &str, new: &str) {
        for r in self.reminders.iter_mut().filter(|r| r.session_id == old) {
            r.session_id = new.to_string();
        }
    }
}

fn state_word(s: ReminderState) -> &'static str {
    match s {
        ReminderState::Pending => "waiting for its time",
        ReminderState::Fired => "showing",
        ReminderState::Done => "cleared",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MIN: i64 = 60_000;

    fn book_with(due_in_min: i64) -> (Book, String) {
        let mut b = Book::default();
        let r = b.add("r1".into(), "chat-a", "Call the dentist", "the dentist", 1_000 + due_in_min * MIN, 1_000).unwrap();
        (b, r.id)
    }

    #[test]
    fn a_pending_reminder_fires_once_when_its_time_comes_and_not_before() {
        let (mut b, id) = book_with(10);
        assert!(b.fire_due(1_000 + 9 * MIN).is_empty(), "not yet due");
        assert!(b.for_chat("chat-a").is_empty(), "a pending reminder is no card");
        assert_eq!(b.fire_due(1_000 + 10 * MIN), ["chat-a"]);
        let shown = b.for_chat("chat-a");
        assert_eq!((shown.len(), shown[0].state, shown[0].fired_ms), (1, ReminderState::Fired, 1_000 + 10 * MIN));
        assert!(b.fire_due(1_000 + 20 * MIN).is_empty(), "a fired reminder never fires again");
        assert_eq!(b.reminders[0].id, id);
    }

    #[test]
    fn a_reminder_overdue_by_days_fires_once_on_the_first_tick() {
        // The daemon was closed past the due time: the first tick after the start finds it overdue.
        let (mut b, _) = book_with(10);
        let days_later = 1_000 + 3 * 24 * 60 * MIN;
        assert_eq!(b.fire_due(days_later), ["chat-a"]);
        assert_eq!(b.reminders[0].fired_ms, days_later, "it fired at the start, not at the old due time");
        assert!(b.fire_due(days_later + MIN).is_empty());
    }

    #[test]
    fn done_clears_a_showing_card_and_undo_brings_it_back_unchanged() {
        let (mut b, id) = book_with(1);
        b.fire_due(1_000 + 2 * MIN);
        let before = b.reminders[0].clone();
        let done = b.done(&id, 5_000_000).unwrap();
        assert_eq!((done.state, done.done_ms), (ReminderState::Done, 5_000_000));
        assert_eq!(b.for_chat("chat-a")[0].state, ReminderState::Done, "kept for History");
        let back = b.undo(&id).unwrap();
        assert_eq!((back.state, back.due_ms, back.fired_ms, back.done_ms), (before.state, before.due_ms, before.fired_ms, 0));
        assert!(b.undo(&id).is_err(), "one undo per action");
    }

    #[test]
    fn snooze_moves_the_card_to_a_later_time_and_undo_restores_the_old_one() {
        let (mut b, id) = book_with(1);
        let fired_at = 1_000 + 2 * MIN;
        b.fire_due(fired_at);
        let snoozed = b.snooze(&id, fired_at + 60 * MIN, fired_at).unwrap();
        assert_eq!((snoozed.state, snoozed.due_ms, snoozed.fired_ms), (ReminderState::Pending, fired_at + 60 * MIN, 0));
        assert!(b.for_chat("chat-a").is_empty(), "snoozed, so no card");
        assert!(b.fire_due(fired_at + 59 * MIN).is_empty());
        assert_eq!(b.fire_due(fired_at + 60 * MIN), ["chat-a"], "it comes back when the snooze ends");

        // A snooze taken back before it ends: the card stands again with its first due time.
        b.snooze(&id, fired_at + 120 * MIN, fired_at + 61 * MIN).unwrap();
        let back = b.undo(&id).unwrap();
        assert_eq!((back.state, back.due_ms), (ReminderState::Fired, fired_at + 60 * MIN));
        assert!(b.fire_due(fired_at + 130 * MIN).is_empty(), "the undone snooze does not fire a second time");
    }

    #[test]
    fn only_a_showing_card_can_be_cleared_or_snoozed_and_a_bad_id_names_the_fix() {
        let (mut b, id) = book_with(10);
        assert!(b.done(&id, 5).unwrap_err().contains("not on the Feed"), "pending is not showing");
        assert!(b.snooze("nope", 9_999_999, 5).unwrap_err().contains("no reminder has the id"));
        b.fire_due(1_000 + 10 * MIN);
        b.done(&id, 5_000_000).unwrap();
        assert!(b.snooze(&id, 9_000_000_000, 5_000_001).unwrap_err().contains("cleared"), "a cleared card is not snoozed");
        b.undo(&id).unwrap();
        assert!(b.snooze(&id, 5_000_000, 5_000_000).unwrap_err().contains("in the future"), "a snooze to now is no snooze");
        assert_eq!(b.reminders[0].state, ReminderState::Fired, "a refused snooze changes nothing");
    }

    #[test]
    fn add_refuses_what_cannot_become_a_card() {
        let mut b = Book::default();
        assert!(b.add("a".into(), "c", "  ", "", 5_000, 1_000).unwrap_err().contains("text is empty"));
        assert!(b.add("a".into(), "c", "x", "", 1_000, 1_000).unwrap_err().contains("not in the future"));
        assert!(b.add("a".into(), "c", "x", "", 1_000 + HORIZON_MS + 1, 1_000).unwrap_err().contains("more than a year"));
        assert!(b.add("a".into(), " ", "x", "", 5_000, 1_000).is_err());
        for i in 0..OPEN_PER_CHAT_MAX {
            b.add(format!("r{i}"), "c", "x", "", 5_000, 1_000).unwrap();
        }
        assert!(b.add("late".into(), "c", "x", "", 5_000, 1_000).unwrap_err().contains("already holds"));
        assert!(b.add("other".into(), "d", "x", "", 5_000, 1_000).is_ok(), "the cap is per chat");
    }

    #[test]
    fn text_and_topic_are_trimmed_and_capped_on_a_character_boundary() {
        let mut b = Book::default();
        let r = b.add("a".into(), "c", &format!("  {}  ", "é".repeat(TEXT_MAX + 50)), &"ö".repeat(TOPIC_MAX + 9), 5_000, 1_000).unwrap();
        assert_eq!((r.text.chars().count(), r.topic.chars().count()), (TEXT_MAX, TOPIC_MAX));
    }

    #[test]
    fn a_respawn_moves_the_reminders_and_old_cleared_ones_are_pruned() {
        let (mut b, id) = book_with(1);
        b.fire_due(1_000 + 2 * MIN);
        b.move_chat("chat-a", "chat-b");
        assert_eq!(b.for_chat("chat-b").len(), 1);
        assert!(b.for_chat("chat-a").is_empty());
        b.done(&id, 10).unwrap();
        assert!(!b.prune(10 + DONE_KEEP_MS - 1), "still inside its keep time");
        assert!(b.prune(10 + DONE_KEEP_MS), "gone after it");
        assert!(b.reminders.is_empty());
        let (mut open, _) = book_with(1);
        assert!(!open.prune(i64::MAX / 2), "an open reminder is never pruned");
    }

    #[test]
    fn a_file_missing_newer_fields_loads_whole() {
        let b: Book = serde_json::from_str(r#"{"reminders":[{"id":"x","session_id":"c","text":"t","due_ms":9}]}"#).unwrap();
        assert_eq!((b.reminders[0].state, b.reminders[0].fired_ms, b.reminders[0].undo.clone()), (ReminderState::Pending, 0, None));
        let empty: Book = serde_json::from_str("{}").unwrap();
        assert!(empty.reminders.is_empty());
    }
}
