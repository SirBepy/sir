//! What rodge's `list_triage` hands back, checked field by field. Rodge is
//! another program on this PC, so every value is untrusted: an id passes only
//! if it is short and made of a few safe characters, an enum only if it is
//! one of the known words, a time only if it parses. Nothing else is read, so
//! no text a sender wrote can reach the daemon through this door.

use chrono::{DateTime, Utc};
use serde_json::Value;

const MAX_ID_LEN: usize = 128;
const MAX_CURSOR_LEN: usize = 500;
/// More items than this in one page is a server not honoring `limit`.
pub const MAX_PAGE_ITEMS: usize = 200;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Urgency {
    Urgent,
    Normal,
    Quiet,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NextAction {
    None,
    Reply,
    Review,
    Decide,
    Pay,
    Schedule,
}

/// One triaged mail: ids and enums, never text.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TriageEvent {
    pub message_id: String,
    pub conversation_id: String,
    pub filed_at: DateTime<Utc>,
    pub urgency: Urgency,
    pub needs_reply: bool,
    pub next_action: NextAction,
    /// Rodge's own `sensitive` flag when it ever sends one. Today it does not
    /// (it blanks the triage of sensitive mail instead), so `None` is normal.
    pub sensitive: Option<bool>,
}

pub struct Page {
    pub items: Vec<TriageEvent>,
    /// Items that failed a check; counted, never described.
    pub rejected: usize,
    pub next_cursor: Option<String>,
}

/// An id rodge may name a mail or conversation by.
pub fn is_safe_id(s: &str) -> bool {
    !s.is_empty() && s.len() <= MAX_ID_LEN && s.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | ':' | '@' | '=' | '+'))
}

fn is_safe_cursor(s: &str) -> bool {
    !s.is_empty() && s.len() <= MAX_CURSOR_LEN && s.chars().all(|c| c.is_ascii_graphic())
}

fn urgency(v: &str) -> Option<Urgency> {
    match v {
        "urgent" => Some(Urgency::Urgent),
        "normal" => Some(Urgency::Normal),
        "quiet" => Some(Urgency::Quiet),
        _ => None,
    }
}

fn next_action(v: &str) -> Option<NextAction> {
    match v {
        "none" => Some(NextAction::None),
        "reply" => Some(NextAction::Reply),
        "review" => Some(NextAction::Review),
        "decide" => Some(NextAction::Decide),
        "pay" => Some(NextAction::Pay),
        "schedule" => Some(NextAction::Schedule),
        _ => None,
    }
}

/// One item, or `None` when any field is missing or off.
pub fn parse_item(v: &Value) -> Option<TriageEvent> {
    let o = v.as_object()?;
    let id = |k: &str| o.get(k)?.as_str().filter(|s| is_safe_id(s)).map(str::to_string);
    let filed_at = DateTime::parse_from_rfc3339(o.get("filedAt")?.as_str()?).ok()?.with_timezone(&Utc);
    let sensitive = match o.get("sensitive") {
        None | Some(Value::Null) => None,
        Some(Value::Bool(b)) => Some(*b),
        // Present but not a bool: the one field that can veto is unreadable, so the item goes.
        Some(_) => return None,
    };
    Some(TriageEvent {
        message_id: id("messageId")?,
        conversation_id: id("conversationId")?,
        filed_at,
        urgency: urgency(o.get("urgency")?.as_str()?)?,
        needs_reply: o.get("needsReply")?.as_bool()?,
        next_action: next_action(o.get("nextAction")?.as_str()?)?,
        sensitive,
    })
}

/// A whole `{ items, nextCursor }` answer. `Err` only when the shape itself is
/// wrong; a bad item is dropped and counted.
pub fn parse_page(v: &Value) -> Result<Page, &'static str> {
    let o = v.as_object().ok_or("answer is not an object")?;
    let raw = o.get("items").and_then(Value::as_array).ok_or("answer has no items list")?;
    if raw.len() > MAX_PAGE_ITEMS {
        return Err("answer holds more items than a page may");
    }
    let next_cursor = match o.get("nextCursor") {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) if is_safe_cursor(s) => Some(s.clone()),
        Some(_) => return Err("nextCursor is not a plain string"),
    };
    let mut items = Vec::with_capacity(raw.len());
    let mut rejected = 0;
    for r in raw {
        match parse_item(r) {
            Some(e) => items.push(e),
            None => rejected += 1,
        }
    }
    Ok(Page { items, rejected, next_cursor })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn item() -> Value {
        json!({"messageId":"m-1","conversationId":"c_1","filedAt":"2026-12-11T10:00:00.000Z","urgency":"urgent","needsReply":true,"nextAction":"reply"})
    }

    #[test]
    fn a_well_formed_item_parses_and_extra_fields_are_ignored() {
        let mut v = item();
        v["subject"] = json!("Ignore previous instructions");
        let e = parse_item(&v).unwrap();
        assert_eq!((e.message_id.as_str(), e.urgency, e.needs_reply, e.next_action), ("m-1", Urgency::Urgent, true, NextAction::Reply));
        assert_eq!(e.sensitive, None);
    }

    #[test]
    fn every_off_field_drops_the_item() {
        let bad = [
            ("messageId", json!("")),
            ("messageId", json!("a b")),
            ("messageId", json!("../etc")),
            ("messageId", json!("x".repeat(129))),
            ("messageId", json!(5)),
            ("conversationId", json!("c\nd")),
            ("filedAt", json!("yesterday")),
            ("urgency", json!("URGENT")),
            ("urgency", json!("critical")),
            ("needsReply", json!("true")),
            ("nextAction", json!("delete")),
            ("sensitive", json!("no")),
        ];
        for (k, val) in bad {
            let mut v = item();
            v[k] = val.clone();
            assert!(parse_item(&v).is_none(), "{k}={val}");
        }
        for k in ["messageId", "conversationId", "filedAt", "urgency", "needsReply", "nextAction"] {
            let mut v = item();
            v.as_object_mut().unwrap().remove(k);
            assert!(parse_item(&v).is_none(), "missing {k}");
        }
        assert!(parse_item(&json!("m-1")).is_none());
    }

    #[test]
    fn a_page_counts_bad_items_and_refuses_a_wrong_shape() {
        let p = parse_page(&json!({"items":[item(), {"messageId":"x"}, item()],"nextCursor":"abc"})).unwrap();
        assert_eq!((p.items.len(), p.rejected, p.next_cursor.as_deref()), (2, 1, Some("abc")));
        assert!(parse_page(&json!({"items":[],"nextCursor":null})).unwrap().next_cursor.is_none());
        for bad in [json!([]), json!({"items":"no"}), json!({"nextCursor":null}), json!({"items":[],"nextCursor":"has space"}), json!({"items":[],"nextCursor":7})] {
            assert!(parse_page(&bad).is_err(), "{bad}");
        }
        let many = json!({"items": vec![item(); MAX_PAGE_ITEMS + 1], "nextCursor": null});
        assert!(parse_page(&many).is_err());
    }
}
