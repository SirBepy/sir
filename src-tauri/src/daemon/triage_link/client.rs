//! One `list_triage` call to rodge's MCP server, with Conductor's own sign-in.
//!
//! The bearer is the one Joe's Settings sign-in stored for exactly this URL
//! (`mcp_oauth::access_token`); this module never builds, logs or returns it.
//! It goes only to a loopback address, over a client that follows no redirect,
//! so it cannot be steered to another host. The answer is read under a size cap
//! and handed back as plain JSON for `model::parse_page` to check.

use serde_json::{json, Value};
use std::net::SocketAddr;
use std::time::Duration;

const CALL_TIMEOUT: Duration = Duration::from_secs(15);
/// A page of 200 ids is a few tens of kilobytes; anything near this is not one.
const MAX_BODY_BYTES: usize = 1 << 20;

/// Why a call produced no page. Display is a fixed sentence: nothing the
/// server wrote, and nothing about the request, reaches a log through it.
#[derive(Debug, PartialEq, Eq)]
pub enum FetchError {
    BadUrl(&'static str),
    /// No usable stored sign-in for the URL: Joe has to sign in to rodge in Settings.
    NoSignIn,
    Unreachable,
    Status(u16),
    Malformed(&'static str),
}

impl std::fmt::Display for FetchError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::BadUrl(why) => write!(f, "rodge address refused: {why}"),
            Self::NoSignIn => write!(f, "no sign-in for rodge, sign in to it in Settings"),
            Self::Unreachable => write!(f, "rodge is not reachable"),
            Self::Status(s) => write!(f, "rodge answered HTTP {s}"),
            Self::Malformed(why) => write!(f, "rodge's answer was refused: {why}"),
        }
    }
}

/// The URL if it is http(s) to a loopback host with no credentials in it.
pub fn check_url(url: &str) -> Result<reqwest::Url, FetchError> {
    let u: reqwest::Url = url.parse().map_err(|_| FetchError::BadUrl("not a URL"))?;
    if !matches!(u.scheme(), "http" | "https") {
        return Err(FetchError::BadUrl("must be http or https"));
    }
    if !u.username().is_empty() || u.password().is_some() {
        return Err(FetchError::BadUrl("must carry no credentials"));
    }
    match u.host() {
        Some(url::Host::Ipv4(ip)) if ip.is_loopback() => Ok(u),
        Some(url::Host::Ipv6(ip)) if ip.is_loopback() => Ok(u),
        Some(url::Host::Domain(d)) if d.eq_ignore_ascii_case("localhost") => Ok(u),
        _ => Err(FetchError::BadUrl("must be on this PC (localhost)")),
    }
}

/// Where `u` points right now, every address checked to be loopback. A name is
/// resolved here and the client is told the answer, so it cannot resolve again
/// to something else between this check and the connection.
async fn loopback_addrs(u: &reqwest::Url) -> Result<Vec<SocketAddr>, FetchError> {
    let host = u.host_str().ok_or(FetchError::BadUrl("no host"))?;
    let port = u.port_or_known_default().ok_or(FetchError::BadUrl("no port"))?;
    let addrs: Vec<SocketAddr> = tokio::net::lookup_host((host.trim_matches(|c| c == '[' || c == ']'), port))
        .await
        .map_err(|_| FetchError::Unreachable)?
        .collect();
    if addrs.is_empty() || addrs.iter().any(|a| !a.ip().is_loopback()) {
        return Err(FetchError::BadUrl("does not resolve to this PC"));
    }
    Ok(addrs)
}

/// The one client every bearer-carrying call to rodge goes through (the MCP calls here and the Send in
/// `methods/rodge_send.rs`): loopback-only addresses, no proxy, no redirect.
pub(crate) async fn pinned_client(u: &reqwest::Url) -> Result<reqwest::Client, FetchError> {
    let addrs = loopback_addrs(u).await?;
    let host = u.host_str().unwrap_or_default().to_string();
    reqwest::Client::builder()
        .timeout(CALL_TIMEOUT)
        // A system proxy would be handed the bearer and would defeat the address pinning below.
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .resolve_to_addrs(host.trim_matches(|c| c == '[' || c == ']'), &addrs)
        .build()
        .map_err(|_| FetchError::Unreachable)
}

/// The tool's own answer (`structuredContent`, else the JSON text block) out of
/// a JSON-RPC reply, which may arrive as one JSON body or as one SSE event.
fn tool_answer(content_type: &str, body: &[u8]) -> Result<Value, FetchError> {
    let text = std::str::from_utf8(body).map_err(|_| FetchError::Malformed("not text"))?;
    let rpc: Value = if content_type.contains("text/event-stream") {
        let data = text.lines().find_map(|l| l.strip_prefix("data:")).ok_or(FetchError::Malformed("no event"))?;
        serde_json::from_str(data.trim()).map_err(|_| FetchError::Malformed("not JSON"))?
    } else {
        serde_json::from_str(text).map_err(|_| FetchError::Malformed("not JSON"))?
    };
    let result = rpc.get("result").ok_or(FetchError::Malformed("no result"))?;
    if result.get("isError").and_then(Value::as_bool) == Some(true) {
        return Err(FetchError::Malformed("the tool refused the call"));
    }
    if let Some(s) = result.get("structuredContent").filter(|v| v.is_object()) {
        return Ok(s.clone());
    }
    let block = result.get("content").and_then(Value::as_array).and_then(|a| a.first()).and_then(|b| b.get("text")).and_then(Value::as_str);
    serde_json::from_str(block.ok_or(FetchError::Malformed("no content"))?).map_err(|_| FetchError::Malformed("content is not JSON"))
}

/// `list_triage(since, cursor, limit)`. `since` is an ISO instant Conductor made.
pub async fn list_triage(url: &str, token: &str, since: &str, cursor: Option<&str>, limit: u32) -> Result<Value, FetchError> {
    let mut arguments = json!({ "since": since, "limit": limit });
    if let Some(c) = cursor {
        arguments["cursor"] = json!(c);
    }
    call_tool(url, token, "list_triage", arguments).await
}

/// One MCP `tools/call` to rodge's loopback server, answered as the tool's own JSON. Shared by the
/// triage poll, the dives (`dive::brief`) and the Feed draft cards (`rodge_drafts`), so the address pinning
/// below is the one door. The caller checks the answer field by field: rodge is another program.
pub async fn call_tool(url: &str, token: &str, name: &str, arguments: Value) -> Result<Value, FetchError> {
    let body = json!({"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": name, "arguments": arguments}});
    let (content_type, bytes) = post_rpc(url, token, body.to_string()).await?;
    tool_answer(&content_type, &bytes)
}

/// One JSON-RPC POST to rodge: the body is sent as given, and the status,
/// content type and size are checked. Returns the content type and the raw body.
/// The dive proxy forwards a worker's request through here too, so the loopback
/// pinning and the no-redirect rule hold for it as well.
pub async fn post_rpc(url: &str, token: &str, body: String) -> Result<(String, Vec<u8>), FetchError> {
    let u = check_url(url)?;
    let client = pinned_client(&u).await?;
    let mut res = client
        .post(u)
        .bearer_auth(token)
        .header("content-type", "application/json")
        .header("accept", "application/json, text/event-stream")
        .body(body)
        .send()
        .await
        .map_err(|_| FetchError::Unreachable)?;
    let status = res.status();
    if status.as_u16() == 401 {
        return Err(FetchError::NoSignIn);
    }
    if !status.is_success() {
        return Err(FetchError::Status(status.as_u16()));
    }
    let content_type = res.headers().get("content-type").and_then(|v| v.to_str().ok()).unwrap_or("").to_ascii_lowercase();
    let mut bytes = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(|_| FetchError::Unreachable)? {
        if bytes.len() + chunk.len() > MAX_BODY_BYTES {
            return Err(FetchError::Malformed("too large"));
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok((content_type, bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_loopback_http_address_without_credentials_passes() {
        for ok in ["http://localhost:5190/mcp", "http://127.0.0.1:5190/mcp", "https://LOCALHOST/mcp", "http://[::1]:5190/mcp"] {
            assert!(check_url(ok).is_ok(), "{ok}");
        }
        for bad in [
            "http://example.com/mcp",
            "http://192.168.1.5:5190/mcp",
            "http://0.0.0.0:5190/mcp",
            "http://localhost.evil.test/mcp",
            "http://user:pw@localhost:5190/mcp",
            "http://user@localhost:5190/mcp",
            "ftp://localhost/mcp",
            "file:///etc/passwd",
            "not a url",
            "",
        ] {
            assert!(check_url(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn the_answer_comes_from_structured_content_or_the_text_block_or_one_sse_event() {
        let page = r#"{"items":[],"nextCursor":null}"#;
        let structured = format!(r#"{{"jsonrpc":"2.0","id":1,"result":{{"content":[],"structuredContent":{page}}}}}"#);
        assert_eq!(tool_answer("application/json", structured.as_bytes()).unwrap(), serde_json::from_str::<Value>(page).unwrap());
        let text = json!({"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":page}]}}).to_string();
        assert!(tool_answer("application/json", text.as_bytes()).unwrap().get("items").is_some());
        let sse = format!("event: message\ndata: {structured}\n\n");
        assert!(tool_answer("text/event-stream", sse.as_bytes()).unwrap().get("items").is_some());
    }

    #[test]
    fn an_error_result_or_a_junk_body_is_refused_without_echoing_it() {
        let err = json!({"jsonrpc":"2.0","id":1,"result":{"isError":true,"content":[{"type":"text","text":"secret-detail"}]}}).to_string();
        for (ct, body) in [("application/json", err.as_str()), ("application/json", "<html>"), ("application/json", r#"{"error":{"code":-1}}"#), ("text/event-stream", "no data here")] {
            let e = tool_answer(ct, body.as_bytes()).unwrap_err();
            assert!(!e.to_string().contains("secret-detail") && !e.to_string().contains("<html>"), "{e}");
        }
    }
}
