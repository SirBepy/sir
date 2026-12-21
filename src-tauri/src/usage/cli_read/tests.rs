use super::*;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

/// The reply Claude Code 2.1.334 gave on 2026-12-21 for a Max plan with no 5h
/// limit, cut to the fields the reader uses (the live one carries about thirty
/// more null promo fields, which the parser ignores).
const MAX_PLAN_REPLY: &str = r#"{"type":"control_response","response":{"subtype":"success","request_id":"cu1","response":{"session":{"total_cost_usd":0},"subscription_type":"max","rate_limits_available":true,"rate_limits":{"five_hour":null,"seven_day":{"utilization":23,"utilization_precise":22.5,"resets_at":"2026-12-26T11:00:00+00:00","limit_dollars":null},"seven_day_opus":null,"extra_usage":{"is_enabled":false,"monthly_limit":null,"used_credits":null,"utilization":null,"currency":null,"user_disabled":true},"limits":[{"kind":"weekly_all","group":"weekly","percent":23,"is_active":true},{"kind":"weekly_scoped","group":"weekly","percent":0,"is_active":false}]}}}}"#;

/// A plan that has a 5h limit and is using it.
const FIVE_HOUR_PLAN_REPLY: &str = r#"{"type":"control_response","response":{"subtype":"success","request_id":"cu1","response":{"rate_limits_available":true,"rate_limits":{"five_hour":{"utilization":61,"resets_at":"2026-12-21T17:00:00+00:00"},"seven_day":{"utilization":8,"resets_at":"2026-12-26T11:00:00+00:00"},"limits":[{"kind":"session","percent":61,"is_active":true}]}}}}"#;

/// What an account with no login (or an empty config dir) gets, measured live.
const NOT_SIGNED_IN_REPLY: &str = r#"{"type":"control_response","response":{"subtype":"success","request_id":"cu1","response":{"session":{"total_cost_usd":0},"subscription_type":null,"rate_limits_available":false,"rate_limits":null,"behaviors":null}}}"#;

fn read(line: &str) -> Result<UsageSnapshot, ReadError> {
    parse_reply(line).expect("the line is the reply")
}

#[test]
fn a_plan_with_no_five_hour_limit_reads_as_one_weekly_ring() {
    let snap = read(MAX_PLAN_REPLY).unwrap();
    assert!(!snap.five_hour_limited, "no `session` entry in limits means no 5h limit");
    assert_eq!(snap.seven_day.utilization, 23.0);
    assert_eq!(snap.seven_day.resets_at, "2026-12-26T11:00:00+00:00");
    assert_eq!(snap.account_id, None, "the scheduler stamps the account");
    assert!(!snap.extra_usage.unwrap().is_enabled);
}

#[test]
fn a_five_hour_plan_keeps_both_windows() {
    let snap = read(FIVE_HOUR_PLAN_REPLY).unwrap();
    assert!(snap.five_hour_limited);
    assert_eq!((snap.five_hour.utilization, snap.seven_day.utilization), (61.0, 8.0));
}

/// The one case that must never become a number: an account the CLI cannot
/// read limits for is unknown, not 0% and not full.
#[test]
fn an_account_with_no_plan_limits_is_unknown_not_zero() {
    assert_eq!(read(NOT_SIGNED_IN_REPLY), Err(ReadError::NotSignedIn));
}

#[test]
fn an_answer_with_no_windows_is_unknown_not_zero_percent() {
    let empty = FIVE_HOUR_PLAN_REPLY.replace(
        r#""five_hour":{"utilization":61,"resets_at":"2026-12-21T17:00:00+00:00"},"seven_day":{"utilization":8,"resets_at":"2026-12-26T11:00:00+00:00"},"#,
        "",
    );
    assert!(matches!(read(&empty), Err(ReadError::Unavailable(_))));
    let claims_limits_but_null = NOT_SIGNED_IN_REPLY.replace(r#""rate_limits_available":false"#, r#""rate_limits_available":true"#);
    assert!(matches!(read(&claims_limits_but_null), Err(ReadError::Unavailable(_))));
}

#[test]
fn a_reshaped_answer_is_unknown() {
    let reshaped = MAX_PLAN_REPLY.replace(r#""seven_day":{"utilization":23,"#, r#""seven_day":{"utilization":"lots","#);
    assert!(matches!(read(&reshaped), Err(ReadError::Unavailable(_))));
    let refused = r#"{"type":"control_response","response":{"subtype":"error","request_id":"cu1","error":"unknown subtype"}}"#;
    assert!(matches!(read(refused), Err(ReadError::Unavailable(_))));
}

#[test]
fn lines_that_are_not_our_reply_are_skipped() {
    assert!(parse_reply(r#"{"type":"system","subtype":"init","session_id":"s"}"#).is_none());
    assert!(parse_reply(r#"{"type":"system","subtype":"hook_started"}"#).is_none());
    assert!(parse_reply("not json at all").is_none());
    let other = MAX_PLAN_REPLY.replace(r#""request_id":"cu1""#, r#""request_id":"someone-else""#);
    assert!(parse_reply(&other).is_none(), "a reply to another request is not ours");
}

/// Pins what reaches the process: the request that takes 15 s without
/// `skip_behaviors`, and the flags that keep the account's hooks and MCP
/// servers from starting on every read.
#[test]
fn the_request_and_the_arguments_are_pinned() {
    let line = request_line();
    assert!(line.ends_with('\n'));
    let v: Value = serde_json::from_str(line.trim()).unwrap();
    assert_eq!(v["type"], "control_request");
    assert_eq!(v["request_id"], REQUEST_ID);
    assert_eq!(v["request"]["subtype"], "get_usage");
    assert_eq!(v["request"]["skip_behaviors"], true);

    let args = usage_args();
    for needed in ["-p", "--safe-mode", "--strict-mcp-config", "--no-session-persistence"] {
        assert!(args.iter().any(|a| a == needed), "missing {needed}");
    }
    let pair = |k: &str, v: &str| args.windows(2).any(|w| w[0] == k && w[1] == v);
    assert!(pair("--input-format", "stream-json") && pair("--output-format", "stream-json"));
    assert!(!args.iter().any(|a| a == "--model" || a == "--dangerously-skip-permissions"), "a usage read picks no model and skips no permission");
}

/// A fake `claude`: reads the request off its stdin, answers after some noise.
async fn fake_claude(stdin_side: tokio::io::DuplexStream, stdout_side: tokio::io::DuplexStream, replies: &'static [&'static str]) -> String {
    let mut request = String::new();
    BufReader::new(stdin_side).read_line(&mut request).await.unwrap();
    let mut out = stdout_side;
    for line in replies {
        out.write_all(line.as_bytes()).await.unwrap();
        out.write_all(b"\n").await.unwrap();
    }
    out.flush().await.unwrap();
    request
}

#[tokio::test]
async fn exchange_sends_the_request_and_returns_the_reply_after_other_lines() {
    let (stdin_w, stdin_r) = tokio::io::duplex(4096);
    let (stdout_w, stdout_r) = tokio::io::duplex(8192);
    let fake = tokio::spawn(fake_claude(
        stdin_r,
        stdout_w,
        &[r#"{"type":"system","subtype":"init"}"#, r#"{"type":"system","subtype":"status"}"#, MAX_PLAN_REPLY],
    ));
    let snap = exchange(BufReader::new(stdout_r), stdin_w).await.unwrap();
    assert_eq!(snap.seven_day.utilization, 23.0);
    assert_eq!(fake.await.unwrap(), request_line());
}

#[tokio::test]
async fn exchange_without_a_reply_is_unknown() {
    let (stdin_w, stdin_r) = tokio::io::duplex(4096);
    let (stdout_w, stdout_r) = tokio::io::duplex(8192);
    // The child prints an init line and exits: its stdout closes with no reply.
    tokio::spawn(fake_claude(stdin_r, stdout_w, &[r#"{"type":"system","subtype":"init"}"#]));
    let got = exchange(BufReader::new(stdout_r), stdin_w).await;
    assert!(matches!(got, Err(ReadError::Unavailable(_))), "{got:?}");
}

/// Real `claude`, real registry, every subscription account: run by hand
/// (`cargo test --lib live_read -- --ignored --nocapture`). Reads each account
/// through `run_cli` and prints the figures and the wall time; no model call, so
/// it bills nothing. Never part of the suite: it needs a signed-in Claude Code.
#[tokio::test]
#[ignore = "needs a real signed-in claude; run by hand"]
async fn live_read_of_every_subscription_account() {
    let accounts: Vec<_> = crate::accounts::load_registry().into_iter().filter(|a| a.kind == crate::accounts::AccountKind::Subscription).collect();
    assert!(!accounts.is_empty(), "no subscription account registered");
    for account in accounts {
        let started = std::time::Instant::now();
        let got = run_cli(&account).await;
        println!("LIVE {} -> {:?} in {:?}", account.label, got.as_ref().map(|s| (s.five_hour_limited, s.five_hour.utilization, s.seven_day.utilization, s.seven_day.resets_at.clone())), started.elapsed());
    }
}

/// The words a failure carries are fixed sentences: nothing the child printed.
#[test]
fn error_text_is_a_fixed_sentence() {
    assert!(ReadError::NotSignedIn.to_string().contains("no plan limits"));
    assert_eq!(ReadError::Unavailable("x".into()).to_string(), "x");
}
