//! One pass, on the first boot of a build that has it: a sub's card the Feed draws as a row (a finish
//! that names a move of Joe's or work left undone, a `do_this`, a `correction`) and that Joe had
//! already looked at gets his dismissal, so it shows in History and not as a new card.
//!
//! Those rows were first derived from the card log in 0.2.171 (`dashboard-feed.ts` `subNoteRow`),
//! and the log holds every card a main chat ever got. A row stands until it is dismissed, and none
//! of these had a mark, so every old one came up live and unread; the only record that Joe had
//! seen them is the chat's viewed mark (`chat_config` `viewed_at_ms`, what `finishedUnseen` read
//! before the Feed took over). The pass reads that mark on the first boot, before any window can
//! advance it by opening the chat, and a card written after that boot is the Feed's own business.
//! Known limit: when the first attempt fails (config unreadable, a save failed) the retry reads the
//! marks as they stand then, so an old card Joe never saw can be dismissed if he has since opened
//! its chat. That is the price of not leaving every old card unread when the first boot could not finish.

use super::card_log::{self, CardEntry, KIND_CORRECTION, KIND_DO_THIS, KIND_FINISH};
use crate::ask::answer_state;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

/// Written in `<data>/subchats/` once every chat has been judged.
const DONE_FILE: &str = "feed-baseline.done";

/// A finish that needs Joe: it lists work left undone or its facts show trouble (a merge that did
/// not land, uncommitted files, a red test run). This one-time pass is frozen at the rule of the build
/// that introduced it (0.2.171); `subNoteRow` no longer treats a `not_done` finish as a live card, but
/// a card judged here predates that, so the pass keeps leaving such a finish unmarked.
fn finish_needs_joe(c: &CardEntry) -> bool {
    let trouble = c.facts.as_ref().is_some_and(|f| f.merged == Some(false) || f.uncommitted.unwrap_or(0) > 0 || f.test.state == "failed");
    trouble || !c.not_done.is_empty()
}

/// Whether the pass may pre-mark this card read: a row the Feed draws that nothing waits on (the
/// the build-0.2.171 shape of `subNoteRow`, minus the finishes `finish_needs_joe` keeps live).
fn is_note_row(c: &CardEntry) -> bool {
    if c.retracted || c.id.trim().is_empty() {
        return false;
    }
    match c.kind.as_str() {
        KIND_DO_THIS | KIND_CORRECTION => true,
        // A finish that carries the question is an answer row, which has its own read mark. A finish that
        // only names a move of Joe's is History's row from the start; one that needs Joe stays live.
        KIND_FINISH => c.question.as_deref().map_or(true, |q| q.trim().is_empty()) && !c.your_move.is_empty() && !finish_needs_joe(c),
        _ => false,
    }
}

/// The row keys (a card's id) of `cards` that Joe had seen: written at or before the later of the
/// main chat's viewed mark and its own sub's, the rule `finishedUnseen` used. Each is paired with
/// the mark that proves it.
fn seen_rows(cards: &[CardEntry], viewed: &BTreeMap<String, i64>, parent: &str, cutoff: i64) -> Vec<(String, i64)> {
    let main = viewed.get(parent).copied().unwrap_or(0);
    cards
        .iter()
        .filter(|c| is_note_row(c) && c.ts <= cutoff)
        .filter_map(|c| {
            let sub = c.sub_id.as_deref().and_then(|s| viewed.get(s)).copied().unwrap_or(0);
            let mark = main.max(sub);
            (mark > 0 && c.ts <= mark).then(|| (c.id.clone(), mark))
        })
        .collect()
}

/// The first boot's time, kept in `<data>/subchats/`: only a card written before it is judged, on that
/// boot and on any retry. A retry can come long after, when windows have advanced the viewed marks, and
/// a card the Feed drew under its own rules since then was never part of the old data.
const CUTOFF_FILE: &str = "feed-baseline.cutoff";

/// Judges every card log under `root` written before the first attempt (`now` on that boot). `state_of`
/// names a chat's answers file. Returns how many rows it dismissed. A row Joe restored keeps his verdict,
/// and one he already dismissed keeps its time. No done mark is written when the chat config is missing
/// or a log, a file or a save failed, so the next boot tries again with the same cutoff.
pub fn run_in(root: &Path, config: &Path, now: i64, state_of: impl Fn(&str) -> Option<PathBuf>) -> usize {
    let dir = root.join("subchats");
    let done = dir.join(DONE_FILE);
    if done.exists() || std::fs::create_dir_all(&dir).is_err() {
        return 0;
    }
    let cutoff_path = dir.join(CUTOFF_FILE);
    // Written atomically: a torn number would still parse and fix a cutoff that judges nothing.
    let cutoff = match std::fs::read_to_string(&cutoff_path).ok().and_then(|s| s.trim().parse::<i64>().ok()).filter(|at| *at > 0) {
        Some(at) => at,
        None => {
            if let Err(e) = crate::util::write_json_atomic(&cutoff_path, &now.to_string()) {
                log::warn!("feed baseline: could not write the cutoff: {e}");
                return 0;
            }
            now
        }
    };
    // `chat_config` reads an unparseable file as an empty map, which would judge every chat never
    // viewed and then end the pass for good, so only a file that parses the way it does counts.
    let config_ok = std::fs::read_to_string(config)
        .ok()
        .is_some_and(|s| serde_json::from_str::<std::collections::HashMap<String, crate::sessions::chat_config::ChatConfig>>(&s).is_ok());
    if !config_ok {
        return 0;
    }
    let Ok(entries) = std::fs::read_dir(&dir) else { return 0 };
    let mut dismissed = 0;
    let mut clean = true;
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let Some(parent) = name.strip_suffix(".cards.jsonl") else { continue };
        // `read_in` reads an unreadable log as empty, which would spend the pass on a lock held for a moment.
        if std::fs::read_to_string(entry.path()).is_err() {
            clean = false;
            continue;
        }
        let cards = card_log::read_in(root, parent);
        let mut ids = vec![parent.to_string()];
        ids.extend(cards.iter().filter_map(|c| c.sub_id.clone()));
        let viewed = crate::sessions::chat_config::viewed_marks_at(config, &ids);
        let rows = seen_rows(&cards, &viewed, parent, cutoff);
        if rows.is_empty() {
            continue;
        }
        let Some(path) = state_of(parent) else {
            clean = false;
            continue;
        };
        let mut added = 0;
        let saved = answer_state::update_at(&path, |s| {
            for (key, at) in &rows {
                if !s.dismissed.contains_key(key) && !s.restored.contains_key(key) {
                    s.dismissed.insert(key.clone(), *at);
                    added += 1;
                }
            }
        });
        match saved {
            Ok(_) => dismissed += added,
            Err(e) => {
                log::warn!("feed baseline: could not save marks for {parent}: {e}");
                clean = false;
            }
        }
    }
    if clean {
        if let Err(e) = std::fs::write(&done, b"") {
            log::warn!("feed baseline: could not write the done mark: {e}");
        }
    }
    dismissed
}

/// The boot pass on the live data directory.
pub fn run() {
    let (Ok(root), Some(config)) = (crate::settings::paths::data_dir(), crate::sessions::chat_config::config_path()) else { return };
    let n = run_in(&root, &config, crate::types::now_epoch_ms(), |id| answer_state::file_for(id).ok());
    if n > 0 {
        log::info!("feed baseline: {n} sub card(s) Joe had already seen went to History");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A card log line as the writer put it before the Feed read finish rows: fields in the
    /// card_log.rs shape, none of the later ones.
    fn line(id: &str, ts: i64, kind: &str, sub: &str, extra: &str) -> String {
        format!(r#"{{"id":"{id}","ts":{ts},"parent_id":"main","kind":"{kind}","sub_id":"{sub}","sub_name":"{sub}","verdict":"v","text":"t"{extra}}}"#)
    }

    struct Rig {
        dir: tempfile::TempDir,
    }

    impl Rig {
        /// A data dir holding `main`'s card log and a chat config where `main` was viewed at `viewed`.
        fn new(lines: &[String], viewed: i64) -> Rig {
            let dir = tempfile::tempdir().unwrap();
            std::fs::create_dir_all(dir.path().join("subchats")).unwrap();
            std::fs::write(dir.path().join("subchats/main.cards.jsonl"), lines.join("\n")).unwrap();
            std::fs::write(
                dir.path().join("chat_config.json"),
                format!(r#"{{"main":{{"model":"opus","viewed_at_ms":{viewed}}},"sub-a":{{"viewed_at_ms":0}}}}"#),
            )
            .unwrap();
            Rig { dir }
        }
        fn config(&self) -> PathBuf {
            self.dir.path().join("chat_config.json")
        }
        fn state(&self) -> PathBuf {
            self.dir.path().join("main.answers.json")
        }
        /// A boot at `now`; the first one fixes the cutoff.
        fn run_at(&self, now: i64) -> usize {
            let state = self.state();
            run_in(self.dir.path(), &self.config(), now, |_| Some(state.clone()))
        }
        fn run(&self) -> usize {
            self.run_at(1000)
        }
    }

    fn old_cards() -> Vec<String> {
        vec![
            line("seen-move", 100, "finish", "sub-a", r#","your_move":["Merge it"]"#),
            line("seen-left", 110, "finish", "sub-a", r#","not_done":["Docs"]"#),
            line("seen-plain", 120, "finish", "sub-a", r#","done":["Built"]"#),
            line("seen-do-this", 130, "do_this", "sub-a", ""),
            line("unseen-move", 900, "finish", "sub-a", r#","your_move":["Check it"]"#),
        ]
    }

    #[test]
    fn a_viewed_old_card_goes_to_history_and_an_unseen_one_stays_unread() {
        let rig = Rig::new(&old_cards(), 500);
        assert_eq!(rig.run(), 2);
        let s = answer_state::load_from(&rig.state());
        for key in ["seen-move", "seen-do-this"] {
            assert!(s.dismissed.contains_key(key), "{key} was seen, so it is dismissed");
        }
        assert!(!s.dismissed.contains_key("seen-left"), "a finish that lists work left undone is a live Feed card, never pre-marked read");
        assert!(!s.dismissed.contains_key("seen-plain"), "a finish with no row for Joe is no Feed row");
        assert!(!s.dismissed.contains_key("unseen-move"), "a card written after the last view stays unread");
    }

    #[test]
    fn it_runs_once_so_a_card_seen_later_is_left_alone() {
        let rig = Rig::new(&old_cards(), 500);
        rig.run();
        std::fs::write(rig.config(), r#"{"main":{"viewed_at_ms":5000}}"#).unwrap();
        assert_eq!(rig.run(), 0);
        assert!(!answer_state::load_from(&rig.state()).dismissed.contains_key("unseen-move"));
    }

    #[test]
    fn a_restored_row_a_dismissed_row_and_a_question_finish_keep_their_own_state() {
        let mut lines = old_cards();
        lines.push(line("answer", 140, "finish", "sub-a", r#","question":"why?","your_move":["x"]"#));
        let rig = Rig::new(&lines, 500);
        std::fs::write(rig.state(), r#"{"restored":{"seen-move":50},"dismissed":{"seen-left":60}}"#).unwrap();
        rig.run();
        let s = answer_state::load_from(&rig.state());
        assert!(!s.dismissed.contains_key("seen-move") && s.restored.contains_key("seen-move"));
        assert_eq!(s.dismissed.get("seen-left"), Some(&60));
        assert!(!s.dismissed.contains_key("answer"));
    }

    #[test]
    fn a_sub_viewed_on_its_own_counts_like_the_main_chat() {
        let rig = Rig::new(&old_cards(), 0);
        std::fs::write(rig.config(), r#"{"sub-a":{"viewed_at_ms":1000}}"#).unwrap();
        assert_eq!(rig.run(), 3);
    }

    #[test]
    fn a_missing_chat_config_leaves_the_pass_for_the_next_boot() {
        let rig = Rig::new(&old_cards(), 500);
        std::fs::remove_file(rig.config()).unwrap();
        assert_eq!(rig.run(), 0);
        assert!(!rig.dir.path().join("subchats").join(DONE_FILE).exists());
    }

    #[test]
    fn an_unreadable_chat_config_leaves_the_pass_for_the_next_boot() {
        let rig = Rig::new(&old_cards(), 500);
        std::fs::write(rig.config(), "{not json").unwrap();
        assert_eq!(rig.run(), 0);
        assert!(!rig.dir.path().join("subchats").join(DONE_FILE).exists(), "no done mark: the next boot judges again");
        std::fs::write(rig.config(), r#"{"main":{"viewed_at_ms":"never"}}"#).unwrap();
        assert_eq!(rig.run(), 0, "a file the chat config would read as empty is no better");
        assert!(!rig.dir.path().join("subchats").join(DONE_FILE).exists());
        std::fs::write(rig.config(), r#"{"main":{"viewed_at_ms":500}}"#).unwrap();
        assert_eq!(rig.run(), 2);
    }

    #[test]
    fn a_chat_whose_marks_cannot_be_saved_keeps_the_pass_for_the_next_boot() {
        let rig = Rig::new(&old_cards(), 500);
        assert_eq!(run_in(rig.dir.path(), &rig.config(), 1000, |_| None), 0);
        assert!(!rig.dir.path().join("subchats").join(DONE_FILE).exists());
        assert_eq!(rig.run(), 2, "the next boot dismisses them");
    }

    #[test]
    fn a_retry_long_after_the_first_boot_judges_only_cards_older_than_that_boot() {
        let mut lines = old_cards();
        // Written after the first boot, under the Feed's own rules, then seen.
        lines.push(line("new-move", 2000, "finish", "sub-a", r#","your_move":["Later"]"#));
        let rig = Rig::new(&lines, 500);
        std::fs::remove_file(rig.config()).unwrap();
        assert_eq!(rig.run_at(1000), 0, "first boot: no config, the cutoff is fixed at 1000");
        std::fs::write(rig.config(), r#"{"main":{"viewed_at_ms":9000}}"#).unwrap();
        assert_eq!(rig.run_at(9000), 3, "a retry judges what the first boot would have");
        let s = answer_state::load_from(&rig.state());
        assert!(s.dismissed.contains_key("unseen-move") && !s.dismissed.contains_key("new-move"));
    }

    #[test]
    fn a_finish_that_needs_joe_is_never_pre_marked_but_a_clean_move_still_is() {
        let lines = vec![
            line("left", 100, "finish", "sub-a", r#","not_done":["Push"]"#),
            line("left-and-move", 101, "finish", "sub-a", r#","not_done":["Push"],"your_move":["Check"]"#),
            line("unmerged", 102, "finish", "sub-a", r#","your_move":["Check"],"facts":{"merged":false}"#),
            line("dirty", 103, "finish", "sub-a", r#","your_move":["Check"],"facts":{"uncommitted":2}"#),
            line("red", 104, "finish", "sub-a", r#","your_move":["Check"],"facts":{"test":{"state":"failed"}}"#),
            line("clean-move", 105, "finish", "sub-a", r#","your_move":["Check"],"facts":{"merged":true,"uncommitted":0,"test":{"state":"passed"}}"#),
        ];
        let rig = Rig::new(&lines, 500);
        assert_eq!(rig.run(), 1);
        let s = answer_state::load_from(&rig.state());
        assert!(s.dismissed.contains_key("clean-move"), "a your_move-only clean finish is History's row, pre-marked");
        for key in ["left", "left-and-move", "unmerged", "dirty", "red"] {
            assert!(!s.dismissed.contains_key(key), "{key} needs Joe, so it stays a live card");
        }
    }

    #[test]
    fn a_cutoff_file_that_is_not_a_positive_number_is_fixed_again() {
        let rig = Rig::new(&old_cards(), 500);
        let cutoff = rig.dir.path().join("subchats").join(CUTOFF_FILE);
        for bad in ["", "x", "0", "-5"] {
            std::fs::remove_file(rig.dir.path().join("subchats").join(DONE_FILE)).ok();
            std::fs::write(&cutoff, bad).unwrap();
            assert_eq!(rig.run_at(1000), 2, "a cutoff of {bad:?} would judge nothing");
            std::fs::remove_file(rig.state()).ok();
        }
    }

    #[test]
    fn a_data_dir_with_no_cards_yet_still_fixes_the_cutoff() {
        let dir = tempfile::tempdir().unwrap();
        let config = dir.path().join("chat_config.json");
        std::fs::write(&config, "{}").unwrap();
        assert_eq!(run_in(dir.path(), &config, 777, |_| None), 0);
        assert!(dir.path().join("subchats").join(DONE_FILE).exists(), "nothing to judge ends the pass");
        assert_eq!(std::fs::read_to_string(dir.path().join("subchats").join(CUTOFF_FILE)).unwrap(), "777");
    }
}
