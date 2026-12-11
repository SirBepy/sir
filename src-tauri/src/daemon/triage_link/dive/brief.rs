//! rodge's dive-brief tools (`create_brief`, `list_briefs`, `set_brief_status`),
//! called with Conductor's own sign-in and read field by field like `model`:
//! an id passes only if it is short and made of safe characters, a status only
//! if it is a known word. Nothing a sender wrote is ever read from these.

use super::super::client::{call_tool, FetchError};
use super::super::model::is_safe_id;
use serde_json::{json, Value};

/// More briefs than this in one answer is a server not honoring `limit`.
const LIST_LIMIT: u32 = 20;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Brief {
    pub id: String,
    pub conversation_id: String,
    pub status: String,
}

const STATUSES: [&str; 5] = ["proposed", "approved", "running", "drafted", "dismissed"];

fn parse_brief(v: &Value) -> Option<Brief> {
    let id = v.get("id")?.as_str()?;
    let conversation_id = v.get("conversationId")?.as_str()?;
    let status = v.get("status")?.as_str()?;
    (is_safe_id(id) && is_safe_id(conversation_id) && STATUSES.contains(&status)).then(|| Brief { id: id.into(), conversation_id: conversation_id.into(), status: status.into() })
}

/// Asks rodge to make the brief of one conversation (it returns the one it already has).
pub async fn create(url: &str, token: &str, conversation_id: &str) -> Result<Brief, FetchError> {
    let v = call_tool(url, token, "create_brief", json!({ "conversationId": conversation_id })).await?;
    parse_brief(&v).ok_or(FetchError::Malformed("brief not understood"))
}

/// The approved briefs, oldest first. An item that fails a check is left out.
pub async fn list_approved(url: &str, token: &str) -> Result<Vec<Brief>, FetchError> {
    let v = call_tool(url, token, "list_briefs", json!({ "status": "approved", "limit": LIST_LIMIT })).await?;
    let items = v.get("briefs").and_then(Value::as_array).ok_or(FetchError::Malformed("no briefs list"))?;
    if items.len() > LIST_LIMIT as usize {
        return Err(FetchError::Malformed("too many briefs"));
    }
    Ok(items.iter().filter_map(parse_brief).filter(|b| b.status == "approved").collect())
}

/// Moves an approved brief on (`running`, `drafted` or `dismissed`). rodge refuses a move
/// the person has not allowed, which reads as an error here.
pub async fn set_status(url: &str, token: &str, brief_id: &str, status: &str) -> Result<(), FetchError> {
    debug_assert!(matches!(status, "running" | "drafted" | "dismissed"));
    let v = call_tool(url, token, "set_brief_status", json!({ "id": brief_id, "status": status })).await?;
    match parse_brief(&v) {
        Some(b) if b.status == status => Ok(()),
        _ => Err(FetchError::Malformed("brief not moved")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_brief_needs_safe_ids_and_a_known_status() {
        let ok = json!({"id": "b-1", "conversationId": "c-1", "status": "approved", "nextAction": "reply", "createdAt": "x"});
        assert_eq!(parse_brief(&ok).unwrap().status, "approved");
        for bad in [
            json!({"id": "b 1", "conversationId": "c", "status": "approved"}),
            json!({"id": "b", "conversationId": "c;rm", "status": "approved"}),
            json!({"id": "b", "conversationId": "c", "status": "sudo"}),
            json!({"id": "b", "conversationId": "c"}),
            json!({"id": 5, "conversationId": "c", "status": "approved"}),
        ] {
            assert!(parse_brief(&bad).is_none(), "{bad}");
        }
    }
}
