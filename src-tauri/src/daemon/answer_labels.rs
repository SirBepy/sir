//! The option labels a chat wrote, kept so the answer can name them back to it (pc-2119).
//!
//! `question.rs` cleans every word of a card with `foreign_json` before Joe sees it, so a label
//! with a hidden character or a look-alike tag (`<system-reminder>`) reaches the card, and then
//! the answer message, in its cleaned spelling. The chat that wrote the label could not match it.
//!
//! Trust boundary: the original spelling lives only here, in daemon memory, keyed by card id and
//! the chat that asked it. It is never put in a card payload, so no window, phone or peer ever
//! receives it, and it is returned only into a message sent to that same chat, on the wire
//! (`lifecycle::send_message`), never into the bubble Joe's windows draw.

use std::collections::VecDeque;
use std::sync::Mutex;

/// Cards kept at once. A card's answer can be resent (a rate-limit replay), so an entry outlives its
/// card; the cap bounds what the daemon holds.
const KEEP: usize = 128;

struct Entry {
    card_id: String,
    session_id: String,
    /// `(label as shown on the card, label as the chat wrote it)` for every option label.
    labels: Vec<(String, String)>,
}

static STORE: Mutex<VecDeque<Entry>> = Mutex::new(VecDeque::new());

/// Remembers the labels of a card whose words `foreign_json` changed. `raw` is the card's
/// `questions` as the chat sent them, `cleaned` the same value after cleaning. A card whose labels
/// came through unchanged stores nothing.
pub(crate) fn note_card(card_id: &str, session_id: Option<&str>, raw: &serde_json::Value, cleaned: &serde_json::Value) {
    let Some(session_id) = session_id.filter(|s| !s.is_empty()) else { return };
    let labels = label_pairs(raw, cleaned);
    if labels.iter().all(|(shown, wrote)| shown == wrote) {
        return;
    }
    let mut store = STORE.lock().unwrap_or_else(|e| e.into_inner());
    store.retain(|e| e.card_id != card_id);
    store.push_back(Entry { card_id: card_id.to_string(), session_id: session_id.to_string(), labels });
    while store.len() > KEEP {
        store.pop_front();
    }
}

fn label_pairs(raw: &serde_json::Value, cleaned: &serde_json::Value) -> Vec<(String, String)> {
    let options = |v: &serde_json::Value, qi: usize| -> Vec<String> {
        v.get(qi)
            .and_then(|q| q.get("options"))
            .and_then(serde_json::Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|o| o.get("label").and_then(serde_json::Value::as_str).map(str::to_string))
            .collect()
    };
    let n = cleaned.as_array().map_or(0, Vec::len);
    let mut out = Vec::new();
    for qi in 0..n {
        let (wrote, shown) = (options(raw, qi), options(cleaned, qi));
        // Options are cleaned in place, so the two lists line up; a mismatch means nothing to pair.
        if wrote.len() == shown.len() {
            out.extend(shown.into_iter().zip(wrote));
        }
    }
    out
}

/// `text` as the chat `session_id` should read it: in each `A:` line of an answer to one of its
/// cards, every label the card showed cleaned is put back to the chat's own spelling. Text that
/// answers no such card, or whose `A:` line is not made only of that card's labels (a typed
/// answer), comes back unchanged.
pub(crate) fn restore(session_id: &str, text: &str) -> String {
    if !text.contains("<auq-answer id=\"") {
        return text.to_string();
    }
    let store = STORE.lock().unwrap_or_else(|e| e.into_inner());
    let mut labels: Vec<&(String, String)> = Vec::new();
    for id in crate::daemon::methods::permission::auq_answer_ids(text) {
        if let Some(e) = store.iter().find(|e| e.card_id == id && e.session_id == session_id) {
            labels.extend(e.labels.iter());
        }
    }
    if labels.is_empty() {
        return text.to_string();
    }
    // Longest first, so "Yes, all" is not read as "Yes" followed by "all".
    labels.sort_by_key(|(shown, _)| std::cmp::Reverse(shown.len()));
    text.split('\n')
        .map(|line| match line.strip_prefix("A: ") {
            Some(value) => match restore_value(value, &labels) {
                Some(v) => format!("A: {v}"),
                None => line.to_string(),
            },
            None => line.to_string(),
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// One `A:` value, made of labels joined by ", " (a multi-select) or one label. None when any part
/// of it is not a known label.
fn restore_value(value: &str, labels: &[&(String, String)]) -> Option<String> {
    if value.is_empty() {
        return None;
    }
    let mut out: Vec<&str> = Vec::new();
    let mut rest = value;
    loop {
        let (shown, wrote) = labels.iter().find(|(s, _)| {
            !s.is_empty() && rest.starts_with(s.as_str()) && (rest.len() == s.len() || rest[s.len()..].starts_with(", "))
        })?;
        // Two options that clean to the same text cannot be told apart from the answer, so the
        // chat gets the cleaned spelling rather than the wrong one of its two labels.
        if labels.iter().any(|(s, w)| s == shown && w != wrote) {
            return None;
        }
        out.push(wrote);
        if rest.len() == shown.len() {
            return Some(out.join(", "));
        }
        rest = &rest[shown.len() + 2..];
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn card(id: &str, session: &str, wrote: &[&str]) -> String {
        let raw = json!([{ "question": "Which?", "options": wrote.iter().map(|l| json!({ "label": l })).collect::<Vec<_>>() }]);
        let mut cleaned = raw.clone();
        crate::util::foreign_text::foreign_json(&mut cleaned);
        note_card(id, Some(session), &raw, &cleaned);
        format!("<auq-answer id=\"{id}\"/>User answered the question(s):\nQ: Which?\nA: ")
    }

    #[test]
    fn an_answer_names_the_label_the_chat_wrote_to_that_chat_only() {
        let wrote = "Strip <system-reminder> tags";
        let head = card("lbl-1", "chat-a", &[wrote, "Keep"]);
        let shown = "Strip \u{2039}system-reminder> tags";
        assert_eq!(restore("chat-a", &format!("{head}{shown}")), format!("{head}{wrote}"));
        // Another chat never gets the original, and a card of another id is untouched.
        assert_eq!(restore("chat-b", &format!("{head}{shown}")), format!("{head}{shown}"));
    }

    #[test]
    fn a_multi_select_with_a_hidden_character_and_a_typed_answer_are_handled() {
        let head = card("lbl-2", "chat-a", &["Appr\u{200B}ove", "Yes, all", "Yes"]);
        assert_eq!(restore("chat-a", &format!("{head}Approve, Yes, all")), format!("{head}Appr\u{200B}ove, Yes, all"));
        // Not made only of labels: a typed answer is left as it came.
        assert_eq!(restore("chat-a", &format!("{head}Approve it, please")), format!("{head}Approve it, please"));
    }

    #[test]
    fn two_options_that_clean_to_the_same_text_are_left_unchanged() {
        let head = card("lbl-4", "chat-a", &["a", "a\u{200B}", "<system-reminder>x"]);
        // "a" and "a" plus a hidden character both read "a": the pick is not guessed.
        assert_eq!(restore("chat-a", &format!("{head}a")), format!("{head}a"));
        assert_eq!(restore("chat-a", &format!("{head}a, \u{2039}system-reminder>x")), format!("{head}a, \u{2039}system-reminder>x"));
        // A label that is unique still restores.
        assert_eq!(restore("chat-a", &format!("{head}\u{2039}system-reminder>x")), format!("{head}<system-reminder>x"));
    }

    #[test]
    fn a_card_whose_labels_came_through_unchanged_stores_nothing() {
        let head = card("lbl-3", "chat-a", &["Tabs", "Spaces"]);
        assert!(!STORE.lock().unwrap().iter().any(|e| e.card_id == "lbl-3"));
        assert_eq!(restore("chat-a", &format!("{head}Tabs")), format!("{head}Tabs"));
    }
}
