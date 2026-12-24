//! Candidates from stored records, with no daemon in reach (so the parity test feeds it a fixture).
//!
//! Each function here mirrors a rule of the Feed's derive in `src/shared/chat/dashboard/`
//! (`dashboard-feed.ts`, `topic-keys.ts`, `drafts-model.ts`, `reminder-model.ts`); the comment on each
//! names the TS rule it follows. A rule changed there is changed here, and the parity test
//! (`tests.rs` and `tests/attention-parity.test.mjs`) fails when the two drift.

use super::{AttentionKind, Candidate, SourceRef};
use crate::ask::answer_state::AnswerState;
use crate::daemon::reminders::Reminder;
use crate::daemon::subchats::card_log::CardEntry;
use crate::sessions::message_drafts::{DraftState, MessageDraft};
use regex::Regex;
use serde_json::Value;
use std::collections::HashMap;
use std::sync::OnceLock;

const DAY_MS: i64 = 24 * 3_600_000;
/// `topic-keys.ts` JOB_ID_RE prefixes: a word and a number ("look-1969", "UTF-8") is no ticket.
const TICKET_PREFIXES: [&str; 4] = ["sc", "pc", "mac", "linux"];
/// `dashboard-feed.ts` FACTS_ONLY_WINDOW_MS.
const FACTS_ONLY_WINDOW_MS: i64 = 3 * DAY_MS;
/// `dashboard-feed.ts` STOPPED_SETTLE_MS and STOPPED_WINDOW_MS.
pub(super) const STOPPED_SETTLE_MS: i64 = 60_000;
pub(super) const STOPPED_WINDOW_MS: i64 = DAY_MS;
/// `dashboard-feed.ts` SUB_MOVED_ON_MS: a card this soon before the stop is the stopping turn's own.
const SUB_MOVED_ON_MS: i64 = 120_000;
/// `drafts-model.ts` STALE_MS.
const DRAFT_STALE_MS: i64 = 7 * DAY_MS;
/// `reminder-model.ts` REMINDER_TITLE_MAX.
const REMINDER_TITLE_MAX: usize = 70;

/// Sub cards that say something without speaking for the sub's state (`SUB_MESSAGE_KINDS`).
const SUB_MESSAGE_KINDS: [&str; 4] = ["answer", "rating", "do_this", "correction"];

/// The one ticket or todo id a text names, lowercased, or None when it names none or several
/// (`topic-keys.ts` `ticketIdIn`). Written by hand because the `regex` crate has no look-behind.
pub(super) fn ticket_id_in(text: &str) -> Option<String> {
    let lower = text.to_lowercase();
    let chars: Vec<char> = lower.chars().collect();
    let mut ids: Vec<String> = Vec::new();
    let mut i = 0;
    while i < chars.len() {
        let boundary = i == 0 || !chars[i - 1].is_ascii_alphanumeric();
        if boundary {
            for prefix in TICKET_PREFIXES {
                let p: Vec<char> = prefix.chars().collect();
                if chars.len() < i + p.len() || chars[i..i + p.len()] != p[..] {
                    continue;
                }
                let mut j = i + p.len();
                while j < chars.len() && chars[j].is_ascii_digit() {
                    j += 1;
                }
                if j >= chars.len() || chars[j] != '-' {
                    continue;
                }
                let digits_from = j + 1;
                let mut k = digits_from;
                while k < chars.len() && chars[k].is_ascii_digit() {
                    k += 1;
                }
                let n = k - digits_from;
                if (3..=6).contains(&n) && (k >= chars.len() || !chars[k].is_ascii_alphanumeric()) {
                    let id: String = chars[i..k].iter().collect();
                    if !ids.contains(&id) {
                        ids.push(id);
                    }
                    i = k.saturating_sub(1);
                    break;
                }
            }
        }
        i += 1;
    }
    (ids.len() == 1).then(|| ids.remove(0))
}

/// The topic of a sub's card (`topic-keys.ts` `topicKeyOf` for a sub writer): its job's ticket, else
/// the words before a colon in its name, else its own id.
pub(super) fn sub_topic_key(sub_name: &str, sub_id: &str) -> String {
    if let Some(id) = ticket_id_in(sub_name) {
        return format!("ticket:{id}");
    }
    if let Some(colon) = sub_name.find(':') {
        let colon_chars = sub_name[..colon].chars().count();
        if colon_chars >= 3 {
            let slug = slugify(&sub_name[..colon]);
            if slug.chars().count() >= 3 {
                return format!("job:{slug}");
            }
        }
    }
    format!("sub:{sub_id}")
}

fn slugify(s: &str) -> String {
    let mut out = String::new();
    let mut dash = false;
    for c in s.to_lowercase().chars() {
        if c.is_ascii_lowercase() || c.is_ascii_digit() {
            out.push(c);
            dash = false;
        } else if !dash {
            out.push('-');
            dash = true;
        }
    }
    out.trim_matches('-').to_string()
}

fn joe_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)\b(joe|you|your|yours|user|human)\b").expect("joe regex"))
}

fn release_words_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)\b(releas(?:e|ed|es)|publish(?:ed)?|shipp?(?:ed)?)\b").expect("release regex"))
}

fn version_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"\bv?(\d+\.\d+\.\d+)\b").expect("version regex"))
}

/// `feed-release.ts` `releaseVersionOf`: a pushed finish that talks of a release and names a version.
fn is_release_finish(c: &CardEntry) -> bool {
    if c.kind != "finish" || c.facts.as_ref().and_then(|f| f.pushed) != Some(true) {
        return false;
    }
    let said = format!("{}\n{}", c.verdict, c.text);
    release_words_re().is_match(&format!("{} {}", c.sub_name.as_deref().unwrap_or(""), c.verdict)) && version_re().is_match(&said)
}

/// `dashboard-feed.ts` `finishFactsTrouble`: a merge that did not land, uncommitted files or a red run.
fn finish_facts_trouble(c: &CardEntry) -> bool {
    let Some(f) = c.facts.as_ref() else { return false };
    f.merged == Some(false) || f.uncommitted.unwrap_or(0) > 0 || f.test.state == "failed"
}

/// `dashboard-feed.ts` `finishNeedsJoe`.
fn finish_needs_joe(c: &CardEntry) -> bool {
    finish_facts_trouble(c) || (!c.not_done.is_empty() && !c.your_move.is_empty())
}

/// A blocker the app drew about something that is already fine (`isGoodNews`).
fn is_good_news(c: &CardEntry) -> bool {
    c.tone.as_deref() == Some("good") || matches!(c.verdict.as_str(), "Moved with its worktree" | "Build folder left")
}

/// What a sub's blocker waits on when it is not Joe (`blockerTargets`): any `waiting_on` row that names
/// Joe makes it his; rows that all name something else make it a quiet "waiting" card.
fn blocker_waits_elsewhere(c: &CardEntry) -> bool {
    !c.waiting_on.is_empty() && !c.waiting_on.iter().any(|r| joe_re().is_match(r))
}

/// The text a finish's Feed row draws (`finishRowsText`).
fn finish_rows_text(c: &CardEntry) -> String {
    let list = |title: &str, rows: &[String]| {
        if rows.is_empty() {
            String::new()
        } else {
            format!("**{title}**\n{}", rows.iter().map(|r| format!("- {r}")).collect::<Vec<_>>().join("\n"))
        }
    };
    [c.text.trim().to_string(), list("Your move", &c.your_move), list("Not done", &c.not_done)]
        .into_iter()
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join("\n\n")
}

/// Whether Joe's marks hide a card: a dismissed card id that was not restored, or a gone topic whose mark is
/// not older than the card (a newer card of the topic brings it back, as `reopensClosedCard` does).
fn hidden_by_marks(marks: &AnswerState, card_id: &str, topic: &str, at_ms: i64) -> bool {
    if marks.dismissed.contains_key(card_id) && !marks.restored.contains_key(card_id) {
        return true;
    }
    marks.gone.get(topic).is_some_and(|g| g.at >= at_ms)
}

/// The needs-Joe items a main chat's sub cards make (`dashboard-feed.ts` `subBlockerLive`, `subNoteRow`).
/// `cards` is the chat's card log, oldest first.
///
/// `finished_at` is when each sub the registry shows as finished finished (Unix ms, by sub id): a blocker
/// from before that is past (`subMovedOn`). A sub the map does not hold says nothing.
pub(super) fn sub_card_candidates(
    chat_id: &str,
    project_id: &str,
    cards: &[CardEntry],
    marks: &AnswerState,
    finished_at: &HashMap<String, i64>,
    now_ms: i64,
) -> Vec<Candidate> {
    let mut out = Vec::new();
    for (i, c) in cards.iter().enumerate() {
        if c.retracted {
            continue;
        }
        let sub_id = c.sub_id.as_deref().unwrap_or("");
        let later = |pred: &dyn Fn(&CardEntry) -> bool| cards.iter().skip(i + 1).any(|n| !n.retracted && n.sub_id.as_deref() == Some(sub_id) && !sub_id.is_empty() && pred(n));
        let (kind, text) = match c.kind.as_str() {
            "blocker" => {
                if is_good_news(c) || blocker_waits_elsewhere(c) || later(&|n| !SUB_MESSAGE_KINDS.contains(&n.kind.as_str())) {
                    continue;
                }
                if finished_at.get(sub_id).is_some_and(|&t| t >= c.ts) {
                    continue; // the sub finished after the card: it got past the problem
                }
                (AttentionKind::Stuck, c.text.clone())
            }
            "do_this" => (AttentionKind::OnlyYou, c.text.clone()),
            "finish" => {
                if !finish_needs_joe(c) && !finish_facts_trouble(c) {
                    // A clean finish or a finish that only lists what it left is History's.
                    continue;
                }
                if c.question.as_deref().is_some_and(|q| !q.trim().is_empty()) {
                    continue;
                }
                // Mirrors `dashboard-feed.ts` `subNoteRow`: a release that names a move for Joe is not the quiet card.
                if !finish_facts_trouble(c) && c.your_move.is_empty() && is_release_finish(c) {
                    continue;
                }
                // `finish_notes`: only lists what it left, no trouble, no move for Joe.
                if !c.not_done.is_empty() && c.your_move.is_empty() && !finish_facts_trouble(c) {
                    continue;
                }
                let mv = !c.your_move.is_empty();
                // A finish whose only trouble is in its facts is a row for a while, not for good.
                if !mv && c.not_done.is_empty() && now_ms.saturating_sub(c.ts) > FACTS_ONLY_WINDOW_MS {
                    continue;
                }
                if later(&|n| n.kind == "finish") {
                    continue; // a newer finish of the same sub speaks for its state
                }
                (if mv { AttentionKind::OnlyYou } else { AttentionKind::Stuck }, finish_rows_text(c))
            }
            _ => continue,
        };
        let name = c.sub_name.clone().unwrap_or_default();
        // A card with no sub id and no job in its name is its own topic, never one shared with every such card.
        let topic = sub_topic_key(&name, if sub_id.is_empty() { &c.id } else { sub_id });
        if hidden_by_marks(marks, &c.id, &topic, c.ts) {
            continue;
        }
        out.push(Candidate {
            chat_id: chat_id.to_string(),
            project_id: project_id.to_string(),
            topic,
            kind,
            at_ms: c.ts,
            title: c.verdict.clone(),
            text,
            writer: (!name.is_empty()).then_some(name),
            source: SourceRef { source: "card".into(), id: c.id.clone() },
        });
    }
    out
}

/// What the registry says about a sub, for `stopped_candidate`.
pub(super) struct SubState {
    pub id: String,
    pub name: String,
    /// When the sub last did anything (Unix ms), None when the registry cannot date it.
    pub idle_since_ms: Option<i64>,
    /// Running, working, awaiting a prompt, frozen, closing or queued: anything that is not "stopped".
    pub active: bool,
    pub finished: bool,
}

/// A sub whose turn ended with no finish and no word (`stoppedSubRows`): a blocker on Joe until it runs
/// again, finishes or he dismisses it.
pub(super) fn stopped_candidate(chat_id: &str, project_id: &str, sub: &SubState, cards: &[CardEntry], marks: &AnswerState, now_ms: i64) -> Option<Candidate> {
    let since = sub.idle_since_ms?;
    let idle = now_ms.saturating_sub(since);
    if sub.active || sub.finished || idle < STOPPED_SETTLE_MS || idle > STOPPED_WINDOW_MS {
        return None;
    }
    // An answer is a sub's last word however long it idled after; any other card counts only when it came close to the stop.
    let spoke = cards.iter().any(|c| {
        c.sub_id.as_deref() == Some(sub.id.as_str()) && !c.retracted && c.kind != "finish" && c.kind != "all_finished" && (c.kind == "answer" || c.ts >= since - SUB_MOVED_ON_MS)
    });
    if spoke {
        return None;
    }
    let topic = sub_topic_key(&sub.name, &sub.id);
    let row_key = format!("stopped:{}@{}", sub.id, since);
    if hidden_by_marks(marks, &row_key, &topic, since) {
        return None;
    }
    Some(Candidate {
        chat_id: chat_id.to_string(),
        project_id: project_id.to_string(),
        topic,
        kind: AttentionKind::Stuck,
        at_ms: since,
        title: "Stopped without finishing".into(),
        text: format!("{} ended its turn with no finish and no word. A network or API error does this. Open it and ask it to carry on, or close it.", sub.name),
        writer: Some(sub.name.clone()),
        source: SourceRef { source: "stopped".into(), id: sub.id.clone() },
    })
}

/// A draft that waits for Joe to send it (`drafts-model.ts`): not copied or archived, at least one
/// variant Claude did not post itself, and touched within a week.
pub(super) fn draft_candidate(chat_id: &str, project_id: &str, d: &MessageDraft, marks: &AnswerState, now_ms: i64) -> Option<Candidate> {
    if d.state != DraftState::NeedsYou || d.variants.iter().all(|v| v.sent) {
        return None;
    }
    let at = chrono::DateTime::parse_from_rfc3339(&d.updated_at).ok().map(|t| t.timestamp_millis())?;
    if now_ms.saturating_sub(at) >= DRAFT_STALE_MS {
        return None;
    }
    let topic = format!("draft:{}", d.id);
    // The Feed's rows are per wording (`draft:<id>|<recipient>`, `dismissed` holds that key); the topic is the id.
    let unsent: Vec<_> = d.variants.iter().filter(|v| !v.sent).collect();
    if hidden_by_marks(marks, &topic, &topic, at) || (!unsent.is_empty() && unsent.iter().all(|v| hidden_by_marks(marks, &format!("{topic}|{}", v.recipient), &topic, at))) {
        return None;
    }
    let first = d.variants.iter().find(|v| !v.sent).or(d.variants.first());
    Some(Candidate {
        chat_id: chat_id.to_string(),
        project_id: project_id.to_string(),
        topic,
        kind: AttentionKind::Draft,
        at_ms: at,
        title: d.topic.clone(),
        text: first.map(|v| v.recipient.clone()).unwrap_or_default(),
        writer: None,
        source: SourceRef { source: "draft".into(), id: d.id.clone() },
    })
}

/// A reminder that fired and Joe has not cleared (`reminder-model.ts`): its own topic per showing, so a
/// snoozed one that fires again is a new item.
pub(super) fn reminder_candidate(chat_id: &str, project_id: &str, r: &Reminder, marks: &AnswerState) -> Option<Candidate> {
    // Only the card that is showing: a pending one is not due, a done one is Joe's own clearing.
    if r.state != crate::daemon::reminders::ReminderState::Fired {
        return None;
    }
    let topic = format!("reminder:{}:{}", r.id, r.fired_ms);
    if hidden_by_marks(marks, &topic, &topic, r.fired_ms) {
        return None;
    }
    Some(Candidate {
        chat_id: chat_id.to_string(),
        project_id: project_id.to_string(),
        topic,
        kind: AttentionKind::Reminder,
        at_ms: r.fired_ms,
        title: r.text.chars().take(REMINDER_TITLE_MAX).collect(),
        text: r.text.clone(),
        writer: None,
        source: SourceRef { source: "reminder".into(), id: r.id.clone() },
    })
}

/// An open question, permission or secret card (`state.list_prompts()` records). None for a quiet card
/// (`raise_quiet_card`), a prompt with no chat, or any event that is not one of the three.
///
/// A prompt record carries no creation time, only its `seq`, so `fallback_ms` dates one that has no `ts` or
/// `asked_at` in its payload: the caller hands the older (lower `seq`) prompts earlier stamps, so the longest
/// open one still ranks first and a prompt never reads as waiting since 1970.
pub(super) fn prompt_candidate(rec: &Value, project_of: &dyn Fn(&str) -> String, fallback_ms: i64) -> Option<Candidate> {
    let payload = &rec["payload"];
    if payload["quiet"].as_bool() == Some(true) {
        return None;
    }
    let kind = match rec["event"].as_str()? {
        "question-requested" if payload["tiny"].as_bool() == Some(true) => AttentionKind::YesNo,
        "question-requested" => AttentionKind::Question,
        "permission-requested" => AttentionKind::Permission,
        "secret-requested" => AttentionKind::Secret,
        _ => return None,
    };
    let id = rec["id"].as_str()?.to_string();
    // A sub's card shows in its main chat's window; `session_id` stays the answer target.
    let chat = payload["display_session_id"].as_str().or_else(|| payload["session_id"].as_str())?.to_string();
    // A permission names the tool and a secret its label (never the value, which the payload does not hold).
    let title = match kind {
        AttentionKind::Permission => format!("Permission: {}", payload["tool_name"].as_str().unwrap_or("a tool")),
        AttentionKind::Secret => format!("Secret: {}", payload["label"].as_str().unwrap_or("a value")),
        _ => payload["questions"][0]["question"].as_str().or_else(|| payload["question"].as_str()).unwrap_or("").to_string(),
    };
    let topic = if kind == AttentionKind::YesNo { format!("tiny:{id}") } else { format!("prompt:{id}") };
    Some(Candidate {
        project_id: project_of(&chat),
        chat_id: chat,
        topic,
        kind,
        at_ms: payload["ts"].as_i64().or_else(|| payload["asked_at"].as_i64()).unwrap_or(fallback_ms),
        title,
        text: String::new(),
        writer: None,
        source: SourceRef { source: "prompt".into(), id },
    })
}
