use super::*;
use crate::accounts::EndpointConfig;
use chrono::{TimeZone, Utc};
use std::path::PathBuf;

const NOW: i64 = 1_800_000_000;
const POLL: i64 = 600;

fn account(kind: AccountKind) -> Account {
    Account { harness: None,
        id: "a".into(),
        label: "a".into(),
        colour: String::new(),
        icon: String::new(),
        config_dir: PathBuf::from("C:/x"),
        chrome_profile_dir: PathBuf::from("C:/y"),
        email: String::new(),
        org_uuid: "ORG".into(),
        subscription_tier: String::new(),
        created_at: "2026-11-23T00:00:00Z".into(),
        fleet_eligible: false,
        kind,
        endpoint: (kind == AccountKind::Endpoint).then(EndpointConfig::default),
    }
}

fn rfc(t: i64) -> String {
    Utc.timestamp_opt(t, 0).unwrap().to_rfc3339()
}

fn snap(age: i64, five: f64, five_reset: i64, week: f64, week_reset: i64) -> UsageSnapshot {
    UsageSnapshot {
        captured_at: rfc(NOW - age),
        five_hour: WindowUsage { utilization: five, resets_at: rfc(five_reset) },
        five_hour_limited: true,
        seven_day: WindowUsage { utilization: week, resets_at: rfc(week_reset) },
        extra_usage: None,
        account_id: Some("a".into()),
    }
}

fn signals(snapshot: Option<UsageSnapshot>, rate_limit: Option<(i64, &str)>) -> Signals {
    Signals { snapshot, rate_limit: rate_limit.map(|(t, w)| (t, w.to_string())), provider: None, poll_interval_secs: POLL, now: NOW }
}

fn sub() -> Account {
    account(AccountKind::Subscription)
}

#[test]
fn a_fresh_full_5h_window_is_a_limit_with_its_reset() {
    let l = at_limit(&sub(), &signals(Some(snap(60, 100.0, NOW + 3600, 10.0, NOW + 9999)), None)).unwrap();
    assert_eq!(l, Limit { window: "5h", resets_at: Some(NOW + 3600) });
}

#[test]
fn a_fresh_full_weekly_window_is_a_limit() {
    let l = at_limit(&sub(), &signals(Some(snap(60, 20.0, NOW + 3600, 100.0, NOW + 50_000)), None)).unwrap();
    assert_eq!(l, Limit { window: "weekly", resets_at: Some(NOW + 50_000) });
}

#[test]
fn under_100_percent_is_not_a_limit() {
    assert_eq!(at_limit(&sub(), &signals(Some(snap(60, 99.9, NOW + 3600, 99.0, NOW + 9999)), None)), None);
}

#[test]
fn a_live_rate_limit_with_a_future_reset_is_a_limit_and_a_past_one_is_not() {
    let l = at_limit(&sub(), &signals(None, Some((NOW + 600, "five_hour")))).unwrap();
    assert_eq!(l, Limit { window: "5h", resets_at: Some(NOW + 600) });
    assert_eq!(at_limit(&sub(), &signals(None, Some((NOW - 1, "five_hour")))), None);
    assert_eq!(at_limit(&sub(), &signals(None, Some((NOW, "five_hour")))), None);
    // An Endpoint account that was refused has the same hard signal.
    assert!(at_limit(&account(AccountKind::Endpoint), &signals(None, Some((NOW + 600, "seven_day")))).is_some());
}

#[test]
fn a_stale_snapshot_is_not_a_limit() {
    let fresh = snap(POLL * 3, 100.0, NOW + 3600, 0.0, NOW + 9999);
    assert!(at_limit(&sub(), &signals(Some(fresh), None)).is_some(), "exactly three intervals old still counts");
    let stale = snap(POLL * 3 + 1, 100.0, NOW + 3600, 0.0, NOW + 9999);
    assert_eq!(at_limit(&sub(), &signals(Some(stale), None)), None);
}

#[test]
fn an_unknown_figure_is_not_a_limit() {
    assert_eq!(at_limit(&sub(), &signals(None, None)), None);
    let mut unparsable = snap(60, 100.0, NOW + 3600, 100.0, NOW + 3600);
    unparsable.captured_at = "yesterday".into();
    assert_eq!(at_limit(&sub(), &signals(Some(unparsable), None)), None);
}

#[test]
fn a_window_that_already_reset_is_not_a_limit_and_an_unknown_reset_still_is() {
    assert_eq!(at_limit(&sub(), &signals(Some(snap(60, 100.0, NOW - 5, 100.0, NOW - 5)), None)), None);
    let mut s = snap(60, 100.0, NOW + 1, 0.0, NOW + 1);
    s.five_hour.resets_at = String::new();
    assert_eq!(at_limit(&sub(), &signals(Some(s), None)), Some(Limit { window: "5h", resets_at: None }));
}

#[test]
fn a_plan_with_no_5h_window_ignores_its_5h_reading() {
    let mut s = snap(60, 100.0, NOW + 3600, 10.0, NOW + 9999);
    s.five_hour_limited = false;
    assert_eq!(at_limit(&sub(), &signals(Some(s), None)), None);
}

#[test]
fn only_a_subscription_reads_the_usage_snapshot() {
    let s = signals(Some(snap(60, 100.0, NOW + 3600, 100.0, NOW + 3600)), None);
    assert_eq!(at_limit(&account(AccountKind::Endpoint), &s), None);
    assert_eq!(at_limit(&account(AccountKind::ApiCredit), &s), None);
    assert_eq!(at_limit(&account(AccountKind::Harness), &s), None);
}

#[test]
fn the_note_names_the_window_and_the_reset_time() {
    assert!(Limit { window: "5h", resets_at: Some(NOW) }.describe().starts_with("its 5h limit (resets "));
    assert_eq!(Limit { window: "weekly", resets_at: None }.describe(), "its weekly limit");
}

fn provider(age: i64, pct: Option<f64>, resets_at: Option<i64>) -> ProviderUsage {
    use crate::daemon::provider_usage::UsageWindow;
    ProviderUsage {
        account_id: "a".into(),
        fetched_at: rfc(NOW - age),
        windows: vec![UsageWindow { label: "Weekly".into(), used_pct: pct, resets_at: resets_at.map(rfc), ..Default::default() }],
        ..Default::default()
    }
}

fn with_provider(p: ProviderUsage) -> Signals {
    Signals { provider: Some(p), ..signals(None, None) }
}

fn endpoint() -> Account {
    account(AccountKind::Endpoint)
}

#[test]
fn a_full_provider_window_with_a_future_reset_is_a_limit() {
    let l = at_limit(&endpoint(), &with_provider(provider(60, Some(100.0), Some(NOW + 3600)))).unwrap();
    assert_eq!(l, Limit { window: "plan", resets_at: Some(NOW + 3600) });
    assert_eq!(l.describe().split(" (").next(), Some("its plan limit"));
}

#[test]
fn a_provider_read_that_is_unknown_stale_errored_or_reset_is_not_a_limit() {
    let full = |age, reset| with_provider(provider(age, Some(100.0), reset));
    assert_eq!(at_limit(&endpoint(), &signals(None, None)), None, "no read at all");
    assert_eq!(at_limit(&endpoint(), &full(0, Some(NOW - 1))), None, "the window already reset");
    assert_eq!(at_limit(&endpoint(), &full(0, None)), None, "no known reset: never routes on it");
    let polls = crate::daemon::provider_usage::POLL_INTERVAL.as_secs() as i64 * 3;
    assert!(at_limit(&endpoint(), &full(polls, Some(NOW + 60))).is_some(), "exactly three polls old still counts");
    assert_eq!(at_limit(&endpoint(), &full(polls + 1, Some(NOW + 60))), None, "older than three polls");
    let mut errored = provider(0, Some(100.0), Some(NOW + 60));
    errored.error = Some("HTTP 503".into());
    assert_eq!(at_limit(&endpoint(), &with_provider(errored)), None);
    assert_eq!(at_limit(&endpoint(), &with_provider(provider(0, Some(99.0), Some(NOW + 60)))), None, "under 100%");
    assert_eq!(at_limit(&endpoint(), &with_provider(provider(0, None, Some(NOW + 60)))), None, "no percent");
}

#[test]
fn only_an_endpoint_account_reads_provider_figures() {
    let s = with_provider(provider(0, Some(100.0), Some(NOW + 60)));
    assert_eq!(at_limit(&sub(), &s), None);
    assert_eq!(at_limit(&account(AccountKind::ApiCredit), &s), None);
}

// ---- a Google (Antigravity) account: the Gemini group of `agy usage` ----

fn gw(group: &str, label: &str, pct: f64, reset: Option<i64>) -> crate::daemon::provider_usage::UsageWindow {
    crate::daemon::provider_usage::UsageWindow {
        label: label.into(),
        used_pct: Some(pct),
        resets_at: reset.map(rfc),
        group: Some(group.into()),
        ..Default::default()
    }
}

fn google(windows: Vec<crate::daemon::provider_usage::UsageWindow>) -> Signals {
    let mut p = provider(0, None, None);
    p.windows = windows;
    with_provider(p)
}

#[test]
fn a_full_gemini_window_blocks_a_google_account_with_its_own_window_name() {
    let acct = account(AccountKind::Harness);
    let five = google(vec![gw("Gemini Models", "5h limit", 100.0, Some(NOW + 3600)), gw("Gemini Models", "Weekly limit", 21.0, Some(NOW + 9000))]);
    assert_eq!(at_limit(&acct, &five), Some(Limit { window: "5h", resets_at: Some(NOW + 3600) }));
    let week = google(vec![gw("Gemini Models", "5h limit", 5.0, Some(NOW + 3600)), gw("Gemini Models", "Weekly limit", 100.0, Some(NOW + 9000))]);
    assert_eq!(at_limit(&acct, &week), Some(Limit { window: "weekly", resets_at: Some(NOW + 9000) }));
}

#[test]
fn the_claude_and_gpt_group_never_blocks_a_google_account() {
    let acct = account(AccountKind::Harness);
    let s = google(vec![gw("Claude and GPT models", "Weekly limit", 100.0, Some(NOW + 9000)), gw("Gemini Models", "Weekly limit", 20.0, Some(NOW + 9000))]);
    assert_eq!(at_limit(&acct, &s), None);
}

#[test]
fn an_unknown_or_unstarted_google_figure_is_not_a_limit() {
    let acct = account(AccountKind::Harness);
    assert_eq!(at_limit(&acct, &signals(None, None)), None, "no read");
    assert_eq!(at_limit(&acct, &google(vec![gw("Gemini Models", "5h limit", 100.0, None)])), None, "no reset time: a window nobody started");
    assert_eq!(at_limit(&acct, &google(vec![gw("Gemini Models", "5h limit", 100.0, Some(NOW - 1))])), None, "already reset");
    let mut stale = provider(crate::daemon::provider_usage::POLL_INTERVAL.as_secs() as i64 * 3 + 1, None, None);
    stale.windows = vec![gw("Gemini Models", "5h limit", 100.0, Some(NOW + 60))];
    assert_eq!(at_limit(&acct, &with_provider(stale)), None, "older than three polls");
    let mut errored = provider(0, None, None);
    errored.windows = vec![gw("Gemini Models", "5h limit", 100.0, Some(NOW + 60))];
    errored.error = Some("agy failed".into());
    assert_eq!(at_limit(&acct, &with_provider(errored)), None);
}

#[test]
fn a_live_rate_limit_block_counts_for_a_google_account_too() {
    let l = at_limit(&account(AccountKind::Harness), &signals(None, Some((NOW + 600, "five_hour")))).unwrap();
    assert_eq!(l, Limit { window: "5h", resets_at: Some(NOW + 600) });
}

// ---- a ChatGPT (Codex) account: the windows of `account/rateLimits/read` ----

fn codex_account() -> Account {
    let mut a = account(AccountKind::Harness);
    a.harness = Some(crate::accounts::model::HarnessConfig { provider: crate::accounts::HarnessProvider::Codex, ..Default::default() });
    a
}

/// A window as `provider_usage::codex` stores it: no group.
fn cw(label: &str, pct: f64, reset: Option<i64>) -> crate::daemon::provider_usage::UsageWindow {
    crate::daemon::provider_usage::UsageWindow { label: label.into(), used_pct: Some(pct), resets_at: reset.map(rfc), ..Default::default() }
}

#[test]
fn a_full_codex_window_blocks_a_chatgpt_account_with_its_own_window_name() {
    let acct = codex_account();
    let five = google(vec![cw("5h limit", 100.0, Some(NOW + 3600)), cw("Weekly limit", 21.0, Some(NOW + 9000))]);
    assert_eq!(at_limit(&acct, &five), Some(Limit { window: "5h", resets_at: Some(NOW + 3600) }));
    let week = google(vec![cw("5h limit", 5.0, Some(NOW + 3600)), cw("Weekly limit", 100.0, Some(NOW + 9000))]);
    assert_eq!(at_limit(&acct, &week), Some(Limit { window: "weekly", resets_at: Some(NOW + 9000) }));
    let other = google(vec![cw("2d limit", 100.0, Some(NOW + 9000))]);
    assert_eq!(at_limit(&acct, &other), Some(Limit { window: "plan", resets_at: Some(NOW + 9000) }));
}

/// The same figures that block a ChatGPT account mean nothing for a Google one: the Gemini rule
/// reads only the Gemini group, so a group-less window is not its limit.
#[test]
fn a_codex_window_is_not_a_google_limit_and_a_gemini_group_is_not_a_chatgpt_limit_by_kind() {
    let s = google(vec![cw("5h limit", 100.0, Some(NOW + 3600))]);
    assert_eq!(at_limit(&account(AccountKind::Harness), &s), None);
    assert!(at_limit(&codex_account(), &s).is_some());
}

#[test]
fn an_unknown_or_unstarted_codex_figure_is_not_a_limit() {
    let acct = codex_account();
    assert_eq!(at_limit(&acct, &signals(None, None)), None, "no read");
    assert_eq!(at_limit(&acct, &google(vec![cw("5h limit", 100.0, None)])), None, "no reset time: a window nobody started");
    assert_eq!(at_limit(&acct, &google(vec![cw("5h limit", 100.0, Some(NOW - 1))])), None, "already reset");
    assert_eq!(at_limit(&acct, &google(vec![cw("5h limit", 99.0, Some(NOW + 60))])), None, "not full");
    let mut stale = provider(crate::daemon::provider_usage::POLL_INTERVAL.as_secs() as i64 * 3 + 1, None, None);
    stale.windows = vec![cw("5h limit", 100.0, Some(NOW + 60))];
    assert_eq!(at_limit(&acct, &with_provider(stale)), None, "older than three polls");
    let mut errored = provider(0, None, None);
    errored.windows = vec![cw("5h limit", 100.0, Some(NOW + 60))];
    errored.error = Some("codex failed".into());
    assert_eq!(at_limit(&acct, &with_provider(errored)), None);
}

#[test]
fn a_live_rate_limit_block_counts_for_a_chatgpt_account_too() {
    let l = at_limit(&codex_account(), &signals(None, Some((NOW + 600, "five_hour")))).unwrap();
    assert_eq!(l, Limit { window: "5h", resets_at: Some(NOW + 600) });
}

#[test]
fn codex_figures_never_move_another_kind() {
    let s = google(vec![cw("5h limit", 100.0, Some(NOW + 3600))]);
    assert_eq!(at_limit(&sub(), &s), None);
    assert_eq!(at_limit(&account(AccountKind::ApiCredit), &s), None);
}

#[test]
fn google_figures_never_move_another_kind() {
    let s = google(vec![gw("Gemini Models", "5h limit", 100.0, Some(NOW + 3600))]);
    assert_eq!(at_limit(&sub(), &s), None);
    assert_eq!(at_limit(&account(AccountKind::ApiCredit), &s), None);
}
