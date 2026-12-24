//! What to say next, decided from the attention queue and the gates (pure: no clock, no audio).
//!
//! The queue arrives already in plan.md section 3's order from the daemon, so the voice never
//! sorts. It reads the first item it has not read yet, ends with "and N more" for the rest, and
//! counts all of them as heard: the screen shows the full order, the voice only the head (plan.md
//! section 3, "Five projects asking at once"). An item is read again only when it changed (its
//! `at_ms` moved), never because time passed.

use crate::types::VOICE_OFF;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::Path;

/// The part of an attention item the voice needs (`daemon::attention::AttentionItem`).
#[derive(Deserialize, Clone, Debug, PartialEq)]
pub struct QueueItem {
    pub id: String,
    #[serde(default)]
    pub project_id: String,
    pub kind: String,
    pub at_ms: i64,
    #[serde(default)]
    pub title: String,
}

/// Items the voice has already read, by id, with the `at_ms` it read them at.
#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct Heard(HashMap<String, i64>);

impl Heard {
    /// Reads the file `save` wrote. `None` when there is no readable file, so the caller falls back
    /// to counting the first poll as the backlog Joe already knows (a corrupt file must never make
    /// the whole queue read aloud).
    pub fn load(path: &Path) -> Option<Heard> {
        serde_json::from_slice(&std::fs::read(path).ok()?).ok()
    }

    /// Writes through a temp file and a rename, so a crash never leaves half a file that `load`
    /// would reject (and so re-read the whole backlog next start).
    pub fn save(&self, path: &Path) -> std::io::Result<()> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let tmp = path.with_extension("json.part");
        std::fs::write(&tmp, serde_json::to_vec(self)?)?;
        std::fs::rename(&tmp, path)
    }

    pub fn has(&self, item: &QueueItem) -> bool {
        self.0.get(&item.id) == Some(&item.at_ms)
    }

    pub fn mark(&mut self, items: &[QueueItem]) {
        for i in items {
            self.0.insert(i.id.clone(), i.at_ms);
        }
    }

    /// Forgets items that left the queue, so the map never outgrows it and an item that comes back
    /// (a re-asked question) is read again.
    pub fn retain_in(&mut self, queue: &[QueueItem]) {
        let live: std::collections::HashSet<&str> = queue.iter().map(|i| i.id.as_str()).collect();
        self.0.retain(|id, _| live.contains(id.as_str()));
    }
}

/// What is shut right now. Each one holds the line back: nothing is marked heard, so it is read
/// once the gate opens (a meeting that ends, the quiet time running out).
#[derive(Clone, Copy, Debug, Default)]
pub struct Gates {
    /// A debug build never speaks: it shares the PC with the installed app, which already does.
    pub debug_build: bool,
    /// Joe's "quiet 30 minutes".
    pub quiet: bool,
    /// A meeting is on and the setting that pauses notifications in one is on.
    pub meeting: bool,
}

#[derive(Debug, PartialEq)]
pub enum Notice {
    /// A line would have been spoken but no voice is chosen.
    NoVoice,
}

#[derive(Debug, PartialEq)]
pub enum Action {
    Nothing,
    Notice(Notice),
    Speak { voice: String, text: String },
}

#[derive(Debug, PartialEq)]
pub struct Plan {
    pub action: Action,
    /// Mark these as heard once the action is taken (or skipped on purpose).
    pub mark: Vec<QueueItem>,
}

fn kind_words(kind: &str) -> &'static str {
    match kind {
        "question" => "asks",
        "yes_no" => "asks a yes or no question",
        "permission" => "needs a permission",
        "secret" => "needs a secret",
        "stuck" => "is stuck on you",
        "only_you" => "needs you",
        "draft" => "has a draft to send",
        "reminder" => "has a reminder",
        _ => "needs you",
    }
}

/// Plain words a voice can read: no markup, no links, no dash that reads as a pause, at most 110
/// characters cut at a word.
pub fn clean_for_speech(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for word in text.split_whitespace() {
        let w = if word.starts_with("http://") || word.starts_with("https://") { "a link" } else { word };
        if !out.is_empty() {
            out.push(' ');
        }
        out.push_str(w);
    }
    let out: String = out
        .chars()
        .map(|c| match c {
            '*' | '_' | '`' | '#' | '[' | ']' | '<' | '>' | '|' | '~' => ' ',
            '\u{2014}' | '\u{2013}' => ',',
            c => c,
        })
        .collect();
    let out = out.split_whitespace().collect::<Vec<_>>().join(" ");
    const MAX: usize = 110;
    if out.chars().count() <= MAX {
        return out;
    }
    let cut: String = out.chars().take(MAX).collect();
    match cut.rfind(' ') {
        Some(i) if i > MAX / 2 => cut[..i].trim_end_matches([',', ';', ':']).to_string(),
        _ => cut,
    }
}

/// "Zirtue asks: should this ship? And 3 more." `more` counts the items after the head.
pub fn spoken_line(project: &str, head: &QueueItem, more: usize) -> String {
    let who = clean_for_speech(project);
    let who = if who.is_empty() { "A chat".to_string() } else { who };
    let title = clean_for_speech(&head.title);
    let mut line = if title.is_empty() { format!("{who} {}", kind_words(&head.kind)) } else { format!("{who} {}: {title}", kind_words(&head.kind)) };
    if !line.ends_with(['.', '?', '!']) {
        line.push('.');
    }
    match more {
        0 => {}
        1 => line.push_str(" And one more."),
        n => line.push_str(&format!(" And {n} more.")),
    }
    line
}

/// The one decision per poll. `voice` is `SpeechConfig.voice`; `project_name` maps a project id to
/// the name Joe knows it by.
pub fn decide(
    voice: Option<&str>,
    gates: Gates,
    queue: &[QueueItem],
    heard: &Heard,
    project_name: impl Fn(&str) -> String,
) -> Plan {
    let unheard: Vec<QueueItem> = queue.iter().filter(|i| !heard.has(i)).cloned().collect();
    let none = |mark: Vec<QueueItem>| Plan { action: Action::Nothing, mark };
    if unheard.is_empty() {
        return none(Vec::new());
    }
    if gates.debug_build || gates.quiet || gates.meeting {
        return none(Vec::new());
    }
    match voice {
        // Chosen silence: the queue is read as heard, so choosing a voice later reads only what is new.
        Some(v) if v == VOICE_OFF => none(unheard),
        None => Plan { action: Action::Notice(Notice::NoVoice), mark: unheard },
        Some(v) => {
            let head = &unheard[0];
            let text = spoken_line(&project_name(&head.project_id), head, unheard.len() - 1);
            Plan { action: Action::Speak { voice: v.to_string(), text }, mark: unheard }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(id: &str, project: &str, kind: &str, at: i64, title: &str) -> QueueItem {
        QueueItem { id: id.into(), project_id: project.into(), kind: kind.into(), at_ms: at, title: title.into() }
    }

    fn name(id: &str) -> String {
        match id {
            "p1" => "Zirtue".into(),
            "p2" => "Sir".into(),
            _ => String::new(),
        }
    }

    fn open() -> Gates {
        Gates::default()
    }

    #[test]
    fn reads_the_head_and_counts_the_rest() {
        let q = vec![item("a", "p1", "question", 1, "Should this ship?"), item("b", "p2", "draft", 2, "Reply to Stevan"), item("c", "p2", "reminder", 3, "Stand up")];
        let plan = decide(Some("pocket:alba"), open(), &q, &Heard::default(), name);
        assert_eq!(plan.action, Action::Speak { voice: "pocket:alba".into(), text: "Zirtue asks: Should this ship? And 2 more.".into() });
        assert_eq!(plan.mark.len(), 3, "the tail is counted as heard so the voice never reads all of a long queue");
    }

    #[test]
    fn one_more_is_worded_in_the_singular() {
        let q = vec![item("a", "p1", "stuck", 1, "Build is red"), item("b", "p2", "draft", 2, "x")];
        let plan = decide(Some("pocket:alba"), open(), &q, &Heard::default(), name);
        match plan.action {
            Action::Speak { text, .. } => assert!(text.ends_with("And one more."), "{text}"),
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn a_queue_in_the_daemons_order_is_never_resorted() {
        // The head is whatever the daemon put first, even when a later item is a higher kind.
        let q = vec![item("low", "p1", "draft", 9, "Draft"), item("high", "p2", "question", 1, "Question")];
        match decide(Some("pocket:alba"), open(), &q, &Heard::default(), name).action {
            Action::Speak { text, .. } => assert!(text.starts_with("Zirtue has a draft to send"), "{text}"),
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn an_item_already_read_is_not_read_again_until_it_changes() {
        let q = vec![item("a", "p1", "question", 1, "Q")];
        let mut heard = Heard::default();
        heard.mark(&q);
        assert_eq!(decide(Some("pocket:alba"), open(), &q, &heard, name).action, Action::Nothing);
        let changed = vec![item("a", "p1", "question", 5, "Q again")];
        assert!(matches!(decide(Some("pocket:alba"), open(), &changed, &heard, name).action, Action::Speak { .. }));
    }

    #[test]
    fn a_new_item_is_read_next_without_repeating_the_old_ones() {
        let old = item("a", "p1", "question", 1, "Old");
        let mut heard = Heard::default();
        heard.mark(std::slice::from_ref(&old));
        let q = vec![item("n", "p2", "stuck", 9, "Fresh"), old];
        let plan = decide(Some("pocket:alba"), open(), &q, &heard, name);
        assert_eq!(plan.action, Action::Speak { voice: "pocket:alba".into(), text: "Sir is stuck on you: Fresh.".into() });
        assert_eq!(plan.mark.len(), 1);
    }

    #[test]
    fn items_that_left_the_queue_are_forgotten_so_a_re_ask_is_read_again() {
        let q = vec![item("a", "p1", "question", 1, "Q")];
        let mut heard = Heard::default();
        heard.mark(&q);
        heard.retain_in(&[]);
        assert!(!heard.has(&q[0]));
    }

    #[test]
    fn no_voice_chosen_gives_a_notice_never_a_silent_fallback() {
        let q = vec![item("a", "p1", "question", 1, "Q")];
        let plan = decide(None, open(), &q, &Heard::default(), name);
        assert_eq!(plan.action, Action::Notice(Notice::NoVoice));
        assert_eq!(plan.mark.len(), 1, "marked so the toast does not repeat every poll");
    }

    #[test]
    fn a_chosen_silence_reads_nothing_and_no_toast() {
        let q = vec![item("a", "p1", "question", 1, "Q")];
        let plan = decide(Some(VOICE_OFF), open(), &q, &Heard::default(), name);
        assert_eq!(plan.action, Action::Nothing);
        assert_eq!(plan.mark.len(), 1);
    }

    #[test]
    fn a_closed_gate_holds_everything_back_unmarked() {
        let q = vec![item("a", "p1", "question", 1, "Q")];
        for g in [Gates { quiet: true, ..Gates::default() }, Gates { meeting: true, ..Gates::default() }, Gates { debug_build: true, ..Gates::default() }] {
            for voice in [Some("pocket:alba"), None, Some(VOICE_OFF)] {
                let plan = decide(voice, g, &q, &Heard::default(), name);
                assert_eq!(plan, Plan { action: Action::Nothing, mark: Vec::new() }, "{g:?} {voice:?}");
            }
        }
    }

    #[test]
    fn heard_survives_a_restart_so_an_ask_that_arrived_while_closed_is_read() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("voice").join("speech-heard.json");
        let before = vec![item("a", "p1", "question", 1, "Q")];
        let mut heard = Heard::default();
        heard.mark(&before);
        heard.save(&path).unwrap();
        let back = Heard::load(&path).expect("the file reads back");
        assert_eq!(back, heard);
        let now = vec![item("a", "p1", "question", 1, "Q"), item("n", "p2", "stuck", 9, "Fresh")];
        let plan = decide(Some("pocket:alba"), open(), &now, &back, name);
        assert_eq!(plan.action, Action::Speak { voice: "pocket:alba".into(), text: "Sir is stuck on you: Fresh.".into() });
    }

    #[test]
    fn a_missing_or_corrupt_heard_file_is_none_never_an_empty_list() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("speech-heard.json");
        assert_eq!(Heard::load(&path), None);
        std::fs::write(&path, b"{not json").unwrap();
        assert_eq!(Heard::load(&path), None);
    }

    #[test]
    fn an_empty_queue_says_nothing() {
        assert_eq!(decide(Some("pocket:alba"), open(), &[], &Heard::default(), name).action, Action::Nothing);
    }

    #[test]
    fn speech_text_loses_markup_links_and_dashes_and_is_cut_at_a_word() {
        assert_eq!(clean_for_speech("**Ship** `it` \u{2014} see https://x.dev/a?b=1 now"), "Ship it , see a link now");
        let long = "word ".repeat(40);
        let cut = clean_for_speech(&long);
        assert!(cut.chars().count() <= 110 && cut.ends_with("word"), "{cut}");
    }

    #[test]
    fn a_project_with_no_name_is_called_a_chat() {
        let q = vec![item("a", "unknown", "reminder", 1, "")];
        match decide(Some("pocket:alba"), open(), &q, &Heard::default(), name).action {
            Action::Speak { text, .. } => assert_eq!(text, "A chat has a reminder."),
            other => panic!("{other:?}"),
        }
    }
}
