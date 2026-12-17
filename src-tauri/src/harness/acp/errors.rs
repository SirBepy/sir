//! Typed ACP errors. A caller branches on `AcpErrorKind` and never on message
//! text: net_retry, rate_limit and the "sign in" hint all read the kind.

use super::wire::RpcError;

/// JSON-RPC code agy answers `session/new` with when nobody is signed in
/// (S1-0 wire basics).
pub const CODE_AUTH_REQUIRED: i64 = -32000;
/// A conversation made in the Antigravity app or IDE, which `agy acp` refuses.
pub const CODE_FOREIGN_CONVERSATION: i64 = -32002;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AcpErrorKind {
    /// A network or server hiccup that a retry can fix.
    Transient,
    /// The plan's quota is spent; `reset` is the reset text the agent gave, when it gave one.
    UsageLimit { reset: Option<String> },
    /// Nobody is signed in to the agent (`-32000`).
    AuthRequired,
    /// The conversation belongs to another Antigravity surface (`-32002`).
    ForeignConversation,
    /// The agent process ended or its pipe closed; every pending request fails with this.
    Died,
    Other,
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{message}")]
pub struct AcpError {
    pub kind: AcpErrorKind,
    pub message: String,
    pub code: Option<i64>,
    /// True when our own deadline fired (the agent never answered), so the
    /// caller kills the process tree instead of waiting.
    pub timed_out: bool,
}

impl AcpError {
    pub fn new(kind: AcpErrorKind, message: impl Into<String>) -> Self {
        Self { kind, message: message.into(), code: None, timed_out: false }
    }

    pub fn died(message: impl Into<String>) -> Self {
        Self::new(AcpErrorKind::Died, message)
    }

    pub fn other(message: impl Into<String>) -> Self {
        Self::new(AcpErrorKind::Other, message)
    }

    pub fn timeout(what: &str, after: std::time::Duration) -> Self {
        let mut e = Self::other(format!("{what} timed out after {}s", after.as_secs_f32()));
        e.timed_out = true;
        e
    }

    /// Classify an error object the agent sent back.
    pub fn from_rpc(err: &RpcError) -> Self {
        Self {
            kind: classify(err.code, &err.message),
            message: err.message.clone(),
            code: Some(err.code),
            timed_out: false,
        }
    }
}

/// Text first for a quota, then the codes, then transient wording: agy puts a
/// quota failure in a plain `-32000`-style error, so the code alone would read
/// it as "sign in". The quota wording is UNVERIFIED on the wire (todo pc-2012
/// round S1g records the first real one).
pub fn classify(code: i64, message: &str) -> AcpErrorKind {
    let lower = message.to_lowercase();
    if is_usage_limit(&lower) {
        return AcpErrorKind::UsageLimit { reset: reset_text(message) };
    }
    match code {
        CODE_AUTH_REQUIRED => return AcpErrorKind::AuthRequired,
        CODE_FOREIGN_CONVERSATION => return AcpErrorKind::ForeignConversation,
        _ => {}
    }
    if is_transient(&lower) {
        return AcpErrorKind::Transient;
    }
    AcpErrorKind::Other
}

fn is_usage_limit(lower: &str) -> bool {
    ["quota", "rate limit", "rate-limit", "usage limit", "resource exhausted", "resource_exhausted", "too many requests"]
        .iter()
        .any(|w| lower.contains(w))
}

fn is_transient(lower: &str) -> bool {
    [
        "unavailable",
        "overloaded",
        "timeout",
        "timed out",
        "deadline exceeded",
        "connection reset",
        "connection refused",
        "connection closed",
        "econnreset",
        "network",
        "temporarily",
        "try again",
    ]
    .iter()
    .any(|w| lower.contains(w))
}

/// The text after "reset"/"resets" (`resets in 3h 20m`, `reset at 14:00`),
/// trimmed to the end of the sentence.
fn reset_text(message: &str) -> Option<String> {
    let lower = message.to_lowercase();
    let at = lower.find("reset")?;
    let tail = message.get(at..)?;
    let tail = tail.trim_start_matches(|c: char| c.is_alphabetic());
    let tail = tail.trim_start_matches([' ', ':']);
    let tail = tail.split(['.', '\n']).next().unwrap_or("").trim();
    (!tail.is_empty()).then(|| tail.to_string())
}
