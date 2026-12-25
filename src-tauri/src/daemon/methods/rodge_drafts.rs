//! The Feed draft card's door to rodge's drafts: a list of pointer rows, one draft's
//! text read live, and an edit that goes through rodge's `update_draft`. Drafts
//! live in rodge and their text in the person's Gmail Drafts; nothing here is
//! cached or written to a file. Same address pinning and sign-in as the triage
//! link (`triage_link::client`), but driven by Joe's click, so it needs only the
//! kill switch to be off, not the poll's `enabled`. Desktop pipe only: no row in
//! `TRANSPORT_TABLE`, so a phone or peer machine cannot read draft text through it.
//! See the last section of docs/architecture/triage-link.md.

use crate::daemon::rpc::{parse_params, Router, RpcError};
use crate::daemon::state::DaemonState;
use crate::daemon::triage_link::client::{call_tool, FetchError};
use crate::daemon::triage_link::draft_digest;
use crate::types::{RodgeDraftDetail, RodgeDraftFile, RodgeDraftPointer};
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::Arc;

/// A draft's text is far under this; a longer string is not one.
const MAX_TEXT_CHARS: usize = 200_000;
/// A formatted body runs a few times its text; past this the panel shows the text instead.
const MAX_HTML_CHARS: usize = 400_000;
const MAX_FIELD_CHARS: usize = 2_000;
const MAX_ROWS: usize = 200;

fn text_of(v: &Value, key: &str, max: usize) -> Option<String> {
    let s = v.get(key)?.as_str()?;
    (s.chars().count() <= max).then(|| s.to_string())
}

fn opt_text_of(v: &Value, key: &str, max: usize) -> Option<Option<String>> {
    match v.get(key) {
        None | Some(Value::Null) => Some(None),
        Some(_) => text_of(v, key, max).map(Some),
    }
}

/// rodge's own draft id: a uuid. Anything else is dropped, so it never reaches a later call.
fn id_of(v: &Value) -> Option<String> {
    let id = text_of(v, "id", 36)?;
    (id.len() == 36 && id.chars().all(|c| c.is_ascii_hexdigit() || c == '-')).then_some(id)
}

fn kind_of(v: &Value) -> Option<String> {
    let k = text_of(v, "kind", 8)?;
    matches!(k.as_str(), "reply" | "new").then_some(k)
}

fn list_of(v: &Value, key: &str) -> Option<Vec<String>> {
    let arr = v.get(key)?.as_array()?;
    if arr.len() > 100 {
        return None;
    }
    arr.iter().map(|x| x.as_str().filter(|s| s.chars().count() <= MAX_FIELD_CHARS).map(str::to_string)).collect()
}

fn parse_pointer(v: &Value) -> Option<RodgeDraftPointer> {
    Some(RodgeDraftPointer {
        id: id_of(v)?,
        kind: kind_of(v)?,
        inbox: text_of(v, "inbox", MAX_FIELD_CHARS)?,
        created_at: text_of(v, "createdAt", 64)?,
        subject: opt_text_of(v, "subject", MAX_FIELD_CHARS)?,
        sender: opt_text_of(v, "sender", MAX_FIELD_CHARS)?,
    })
}

/// A bad row is dropped; a wrong shape fails the call.
pub(crate) fn parse_list(answer: &Value) -> Result<Vec<RodgeDraftPointer>, &'static str> {
    let rows = answer.get("drafts").and_then(Value::as_array).ok_or("no drafts list")?;
    Ok(rows.iter().take(MAX_ROWS).filter_map(parse_pointer).collect())
}

fn files_of(v: &Value) -> Option<Vec<RodgeDraftFile>> {
    let arr = v.get("attachments")?.as_array()?;
    if arr.len() > 100 {
        return None;
    }
    arr.iter().map(|f| Some(RodgeDraftFile { id: text_of(f, "id", MAX_FIELD_CHARS)?, filename: text_of(f, "filename", MAX_FIELD_CHARS)? })).collect()
}

pub(crate) fn parse_detail(answer: &Value) -> Result<RodgeDraftDetail, &'static str> {
    (|| {
        let to = list_of(answer, "to")?;
        let cc = list_of(answer, "cc")?;
        let subject = opt_text_of(answer, "subject", MAX_FIELD_CHARS)?.unwrap_or_default();
        let text = text_of(answer, "text", MAX_TEXT_CHARS)?;
        let attachments = files_of(answer)?;
        // The fingerprint is taken here, from the very values handed to the panel, so what the confirm step
        // shows and what a Send vouches for cannot differ.
        let files: Vec<(String, String)> = attachments.iter().map(|f| (f.id.clone(), f.filename.clone())).collect();
        let digest = draft_digest::digest(&draft_digest::Mail { to: &to, cc: &cc, subject: &subject, text: &text, files: &files });
        Some(RodgeDraftDetail {
            id: id_of(answer)?,
            kind: kind_of(answer)?,
            inbox: text_of(answer, "inbox", MAX_FIELD_CHARS)?,
            created_at: text_of(answer, "createdAt", 64)?,
            to,
            cc,
            subject,
            text,
            // Only a preview hangs on it, so a missing, oversized or odd value drops to the plain text instead of
            // failing the read. Not in the digest: rodge's own digest has no HTML, and a draft with one is lossy, never sent from here.
            body_html: answer
                .get("bodyHtml")
                .and_then(Value::as_str)
                .filter(|h| !h.trim().is_empty() && h.chars().count() <= MAX_HTML_CHARS)
                .map(str::to_string),
            lossy: answer.get("lossy")?.as_bool()?,
            attachments,
            digest,
        })
    })()
    .ok_or("not a draft")
}

/// What a failed call says to the panel: fixed sentences, nothing rodge wrote.
fn say(e: FetchError) -> RpcError {
    RpcError::internal(e.to_string())
}

/// The URL and bearer for one call, or why there is none.
async fn credentials(state: &DaemonState) -> Result<(String, String), FetchError> {
    // A dev or test daemon shares Joe's rodge sign-in and could rotate its refresh token under the real one.
    if !crate::daemon::instance::instance_suffix().is_empty() {
        return Err(FetchError::NoSignIn);
    }
    let settings = state.settings.snapshot().triage_link;
    if settings.kill_switch {
        return Err(FetchError::BadUrl("the rodge link is switched off"));
    }
    let url = crate::daemon::triage_link::client::check_url(&settings.rodge_url)?.to_string();
    let store = crate::daemon::mcp_oauth::store_path().ok_or(FetchError::NoSignIn)?;
    let token = crate::daemon::mcp_oauth::access_token(&store, &settings.rodge_url).await.ok_or(FetchError::NoSignIn)?;
    Ok((url, token))
}

pub(crate) async fn list_with(url: &str, token: &str) -> Result<Vec<RodgeDraftPointer>, FetchError> {
    let answer = call_tool(url, token, "list_drafts", json!({})).await?;
    parse_list(&answer).map_err(FetchError::Malformed)
}

pub(crate) async fn read_with(url: &str, token: &str, id: &str) -> Result<RodgeDraftDetail, FetchError> {
    let answer = call_tool(url, token, "read_draft", json!({ "draftId": id })).await?;
    parse_detail(&answer).map_err(FetchError::Malformed)
}

/// `update_draft` for the text and/or subject. rodge answers the new header fields, not the text, so the
/// panel reads the draft again afterwards.
pub(crate) async fn update_with(url: &str, token: &str, id: &str, text: Option<&str>, subject: Option<&str>) -> Result<(), FetchError> {
    let mut args = json!({ "draftId": id });
    if let Some(t) = text {
        args["text"] = json!(t);
    }
    if let Some(s) = subject {
        args["subject"] = json!(s);
    }
    call_tool(url, token, "update_draft", args).await.map(|_| ())
}

#[derive(Deserialize)]
struct IdParams {
    id: String,
}

#[derive(Deserialize)]
struct UpdateParams {
    id: String,
    #[serde(default)]
    text: Option<String>,
    #[serde(default)]
    subject: Option<String>,
}

fn checked_id(id: &str) -> Result<(), RpcError> {
    id_of(&json!({ "id": id })).map(|_| ()).ok_or_else(|| RpcError::invalid_params("not a draft id"))
}

pub fn register_rodge_drafts(router: &mut Router, state: Arc<DaemonState>) {
    {
        let state = state.clone();
        router.register("rodge_drafts_list", move |_params, _ctx| {
            let state = state.clone();
            async move {
                let (url, token) = credentials(&state).await.map_err(say)?;
                let rows = list_with(&url, &token).await.map_err(say)?;
                Ok(json!({ "drafts": rows }))
            }
        });
    }
    {
        let state = state.clone();
        router.register("rodge_draft_read", move |params, _ctx| {
            let state = state.clone();
            async move {
                let p: IdParams = parse_params(params)?;
                checked_id(&p.id)?;
                let (url, token) = credentials(&state).await.map_err(say)?;
                let draft = read_with(&url, &token, &p.id).await.map_err(say)?;
                serde_json::to_value(draft).map_err(|e| RpcError::internal(e.to_string()))
            }
        });
    }
    router.register("rodge_draft_update", move |params, _ctx| {
        let state = state.clone();
        async move {
            let p: UpdateParams = parse_params(params)?;
            checked_id(&p.id)?;
            if p.text.is_none() && p.subject.is_none() {
                return Err(RpcError::invalid_params("give a text or a subject"));
            }
            if p.subject.as_deref().is_some_and(|s| s.trim().is_empty() || s.chars().count() > MAX_FIELD_CHARS) {
                return Err(RpcError::invalid_params("the subject is empty or too long"));
            }
            if p.text.as_deref().is_some_and(|t| t.trim().is_empty() || t.chars().count() > MAX_TEXT_CHARS) {
                return Err(RpcError::invalid_params("the text is empty or too long"));
            }
            let (url, token) = credentials(&state).await.map_err(say)?;
            update_with(&url, &token, &p.id, p.text.as_deref(), p.subject.as_deref()).await.map_err(say)?;
            Ok(json!({ "ok": true }))
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    const ID: &str = "0b5c1f0e-6f0a-4f43-9a52-2c1d6b9e7a10";
    const TOKEN: &str = "tok-rodge-drafts-1";

    /// A loopback rodge that answers each tools/call with the next scripted structured result and records the requests.
    async fn fake(script: Vec<Value>) -> (String, Arc<Mutex<Vec<(String, Value)>>>) {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/mcp", l.local_addr().unwrap());
        let seen: Arc<Mutex<Vec<(String, Value)>>> = Arc::default();
        let script = Arc::new(Mutex::new(std::collections::VecDeque::from(script)));
        let (seen2, script2) = (seen.clone(), script);
        tokio::spawn(async move {
            loop {
                let (mut c, _) = l.accept().await.unwrap();
                let (seen, script) = (seen2.clone(), script2.clone());
                tokio::spawn(async move {
                    let mut data = Vec::new();
                    let mut buf = [0u8; 4096];
                    let text = loop {
                        let n = c.read(&mut buf).await.unwrap_or(0);
                        data.extend_from_slice(&buf[..n]);
                        let text = String::from_utf8_lossy(&data).to_string();
                        if let Some(i) = text.find("\r\n\r\n") {
                            let len = text[..i]
                                .lines()
                                .find_map(|l| l.to_ascii_lowercase().strip_prefix("content-length:").map(|v| v.trim().parse::<usize>().unwrap_or(0)))
                                .unwrap_or(0);
                            if data.len() >= i + 4 + len {
                                break text;
                            }
                        }
                        if n == 0 {
                            break text;
                        }
                    };
                    let auth = text
                        .lines()
                        .find(|l| l.to_ascii_lowercase().starts_with("authorization:"))
                        .map(|l| l.split_once(':').unwrap().1.trim().to_string())
                        .unwrap_or_default();
                    let body: Value = serde_json::from_str(text.split("\r\n\r\n").nth(1).unwrap_or("")).unwrap_or(Value::Null);
                    seen.lock().unwrap().push((auth, body));
                    let answer = script.lock().unwrap().pop_front().unwrap_or(Value::Null);
                    let out = json!({"jsonrpc": "2.0", "id": 1, "result": {"content": [{"type": "text", "text": answer.to_string()}], "structuredContent": answer}}).to_string();
                    let _ = c
                        .write_all(format!("HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{out}", out.len()).as_bytes())
                        .await;
                });
            }
        });
        (url, seen)
    }

    fn detail_json() -> Value {
        json!({"id": ID, "kind": "reply", "conversationId": null, "inbox": "joe@example.com", "createdAt": "2026-12-11T10:00:00.000Z",
               "to": ["marta@example.com"], "cc": [], "subject": "Re: Ponuda", "text": "<b>Pozdrav</b> & hvala", "lossy": false, "attachments": []})
    }

    #[tokio::test]
    async fn the_list_carries_pointers_and_never_a_draft_text() {
        let row = json!({"id": ID, "kind": "reply", "conversationId": ID, "inbox": "joe@example.com", "createdAt": "2026-12-11T10:00:00.000Z", "subject": "Ponuda", "sender": "Marta"});
        let new_mail = json!({"id": "11111111-2222-3333-4444-555555555555", "kind": "new", "conversationId": null, "inbox": "joe@example.com", "createdAt": "2026-12-11T09:00:00.000Z", "subject": null, "sender": null});
        let (url, seen) = fake(vec![json!({"drafts": [row, new_mail]})]).await;
        let rows = list_with(&url, TOKEN).await.unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!((rows[0].subject.as_deref(), rows[0].sender.as_deref()), (Some("Ponuda"), Some("Marta")));
        assert!(rows[1].subject.is_none());
        let calls = seen.lock().unwrap();
        assert_eq!(calls[0].0, format!("Bearer {TOKEN}"));
        assert_eq!(calls[0].1["params"]["name"], "list_drafts");
    }

    #[tokio::test]
    async fn an_opened_draft_is_read_by_id_and_its_text_comes_back_untouched() {
        let (url, seen) = fake(vec![detail_json()]).await;
        let d = read_with(&url, TOKEN, ID).await.unwrap();
        assert_eq!(d.text, "<b>Pozdrav</b> & hvala");
        assert_eq!(d.to, vec!["marta@example.com"]);
        let calls = seen.lock().unwrap();
        assert_eq!((calls[0].1["params"]["name"].as_str(), calls[0].1["params"]["arguments"]["draftId"].as_str()), (Some("read_draft"), Some(ID)));
    }

    #[tokio::test]
    async fn an_edit_goes_through_update_draft_with_only_what_was_given() {
        let (url, seen) = fake(vec![json!({"draftId": ID, "sent": false})]).await;
        update_with(&url, TOKEN, ID, Some("Novi tekst"), None).await.unwrap();
        let args = seen.lock().unwrap()[0].1["params"]["arguments"].clone();
        assert_eq!(args, json!({"draftId": ID, "text": "Novi tekst"}));
        assert_eq!(seen.lock().unwrap()[0].1["params"]["name"], "update_draft");
    }

    #[test]
    fn a_bad_row_is_dropped_and_a_wrong_shape_or_id_is_refused() {
        let good = json!({"id": ID, "kind": "new", "inbox": "a@b.c", "createdAt": "t", "subject": null, "sender": null});
        let bad_id = json!({"id": "../../etc", "kind": "new", "inbox": "a@b.c", "createdAt": "t"});
        let bad_kind = json!({"id": ID, "kind": "other", "inbox": "a@b.c", "createdAt": "t"});
        assert_eq!(parse_list(&json!({"drafts": [good, bad_id, bad_kind]})).unwrap().len(), 1);
        assert!(parse_list(&json!({"rows": []})).is_err());
        let mut d = detail_json();
        d["lossy"] = json!("no");
        assert!(parse_detail(&d).is_err());
        assert!(checked_id("not-an-id").is_err());
        assert!(checked_id(ID).is_ok());
    }

    #[test]
    fn an_opened_draft_carries_its_file_names_and_the_digest_of_exactly_what_it_shows() {
        let mut d = detail_json();
        d["attachments"] = json!([{"id": "att-1", "filename": "ponuda.pdf", "mimeType": "application/pdf", "size": 10}]);
        let one = parse_detail(&d).unwrap();
        assert_eq!(one.attachments, vec![RodgeDraftFile { id: "att-1".into(), filename: "ponuda.pdf".into() }]);
        assert_eq!(one.digest.len(), 64);
        let same = parse_detail(&d).unwrap();
        assert_eq!(one.digest, same.digest);
        // Any word of the mail the confirm step shows changes the digest.
        for (key, value) in [("text", json!("Drugi tekst")), ("subject", json!("Re: Druga")), ("to", json!(["netko@example.com"])), ("cc", json!(["tomo@example.com"])), ("attachments", json!([]))] {
            let mut other = d.clone();
            other[key] = value;
            assert_ne!(parse_detail(&other).unwrap().digest, one.digest, "{key}");
        }
        d["attachments"] = json!([{"filename": "no-id.pdf"}]);
        assert!(parse_detail(&d).is_err());
    }

    #[test]
    fn an_html_body_rides_along_untouched_and_a_missing_or_oversized_one_falls_back_to_the_text() {
        // A rodge too old to send one: no field, and the read still works.
        let plain = parse_detail(&detail_json()).unwrap();
        assert_eq!(plain.body_html, None);
        assert!(serde_json::to_value(&plain).unwrap().get("body_html").is_none());
        let mut d = detail_json();
        d["bodyHtml"] = json!("<div><b>Pozdrav</b> <img src=x onerror=alert(1)></div>");
        let formatted = parse_detail(&d).unwrap();
        // Passed as is: the panel sanitizes it and draws it sandboxed, the daemon never edits markup.
        assert_eq!(formatted.body_html.as_deref(), Some("<div><b>Pozdrav</b> <img src=x onerror=alert(1)></div>"));
        // The HTML is not part of what a Send vouches for.
        assert_eq!(formatted.digest, plain.digest);
        for odd in [json!(null), json!(7), json!("   "), json!("x".repeat(MAX_HTML_CHARS + 1))] {
            let mut d = detail_json();
            d["bodyHtml"] = odd;
            assert_eq!(parse_detail(&d).unwrap().body_html, None);
        }
    }

    #[tokio::test]
    async fn a_non_loopback_address_is_refused_before_any_request() {
        let e = list_with("http://example.com/mcp", TOKEN).await.unwrap_err();
        assert!(matches!(e, FetchError::BadUrl(_)));
    }
}
