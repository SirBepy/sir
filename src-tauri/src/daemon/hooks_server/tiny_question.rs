//! The tiny yes/no: `ask_user_question` with `kind: "yes_no"` (living topic cards,
//! round 11). It is the same question on the same answer path as every other
//! card (`respond_question_as`, `record_card_answer`, the decisions log), but it
//! lives only in the Feed: the daemon posts the durable prompt and sets the chat's
//! awaiting state, and then stays quiet. No `question_request` frame (so no client
//! draws a floating or fullscreen card), no render-confirmation wait (nobody
//! renders one, so the wait would time out and tell the asker its question was
//! lost), no push and no sound (a yes/no must not buzz a phone).
//!
//! The MCP side (`mcp/server/question_args.rs::normalize_kind`) refuses a call
//! that is not one question with fixed Yes/No options; this module re-checks the
//! shape because `/questions/request` is a loopback route any local caller can
//! reach.

use serde_json::{json, Value};

/// The call-level `kind` value. `mcp::server::question_args::KIND_YES_NO` is the
/// same word on the tool's side.
pub(crate) const KIND_YES_NO: &str = "yes_no";

/// What the daemon answers the asker with: the card waits in the Feed, not on
/// screen, so "shown to the user in the app" would be a lie.
pub(super) const TINY_NOTE: &str = "Your yes/no question is waiting in the user's Feed as a tiny card, not on screen, and nobody was \
notified. Do NOT call this tool again and do NOT keep working on this task - end your turn now with at most a brief \
acknowledgement. The answer arrives as a separate follow-up message; if they send something unrelated instead, deal \
with that, but the card stays in the Feed until they answer it, so do not ask it again.";

/// True for a recorded prompt payload that is a tiny yes/no.
pub(crate) fn payload_is_tiny(payload: &Value) -> bool {
    payload["tiny"].as_bool() == Some(true)
}

/// Why `questions` is not a tiny yes/no's one question, or `None` when it is.
pub(super) fn shape_problem(questions: &Value) -> Option<String> {
    let items = questions.as_array().map_or(&[][..], Vec::as_slice);
    if items.len() != 1 {
        return Some(format!("a yes_no question is exactly one question, this call has {}", items.len()));
    }
    let blank = items[0]["question"].as_str().map_or(true, |t| t.trim().is_empty());
    blank.then(|| "a yes_no question needs the words to ask in `question`".to_string())
}

/// Marks `payload` as a tiny yes/no. `tiny` is what clients and the daemon's own
/// gates read; `kind` is the asker's word, kept so the transcript and the card
/// log say what was asked.
pub(crate) fn stamp(payload: &mut Value) {
    payload["kind"] = json!(KIND_YES_NO);
    payload["tiny"] = json!(true);
}
