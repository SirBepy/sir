//! What a Feed draft card shows of rodge's drafts. A pointer row carries what rodge
//! itself keeps; the text, recipients and subject of an opened draft are read live
//! from the person's Gmail Drafts through rodge and are never written to a file
//! here. See the last section of docs/architecture/triage-link.md.

use serde::{Deserialize, Serialize};

/// One row of the list: no draft text, only who it answers and where it waits.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq, ts_rs::TS)]
#[ts(export_to = "../../src/types/ipc.generated.ts")]
pub struct RodgeDraftPointer {
    pub id: String,
    /// `reply` or `new`.
    pub kind: String,
    /// The address of the inbox whose Drafts folder holds it.
    pub inbox: String,
    pub created_at: String,
    /// The conversation's subject for a reply; a new mail has none until opened.
    pub subject: Option<String>,
    pub sender: Option<String>,
}

/// A file on an opened draft: only its name is ever shown, never its bytes.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq, ts_rs::TS)]
#[ts(export_to = "../../src/types/ipc.generated.ts")]
pub struct RodgeDraftFile {
    pub id: String,
    pub filename: String,
}

/// One opened draft as Gmail holds it right now. Untrusted text: draw it as text only.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq, ts_rs::TS)]
#[ts(export_to = "../../src/types/ipc.generated.ts")]
pub struct RodgeDraftDetail {
    pub id: String,
    pub kind: String,
    pub inbox: String,
    pub created_at: String,
    pub to: Vec<String>,
    pub cc: Vec<String>,
    pub subject: String,
    pub text: String,
    /// The HTML body Gmail holds, when it holds one (a draft rodge wrote has none). Untrusted markup: the panel
    /// draws it only sanitized, inside a sandboxed iframe with no scripts and no network. Absent from a rodge too old
    /// to send it, so the panel falls back to `text`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub body_html: Option<String>,
    /// Gmail holds formatting a save would flatten: rodge refuses an edit then.
    pub lossy: bool,
    /// The draft's files in its order.
    pub attachments: Vec<RodgeDraftFile>,
    /// SHA-256 of exactly the recipients, subject, text and file names above (`triage_link::draft_digest`).
    /// A Send carries it back so rodge refuses when the draft is no longer this mail.
    pub digest: String,
}
