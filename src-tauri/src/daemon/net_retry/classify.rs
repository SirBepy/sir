//! Which turn errors are a transport blip worth retrying. The CLI ends a turn it
//! could not run with a `result` line whose `is_error` is true and whose `result`
//! text is the error ("API Error: Can't reach the API server - check your internet
//! or DNS (ENOTFOUND)", "API Error: 529 ..."). Only an error that says the
//! connection or the server failed counts: an auth, billing, 4xx, usage-limit or
//! content error would fail the same way again, and a usage limit already has its
//! own resume (`daemon::rate_limit`).

/// Longest error text kept for the card and the log.
const MAX_ERROR_CHARS: usize = 300;

/// What a retry would not fix. Checked before [`TRANSIENT`], so a 500 whose body
/// names an auth failure is not retried.
const PERMANENT: &[&str] = &[
    "authentication",
    "invalid api key",
    "/login",
    "credit balance",
    "billing",
    "hit your limit",
    "usage limit",
    "rate limit",
    "rate_limit",
    "too many requests",
    "permission",
    "invalid_request",
    "prompt is too long",
    "context window",
    // Not "refus": it would swallow ECONNREFUSED.
    "refusal",
    "model refused",
    "usage policy",
    "content policy",
    "not_found",
    "organization",
    "has been disabled",
];

/// Words of a connection or server failure.
const TRANSIENT: &[&str] = &[
    "enotfound",
    "econnreset",
    "econnrefused",
    "econnaborted",
    "etimedout",
    "eai_again",
    "enetunreach",
    "ehostunreach",
    "epipe",
    "can't reach the api server",
    "cannot reach the api server",
    "unable to connect",
    "connection error",
    "connection reset",
    "connection closed",
    "connection refused",
    "socket hang up",
    "fetch failed",
    "network error",
    "network is unreachable",
    "timed out",
    "timeout",
    "overloaded",
    "internal server error",
    "bad gateway",
    "service unavailable",
    "gateway timeout",
    "temporarily unavailable",
    "api_error",
];

/// The HTTP status the error line leads with ("API Error: 529 ..."), if any.
fn status_of(lower: &str) -> Option<u16> {
    let after = &lower[lower.find("api error")? + "api error".len()..];
    // "API Error: 529", "API Error (529)" and "API Error: status 529" all lead with the code.
    let digits: String = after
        .trim_start_matches(|c: char| c == ':' || c == '(' || c.is_whitespace())
        .trim_start_matches("status code ")
        .trim_start_matches("status ")
        .chars()
        .take_while(char::is_ascii_digit)
        .collect();
    if digits.len() == 3 { digits.parse().ok() } else { None }
}

/// Whether `text` (the `result` of an error turn) is a transport or server blip.
pub(crate) fn is_transient(text: &str) -> bool {
    // The CLI writes the dash and the apostrophe as typographic characters on some builds.
    let lower = text.to_lowercase().replace(['\u{2019}', '\u{2018}'], "'");
    if PERMANENT.iter().any(|w| lower.contains(w)) {
        return false;
    }
    match status_of(&lower) {
        Some(500..=599) | Some(408) => return true,
        Some(_) => return false,
        None => {}
    }
    TRANSIENT.iter().any(|w| lower.contains(w))
}

/// The error text of a turn that ended on a transient error (clipped for the marker);
/// `None` for a turn that ended well or on any other error. `end` is the CCP end of the
/// turn, so no raw line is read.
pub(crate) fn transient_from_turn_end(end: &crate::chat_core::ext::TurnEnd) -> Option<String> {
    if !end.is_error {
        return None;
    }
    let text = end.result_text.trim();
    is_transient(text).then(|| clip(text))
}

/// The same read off a raw stream-json `line`: the oracle `transient_from_turn_end` is
/// compared with (`chat_core` golden tests), and what the tests of the retry loop feed.
/// The substring test keeps a JSON parse off the other stdout lines, and the parsed fields decide.
#[cfg(test)]
pub(crate) fn transient_from_result_line(line: &[u8]) -> Option<String> {
    const FLAG: &[u8] = b"\"is_error\":true";
    const FLAG_SPACED: &[u8] = b"\"is_error\": true";
    if !line.windows(FLAG.len()).any(|w| w == FLAG) && !line.windows(FLAG_SPACED.len()).any(|w| w == FLAG_SPACED) {
        return None;
    }
    let v: serde_json::Value = serde_json::from_slice(line).ok()?;
    if v.get("type")?.as_str()? != "result" || !v.get("is_error")?.as_bool()? {
        return None;
    }
    let text = v.get("result")?.as_str()?.trim();
    if !is_transient(text) {
        return None;
    }
    Some(clip(text))
}

pub(crate) fn clip(text: &str) -> String {
    let flat = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut out: String = flat.chars().take(MAX_ERROR_CHARS).collect();
    if flat.chars().count() > MAX_ERROR_CHARS {
        out.push_str("...");
    }
    out
}
