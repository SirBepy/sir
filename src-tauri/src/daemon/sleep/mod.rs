//! Sleep: what the daemon does while Joe sleeps (docs/design/jarvis-dashboard/plan.md section 4;
//! docs/architecture/modes-sleep.md). Two classes of work, nothing else:
//!
//! - **Class 1, a final stamp Joe allowed.** The daemon answers ONLY a question card that carries a
//!   `final_stamp` the daemon itself computed (`subchats/stamp.rs`), with the option labelled `Good`,
//!   and only when [`decide`] can prove every condition. [`decide`] is an ALLOWLIST: a card is taken
//!   when every check passes and held when any fails or cannot be computed ("cannot compute" is
//!   "hold", never "take"). The never-touch list (permission, secret, broker, `project_mcp`, clarify and
//!   typed-quote cards, a card a peer machine owns, anything about push, release, billing, sending to
//!   a person, deleting or a refused merge) is not a list of checks here: those cards are simply not on
//!   the allowlist, and `tests.rs` pins each one by name.
//! - **Class 2, everything else is held.** The card stays in the attention queue, never hidden, and is
//!   logged once. The `park_blockers` rider already tells a chat to move on while it waits.
//!
//! The pure decision lives in this file; the tick that reads the daemon and acts is `tick.rs`, the
//! morning summary and Undo are `summary.rs`.

mod summary;
mod tick;

#[cfg(test)]
mod tests;

pub use summary::{reopen_stamp, undo_row};
pub use tick::spawn;

use serde_json::Value;

/// The option a stamp is taken with, matched exactly: a card whose first-choice wording differs is held.
pub const TAKEN_OPTION: &str = "Good";

/// Every key a taken card's payload may carry. A key outside this list (`clarify_thread`, `replaces`,
/// `tiny`, `quiet`, `daemon_card`, `card_kind`, a broker or brain marker, anything a later build adds)
/// holds the card: an allowlist, so a new kind of card is never taken by accident.
const ALLOWED_KEYS: &[&str] = &[
    "id",
    "questions",
    "session_id",
    "display_session_id",
    "final_stamp",
    "seq",
    "sub_name",
    "has_older_pending",
    "topic",
    "reply",
    "ts",
    "asked_at",
];

/// Words in a stamp's question that put it on the never-touch list whatever the facts say: a stamp that
/// asks about doing one of these is Joe's. A hit holds the card; a miss proves nothing by itself.
const NEVER_WORDS: &[&str] = &[
    "release", "publish", "push the", "push it", "push to", "git push", "pushing", "deploy", "bump", "billing", "payment", "invoice", "delete", "remove", "force", "email", "slack",
    "secret", "password", "credential", "api key", "token", "send it", "send the", "send to", "tag it", "version",
];

/// What the daemon knows about one card beyond its payload, computed by `tick.rs` from live state. Every
/// field is `Option`/`bool` so "could not be computed" is its own value: [`decide`] holds on `None`.
#[derive(Clone, Debug, Default)]
pub struct Ctx {
    /// Joe allowed Sleep to take stamps in this card's project (`attention.sleep_stamp_projects`).
    pub project_allowed: Option<bool>,
    /// A push-gate sub is running in the project (a release is under way). `None` = could not tell.
    pub release_gate_running: Option<bool>,
    /// The card's chat shows another step that is only Joe's (a draft, an only-you or a stuck item in the
    /// same main chat). `None` = the queue could not be read.
    pub same_chat_needs_joe: Option<bool>,
    /// The card belongs to a chat mirrored from a paired machine.
    pub mirrored: bool,
    /// The asker is a sub this machine knows (registry row with `subchat_of`).
    pub sub_known: bool,
}

/// The decision for one card.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Decision {
    /// Answer with `answer` (always [`TAKEN_OPTION`]).
    Take { answer: String },
    /// Leave it for Joe. The reason is plain words for the log and the summary.
    Hold(String),
}

fn hold(reason: &str) -> Decision {
    Decision::Hold(reason.to_string())
}

/// Decides one prompt record (`{id, event, payload}` as `DaemonState::list_prompts` returns it).
pub fn decide(rec: &Value, ctx: &Ctx) -> Decision {
    if rec["event"].as_str() != Some("question-requested") {
        return hold("only a question can be a stamp");
    }
    let payload = &rec["payload"];
    let Some(obj) = payload.as_object() else { return hold("the card has no readable payload") };
    if let Some(extra) = obj.keys().find(|k| !ALLOWED_KEYS.contains(&k.as_str())) {
        return hold(&format!("a card shape Sleep does not know ({extra})"));
    }
    let Some(stamp) = obj.get("final_stamp").filter(|v| v.is_object()) else { return hold("not a final stamp") };
    if rec["id"].as_str().is_none_or(str::is_empty) || payload["id"].as_str() != rec["id"].as_str() {
        return hold("the card has no id of its own");
    }
    let questions = payload["questions"].as_array();
    let Some([q]) = questions.map(Vec::as_slice) else { return hold("a stamp has exactly one question") };
    if q["multiSelect"].as_bool() == Some(true) {
        return hold("a stamp takes one choice");
    }
    let text = q["question"].as_str().unwrap_or_default();
    if text.trim().is_empty() {
        return hold("the question has no text");
    }
    let lowered = text.to_lowercase();
    if let Some(w) = NEVER_WORDS.iter().find(|w| lowered.contains(*w)) {
        return hold(&format!("the question is about \"{w}\", which is only Joe's"));
    }
    let labels: Vec<&str> = q["options"].as_array().map(|o| o.iter().filter_map(|x| x["label"].as_str()).collect()).unwrap_or_default();
    if labels.iter().filter(|l| **l == TAKEN_OPTION).count() != 1 {
        return hold("no single option is labelled exactly \"Good\"");
    }
    if !ctx.sub_known || stamp["sub_id"].as_str().is_none_or(str::is_empty) || payload["session_id"].as_str() != stamp["sub_id"].as_str() {
        return hold("the asking sub is not one this machine runs");
    }
    // (d) a card this daemon raised itself, not a peer's.
    if ctx.mirrored {
        return hold("the chat runs on a paired machine");
    }
    if ctx.project_allowed != Some(true) {
        return hold(if ctx.project_allowed.is_none() { "could not tell whether this project allows Sleep to take stamps" } else { "this project does not allow Sleep to take stamps" });
    }
    // (c) the project is not under a release gate.
    match ctx.release_gate_running {
        Some(false) => {}
        Some(true) => return hold("a release gate is running in this project"),
        None => return hold("could not tell whether a release gate is running"),
    }
    // (b) the same job has no draft or only-you step.
    match ctx.same_chat_needs_joe {
        Some(false) => {}
        Some(true) => return hold("the same chat has a step that is only Joe's"),
        None => return hold("could not read the queue for the same job"),
    }
    // (a) the sub has nothing unmerged, unpushed or uncommitted, and its last test did not fail.
    let facts = &stamp["facts"];
    if !facts.is_object() {
        return hold("the stamp carries no facts");
    }
    if facts["merged"].as_bool() == Some(false) {
        return hold("the sub's commits are not merged yet");
    }
    if facts["pushed"].as_bool() == Some(false) {
        return hold("the sub's commits are not pushed");
    }
    match facts["uncommitted"].as_u64() {
        Some(0) => {}
        Some(_) => return hold("the sub has uncommitted work"),
        None => return hold("could not tell whether the sub has uncommitted work"),
    }
    if facts["test"]["state"].as_str() == Some("failed") {
        return hold("the sub's last test run failed");
    }
    Decision::Take { answer: TAKEN_OPTION.to_string() }
}
