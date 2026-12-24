//! Typed app-server errors. A caller branches on [`CodexErrorKind`], never on message text.

use crate::harness::acp::wire::RpcError;

/// JSON-RPC code the app-server answers with when its request queue is full and a retry will
/// work. UNVERIFIED until C4 (taken from the dialect's documentation).
pub const CODE_OVERLOADED: i64 = -32001;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CodexErrorKind {
    /// The server is busy or the network hiccuped; a retry can fix it.
    Transient,
    /// The process ended or its pipe closed; every pending request fails with this.
    Died,
    /// Our own deadline fired, so the caller kills the process tree.
    Timeout,
    /// Nobody is signed in with ChatGPT, or the sign-in is another kind: no thread opens. The
    /// message names what to do and never carries a credential.
    Auth,
    Other,
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{message}")]
pub struct CodexError {
    pub kind: CodexErrorKind,
    pub message: String,
    pub code: Option<i64>,
}

impl CodexError {
    pub fn new(kind: CodexErrorKind, message: impl Into<String>) -> Self {
        Self { kind, message: message.into(), code: None }
    }

    pub fn died(message: impl Into<String>) -> Self {
        Self::new(CodexErrorKind::Died, message)
    }

    pub fn other(message: impl Into<String>) -> Self {
        Self::new(CodexErrorKind::Other, message)
    }

    pub fn auth(message: impl Into<String>) -> Self {
        Self::new(CodexErrorKind::Auth, message)
    }

    pub fn timeout(what: &str, after: std::time::Duration) -> Self {
        Self::new(CodexErrorKind::Timeout, format!("{what} timed out after {}s", after.as_secs_f32()))
    }

    pub fn from_rpc(err: &RpcError) -> Self {
        let lower = err.message.to_lowercase();
        let transient = err.code == CODE_OVERLOADED || lower.contains("overloaded") || lower.contains("try again");
        Self {
            kind: if transient { CodexErrorKind::Transient } else { CodexErrorKind::Other },
            message: err.message.clone(),
            code: Some(err.code),
        }
    }
}
