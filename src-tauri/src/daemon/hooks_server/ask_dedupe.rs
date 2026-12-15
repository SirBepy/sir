//! Decides whether a new `ask_user_question` repeats a card that is already
//! open or was answered recently (pc-1968, round 1: the pure matcher).
//!
//! `ask_dedupe_gate` (round 2) builds the candidates for `question.rs`'s
//! `on_question_request`: the other askers' open cards in the same main chat
//! plus live card answers from the last 14 days (the decisions log's `Entry`
//! rows, `answer` = the entry body). A hit refuses the ask with the earlier id
//! and answer as data unless the asker passes `differs_from`, and every hit or
//! override goes to `ask-dedupe.jsonl`. `ask_dedupe_wake` (round 3) wakes the refused
//! asker when the open card it duplicated settles; the sub prompt (round 4) tells subs about
//! `differs_from`.
//!
//! The rule is deliberately narrow, because a wrongly refused question is
//! worse than a repeated one: a match needs at least one shared anchor
//! (ticket id, URL, file path, backticked name, version) AND enough word
//! overlap AND no anchor veto. The final "?" sentence alone never matches: the
//! stamp boilerplate ("Is this draft okay, or does it need changing?") ends
//! hundreds of unrelated cards, and matching on it gave 88 false pairs in one
//! chat of the design study.
//!
//! Pure: no I/O, no clock, no statics.

use regex::Regex;
use std::collections::BTreeSet;

/// Word-set Jaccard a pair must reach after boilerplate is stripped. 0.4 keeps
/// a reworded repeat of the same ticket question and rejects two cards that
/// merely name the same ticket (pinned by the tests below).
const MIN_OVERLAP: f32 = 0.4;

/// Phrases the stamp and review cards add to many unrelated questions. Removed
/// before comparing so they can neither match nor pad the overlap.
const BOILERPLATE: &[&str] = &[
    "is this draft okay, or does it need changing?",
    "once you've run the checklist in the message above:",
    "two things are open before closing:",
    "which do you want?",
    "good or change something?",
    "good",
    "change something",
];

/// Words too common to say anything about a question.
const STOP: &[&str] = &[
    "the", "and", "for", "that", "this", "with", "you", "your", "are", "was", "not", "but", "from", "have",
    "has", "will", "can", "does", "did", "should", "would", "which", "what", "when", "there", "then", "its",
    "into", "only", "also", "any", "all", "one", "two", "how", "who", "why", "yes", "claude",
];

/// One earlier question: an open card (no answer yet) or a settled one.
#[derive(Clone)]
pub(crate) struct Candidate {
    /// The decisions-log id (`D12`) for a settled card, the card id for an open one.
    pub id: String,
    pub question: String,
    pub answer: Option<String>,
    /// Who asked it (sub id). The caller drops the asker's own cards before building
    /// the list, so the matcher itself never reads this.
    #[allow(dead_code)]
    pub who: String,
}

/// A matched candidate and why it matched.
#[derive(Debug, PartialEq)]
pub(crate) struct Hit {
    pub id: String,
    pub answer: Option<String>,
    /// The anchors both questions carry, as `kind:value`.
    pub shared_anchors: Vec<String>,
    pub score: f32,
}

/// The candidate `new_question` repeats, if any. With several matches the
/// highest word overlap wins and a tie goes to the later entry of the slice,
/// so a caller passing candidates oldest first gets the newest.
pub(crate) fn find_repeat(new_question: &str, candidates: &[Candidate]) -> Option<Hit> {
    let rx = Rx::new();
    let new_text = normalise(new_question, &rx);
    if new_text.is_empty() {
        return None;
    }
    let new_anchors = anchors(&new_text, &rx);
    let new_words = words(&new_text);
    let mut best: Option<Hit> = None;
    for c in candidates {
        let text = normalise(&c.question, &rx);
        if text.is_empty() {
            continue;
        }
        let theirs = anchors(&text, &rx);
        let shared: Vec<String> = new_anchors.intersection(&theirs).cloned().collect();
        if shared.is_empty() || vetoed(&new_anchors, &theirs) {
            continue;
        }
        let score = jaccard(&new_words, &words(&text));
        if score < MIN_OVERLAP {
            continue;
        }
        if best.as_ref().map_or(true, |b| score >= b.score) {
            best = Some(Hit { id: c.id.clone(), answer: c.answer.clone(), shared_anchors: shared, score });
        }
    }
    best
}

/// Lowercase, no markdown emphasis, single spaces, boilerplate removed.
fn normalise(q: &str, rx: &Rx) -> String {
    let mut s: String = q.chars().filter(|c| !matches!(c, '*' | '_')).collect::<String>().to_lowercase();
    s = s.split_whitespace().collect::<Vec<_>>().join(" ");
    for b in BOILERPLATE {
        // "good" and "change something" are whole-word button labels, so only
        // strip them as separate words, never inside a longer word.
        s = remove_phrase(&s, b);
    }
    let s = rx.round.replace_all(&s, " ").into_owned();
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn remove_phrase(s: &str, phrase: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(i) = rest.find(phrase) {
        let before_ok = rest[..i].chars().next_back().map_or(true, |c| !c.is_alphanumeric());
        let after_ok = rest[i + phrase.len()..].chars().next().map_or(true, |c| !c.is_alphanumeric());
        out.push_str(&rest[..i]);
        if before_ok && after_ok {
            out.push(' ');
        } else {
            out.push_str(phrase);
        }
        rest = &rest[i + phrase.len()..];
    }
    out.push_str(rest);
    out
}

/// The patterns, compiled once per `find_repeat` call and shared by every candidate.
struct Rx {
    round: Regex,
    url: Regex,
    ticket: Regex,
    version: Regex,
    path: Regex,
    quoted: Regex,
}

impl Rx {
    fn new() -> Rx {
        Rx {
            round: Regex::new(r"\bround \d+\b").unwrap(),
            url: Regex::new(r#"https?://[^\s)>\]"'`]+"#).unwrap(),
            ticket: Regex::new(r"\b([a-z]{2,3})-(\d{2,6})\b").unwrap(),
            version: Regex::new(r"\bv?\d+\.\d+\.\d+\b").unwrap(),
            path: Regex::new(r"[\w./\\-]*[\w-]\.(?:rs|ts|tsx|js|mjs|md|json|css|toml|ps1|html|yml|yaml|jsonl)\b").unwrap(),
            quoted: Regex::new(r"`([^`\s][^`]{1,60}[^`\s]|[^`\s]{3})`").unwrap(),
        }
    }
}

/// `kind:value` anchors found in an already normalised text.
fn anchors(text: &str, rx: &Rx) -> BTreeSet<String> {
    let mut out = BTreeSet::new();
    for m in rx.url.find_iter(text) {
        out.insert(format!("url:{}", m.as_str().trim_end_matches(['.', ',', ';', ':', '?', '!'])));
    }
    let rest = rx.url.replace_all(text, " ").into_owned();
    for m in rx.ticket.find_iter(&rest) {
        out.insert(format!("ticket:{}", m.as_str()));
    }
    for m in rx.version.find_iter(&rest) {
        out.insert(format!("version:{}", m.as_str().trim_start_matches('v')));
    }
    for m in rx.path.find_iter(&rest) {
        out.insert(format!("path:{}", m.as_str().trim_start_matches("./")));
    }
    for c in rx.quoted.captures_iter(&rest) {
        let v = c[1].to_string();
        // A backticked ticket or file is already an anchor of its own kind.
        if !out.iter().any(|a| a.ends_with(&format!(":{v}"))) {
            out.insert(format!("name:{v}"));
        }
    }
    out
}

/// Two questions that each name a ticket (or a version) but never the same
/// one are about different things, whatever else they share.
fn vetoed(a: &BTreeSet<String>, b: &BTreeSet<String>) -> bool {
    ["ticket:", "version:"].iter().any(|kind| {
        let ka: BTreeSet<_> = a.iter().filter(|x| x.starts_with(kind)).collect();
        let kb: BTreeSet<_> = b.iter().filter(|x| x.starts_with(kind)).collect();
        !ka.is_empty() && !kb.is_empty() && ka.is_disjoint(&kb)
    })
}

fn words(text: &str) -> BTreeSet<String> {
    text.split(|c: char| !c.is_alphanumeric())
        .filter(|w| w.len() >= 3 && !STOP.contains(w))
        .map(str::to_string)
        .collect()
}

fn jaccard(a: &BTreeSet<String>, b: &BTreeSet<String>) -> f32 {
    let union = a.union(b).count();
    if union == 0 {
        return 0.0;
    }
    a.intersection(b).count() as f32 / union as f32
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cand(id: &str, q: &str) -> Candidate {
        Candidate { id: id.into(), question: q.into(), answer: Some("yes".into()), who: "sub-a".into() }
    }

    #[test]
    fn reworded_question_with_same_ticket_matches() {
        let old = "**sc-56943** new description, verified 3/3. Removes the 'Ask' section and the 'confirm which URL' line; route is /partner/[slug]. Post it to the ticket?";
        let new = "Post the sc-56943 new description to the ticket? It removes the 'Ask' section and the 'confirm which URL' line, and the route is /partner/[slug].";
        let hit = find_repeat(new, &[cand("D7", old)]).expect("repeat");
        assert_eq!(hit.id, "D7");
        assert_eq!(hit.shared_anchors, vec!["ticket:sc-56943".to_string()]);
    }

    #[test]
    fn same_final_sentence_without_shared_anchor_does_not_match() {
        let old = "The HTML reference is built and measured: every row and button is laid out by CSS. Which do you want?";
        let new = "Work mode mutes all notifications and Rodge decides which are urgent. Which do you want?";
        assert!(find_repeat(new, &[cand("D1", old)]).is_none());
        // Near-identical wording is still no match without an anchor: only a
        // shared anchor proves both cards are about the same thing.
        let a = "Should we ship the new dashboard layout this week or hold it back? Which do you want?";
        let b = "Should we ship the new dashboard layout next week or hold it back? Which do you want?";
        assert!(find_repeat(b, &[cand("D1", a)]).is_none());
    }

    #[test]
    fn different_ticket_ids_veto_otherwise_identical_text() {
        // Both name `biller.ts`, so only the veto stops the match.
        let old = "sc-56846 is intended behavior, not a bug: the group table in `biller.ts` lists a disabled biller with a line. Close it with no code change?";
        let new = "sc-56792 is intended behavior, not a bug: the group table in `biller.ts` lists a disabled biller with a line. Close it with no code change?";
        assert!(find_repeat(new, &[cand("D2", old)]).is_none());
    }

    #[test]
    fn stamp_boilerplate_only_overlap_does_not_match() {
        let old = "Is this draft okay, or does it need changing?";
        let new = "Is this draft okay, or does it need changing?";
        assert!(find_repeat(new, &[cand("D3", old)]).is_none());
        // Even when both name an anchor, the boilerplate adds nothing to the overlap.
        // Shared anchor, and the boilerplate words would lift the overlap past
        // the threshold if they were not stripped first.
        let a = "Note on `quick_reply` rollout. Is this draft okay, or does it need changing?";
        let b = "Slack message about `quick_reply` migration. Is this draft okay, or does it need changing?";
        assert!(find_repeat(b, &[cand("D4", a)]).is_none());
    }

    #[test]
    fn empty_inputs_return_none() {
        assert!(find_repeat("sc-56943 anything", &[]).is_none());
        assert!(find_repeat("", &[cand("D5", "sc-56943 anything")]).is_none());
        assert!(find_repeat("   ", &[cand("D5", "sc-56943 anything")]).is_none());
    }

    #[test]
    fn best_overlap_wins_and_a_tie_goes_to_the_newest() {
        let q = "Should the daemon refuse the repeat ask in src/daemon/hooks_server/question.rs for pc-1968?";
        let weaker = cand("D8", &format!("{q} Plus extra words about colours, fonts and spacing."));
        let same_old = cand("D9", q);
        let same_new = cand("D10", q);
        assert_eq!(find_repeat(q, &[same_old.clone_for_test(), same_new, weaker.clone_for_test()]).unwrap().id, "D10");
        // The weaker one is a real match with a lower score, so it is the ranking that excludes it.
        let low = find_repeat(q, &[weaker]).expect("weaker still matches alone");
        assert!(low.score < 1.0 && low.id == "D8");
    }

    impl Candidate {
        fn clone_for_test(&self) -> Candidate {
            Candidate { id: self.id.clone(), question: self.question.clone(), answer: self.answer.clone(), who: self.who.clone() }
        }
    }

    #[test]
    fn shared_url_is_an_anchor_and_open_card_has_no_answer() {
        let old = Candidate { id: "card-1".into(), question: "Is https://example.com/docs/api the right place to link for the biller guide?".into(), answer: None, who: "s".into() };
        let hit = find_repeat("Should the biller guide link to the right place, https://example.com/docs/api?", &[old]).expect("repeat");
        assert_eq!(hit.answer, None);
        assert_eq!(hit.shared_anchors, vec!["url:https://example.com/docs/api".to_string()]);
    }

    #[test]
    fn different_versions_veto() {
        let a = "Ship 0.2.171 with the What's new entry in `changelog.ts` for the chat sheet now?";
        let b = "Ship 0.2.172 with the What's new entry in `changelog.ts` for the chat sheet now?";
        assert!(find_repeat(b, &[cand("D6", a)]).is_none());
    }
}
