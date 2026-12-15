//! Does a question card's `reply` carry a finding, in the shape of a slide?
//! (Joe, 2026-12-10: "define how much minimum content needs to be there before
//! it can be a slide... sometimes you put one or two lines and it's like why do
//! I care", and "the first slide should look a bit more detailed, like a proper
//! slide".)
//!
//! A reply is a FINDING (a number, a cause or a result the questions do not
//! already say) written as a bold headline, then up to `MAX_POINTS` points, then
//! a picture when there is one. A length floor was tried on paper and dropped: it
//! cut a good short reply and let long empty ones through, so the rule reads
//! content, not size.
//!
//! The shape holds only for a reply that is a slide of its own. A reply the card
//! draws above question 1 anyway (`fits_inline`: a sentence or two, no picture) is
//! accepted as it is (Joe, 2026-12-15: "I never meant for us to completely remove
//! it ... if the first slide is just 1 line or smth, then merge it with the actual
//! question"). Holding it to the finding rule too, as 5e27b79cf did, left the card
//! nothing to merge and taught chats to stop passing `reply` at all.
//!
//! The finding test leans towards accepting, like `preview_kind`: it passes on
//! one new number or one cause/result word, so what it refuses is a reply that
//! states neither, or only repeats the questions. Calibrated on 60 real replies
//! from this PC's transcripts (see the commit message for the counts).

use std::collections::HashSet;

use once_cell::sync::Lazy;
use regex::Regex;
use serde_json::Value;

/// Points under the headline. Joe's shape: "up to 3 points".
pub const MAX_POINTS: usize = 3;

/// A reply whose distinct words are this share (or more) already in the
/// questions only repeats them.
const RESTATES_AT: f64 = 0.7;

static BOLD_HEADLINE: Lazy<Regex> = Lazy::new(|| Regex::new(r"^\*\*[^\n]{2,}?\*\*").unwrap());
static LIST_ITEM: Lazy<Regex> = Lazy::new(|| Regex::new(r"^(?:[-*+]\s+|\d+[.)]\s+)").unwrap());
static NUMBER: Lazy<Regex> = Lazy::new(|| Regex::new(r"\b\d+(?:[.,:]\d+)*\b").unwrap());
static WORD: Lazy<Regex> = Lazy::new(|| Regex::new(r"[a-z]{4,}").unwrap());
/// A cause or a result: what a status ("started", "saved", "added") never says.
static RESULT_WORD: Lazy<Regex> = Lazy::new(|| {
    Regex::new(
        r"(?i)\b(because|cause[ds]?|root|instead|fail(?:s|ed|ing)?|pass(?:es|ed)?|blocked|refus(?:es|ed|al)|broke(?:n)?|stuck|wrong|bug|caught|missing|cannot|can['\u{2019}]t|won['\u{2019}]t)\b",
    )
    .unwrap()
});

/// A short plain reply is at most this many non-empty lines.
pub const INLINE_MAX_LINES: usize = 3;
/// ...and at most this many characters. Both budgets mirror
/// `permission-modal/reply-inline.ts`, which decides what the card draws above
/// question 1; a test pins the two together.
pub const INLINE_MAX_CHARS: usize = 240;

static BLOCK_LINE: Lazy<Regex> = Lazy::new(|| Regex::new(r"^\s*(```|~~~|\||#{1,6}\s)").unwrap());

/// True when the card draws this reply above question 1 instead of as a slide
/// (same test as `replyFitsInline` in `reply-inline.ts`): no picture, at most
/// three lines and 240 characters, and no fence, table row or heading.
pub fn fits_inline(text: &str, has_preview: bool) -> bool {
    if has_preview {
        return false;
    }
    let text = text.trim();
    // JS counts UTF-16 units, and the card's budget is in those.
    if text.is_empty() || text.encode_utf16().count() > INLINE_MAX_CHARS {
        return false;
    }
    let lines: Vec<&str> = text.lines().filter(|l| !l.trim().is_empty()).collect();
    lines.len() <= INLINE_MAX_LINES && !lines.iter().any(|l| BLOCK_LINE.is_match(l))
}

/// What the questions already say: their text, headers and option wording.
fn questions_text(questions: &Value) -> String {
    let mut out = String::new();
    for q in questions.as_array().into_iter().flatten() {
        for key in ["question", "header"] {
            if let Some(s) = q.get(key).and_then(Value::as_str) {
                out.push_str(s);
                out.push('\n');
            }
        }
        for opt in q.get("options").and_then(Value::as_array).into_iter().flatten() {
            for key in ["label", "description"] {
                if let Some(s) = opt.get(key).and_then(Value::as_str) {
                    out.push_str(s);
                    out.push('\n');
                }
            }
        }
    }
    out
}

/// The reply's own lines with fenced code blocks dropped, so a code sample's
/// dashes and digits are neither points nor findings.
fn prose_lines(text: &str) -> Vec<&str> {
    let mut in_fence = false;
    let mut out = Vec::new();
    for line in text.lines() {
        let s = line.trim_start();
        // A fence line with its closing fence on the same line is a code span, not a block.
        let one_line = s.len() > 6 && s.starts_with("```") && s.trim_end().ends_with("```");
        if !one_line && (s.starts_with("```") || s.starts_with("~~~")) {
            in_fence = !in_fence;
        } else if !in_fence {
            out.push(line);
        }
    }
    out
}

/// Top-level list items. A nested item belongs to its parent point.
fn point_count(lines: &[&str]) -> usize {
    lines.iter().filter(|l| LIST_ITEM.is_match(l)).count()
}

fn numbers(text: &str) -> HashSet<String> {
    NUMBER.find_iter(text).map(|m| m.as_str().to_string()).collect()
}

fn words(text: &str) -> HashSet<String> {
    WORD.find_iter(&text.to_lowercase()).map(|m| m.as_str().to_string()).collect()
}

/// True when the reply states a number the questions do not, or a cause or
/// result, and is not a rewording of the questions.
fn has_finding(lines: &[&str], questions: &str) -> bool {
    // List numbering ("1." "2)") is not a figure.
    let body: String = lines
        .iter()
        .map(|l| LIST_ITEM.replace(l, "").into_owned())
        .collect::<Vec<_>>()
        .join("\n");
    let asked = numbers(questions);
    if numbers(&body).iter().any(|n| !asked.contains(n)) {
        return true;
    }
    let reply_words = words(&body);
    let asked_words = words(questions);
    let shared = reply_words.iter().filter(|w| asked_words.contains(*w)).count();
    let restates = !reply_words.is_empty() && shared as f64 / reply_words.len() as f64 >= RESTATES_AT;
    !restates && RESULT_WORD.is_match(&body)
}

/// Every way `text` falls short of the reply shape, worded as the fix. Empty
/// when it is a finding in a bold headline with at most `MAX_POINTS` points, or
/// short and plain enough to sit above question 1 (`fits_inline`).
pub fn problems(text: &str, questions: &Value, has_preview: bool) -> Vec<String> {
    if fits_inline(text, has_preview) {
        return Vec::new();
    }
    let text = text.trim();
    let lines = prose_lines(text);
    let mut out = Vec::new();
    let first = lines.iter().map(|l| l.trim()).find(|l| !l.is_empty()).unwrap_or("");
    if !BOLD_HEADLINE.is_match(first) {
        out.push(
            "reply: does not start with a bold headline. A reply is one line in **bold** that states the finding, \
then up to 3 points, then a picture if there is one"
                .to_string(),
        );
    }
    let points = point_count(&lines);
    if points > MAX_POINTS {
        out.push(format!(
            "reply: has {points} points, the most is {MAX_POINTS}. Keep the {MAX_POINTS} that matter; the rest belongs in a question's text or a draft"
        ));
    }
    if !has_finding(&lines, &questions_text(questions)) {
        out.push(
            "reply: states no finding. A finding is a number, a cause or a result that the questions do not already say; \
a status (started, saved, added, done) or a repeat of the questions is not one. Put those words at the top of the first question's text instead"
                .to_string(),
        );
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn q(text: &str) -> Value {
        json!([{"question": text, "options": [{"label": "Yes"}, {"label": "No"}]}])
    }

    /// The shape rules apply to a reply that is a slide, and a picture makes a
    /// reply one at any length, so these cases are read as pictured.
    fn problems(text: &str, questions: &Value) -> Vec<String> {
        super::problems(text, questions, true)
    }

    #[test]
    fn a_sentence_or_two_without_a_picture_needs_no_finding_and_is_never_refused() {
        for short in [
            "Started the fix; it rebuilds after testing.",
            "Marked the main release message and the **Not in yet** reply as sent.",
            "**Done.** Two files changed.",
            "One line.\nTwo lines.\nThree lines.",
        ] {
            assert!(fits_inline(short, false), "{short}");
            assert!(super::problems(short, &q("Ship it?"), false).is_empty(), "{short}");
        }
    }

    #[test]
    fn what_the_card_would_make_a_slide_is_held_to_the_shape() {
        let wordy = "Started the fix and it rebuilds after testing, then the second part runs and the third part waits on the first, and nothing is checked yet until the build finishes on the slow machine in the corner of the office, which is why it takes so long and why nobody has looked at the second part yet today.";
        let four_lines = "a\nb\nc\nd";
        for (text, preview) in [
            ("Started the fix; it rebuilds after testing.", true),
            (wordy, false),
            (four_lines, false),
            ("## Heading\nsaid so", false),
            ("```\ncode\n```", false),
            ("| a | b |", false),
            ("", false),
        ] {
            assert!(!fits_inline(text, preview), "{text}");
        }
        for (text, preview) in [("Started the fix; it rebuilds after testing.", true), (wordy, false), (four_lines, false)] {
            let all = super::problems(text, &q("Ship it?"), preview).join(" | ");
            assert!(all.contains("does not start with a bold headline"), "{text}: {all}");
        }
    }

    /// `reply-inline.ts` decides what the card draws above question 1; this is the
    /// same boundary, so a reply this tool accepts as short is drawn as short.
    #[test]
    fn the_inline_budget_is_the_cards_budget() {
        let ts = include_str!("../../../../src/views/sessions/permission-modal/reply-inline.ts");
        assert!(ts.contains(&format!("INLINE_REPLY_MAX_LINES = {INLINE_MAX_LINES};")));
        assert!(ts.contains(&format!("INLINE_REPLY_MAX_CHARS = {INLINE_MAX_CHARS};")));
        let edge = "x".repeat(INLINE_MAX_CHARS);
        assert!(fits_inline(&edge, false));
        assert!(!fits_inline(&format!("{edge}y"), false));
    }

    #[test]
    fn a_finding_in_a_bold_headline_with_points_passes() {
        let text = "**88 of 91 tests pass, no leaks.** Playing it like a user found bugs the tests missed.\n\n- **H06** passes only 2 of 4: a note made on one branch is missing on main.\n- **M4** still fails, as you picked.";
        assert!(problems(text, &q("Push it?")).is_empty());
    }

    #[test]
    fn a_short_headline_that_is_a_finding_passes() {
        assert!(problems("**The build fails: the tooltip package clashes with Flutter 3.47.**", &q("Which fix?")).is_empty());
        assert!(problems("**2 profiles are connected, with nothing to set up.**", &q("Pick A, B or C?")).is_empty());
    }

    #[test]
    fn a_status_is_not_a_finding_even_when_short_or_bold() {
        for status in [
            "Started the fix; it rebuilds after testing.",
            "**Added the section above Tests.** Check it says what you would say.",
            "**Done.** Two files changed.",
        ] {
            let all = problems(status, &q("Ship it?")).join(" | ");
            assert!(all.contains("states no finding"), "{status}: {all}");
        }
    }

    #[test]
    fn a_reply_with_no_bold_headline_is_refused_and_the_shape_is_named() {
        let all = problems("The build now passes 12 of 12 tests because the NDK path is fixed.", &q("Push it?")).join(" | ");
        assert!(all.contains("does not start with a bold headline"), "{all}");
        assert!(!all.contains("states no finding"), "the finding is there, only the shape is off: {all}");
        let late = problems("Tried now: **12 of 12 pass**.", &q("Push it?")).join(" | ");
        assert!(late.contains("does not start with a bold headline"), "{late}");
    }

    #[test]
    fn more_than_three_points_is_refused() {
        let text = "**7 files changed.**\n\n- a\n- b\n- c\n- d";
        let all = problems(text, &q("Push it?")).join(" | ");
        assert!(all.contains("has 4 points, the most is 3"), "{all}");
        let ok = "**7 files changed.**\n\n- a\n- b\n- c\n  - nested stays with its parent\n  - and so does this";
        assert!(problems(ok, &q("Push it?")).is_empty());
    }

    #[test]
    fn code_blocks_are_neither_points_nor_findings() {
        let text = "**Run this once, because the token is read at start.**\n\n```\n- one\n- two\n- three\n- four\n```";
        assert!(problems(text, &q("Ready?")).is_empty());
        let only_code = "**Done.**\n\n```\nversion 12\n```";
        assert!(problems(only_code, &q("Ready?")).join(" ").contains("states no finding"));
    }

    #[test]
    fn a_reply_that_only_repeats_the_questions_is_not_a_finding() {
        let asked = q("Should the reply sit above question one or on its own slide, and should the picture stay under the headline, because it failed before?");
        let text = "**The reply sits above question one or on its own slide.** The picture stays under the headline, because it failed before.";
        assert!(RESULT_WORD.is_match(text), "the cause word is there, so only the repeat can refuse it");
        assert!(problems(text, &asked).join(" ").contains("states no finding"));
        assert!(problems(text, &q("Ship it?")).is_empty(), "the same words are a finding when the questions do not say them");
    }

    #[test]
    fn a_number_the_questions_already_name_is_not_new() {
        let asked = q("Push all 12 fixes now?");
        assert!(problems("**All 12 are done.**", &asked).join(" ").contains("states no finding"));
        assert!(problems("**All 12 are done, 3 of them still untested.**", &asked).is_empty());
    }

    #[test]
    fn an_italic_or_code_span_inside_the_bold_headline_is_still_a_headline() {
        assert!(problems("**The *new* build fails on `*.rs` files**", &q("Ship it?")).is_empty());
        let one_line_fence = "**Cause: the token is read at start.**\n\n```x```\n\n- one\n- two\n- three\n- four";
        assert!(problems(one_line_fence, &q("Ship it?")).join(" ").contains("has 4 points"), "a one-line fence must not swallow what follows");
    }

    #[test]
    fn a_curly_apostrophe_cause_counts_and_a_bare_fixed_does_not() {
        assert!(problems("**It won\u{2019}t start without the token.**", &q("Ship it?")).is_empty());
        assert!(problems("**Fixed the header.**", &q("Ship it?")).join(" ").contains("states no finding"));
    }

    #[test]
    fn list_numbering_is_not_a_figure() {
        let text = "**Two steps.**\n\n1. Open the file\n2. Save it";
        assert!(problems(text, &q("Ready?")).join(" ").contains("states no finding"));
    }
}
