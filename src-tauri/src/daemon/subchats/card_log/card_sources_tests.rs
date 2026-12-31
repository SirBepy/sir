//! A sweep over the source: every place the daemon puts its own question card in a window
//! (`cards::raise_card` and its variants) is listed here with what that card is. A new caller that
//! is not listed fails the test, so nobody adds a daemon card without deciding what the Feed shows
//! when no window is open (Feed contract R3, pc-2006).

use super::Alert;
use std::path::{Path, PathBuf};

/// What a card is, as far as the Feed is concerned.
#[derive(Debug, PartialEq, Eq)]
enum Source {
    /// Something broke and needs Joe: the source also writes a `blocker` row in the main chat's card
    /// log (`card_log::raise_alert`, `raise_or_hold`), so the Feed has it with no window open.
    Alert,
    /// A choice only Joe can make, answered on the card itself. It is a live prompt, and the Feed
    /// draws it as a question card for as long as a window holds it.
    Question,
    /// Information with no action and no attention asked for.
    Notice,
}

/// `(file under src/, how many call sites outside its tests, what the card is)`.
const CALLERS: &[(&str, usize, Source)] = &[
    // A tiny card (Feed only) and a loud one on one line.
    ("daemon/brain/cards.rs", 2, Source::Question),
    ("daemon/brain/vault_commit.rs", 1, Source::Alert),
    ("daemon/broker/cards.rs", 1, Source::Question),
    ("daemon/lifecycle/harness_cards.rs", 2, Source::Question),
    // A choice only Joe can make: let Sleep answer final stamps this night, or hold every question.
    ("daemon/modes/scheduled.rs", 1, Source::Question),
    // Jarvis proposes to change or drop one of its memory notes: Approve or Reject, nothing moves without his yes.
    ("daemon/methods/jarvis_notes.rs", 1, Source::Question),
    ("daemon/net_retry/card.rs", 1, Source::Alert),
    ("daemon/spawn_rate.rs", 1, Source::Question),
    // The morning summary (Got it / Undo) and the card an Undo reopens (still good or change): both are
    // choices Joe answers on the card, and the summary rows stay unread until he has.
    ("daemon/sleep/summary.rs", 2, Source::Question),
    ("daemon/subchats/closing.rs", 1, Source::Question),
    ("daemon/subchats/context_nudge.rs", 1, Source::Notice),
    ("daemon/subchats/followup.rs", 1, Source::Question),
    ("daemon/subchats/held.rs", 1, Source::Question),
    ("daemon/subchats/merge_card.rs", 1, Source::Alert),
    ("daemon/subchats/pending_main.rs", 1, Source::Question),
    ("daemon/subchats/remote/after.rs", 1, Source::Question),
    // Two calls on one line: the quiet and the loud card of a stall.
    ("daemon/subchats/stall.rs", 2, Source::Alert),
    // The voice-notes confirm card: Joe files the todos or not. Not persisted; the driver raises it
    // again from the stored report, so a restart or a closed chat never loses it.
    ("daemon/voice_inbox/card.rs", 1, Source::Question),
    // Recordings that failed to transcribe: a Feed-only Retry card beside its Feed row (a missing engine is a row alone).
    ("daemon/voice_transcribe/problems.rs", 1, Source::Alert),
];

const CALLS: [&str; 4] = ["raise_card(", "raise_card_with(", "raise_quiet_card(", "raise_tiny_card("];

fn rust_files(dir: &Path, out: &mut Vec<PathBuf>) {
    for entry in std::fs::read_dir(dir).unwrap().flatten() {
        let path = entry.path();
        if path.is_dir() {
            rust_files(&path, out);
        } else if path.extension().is_some_and(|e| e == "rs") {
            out.push(path);
        }
    }
}

/// The part of a source file that ships: everything before its test module. A test module raises
/// cards to prove the code around them, which is no new card source. A `#[cfg(test)]` on a single item
/// (a static, a helper) does not end it: shipped code follows those.
fn shipped(text: &str) -> String {
    let text = text.replace('\r', "");
    let end = text.find("#[cfg(test)]\nmod ").unwrap_or(text.len());
    text[..end].to_string()
}

/// Call sites of a card raiser in `text`, not counting a definition (`fn raise_card(`) or a
/// longer name that only ends the same way (`fn put_up_raise_card(`).
fn call_sites(text: &str) -> usize {
    let mut n = 0;
    // A comment that names a raiser is no call.
    for line in text.lines().filter(|l| !l.trim_start().starts_with("//")) {
        for call in CALLS {
            let mut from = 0;
            while let Some(at) = line[from..].find(call) {
                let start = from + at;
                let before = &line[..start];
                let named = before.chars().next_back().is_some_and(|c| c.is_alphanumeric() || c == '_');
                let defined = before.trim_end().ends_with("fn");
                if !named && !defined {
                    n += 1;
                }
                from = start + call.len();
            }
        }
    }
    n
}

fn src_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("src")
}

#[test]
fn every_card_the_daemon_raises_is_listed_with_what_the_feed_does_for_it() {
    let src = src_dir();
    let mut files = Vec::new();
    rust_files(&src, &mut files);
    let mut found: Vec<(String, usize)> = Vec::new();
    for file in files {
        let rel = file.strip_prefix(&src).unwrap().to_string_lossy().replace('\\', "/");
        // The raisers themselves, and the listing in this module.
        if rel == "daemon/subchats/cards.rs" || rel.starts_with("daemon/subchats/card_log/") {
            continue;
        }
        let text = std::fs::read_to_string(&file).unwrap();
        let n = call_sites(&shipped(&text));
        if n > 0 {
            found.push((rel, n));
        }
    }
    for (rel, n) in &found {
        let listed = CALLERS.iter().find(|(f, _, _)| f == rel);
        assert!(
            listed.is_some(),
            "{rel} raises a daemon card ({n} call site(s)) and is not in CALLERS: say what the Feed shows for it when no window is open. \
             A problem that needs Joe writes a row with card_log::raise_alert (add an Alert); a choice is a Question."
        );
        assert_eq!(listed.unwrap().1, *n, "{rel}: the number of card call sites changed, so decide what the new one is and update CALLERS");
    }
    for (rel, _, _) in CALLERS {
        assert!(found.iter().any(|(f, _)| f == rel), "{rel} is listed in CALLERS but raises no card any more: remove it");
    }
}

#[test]
fn a_card_listed_as_an_alert_writes_its_row_and_every_alert_has_a_source() {
    let src = src_dir();
    for (rel, _, kind) in CALLERS.iter().filter(|(_, _, k)| *k == Source::Alert) {
        let text = std::fs::read_to_string(src.join(rel)).unwrap();
        let text = shipped(&text);
        assert!(text.contains("raise_alert(") || text.contains("raise_or_hold("), "{rel} is an {kind:?} card but never writes its Feed row");
    }
    // Each alert is raised by some shipped code other than the alerts module itself.
    let mut files = Vec::new();
    rust_files(&src, &mut files);
    let shipped_sources: Vec<String> = files
        .iter()
        .filter(|f| !f.ends_with("subchats/card_log/alerts.rs") && !f.to_string_lossy().contains("_tests.rs"))
        .map(|f| shipped(&std::fs::read_to_string(f).unwrap()))
        .collect();
    for alert in Alert::ALL {
        let name = format!("Alert::{alert:?}");
        assert!(shipped_sources.iter().any(|t| t.contains(&name)), "{name} is never raised by any source");
    }
}
