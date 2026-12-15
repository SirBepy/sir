//! Send one saved rodge draft from its Feed draft card. The card holds the mail 30 seconds after Joe's confirm
//! (so an Undo is possible), then calls `rodge_draft_send`, which POSTs `/send/drafts/:id` to rodge with the
//! SEND KEY and the digest of the mail Joe was shown. The key is rodge's own credential for this one act: it
//! is made in rodge's settings, pasted here once and kept in `<data_dir>/rodge-send-key.json`. It is never
//! an MCP token, never in `settings.json`, never logged, and never returned to the webview (the state call
//! answers only whether one is stored). No chat, MCP tool or phone can reach any of these methods: desktop
//! pipe only, no row in `TRANSPORT_TABLE`. Same loopback pinning as every other call to rodge
//! (`triage_link::client::pinned_client`). See the Send section of docs/architecture/triage-link.md.

use crate::daemon::rpc::{parse_params, Router, RpcError};
use crate::daemon::state::DaemonState;
use crate::daemon::triage_link::client::{check_url, pinned_client, FetchError};
use serde::Deserialize;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::Arc;

/// rodge's own key is 43 base64url characters; this only keeps a paste of the wrong thing out of the file.
const KEY_MIN: usize = 20;
const KEY_MAX: usize = 200;
const MAX_ANSWER_BYTES: usize = 4096;

fn key_path() -> Option<PathBuf> {
    crate::settings::paths::data_dir().ok().map(|d| d.join("rodge-send-key.json"))
}

fn valid_key(key: &str) -> bool {
    (KEY_MIN..=KEY_MAX).contains(&key.len()) && key.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn load_key(path: &std::path::Path) -> Option<String> {
    let text = std::fs::read_to_string(path).ok()?;
    let key = serde_json::from_str::<Value>(&text).ok()?.get("key")?.as_str()?.to_string();
    valid_key(&key).then_some(key)
}

fn store_key(path: &std::path::Path, key: &str) -> Result<(), RpcError> {
    crate::util::write_json_atomic(path, &json!({ "key": key }).to_string()).map_err(|_| RpcError::internal("the send key could not be saved"))?;
    // Joe's account only: the key can send his mail. (Windows keeps the data folder to his profile already.)
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

/// Why a send did not go out. Display is a fixed sentence: nothing rodge wrote reaches the panel or a log.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum SendError {
    NoKey,
    /// 401: not a live send key (revoked, replaced, expired, or the connection is switched off in rodge).
    BadKey,
    Changed,
    Lossy,
    Busy,
    Gone,
    Limit,
    Refused,
    MailDown,
    /// The request went out and no usable answer came back: the mail may have left.
    MaybeSent,
    /// Nothing was sent: the address was refused or the connection never opened.
    Local(FetchError),
    Status(u16),
}

impl std::fmt::Display for SendError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::NoKey => write!(f, "no send key yet, paste one first"),
            Self::BadKey => write!(f, "rodge does not accept this send key any more, make a new one in rodge's settings. Nothing was sent."),
            Self::Changed => write!(f, "the draft changed after you opened it. Nothing was sent, open it again to review."),
            Self::Lossy => write!(f, "this draft has formatting only rodge's own screen can send. Nothing was sent."),
            Self::Busy => write!(f, "rodge is busy with this draft, or the connection is switched off in rodge. Nothing was sent."),
            Self::Gone => write!(f, "rodge no longer has this draft waiting. Nothing was sent."),
            Self::Limit => write!(f, "the send limit of 20 an hour is reached. Nothing was sent."),
            Self::Refused => write!(f, "rodge refused this mail. Nothing was sent."),
            Self::MailDown => write!(f, "Gmail could not be reached. Nothing was sent."),
            Self::MaybeSent => write!(f, "rodge gave no clear answer. The mail may have been sent: check your Gmail Sent folder before trying again."),
            Self::Local(e) => write!(f, "{e}. Nothing was sent."),
            Self::Status(s) => write!(f, "rodge answered HTTP {s}. Nothing was sent."),
        }
    }
}

/// rodge's `error` code out of a refusal body, only if it is one this app knows.
fn code_of(body: &[u8]) -> Option<&'static str> {
    let code = serde_json::from_slice::<Value>(body).ok()?.get("error")?.as_str()?.to_string();
    ["send_changed", "lossy_draft", "conflict", "not_found", "send_limit", "invalid_request", "mail_unavailable", "send_maybe_sent", "unauthenticated"]
        .into_iter()
        .find(|c| *c == code)
}

fn refusal(status: u16, body: &[u8]) -> SendError {
    match (status, code_of(body)) {
        (401, _) => SendError::BadKey,
        (409, Some("send_changed")) => SendError::Changed,
        (409, Some("lossy_draft")) => SendError::Lossy,
        (409, _) => SendError::Busy,
        (404, _) => SendError::Gone,
        (429, _) => SendError::Limit,
        (400, _) => SendError::Refused,
        // Only rodge's own coded "Gmail could not be asked" promises nothing left. Any other server error (a proxy's 502,
        // a 500 or 504 on a slow Gmail send) leaves open whether the mail went.
        (502, Some("mail_unavailable")) => SendError::MailDown,
        (s, _) if s >= 500 => SendError::MaybeSent,
        (s, _) => SendError::Status(s),
    }
}

/// `POST /send/drafts/:id` on rodge's origin. `Ok(true)` when rodge answered that this draft was already
/// sent before (nothing went out now), `Ok(false)` for a send that just happened.
pub(crate) async fn send_with(rodge_url: &str, key: &str, id: &str, digest: &str) -> Result<bool, SendError> {
    let mut u = check_url(rodge_url).map_err(SendError::Local)?;
    u.set_path(&format!("/send/drafts/{id}"));
    u.set_query(None);
    u.set_fragment(None);
    let client = pinned_client(&u).await.map_err(SendError::Local)?;
    let mut res = client
        .post(u)
        .bearer_auth(key)
        .header("content-type", "application/json")
        .body(json!({ "digest": digest }).to_string())
        .send()
        .await
        .map_err(|e| if e.is_connect() { SendError::Local(FetchError::Unreachable) } else { SendError::MaybeSent })?;
    let status = res.status().as_u16();
    let mut bytes = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(|_| SendError::MaybeSent)? {
        if bytes.len() + chunk.len() > MAX_ANSWER_BYTES {
            return Err(if status == 200 || status >= 500 { SendError::MaybeSent } else { refusal(status, b"") });
        }
        bytes.extend_from_slice(&chunk);
    }
    if status != 200 {
        return Err(refusal(status, &bytes));
    }
    let answer: Value = serde_json::from_slice(&bytes).map_err(|_| SendError::MaybeSent)?;
    if answer.get("sent").and_then(Value::as_bool) != Some(true) {
        return Err(SendError::MaybeSent);
    }
    Ok(answer.get("alreadySent").and_then(Value::as_bool).unwrap_or(false))
}

/// The URL for a send, or why there is none. A dev or test daemon never sends from Joe's real key.
fn target(state: &DaemonState) -> Result<String, SendError> {
    if !crate::daemon::instance::instance_suffix().is_empty() {
        return Err(SendError::Local(FetchError::NoSignIn));
    }
    let settings = state.settings.snapshot().triage_link;
    if settings.kill_switch {
        return Err(SendError::Local(FetchError::BadUrl("the rodge link is switched off")));
    }
    Ok(settings.rodge_url)
}

#[derive(Deserialize)]
struct SendParams {
    id: String,
    digest: String,
}

#[derive(Deserialize)]
struct KeyParams {
    key: String,
}

fn is_digest(d: &str) -> bool {
    d.len() == 64 && d.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

pub fn register_rodge_send(router: &mut Router, state: Arc<DaemonState>) {
    router.register("rodge_send_key_state", move |_params, _ctx| async move {
        Ok(json!({ "present": key_path().and_then(|p| load_key(&p)).is_some() }))
    });
    router.register("rodge_send_key_set", move |params, _ctx| async move {
        let p: KeyParams = parse_params(params)?;
        let key = p.key.trim();
        if !valid_key(key) {
            return Err(RpcError::invalid_params("that is not a send key"));
        }
        let path = key_path().ok_or_else(|| RpcError::internal("the send key could not be saved"))?;
        store_key(&path, key)?;
        Ok(json!({ "present": true }))
    });
    router.register("rodge_send_key_clear", move |_params, _ctx| async move {
        if let Some(path) = key_path() {
            if path.exists() && std::fs::remove_file(&path).is_err() {
                return Err(RpcError::internal("the send key could not be removed"));
            }
        }
        Ok(json!({ "present": false }))
    });
    router.register("rodge_draft_send", move |params, _ctx| {
        let state = state.clone();
        async move {
            let p: SendParams = parse_params(params)?;
            if !is_digest(&p.digest) {
                return Err(RpcError::invalid_params("not a mail digest"));
            }
            if p.id.len() != 36 || !p.id.chars().all(|c| c.is_ascii_hexdigit() || c == '-') {
                return Err(RpcError::invalid_params("not a draft id"));
            }
            let url = target(&state).map_err(|e| RpcError::internal(e.to_string()))?;
            let key = key_path().and_then(|p| load_key(&p)).ok_or_else(|| RpcError::internal(SendError::NoKey.to_string()))?;
            let already = send_with(&url, &key, &p.id, &p.digest).await.map_err(|e| RpcError::internal(e.to_string()))?;
            Ok(json!({ "sent": true, "already_sent": already }))
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    const ID: &str = "0b5c1f0e-6f0a-4f43-9a52-2c1d6b9e7a10";
    const KEY: &str = "k3y-for-the-send-test_abcdefghijklmnop";
    const DIGEST: &str = "baab7428825d9dca114dcade62482fb3b87a2b39026a2b24b21989b74ee0ed91";

    /// A loopback rodge answering every request with `(status, body)` and recording `(request line, authorization, body)`.
    async fn fake(status: u16, body: &'static str) -> (String, Arc<Mutex<Vec<(String, String, String)>>>) {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/mcp", l.local_addr().unwrap());
        let seen: Arc<Mutex<Vec<(String, String, String)>>> = Arc::default();
        let seen2 = seen.clone();
        tokio::spawn(async move {
            loop {
                let (mut c, _) = l.accept().await.unwrap();
                let seen = seen2.clone();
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
                    let line = text.lines().next().unwrap_or("").to_string();
                    let auth = text.lines().find(|l| l.to_ascii_lowercase().starts_with("authorization:")).map(|l| l.split_once(':').unwrap().1.trim().to_string()).unwrap_or_default();
                    seen.lock().unwrap().push((line, auth, text.split("\r\n\r\n").nth(1).unwrap_or("").to_string()));
                    let _ = c
                        .write_all(format!("HTTP/1.1 {status} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len()).as_bytes())
                        .await;
                });
            }
        });
        (url, seen)
    }

    #[tokio::test]
    async fn a_send_posts_the_digest_with_the_key_to_the_draft_route_and_never_the_text() {
        let (url, seen) = fake(200, r#"{"sent":true,"alreadySent":false}"#).await;
        assert_eq!(send_with(&url, KEY, ID, DIGEST).await, Ok(false));
        let calls = seen.lock().unwrap();
        assert_eq!(calls[0].0, format!("POST /send/drafts/{ID} HTTP/1.1"));
        assert_eq!(calls[0].1, format!("Bearer {KEY}"));
        assert_eq!(serde_json::from_str::<Value>(&calls[0].2).unwrap(), json!({ "digest": DIGEST }));
    }

    #[tokio::test]
    async fn a_draft_sent_before_is_reported_as_already_sent() {
        let (url, _) = fake(200, r#"{"sent":true,"alreadySent":true}"#).await;
        assert_eq!(send_with(&url, KEY, ID, DIGEST).await, Ok(true));
    }

    #[tokio::test]
    async fn each_refusal_is_a_fixed_sentence_that_says_whether_the_mail_may_have_left() {
        for (status, body, want) in [
            (401, r#"{"error":"unauthenticated"}"#, SendError::BadKey),
            (409, r#"{"error":"send_changed"}"#, SendError::Changed),
            (409, r#"{"error":"lossy_draft"}"#, SendError::Lossy),
            (409, r#"{"error":"conflict"}"#, SendError::Busy),
            (404, r#"{"error":"not_found"}"#, SendError::Gone),
            (429, r#"{"error":"send_limit"}"#, SendError::Limit),
            (400, r#"{"error":"invalid_request"}"#, SendError::Refused),
            (502, r#"{"error":"mail_unavailable"}"#, SendError::MailDown),
            (502, r#"{"error":"send_maybe_sent"}"#, SendError::MaybeSent),
            // A proxy's 502 or 504 and rodge's own 500 do not say the mail stayed.
            (502, "<html>Bad Gateway</html>", SendError::MaybeSent),
            (504, "", SendError::MaybeSent),
            (500, r#"{"error":"<script>secret-detail</script>"}"#, SendError::MaybeSent),
            (418, r#"{"error":"<script>secret-detail</script>"}"#, SendError::Status(418)),
        ] {
            let (url, _) = fake(status, body).await;
            let got = send_with(&url, KEY, ID, DIGEST).await.unwrap_err();
            assert_eq!(got, want, "{status} {body}");
            assert!(!got.to_string().contains("secret-detail"));
        }
        // Only a refusal that happened before Gmail was asked promises that nothing went out.
        assert!(!SendError::MaybeSent.to_string().contains("Nothing was sent"));
        assert!(SendError::Changed.to_string().contains("Nothing was sent"));
    }

    #[tokio::test]
    async fn a_200_without_sent_true_or_a_junk_body_is_treated_as_maybe_sent() {
        for body in [r#"{"sent":false}"#, "<html>", "{}"] {
            let (url, _) = fake(200, body).await;
            assert_eq!(send_with(&url, KEY, ID, DIGEST).await, Err(SendError::MaybeSent), "{body}");
        }
    }

    #[tokio::test]
    async fn a_non_loopback_address_gets_no_key_and_no_request() {
        let e = send_with("http://example.com/mcp", KEY, ID, DIGEST).await.unwrap_err();
        assert!(matches!(e, SendError::Local(FetchError::BadUrl(_))));
    }

    #[tokio::test]
    async fn a_closed_port_is_nothing_sent() {
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/mcp", l.local_addr().unwrap());
        drop(l);
        assert_eq!(send_with(&url, KEY, ID, DIGEST).await, Err(SendError::Local(FetchError::Unreachable)));
    }

    #[test]
    fn the_key_file_round_trips_and_a_wrong_paste_is_refused() {
        let dir = std::env::temp_dir().join(format!("cc-send-key-{}", std::process::id()));
        let path = dir.join("rodge-send-key.json");
        assert!(load_key(&path).is_none());
        store_key(&path, KEY).unwrap();
        assert_eq!(load_key(&path).as_deref(), Some(KEY));
        std::fs::write(&path, r#"{"key":"short"}"#).unwrap();
        assert!(load_key(&path).is_none());
        let _ = std::fs::remove_dir_all(&dir);
        for bad in ["", "short", "has space in it but is long enough to pass", &"x".repeat(201), "ünicode-key-long-enough-to-pass-xx"] {
            assert!(!valid_key(bad), "{bad}");
        }
        assert!(valid_key(KEY));
        assert!(is_digest(DIGEST) && !is_digest("ABC") && !is_digest(&"G".repeat(64)));
    }
}
