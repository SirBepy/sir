//! The topic cards' per-chat marks (docs/architecture/chat-dashboard.md): pinned, muted, seen,
//! gone-with-a-reason and ticked checklist steps. They live in `AnswerState` beside the Feed's
//! dismissed and restored sets, so one file per chat still holds everything Joe has done to its
//! Feed; this file only holds the types and the verbs.
//!
//! Every key is an opaque topic key (or a checklist step key) the page derives; the daemon never
//! reads inside. Each verb is idempotent: repeating it with the same arguments leaves the state
//! as it was, times included.

use super::answer_state::AnswerState;
use serde::{Deserialize, Serialize};

/// Why a topic card left the Feed. History's icon and tooltip read it.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "snake_case")]
#[ts(export_to = "../../src/types/ipc.generated.ts")]
pub enum GoneReason {
    /// Joe answered the card (it clears at once, with undo).
    Answered,
    /// An opener whose thing got done.
    Opened,
    /// Every step of a checklist was ticked.
    Ticked,
    /// Joe dismissed it himself.
    #[default]
    Dismissed,
    /// One member of a Clear all batch (`GoneMark::batch` names the batch).
    ClearedAll,
}

/// One topic that left the Feed.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq, ts_rs::TS)]
#[ts(export_to = "../../src/types/ipc.generated.ts")]
pub struct GoneMark {
    #[serde(default)]
    pub reason: GoneReason,
    #[serde(default)]
    #[ts(type = "number")]
    pub at: i64,
    /// The undo batch of a Clear all. Undoing the batch brings back exactly the topics that
    /// carry its id and no others.
    #[serde(default)]
    pub batch: Option<String>,
}

fn keys_of(keys: &[String]) -> impl Iterator<Item = &str> {
    keys.iter().map(|k| k.trim()).filter(|k| !k.is_empty())
}

impl AnswerState {
    pub fn set_pinned(&mut self, keys: &[String], on: bool, now: i64) {
        for k in keys_of(keys) {
            if on {
                self.pinned.entry(k.to_string()).or_insert(now);
            } else {
                self.pinned.remove(k);
            }
        }
    }

    pub fn set_muted(&mut self, keys: &[String], on: bool, now: i64) {
        for k in keys_of(keys) {
            if on {
                self.muted.entry(k.to_string()).or_insert(now);
            } else {
                self.muted.remove(k);
            }
        }
    }

    /// Joe opened or tapped the cards. The newest time stands: a card counts as seen only when
    /// Joe's time is after its latest change, so a second tap on a card that changed since must
    /// move the mark forward (it never moves back).
    pub fn set_seen(&mut self, keys: &[String], now: i64) {
        for k in keys_of(keys) {
            let t = self.seen.entry(k.to_string()).or_insert(now);
            *t = (*t).max(now);
        }
    }

    pub fn set_ticked(&mut self, keys: &[String], on: bool, now: i64) {
        for k in keys_of(keys) {
            if on {
                self.ticked.entry(k.to_string()).or_insert(now);
            } else {
                self.ticked.remove(k);
            }
        }
    }

    /// The topics leave the Feed for `reason`. A topic already gone for the same reason and batch
    /// keeps its first time.
    pub fn set_gone(&mut self, keys: &[String], reason: GoneReason, batch: Option<&str>, now: i64) {
        // Only a Clear all has an undo batch; any other reason carries none, so a batch undo
        // never reaches a topic Joe answered or dismissed by hand.
        let batch = batch.map(str::trim).filter(|b| !b.is_empty() && reason == GoneReason::ClearedAll).map(str::to_string);
        for k in keys_of(keys) {
            if self.gone.get(k).is_some_and(|g| g.reason == reason && g.batch == batch) {
                continue;
            }
            // A stale Clear all (another window, the phone) must not take over a topic that is
            // already gone for a real reason: undoing the batch would bring it back.
            if reason == GoneReason::ClearedAll && self.gone.contains_key(k) {
                continue;
            }
            self.gone.insert(k.to_string(), GoneMark { reason, at: now, batch: batch.clone() });
        }
    }

    /// Brings topics back, by key and/or by undo batch. A key keeps the batch that first cleared
    /// it (a later Clear all skips a topic already gone), so only that batch brings it back.
    pub fn clear_gone(&mut self, keys: &[String], batch: Option<&str>) {
        for k in keys_of(keys) {
            self.gone.remove(k);
        }
        if let Some(b) = batch.map(str::trim).filter(|b| !b.is_empty()) {
            self.gone.retain(|_, g| g.batch.as_deref() != Some(b));
        }
    }

    /// Folds `from`'s marks into `self` on a respawn, never overwriting what `self` already holds.
    pub(super) fn merge_marks(&mut self, from: &AnswerState) {
        for (k, v) in &from.pinned {
            self.pinned.entry(k.clone()).or_insert(*v);
        }
        for (k, v) in &from.muted {
            self.muted.entry(k.clone()).or_insert(*v);
        }
        for (k, v) in &from.seen {
            self.seen.entry(k.clone()).or_insert(*v);
        }
        for (k, v) in &from.ticked {
            self.ticked.entry(k.clone()).or_insert(*v);
        }
        for (k, v) in &from.gone {
            self.gone.entry(k.clone()).or_insert_with(|| v.clone());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::answer_state::{load_from, merge_into, save_to, FeedMark};
    use super::*;

    fn k(s: &[&str]) -> Vec<String> {
        s.iter().map(|x| x.to_string()).collect()
    }

    #[test]
    fn an_old_file_loads_unchanged_and_rewrites_with_the_new_keys_defaulted() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("o.answers.json");
        std::fs::write(&path, r#"{"dismissed":{"a":5},"restored":{"b":6},"recaps":[{"key":"recap:1"}]}"#).unwrap();
        let s = load_from(&path);
        assert_eq!(s.dismissed.get("a"), Some(&5));
        assert_eq!(s.restored.get("b"), Some(&6));
        assert_eq!(s.recaps.len(), 1);
        assert!(s.pinned.is_empty() && s.muted.is_empty() && s.seen.is_empty() && s.gone.is_empty() && s.ticked.is_empty());
        save_to(&path, &s).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        for key in ["pinned", "muted", "seen", "gone", "ticked"] {
            assert!(text.contains(&format!("\"{key}\"")), "{key} is written back");
        }
        assert_eq!(load_from(&path), s);
    }

    #[test]
    fn a_file_with_a_half_written_new_field_still_reads() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("h.answers.json");
        std::fs::write(&path, r#"{"gone":{"t":{"reason":"opened"}},"dismissed":{"a":1}}"#).unwrap();
        let s = load_from(&path);
        assert_eq!(s.gone.get("t"), Some(&GoneMark { reason: GoneReason::Opened, at: 0, batch: None }));
        assert_eq!(s.dismissed.get("a"), Some(&1), "the old marks survive");
    }

    #[test]
    fn garbage_is_kept_as_bad_not_read_as_empty() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("g.answers.json");
        std::fs::write(&path, r#"{"pinned":["not","a","map"]}"#).unwrap();
        assert_eq!(load_from(&path), AnswerState::default());
        assert!(!path.exists());
        assert!(dir.path().join("g.answers.json.bad").exists());
    }

    #[test]
    fn every_verb_is_idempotent_and_blank_keys_are_ignored() {
        let mut s = AnswerState::default();
        s.set_pinned(&k(&["a", "  "]), true, 1);
        s.set_muted(&k(&["a"]), true, 1);
        s.set_seen(&k(&["a"]), 1);
        s.set_ticked(&k(&["step"]), true, 1);
        s.set_gone(&k(&["a"]), GoneReason::Answered, None, 1);
        let once = s.clone();
        s.set_pinned(&k(&["a"]), true, 9);
        s.set_muted(&k(&["a"]), true, 9);
        s.set_seen(&k(&["a"]), 1);
        s.set_ticked(&k(&["step"]), true, 9);
        s.set_gone(&k(&["a"]), GoneReason::Answered, None, 9);
        assert_eq!(s, once, "a repeat changes nothing, times included");
        assert_eq!(s.pinned.len(), 1);

        s.set_pinned(&k(&["a"]), false, 10);
        s.set_pinned(&k(&["a"]), false, 11);
        s.set_muted(&k(&["a"]), false, 10);
        s.set_ticked(&k(&["step"]), false, 10);
        s.clear_gone(&k(&["a"]), None);
        s.clear_gone(&k(&["a"]), None);
        assert!(s.pinned.is_empty() && s.muted.is_empty() && s.ticked.is_empty() && s.gone.is_empty());
        assert_eq!(s.seen.get("a"), Some(&1), "seen has no undo");
    }

    #[test]
    fn seen_moves_forward_when_a_changed_card_is_opened_again_and_never_back() {
        let mut s = AnswerState::default();
        s.set_seen(&k(&["a"]), 5);
        s.set_seen(&k(&["a"]), 9);
        assert_eq!(s.seen.get("a"), Some(&9), "a card that changed since is opened again: the mark follows");
        s.set_seen(&k(&["a"]), 3);
        assert_eq!(s.seen.get("a"), Some(&9), "an older time never pulls it back");
    }

    #[test]
    fn a_new_reason_replaces_a_gone_mark() {
        let mut s = AnswerState::default();
        s.set_gone(&k(&["a"]), GoneReason::Dismissed, None, 1);
        s.set_gone(&k(&["a"]), GoneReason::Answered, None, 2);
        assert_eq!(s.gone["a"], GoneMark { reason: GoneReason::Answered, at: 2, batch: None });
    }

    #[test]
    fn undoing_a_clear_all_batch_restores_exactly_its_keys() {
        let mut s = AnswerState::default();
        s.set_gone(&k(&["solo"]), GoneReason::Dismissed, None, 1);
        s.set_gone(&k(&["a", "b", "c"]), GoneReason::ClearedAll, Some("batch-1"), 2);
        s.set_gone(&k(&["x"]), GoneReason::ClearedAll, Some("batch-0"), 0);
        s.clear_gone(&[], Some("batch-1"));
        let mut left: Vec<&str> = s.gone.keys().map(String::as_str).collect();
        left.sort();
        assert_eq!(left, ["solo", "x"]);
        s.clear_gone(&[], Some("batch-1"));
        assert_eq!(s.gone.len(), 2, "a second undo of the same batch is a no-op");
    }

    #[test]
    fn a_clear_all_never_takes_over_a_topic_that_is_already_gone() {
        let mut s = AnswerState::default();
        s.set_gone(&k(&["done"]), GoneReason::Answered, None, 1);
        s.set_gone(&k(&["done", "fresh"]), GoneReason::ClearedAll, Some("b1"), 2);
        assert_eq!(s.gone["done"].reason, GoneReason::Answered);
        s.clear_gone(&[], Some("b1"));
        assert!(s.gone.contains_key("done") && !s.gone.contains_key("fresh"));
        // A batch sent with any other reason is dropped, not stored.
        s.set_gone(&k(&["x"]), GoneReason::Dismissed, Some("b2"), 3);
        assert_eq!(s.gone["x"].batch, None);
    }

    #[test]
    fn the_new_marks_survive_the_file_and_a_respawn_merge() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("n.answers.json");
        let mut old = AnswerState::default();
        old.set_pinned(&k(&["p"]), true, 1);
        old.set_muted(&k(&["m"]), true, 2);
        old.set_seen(&k(&["s"]), 3);
        old.set_ticked(&k(&["t"]), true, 4);
        old.set_gone(&k(&["g"]), GoneReason::ClearedAll, Some("b"), 5);
        save_to(&path, &old).unwrap();
        let back = load_from(&path);
        assert_eq!(back, old);

        let mut new = AnswerState::default();
        new.set_seen(&k(&["s"]), 99);
        merge_into(&mut new, &back);
        assert_eq!(new.seen.get("s"), Some(&99), "the successor's own time wins");
        assert!(new.pinned.contains_key("p") && new.muted.contains_key("m") && new.ticked.contains_key("t"));
        assert_eq!(new.gone["g"].batch.as_deref(), Some("b"));
    }

    #[test]
    fn feed_mark_takes_the_new_verbs_and_leaves_dismissed_and_restored_alone() {
        let mut s = AnswerState::default();
        s.feed_mark(&k(&["a"]), FeedMark::Dismissed, 1);
        s.feed_mark(&k(&["a"]), FeedMark::Pinned, 2);
        s.feed_mark(&k(&["a"]), FeedMark::Muted, 3);
        s.feed_mark(&k(&["a"]), FeedMark::Seen, 4);
        s.feed_mark(&k(&["a"]), FeedMark::Ticked, 5);
        s.feed_mark(&k(&["a"]), FeedMark::Gone, 6);
        assert_eq!(s.dismissed.get("a"), Some(&1));
        assert!(s.pinned.contains_key("a") && s.muted.contains_key("a") && s.seen.contains_key("a") && s.ticked.contains_key("a"));
        assert_eq!(s.gone["a"].reason, GoneReason::Dismissed);
        s.feed_mark(&k(&["a"]), FeedMark::Unpinned, 7);
        s.feed_mark(&k(&["a"]), FeedMark::Unmuted, 7);
        s.feed_mark(&k(&["a"]), FeedMark::Unticked, 7);
        s.feed_mark(&k(&["a"]), FeedMark::Ungone, 7);
        assert!(s.pinned.is_empty() && s.muted.is_empty() && s.ticked.is_empty() && s.gone.is_empty());
        assert_eq!(s.dismissed.get("a"), Some(&1));
    }
}
