//! The `_conductor` extension types: what ACP has no place for. See `docs/architecture/chat-core.md`.

use super::event::TokenUsage;
use crate::types::chat::ContentBlock;
use serde::{Deserialize, Serialize};

/// ACP's `stopReason`. `Cancelled` is set by whoever knows the turn was interrupted (the driver
/// that sent the interrupt), never by a decoder reading a line.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StopReason {
    #[default]
    EndTurn,
    MaxTokens,
    MaxTurnRequests,
    Refusal,
    Cancelled,
}

/// Why a turn ended in error. A decoder fills what a result line shows (`Transient`, `Auth`,
/// `Other`); `UsageLimit` comes from the rate-limit event that preceded the line and `Died` from
/// the child's exit, so those two are set by the layer that sees both.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ErrorKind {
    Transient,
    UsageLimit { reset: Option<i64> },
    Auth,
    Died,
    Other,
}

/// One turn's end: ACP's turn end plus everything the pump reads off a `result` line today.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnEnd {
    pub stop_reason: StopReason,
    pub usage: TokenUsage,
    pub is_error: bool,
    /// The line said `is_error: false` in so many words. A line with no `is_error` key is not an
    /// error (`is_error` above is false) but it is no proof of success either, and the Google
    /// chat's fallback verdict and its sign-in card ask for the proof.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub ok_stated: bool,
    pub error_kind: Option<ErrorKind>,
    /// True when the child acknowledged an interrupt for this turn. A decoder leaves it false.
    pub interrupted: bool,
    /// The `<cc-status:..>` marker found in `result_text`.
    pub awaiting: Option<String>,
    /// The `<cc-autopilot:..>` marker found in `result_text`.
    pub autopilot_changed: Option<bool>,
    /// Sticky for the session: a thinking block was seen on this child's stream.
    pub has_thinking: bool,
    pub cost_usd: f64,
    pub duration_ms: u64,
    /// The turn's closing text, or the error text of a failed turn.
    pub result_text: String,
    pub timestamp: i64,
}

/// The review a session ran on a finished sub, replacing G6c's fake `Agent` line. `review_gap`
/// accepts it beside an Agent/Task call (`facts/scan.rs`, `docs/architecture/chat-core.md`): the
/// latest event of one `reviewer` id decides, `finished` being a review and `started` or `failed`
/// not.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewRun {
    /// The run's id: what a sub may name as its reviewer. Without one the run is told apart by
    /// where it sits in the log.
    pub reviewer: Option<String>,
    /// `started`, `finished` or `failed`.
    pub state: String,
    pub summary: Option<String>,
    pub timestamp: i64,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PromptBlockKind {
    #[default]
    Text,
    /// Text the daemon rides along on Joe's prompt (a held message, a nudge), framed as data.
    Rider,
}

/// One block of a prompt. Riders are tagged `kind: rider` instead of being glued onto the text.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PromptBlock {
    pub content: ContentBlock,
    #[serde(default)]
    pub kind: PromptBlockKind,
}

/// The sub role a session carries in its meta: whose sub it is.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubRole {
    pub parent_session_id: String,
}

/// `_meta.conductor` of a session (`session/new`, `session/load`).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionMeta {
    #[serde(default)]
    pub sub: Option<SubRole>,
}
