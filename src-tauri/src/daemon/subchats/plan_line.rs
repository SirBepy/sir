//! The Plan card line each sub belongs to, decided once by the daemon when the sub is spawned.
//!
//! The card used to group subs on every client from each sub's brief, and a paired machine is
//! refused the brief on purpose (`methods::sub_view`, `get_sub_brief`), so a Mac drew every sub
//! on a line of its own. The key is now a fixed field of the sub: stored on its brief
//! (`SubchatBrief::plan_line`), cached on its registry row (`Instance::plan_line`) and so carried
//! by `list_instances`, every `instances_changed` frame and the mirror, and by
//! `done_history::DoneSub::plan_line`. A client groups by `key` and only sorts and draws.
//!
//! The key, strongest first, is `feature:` plus the feature the main chat named, else `todo:` or
//! `ticket:` plus an id in the name, else `task:` plus the phrase the name shares with its siblings
//! before a numbering marker, else `chat:` plus the sub's own id. The last three are ports of the
//! heuristics in `src/shared/chat/dashboard/features-model.ts` (`leadingPhrase`, `placeOf`),
//! `dashboard-model.ts` (`todoIdOf`, `taskTitle`) and `src/shared/tracker-icons.ts`
//! (`ticketIdIn`), with the cases of `tests/features-model.test.mjs`.
//!
//! The key never moves after the spawn: a finish verdict that names a todo, or a rename, leaves the
//! sub on the line it started on.

use super::kind;
use super::SubchatBrief;
use crate::sessions::registry::Registry;
use crate::types::PlanLine;

/// A lone job-type word is no feature name: "review round 2" and "fix sub 3" of two jobs must not meet.
const GENERIC: [&str; 15] =
    ["review", "fix", "build", "test", "update", "plan", "research", "release", "gate", "triage", "errand", "talk", "check", "refactor", "docs"];

/// Upper-case words followed by a number in prose that are no Linear team key ("ISO-8601", "SHA-256").
const NOT_TEAM_KEYS: [&str; 18] =
    ["UTF", "GPT", "ISO", "SHA", "RFC", "CVE", "TLS", "AES", "RSA", "MD", "HTTP", "WCAG", "ES", "PNG", "IPV", "SSE", "WS", "TCP"];

fn alnum(c: char) -> bool {
    c.is_ascii_alphanumeric()
}

fn upper_first(s: &str) -> String {
    let mut chars = s.chars();
    match chars.next() {
        Some(first) => first.to_uppercase().chain(chars).collect(),
        None => String::new(),
    }
}

/// `-` and `_` read as spaces and runs of blanks as one: the shape `leadingPhrase` reads.
fn spaced(name: &str) -> String {
    let dashed: String = name.chars().map(|c| if c == '-' || c == '_' { ' ' } else { c }).collect();
    dashed.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Whether `chars[at..]` starts with the ASCII word `word`, ignoring case.
fn word_at(chars: &[char], at: usize, word: &str) -> bool {
    let n = word.chars().count();
    chars.len() >= at + n && chars[at..at + n].iter().zip(word.chars()).all(|(c, w)| c.eq_ignore_ascii_case(&w))
}

fn skip_blanks(chars: &[char], mut at: usize) -> usize {
    while chars.get(at).is_some_and(|c| c.is_whitespace()) {
        at += 1;
    }
    at
}

/// The end of the digit run at `at`, or `None` when there is none.
fn digits_end(chars: &[char], at: usize) -> Option<usize> {
    let mut end = at;
    while chars.get(end).is_some_and(|c| c.is_ascii_digit()) {
        end += 1;
    }
    (end > at).then_some(end)
}

/// Whether a numbering marker starts at `at`: "sub 3", "step3", "part 2", "round 4" or "2 of 5", on
/// a word boundary on both sides.
fn marker_at(chars: &[char], at: usize) -> Option<MarkerKind> {
    if at > 0 && alnum(chars[at - 1]) {
        return None;
    }
    let bounded = |end: usize| !chars.get(end).copied().is_some_and(alnum);
    for word in ["sub", "step", "part", "round"] {
        if word_at(chars, at, word) {
            if let Some(end) = digits_end(chars, skip_blanks(chars, at + word.len())) {
                if bounded(end) {
                    return Some(MarkerKind::Numbered);
                }
            }
        }
    }
    let first = digits_end(chars, at)?;
    let of = skip_blanks(chars, first);
    if !word_at(chars, of, "of") {
        return None;
    }
    let end = digits_end(chars, skip_blanks(chars, of + 2))?;
    bounded(end).then_some(MarkerKind::OfCount)
}

#[derive(PartialEq)]
enum MarkerKind {
    Numbered,
    OfCount,
}

/// The words a name shares with its siblings before a numbering marker: "bridge sub 3 detector" and
/// "Bridge-sub-4" both lead with "bridge". A name that starts with its marker, or has none, has no
/// leading phrase, nor has one that is only a job-type word ("review round 2").
pub fn leading_phrase(name: &str) -> Option<String> {
    let plain: Vec<char> = spaced(name).chars().collect();
    let mut end: Option<usize> = None;
    for kind in [MarkerKind::Numbered, MarkerKind::OfCount] {
        // Each pattern counts only its first match, and only when it is not at the start.
        let first = (0..plain.len()).find(|&i| marker_at(&plain, i).is_some_and(|k| k == kind));
        if let Some(at) = first.filter(|&at| at > 0) {
            if end.is_none_or(|e| at < e) {
                end = Some(at);
            }
        }
    }
    let phrase: String = plain[..end?].iter().collect();
    let phrase = phrase.trim_matches(|c: char| c.is_whitespace() || matches!(c, ':' | '.' | ',')).to_string();
    let low = phrase.to_lowercase();
    let is_marker_word = matches!(low.as_str(), "sub" | "step" | "part" | "round");
    // "Step 3 of 5 bridge" has a marker first: the "Step" before "3 of 5" is no feature.
    (phrase.chars().count() >= 2 && !is_marker_word && !GENERIC.contains(&low.as_str())).then(|| upper_first(&phrase))
}

/// A todo id in `name` ("pc-1999", "mac2-0042"), lower-cased, and where it sits.
fn todo_id_in(name: &str) -> Option<(String, std::ops::Range<usize>)> {
    let chars: Vec<char> = name.chars().collect();
    for at in 0..chars.len() {
        if at > 0 && alnum(chars[at - 1]) {
            continue;
        }
        let Some(prefix) = ["linux", "mac", "pc"].into_iter().find(|p| word_at(&chars, at, p)) else { continue };
        let mut i = at + prefix.len();
        while chars.get(i).is_some_and(|c| c.is_ascii_digit()) {
            i += 1;
        }
        if chars.get(i) != Some(&'-') {
            continue;
        }
        let Some(end) = digits_end(&chars, i + 1).filter(|e| e - (i + 1) >= 4) else { continue };
        if !chars.get(end).copied().is_some_and(alnum) {
            return Some((chars[at..end].iter().collect::<String>().to_lowercase(), at..end));
        }
    }
    None
}

/// A tracker id in `name`: Shortcut's "sc-56709", else a Linear key like "ABC-123" (the first
/// match decides, as in `ticketIdIn`).
fn ticket_id_in(name: &str) -> Option<(String, std::ops::Range<usize>)> {
    let chars: Vec<char> = name.chars().collect();
    for at in 0..chars.len() {
        if at > 0 && alnum(chars[at - 1]) {
            continue;
        }
        if word_at(&chars, at, "sc-") {
            if let Some(end) = digits_end(&chars, at + 3).filter(|e| e - (at + 3) >= 3) {
                if !chars.get(end).copied().is_some_and(alnum) {
                    return Some((chars[at..end].iter().collect::<String>().to_lowercase(), at..end));
                }
            }
        }
    }
    for at in 0..chars.len() {
        if at > 0 && (alnum(chars[at - 1]) || chars[at - 1] == '-') {
            continue;
        }
        if !chars[at].is_ascii_uppercase() {
            continue;
        }
        let mut i = at + 1;
        while chars.get(i).is_some_and(|c| c.is_ascii_uppercase() || c.is_ascii_digit()) {
            i += 1;
        }
        if !(2..=10).contains(&(i - at)) || chars.get(i) != Some(&'-') {
            continue;
        }
        let Some(end) = digits_end(&chars, i + 1).filter(|e| (2..=6).contains(&(e - (i + 1)))) else { continue };
        if chars.get(end).is_some_and(|c| alnum(*c) || *c == '-') {
            continue;
        }
        let team: String = chars[at..i].iter().collect();
        return (!NOT_TEAM_KEYS.contains(&team.as_str())).then(|| (chars[at..end].iter().collect(), at..end));
    }
    None
}

/// A name as a title: `drop` (an id) taken out, `-` and `_` read as spaces, the ends trimmed, first
/// letter up. `None` when nothing is left.
fn title_of(name: &str, drop: Option<std::ops::Range<usize>>) -> Option<String> {
    let mut chars: Vec<char> = name.chars().collect();
    if let Some(range) = drop {
        chars.splice(range, [' ']);
    }
    let plain = spaced(&chars.into_iter().collect::<String>());
    let plain = plain.trim_matches(|c: char| c.is_whitespace() || matches!(c, ':' | '.' | ',')).to_string();
    (!plain.is_empty()).then(|| upper_first(&plain))
}

/// The line `sid` named `name` is on: see the module comment for the order of the rules.
pub fn compute(name: Option<&str>, feature: Option<&str>, sid: &str) -> PlanLine {
    let feature = feature.map(|f| f.split_whitespace().collect::<Vec<_>>().join(" ")).filter(|f| !f.is_empty());
    if let Some(feature) = feature {
        return PlanLine { key: format!("feature:{}", feature.to_lowercase()), title: feature };
    }
    let name = name.map(str::trim).filter(|n| !n.is_empty());
    if let Some(name) = name {
        // Lowercased like the client's key, so `ENG-1` and `eng-1` are one line.
        let id = todo_id_in(name)
            .map(|(id, at)| (format!("todo:{}", id.to_lowercase()), at))
            .or_else(|| ticket_id_in(name).map(|(id, at)| (format!("ticket:{}", id.to_lowercase()), at)));
        if let Some((key, at)) = id {
            let rest: String = {
                let mut chars: Vec<char> = name.chars().collect();
                chars.splice(at.clone(), [' ']);
                chars.into_iter().collect()
            };
            let title = leading_phrase(&rest).or_else(|| title_of(name, Some(at))).unwrap_or_else(|| key.split_once(':').map_or(key.clone(), |(_, id)| id.to_string()));
            return PlanLine { key, title };
        }
        if let Some(phrase) = leading_phrase(name) {
            return PlanLine { key: format!("task:{}", phrase.to_lowercase()), title: phrase };
        }
    }
    // Nothing to group by: the sub stands on a line of its own.
    PlanLine { key: format!("chat:{sid}"), title: name.and_then(|n| title_of(n, None)).unwrap_or_else(|| "New chat".to_string()) }
}

/// The line a stored brief puts its sub on: the one fixed at spawn, else (a brief stored before
/// lines existed) the one `compute` gives from the brief's feature and the sub's name.
pub fn of_brief(brief: &SubchatBrief, name: Option<&str>, sid: &str) -> PlanLine {
    brief.plan_line.clone().unwrap_or_else(|| compute(name, brief.feature.as_deref(), sid))
}

/// Fixes the brief's line, once: a brief that already has one keeps it.
pub fn stamp(brief: &mut SubchatBrief, name: Option<&str>, sid: &str) {
    if brief.plan_line.is_none() {
        brief.plan_line = Some(of_brief(brief, name, sid));
    }
}

/// Puts the line and kind of `brief` on `sid`'s registry row, so the row every list, event and
/// mirror carries has them.
pub fn apply_row(registry: &Registry, sid: &str, brief: &SubchatBrief) {
    let name = registry.get(sid).and_then(|i| i.name);
    registry.set_plan_line(sid, Some(of_brief(brief, name.as_deref(), sid)), Some(kind::of_brief(brief).to_string()));
    registry.set_planned_steps(sid, brief.planned_steps.clone());
}

/// Rebuilds the row's fields from the stored brief of a sub restored from the snapshot (the row
/// is a cache of the brief, so the snapshot does not carry it): a row of a sub stored before lines
/// existed gets its line computed here, deterministically, from its brief and name.
pub fn restore(registry: &Registry, sid: &str) {
    if let Some(brief) = crate::sessions::chat_config::get(sid).and_then(|c| c.subchat) {
        apply_row(registry, sid, &brief);
    }
}

#[cfg(test)]
mod tests;
