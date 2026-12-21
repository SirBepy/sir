//! Background task that polls usage on an interval and broadcasts results.

use crate::accounts::Account;
use crate::auth;
use crate::scraping::{fetch_usage, fetch_usage_for_org, ScrapeError};
use crate::state::AppState;
use crate::types::{AuthState, UsageSnapshot};
use crate::settings::paths;
use crate::auth::session;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

#[derive(Clone, Copy, Debug)]
pub enum PollTrigger { Scheduled, Manual, Hook }

#[allow(dead_code)] // only the kept cookie poll uses it
const BASE_URL: &str = "https://claude.ai";

pub fn spawn(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        loop {
            let interval_secs = interval_for(&app);

            let prev_util: Option<f64> = {
                let state = app.state::<crate::state::AppState>();
                let guard = state.current_usage.lock().unwrap();
                guard.as_ref().map(|s| s.five_hour.utilization)
            };

            match poll_once(&app, PollTrigger::Scheduled).await {
                Ok(snap) => {
                    log::info!(
                        "poll ok: 5h={:.1}% 7d={:.1}%",
                        snap.five_hour.utilization,
                        snap.seven_day.utilization,
                    );
                    if five_hour_reset_detected(prev_util, &snap) {
                        let jitter = reset_jitter_secs();
                        log::info!("usage reset detected - waiting {}s before next poll", jitter);
                        tokio::time::sleep(Duration::from_secs(jitter)).await;
                    } else {
                        sleep_until_next_target(interval_secs as i64).await;
                    }
                }
                // No login window opens from here any more: a plan read goes through the
                // CLI's own login (`usage::cli_read`), and an account it cannot read is an
                // unknown figure the account card says so about.
                Err(PollErr::NoSession) => {
                    log::info!("no Claude subscription account to read usage for");
                    let _ = app.emit(
                        "poll-failed",
                        serde_json::json!({"reason": "no-session"}),
                    );
                    sleep_until_next_target(interval_secs as i64).await;
                }
                Err(PollErr::NeedsLogin) => {
                    log::warn!("poll: no account could be read (not signed in?)");
                    let _ = app.emit(
                        "poll-failed",
                        serde_json::json!({"reason": "unauthorized"}),
                    );
                    sleep_until_next_target(interval_secs as i64).await;
                }
                Err(PollErr::Other(msg)) => {
                    log::warn!("poll failed (network or other): {msg}");
                    let _ = app.emit(
                        "poll-failed",
                        serde_json::json!({"reason": msg}),
                    );
                    sleep_until_next_target(interval_secs as i64).await;
                }
            }
        }
    });
}

/// True when the 5h window just reset: the previous utilization was real and the
/// new one fell well below it. A plan with no 5h limit has no window to reset,
/// and its absent window reads as 0%, so a switch from a limited plan would
/// otherwise look like a reset.
fn five_hour_reset_detected(prev_util: Option<f64>, snap: &UsageSnapshot) -> bool {
    snap.five_hour_limited
        && prev_util.is_some_and(|prev| prev >= 15.0 && snap.five_hour.utilization < prev - 30.0)
}

/// Random delay after a usage reset: 60-300 seconds (1-5 min).
/// Uses subsecond nanoseconds of the current wall clock as cheap pseudo-randomness.
fn reset_jitter_secs() -> u64 {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .subsec_nanos();
    60 + (nanos % 241) as u64
}

/// Next wall-clock target: ceil(now_ts / interval) * interval + offset, where
/// offset = min(55, interval - 5). Aligns the 10-min poll to HH:X0:55 so a
/// reset at HH:X0:00 is captured on the very next tick rather than being
/// sampled right as the server's counter flips.
pub(crate) fn next_target_ts(interval_secs: i64, now_ts: i64) -> i64 {
    let interval = interval_secs.max(60);
    let offset = (interval - 5).min(55).max(0);
    let mut target = (now_ts / interval) * interval + offset;
    if target <= now_ts {
        target += interval;
    }
    target
}

/// Sleep in 15s chunks until the next wall-clock aligned target. Short chunks
/// let us recover from system-sleep: when the laptop suspends, tokio's
/// monotonic timer pauses, so a single long `sleep(600s)` would miss every
/// aligned slot that elapsed during suspend. Checking wall-clock each wake-up
/// fires the next poll within ~15s of resume.
async fn sleep_until_next_target(interval_secs: i64) {
    let target = next_target_ts(interval_secs, chrono::Utc::now().timestamp());
    loop {
        let now = chrono::Utc::now().timestamp();
        if now >= target { return; }
        let remaining = (target - now).max(1) as u64;
        let step = remaining.min(15);
        tokio::time::sleep(Duration::from_secs(step)).await;
    }
}

/// Runs the Chrome-CDP login flow, guarding against concurrent invocations
/// by checking `AuthState::InProgress`. Nothing calls it since the plan read
/// moved to the CLI; it stays for one release with the rest of the cookie code
/// (docs/architecture/claude-usage.md) and goes with it.
#[allow(dead_code)]
async fn trigger_login(app: &AppHandle) {
    {
        let state = app.state::<AppState>();
        let mut guard = state.auth_state.lock().unwrap();
        if matches!(*guard, AuthState::InProgress) {
            return; // another trigger already handling it
        }
        *guard = AuthState::InProgress;
    }
    let _ = app.emit("auth-progress", serde_json::json!({"stage": "starting"}));
    match auth::run(app.clone()).await {
        Ok(()) => {
            *app.state::<AppState>().auth_state.lock().unwrap() = AuthState::LoggedIn;
        }
        Err(e) => {
            log::error!("auto-login failed: {e}");
            *app.state::<AppState>().auth_state.lock().unwrap() = AuthState::NeedsLogin;
        }
    }
}

fn interval_for(app: &AppHandle) -> u64 {
    let state = app.state::<AppState>();
    let s = state.settings.lock().unwrap();
    s.poll_interval_secs.max(60) // floor 60s to avoid accidental hammering
}

#[derive(Debug)]
pub enum PollErr {
    NoSession,
    NeedsLogin,
    Other(String),
}

pub async fn poll_once(app: &AppHandle, trigger: PollTrigger) -> Result<UsageSnapshot, PollErr> {
    poll_once_scoped(app, trigger, None).await
}

/// Same as [`poll_once`], but when `account_id` is given only that account is
/// polled (used by the click-to-refresh dial - a single account's manual
/// refresh shouldn't re-poll every other configured account too). `None`
/// preserves the original all-accounts behaviour.
pub async fn poll_once_scoped(
    app: &AppHandle,
    trigger: PollTrigger,
    account_id: Option<&str>,
) -> Result<UsageSnapshot, PollErr> {
    let result = do_poll(app, account_id, trigger).await;

    crate::tray::render_tray_now(app);
    if let Ok(snap) = &result {
        let _ = app.emit("usage-updated", snap.clone());
        // Common exit path for both the legacy and per-account polls (see
        // `do_poll`) - forwarding here covers both without a second call site.
        // Fire-and-forget: no daemon connection just means the widget falls
        // back to polling `companion.db` instead.
        let state = app.state::<AppState>();
        if let Some(client) = state.client().await {
            if let Err(e) = client.notify_usage_snapshot(snap).await {
                log::warn!("notify_usage_snapshot failed: {e}");
            }
        }
    }
    result
}

/// The accounts a plan read covers: every Claude subscription account (an
/// Endpoint, API-credit or Google account has no Claude plan to read), narrowed
/// to `account_filter` when one is given. No cookie is needed.
pub(crate) fn readable_accounts(accounts: Vec<Account>, account_filter: Option<&str>) -> Vec<Account> {
    accounts
        .into_iter()
        .filter(|a| a.kind == crate::accounts::AccountKind::Subscription)
        .filter(|a| account_filter.map_or(true, |id| a.id == id))
        .collect()
}

/// Orchestrates one poll tick: reads every subscription account's plan limits
/// through the CLI (`usage::read_account`), then applies the effects once:
/// mirror the "representative" snapshot into the legacy state fields (tray,
/// dashboard, and every other consumer not yet migrated to per-account reads
/// - see `AppState::current_usage`'s doc comment) and prune retention. The
/// cookie polls (`do_poll_legacy`, `do_poll_accounts`) stay in this file for
/// one release and are not called.
async fn do_poll(app: &AppHandle, account_filter: Option<&str>, trigger: PollTrigger) -> Result<UsageSnapshot, PollErr> {
    let accounts = readable_accounts(crate::accounts::load_registry(), account_filter);
    if accounts.is_empty() {
        // Nothing to read: no subscription account, or the requested one is not one.
        return Err(PollErr::NoSession);
    }

    let snap = do_poll_cli(app, &accounts, trigger).await?;

    {
        let state = app.state::<AppState>();
        *state.current_usage.lock().unwrap() = Some(snap.clone());
        *state.auth_state.lock().unwrap() = AuthState::LoggedIn;
    }

    {
        let state = app.state::<AppState>();
        let policies = state.settings.lock().unwrap().retention;
        let mgr = state.db.lock().unwrap();
        if let Err(e) = crate::storage::prune_all(mgr.conn(), &policies) {
            log::warn!("storage: retention prune failed: {e:#}");
        }
    }

    Ok(snap)
}

/// True if a registered account has a stored, non-empty web sessionKey
/// cookie. Accounts without one stay on the legacy poll path until their
/// cookie is captured (migration bridge - `03-per-account-usage.md`).
#[allow(dead_code)] // the cookie poll's gate, unused for one release; its tests pin the endpoint/harness skip
pub(crate) fn account_has_cookie(account: &Account) -> bool {
    // An endpoint account has no claude.ai login to poll usage with.
    // Same for a Harness account: no claude.ai login at all.
    if account.is_endpoint() || account.is_harness() {
        return false;
    }
    paths::account_session_file(&account.id)
        .ok()
        .and_then(|p| session::load(&p))
        .is_some()
}

/// The pre-multi-account poll: single `session.txt`, `orgs.first()` org
/// selection, one SQLite row tagged `account_id: None`. Kept byte-for-byte
/// behaviorally identical to the original single-account implementation so
/// nothing regresses for anyone who hasn't added an account yet.
#[allow(dead_code)] // the cookie poll, unused for one release (docs/architecture/claude-usage.md)
async fn do_poll_legacy(app: &AppHandle) -> Result<UsageSnapshot, PollErr> {
    let session_path = paths::session_file()
        .map_err(|e| PollErr::Other(format!("{e:#}")))?;
    let Some(session_key) = session::load(&session_path) else {
        return Err(PollErr::NoSession);
    };

    let snap = match fetch_usage(BASE_URL, &session_key).await {
        Ok(s) => s,
        Err(ScrapeError::Unauthorized) => return Err(PollErr::NeedsLogin),
        Err(ScrapeError::Forbidden) => return Err(PollErr::NeedsLogin),
        Err(e) => return Err(PollErr::Other(format!("{e:#}"))),
    };

    {
        let state = app.state::<AppState>();
        let mgr = state.db.lock().unwrap();
        crate::storage::usage_store::insert_snapshot(mgr.conn(), &snap)
            .map_err(|e| PollErr::Other(format!("{e:#}")))?;
    }

    Ok(snap)
}

/// Whether a scrape failure means the session needs re-login. Only a 401/403
/// counts - a network error, timeout, or org-lookup miss is not proof the
/// login expired (see `get_auth_state_map` daemon comment).
fn is_auth_failure(e: &ScrapeError) -> bool {
    matches!(e, ScrapeError::Unauthorized | ScrapeError::Forbidden)
}

/// One account's poll failure, keeping the 401/403-vs-other distinction alive
/// through `poll_accounts_isolated` (which only threads an error type, not a
/// bool) so `do_poll_accounts` can act on it below.
enum AccountPollErr {
    NeedsLogin(String),
    Other(String),
}
impl AccountPollErr {
    fn message(&self) -> &str {
        match self { Self::NeedsLogin(m) | Self::Other(m) => m }
    }
}

/// Polls every account that has a stored cookie, independently: one
/// account's failure (expired cookie, network error, its `org_uuid` missing
/// from the session's org list, ...) never drops the others. Only a 401/403
/// (`is_auth_failure`) is recorded as that account's `AuthState::NeedsLogin`;
/// any other failure leaves the account's prior auth state untouched, since
/// a network blip is not proof of an expired login. Persists a tagged
/// snapshot per successful account, then returns the "default" account's
/// snapshot (`Settings.default_account_id`, falling back to the first
/// success) as the tick's representative result for the shared legacy-state
/// mirror in `do_poll`.
#[allow(dead_code)] // the cookie poll, unused for one release (docs/architecture/claude-usage.md)
async fn do_poll_accounts(
    app: &AppHandle,
    accounts: &[Account],
) -> Result<UsageSnapshot, PollErr> {
    let outcomes = poll_accounts_isolated(accounts, |account| async move {
        let session_path = paths::account_session_file(&account.id)
            .map_err(|e| AccountPollErr::Other(format!("{e:#}")))?;
        let Some(session_key) = session::load(&session_path) else {
            return Err(AccountPollErr::NeedsLogin("no session".to_string()));
        };
        match fetch_usage_for_org(BASE_URL, &session_key, Some(&account.org_uuid)).await {
            Ok(mut snap) => {
                snap.account_id = Some(account.id.clone());
                Ok(snap)
            }
            Err(e) if is_auth_failure(&e) => Err(AccountPollErr::NeedsLogin(format!("{e:#}"))),
            Err(e) => Err(AccountPollErr::Other(format!("{e:#}"))),
        }
    })
    .await;
    apply_account_outcomes(app, outcomes)
}

/// Reads every account's plan limits through the CLI, each independently (one
/// account's failure never drops the others), then applies the outcomes. A read
/// that finds no plan limits (`NotSignedIn`) marks that account `NeedsLogin`;
/// any other failure leaves its auth state alone and keeps no figure for it.
async fn do_poll_cli(app: &AppHandle, accounts: &[Account], trigger: PollTrigger) -> Result<UsageSnapshot, PollErr> {
    let reason = read_reason(trigger);
    let outcomes = poll_accounts_isolated(accounts, |account| async move {
        crate::usage::read_account(&account, reason).await.map_err(account_poll_err)
    })
    .await;
    apply_account_outcomes(app, outcomes)
}

/// Which cache window a poll's trigger gets: a tick or a turn's end may be
/// answered from a recent read, a click reads again unless the last read was seconds ago.
pub(crate) fn read_reason(trigger: PollTrigger) -> crate::usage::ReadReason {
    use crate::usage::ReadReason;
    match trigger {
        PollTrigger::Scheduled => ReadReason::Scheduled,
        PollTrigger::Hook => ReadReason::TurnEnd,
        PollTrigger::Manual => ReadReason::Manual,
    }
}

fn account_poll_err(e: crate::usage::ReadError) -> AccountPollErr {
    match e {
        crate::usage::ReadError::NotSignedIn => AccountPollErr::NeedsLogin(e.to_string()),
        crate::usage::ReadError::Unavailable(_) => AccountPollErr::Other(e.to_string()),
    }
}

/// The effects half of a per-account poll, shared by the CLI read and the
/// kept cookie poll: per-account state maps, auth states, one SQLite row per
/// good read, and the default account's snapshot (else the first success) as
/// the tick's representative result.
fn apply_account_outcomes(
    app: &AppHandle,
    outcomes: Vec<(String, Result<UsageSnapshot, AccountPollErr>)>,
) -> Result<UsageSnapshot, PollErr> {
    let state = app.state::<AppState>();
    let default_account_id = state.settings.lock().unwrap().default_account_id.clone();

    let mut default_snap: Option<UsageSnapshot> = None;
    let mut any_ok = false;
    for (account_id, outcome) in &outcomes {
        match outcome {
            Ok(snap) => {
                any_ok = true;
                state.current_usage_by_account.lock().unwrap().insert(account_id.clone(), snap.clone());
                state.auth_state_by_account.lock().unwrap().insert(account_id.clone(), AuthState::LoggedIn);
                {
                    let mgr = state.db.lock().unwrap();
                    if let Err(e) = crate::storage::usage_store::insert_snapshot(mgr.conn(), snap) {
                        log::warn!("storage: insert per-account snapshot failed for {account_id}: {e:#}");
                    }
                }
                let is_default = default_account_id.as_deref() == Some(account_id.as_str())
                    || (default_account_id.is_none() && default_snap.is_none());
                if is_default {
                    default_snap = Some(snap.clone());
                }
            }
            Err(e) => {
                log::warn!("poll failed for account {account_id}: {}", e.message());
                if matches!(e, AccountPollErr::NeedsLogin(_)) {
                    state.auth_state_by_account.lock().unwrap().insert(account_id.clone(), AuthState::NeedsLogin);
                }
                forget_figure_if_signed_out(&mut state.current_usage_by_account.lock().unwrap(), account_id, e);
            }
        }
    }

    if !any_ok {
        // Every account answered "not signed in": say so, so the tick reports
        // an unknown figure as a sign-in state, not as a network problem.
        let all_signed_out = !outcomes.is_empty() && outcomes.iter().all(|(_, r)| matches!(r, Err(AccountPollErr::NeedsLogin(_))));
        return Err(if all_signed_out { PollErr::NeedsLogin } else { PollErr::Other("all accounts failed to poll".to_string()) });
    }

    Ok(default_snap
        .or_else(|| outcomes.iter().find_map(|(_, r)| r.as_ref().ok().cloned()))
        .expect("any_ok guarantees at least one successful outcome"))
}

/// An account the CLI says has no plan limits (signed out) keeps no figure: the
/// last good one would otherwise stay on its card with no sign it is stale. A
/// transient failure (`Other`) keeps the last figure, which carries its own
/// `captured_at`.
fn forget_figure_if_signed_out(by_account: &mut std::collections::HashMap<String, UsageSnapshot>, account_id: &str, err: &AccountPollErr) {
    if matches!(err, AccountPollErr::NeedsLogin(_)) {
        by_account.remove(account_id);
    }
}

/// Runs `fetch` for every account in turn, collecting `(account_id, outcome)`
/// pairs regardless of individual failures - the loop never short-circuits,
/// so a failing account can never prevent the ones after it from being
/// attempted. Extracted as a standalone async fn (independent of `AppState`/
/// `AppHandle`) so the isolation guarantee is unit-testable with a fake
/// `fetch` instead of real HTTP (see `tests::poll_accounts_isolated_*`).
pub(crate) async fn poll_accounts_isolated<F, Fut, E>(
    accounts: &[Account],
    mut fetch: F,
) -> Vec<(String, Result<UsageSnapshot, E>)>
where
    F: FnMut(Account) -> Fut,
    Fut: std::future::Future<Output = Result<UsageSnapshot, E>>,
{
    let mut out = Vec::with_capacity(accounts.len());
    for account in accounts {
        let outcome = fetch(account.clone()).await;
        out.push((account.id.clone(), outcome));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::{five_hour_reset_detected, is_auth_failure, next_target_ts, poll_accounts_isolated};
    use crate::accounts::Account;
    use crate::scraping::ScrapeError;
    use crate::types::{UsageSnapshot, WindowUsage};

    fn acct(id: &str) -> Account {
        Account { harness: None,
            id: id.into(),
            label: id.into(),
            colour: "#fff".into(),
            icon: "user".into(),
            config_dir: std::path::PathBuf::from(format!("C:/home/.claude-{id}")),
            chrome_profile_dir: std::path::PathBuf::from(format!("C:/appdata/chrome-profiles/{id}")),
            email: format!("{id}@example.com"),
            org_uuid: format!("org-{id}"),
            subscription_tier: "claude_max".into(),
            created_at: "2026-07-07T00:00:00Z".into(),
            fleet_eligible: false,
            kind: crate::accounts::AccountKind::Subscription,
            endpoint: None,
        }
    }

    /// Usage polling reads a claude.ai cookie; an endpoint account is skipped even
    /// if a stray cookie file exists under its id, while a subscription account
    /// with the same file is polled.
    #[test]
    fn an_endpoint_account_is_never_polled_for_usage() {
        let _data = crate::daemon::subchats::TempDataDir::new();
        let mut endpoint = acct("ep");
        endpoint.kind = crate::accounts::AccountKind::Endpoint;
        let sub = acct("sub");
        for id in ["ep", "sub"] {
            let file = crate::settings::paths::account_session_file(id).unwrap();
            crate::auth::session::save(&file, "cookie").unwrap();
        }
        assert!(!super::account_has_cookie(&endpoint));
        assert!(super::account_has_cookie(&sub));
    }

    /// The plan read needs no cookie: a Claude subscription account with no
    /// `session.txt` of any kind is still read, an endpoint or Google one never is.
    #[test]
    fn every_subscription_account_is_read_without_a_cookie() {
        let _data = crate::daemon::subchats::TempDataDir::new();
        let sub = acct("sub");
        let other_sub = acct("other");
        let mut endpoint = acct("ep");
        endpoint.kind = crate::accounts::AccountKind::Endpoint;
        let mut google = acct("g");
        google.kind = crate::accounts::AccountKind::Harness;
        let all = vec![sub, endpoint, other_sub, google];

        let ids = |v: Vec<Account>| v.into_iter().map(|a| a.id).collect::<Vec<_>>();
        assert_eq!(ids(super::readable_accounts(all.clone(), None)), ["sub", "other"]);
        assert_eq!(ids(super::readable_accounts(all.clone(), Some("other"))), ["other"]);
        assert!(super::readable_accounts(all, Some("ep")).is_empty(), "a refresh aimed at an endpoint account reads nothing");
    }

    /// A click must not be answered from a five-minute-old read, a tick may be.
    #[test]
    fn a_trigger_picks_how_old_an_answer_may_be() {
        use crate::scheduler::PollTrigger;
        use crate::usage::ReadReason;
        assert_eq!(super::read_reason(PollTrigger::Scheduled), ReadReason::Scheduled);
        assert_eq!(super::read_reason(PollTrigger::Hook), ReadReason::TurnEnd);
        assert_eq!(super::read_reason(PollTrigger::Manual), ReadReason::Manual);
        assert!(ReadReason::Manual.max_age() < ReadReason::TurnEnd.max_age());
        assert!(ReadReason::TurnEnd.max_age() < ReadReason::Scheduled.max_age());
        assert_eq!(ReadReason::Scheduled.max_age(), std::time::Duration::from_secs(300));
    }

    /// An account the CLI has no plan limits for becomes NeedsLogin (an unknown
    /// figure the card words as "sign in"); any other failure leaves its login alone.
    #[test]
    fn a_read_that_found_no_plan_limits_marks_needs_login() {
        use crate::usage::ReadError;
        assert!(matches!(super::account_poll_err(ReadError::NotSignedIn), super::AccountPollErr::NeedsLogin(_)));
        assert!(matches!(super::account_poll_err(ReadError::Unavailable("x".into())), super::AccountPollErr::Other(_)));
    }

    /// A signed-out account must not keep showing its last good figure; a
    /// network-style miss keeps it (the figure carries its own timestamp).
    #[test]
    fn a_signed_out_account_loses_its_figure_but_a_transient_miss_keeps_it() {
        let mut map = std::collections::HashMap::new();
        map.insert("a".to_string(), snap_for("a"));
        map.insert("b".to_string(), snap_for("b"));
        super::forget_figure_if_signed_out(&mut map, "a", &super::AccountPollErr::Other("no answer".into()));
        assert!(map.contains_key("a"), "a transient miss keeps the last figure");
        super::forget_figure_if_signed_out(&mut map, "a", &super::AccountPollErr::NeedsLogin("signed out".into()));
        assert!(!map.contains_key("a"), "signed out: unknown, not the old figure");
        assert!(map.contains_key("b"), "another account is untouched");
    }

    fn snap_for(account_id: &str) -> UsageSnapshot {
        UsageSnapshot {
            captured_at: "2026-07-07T10:00:00Z".into(),
            five_hour: WindowUsage { utilization: 10.0, resets_at: "x".into() },
            five_hour_limited: true,
            seven_day: WindowUsage { utilization: 5.0, resets_at: "y".into() },
            extra_usage: None,
            account_id: Some(account_id.to_string()),
        }
    }

    /// Only 401/403 counts as an auth failure - a network error, timeout, or
    /// org-lookup miss must not be treated as an expired login.
    #[test]
    fn is_auth_failure_only_401_403() {
        assert!(is_auth_failure(&ScrapeError::Unauthorized));
        assert!(is_auth_failure(&ScrapeError::Forbidden));
        assert!(!is_auth_failure(&ScrapeError::NoOrgs));
        assert!(!is_auth_failure(&ScrapeError::OrgNotFound("x".into())));
        assert!(!is_auth_failure(&ScrapeError::Other(anyhow::anyhow!("timeout"))));
    }

    /// The load-bearing milestone-03 acceptance criterion: one account
    /// failing must not drop the accounts after it in the iteration order.
    #[tokio::test]
    async fn one_account_failure_does_not_poison_others() {
        let accounts = vec![acct("a"), acct("b"), acct("c")];
        let outcomes = poll_accounts_isolated(&accounts, |account| async move {
            if account.id == "b" {
                Err("simulated 401".to_string())
            } else {
                Ok(snap_for(&account.id))
            }
        })
        .await;

        assert_eq!(outcomes.len(), 3, "every account must be attempted");
        assert_eq!(outcomes[0].0, "a");
        assert!(outcomes[0].1.is_ok());
        assert_eq!(outcomes[1].0, "b");
        assert!(outcomes[1].1.is_err());
        assert_eq!(outcomes[2].0, "c", "the account AFTER the failure must still be polled");
        assert!(outcomes[2].1.is_ok());
        assert_eq!(
            outcomes[2].1.as_ref().unwrap().account_id.as_deref(),
            Some("c"),
            "each snapshot must carry its own account tag",
        );
    }

    #[tokio::test]
    async fn all_accounts_failing_yields_all_errors_not_a_panic() {
        let accounts = vec![acct("a"), acct("b")];
        let outcomes = poll_accounts_isolated(&accounts, |_| async move {
            Err("down".to_string())
        })
        .await;
        assert_eq!(outcomes.len(), 2);
        assert!(outcomes.iter().all(|(_, r)| r.is_err()));
    }

    #[tokio::test]
    async fn empty_account_list_yields_empty_outcomes() {
        let outcomes = poll_accounts_isolated(&[], |account: Account| async move {
            Ok::<_, String>(snap_for(&account.id))
        })
        .await;
        assert!(outcomes.is_empty());
    }

    fn snap_with_five_hour(utilization: f64, limited: bool) -> UsageSnapshot {
        UsageSnapshot {
            five_hour: WindowUsage { utilization, resets_at: "x".into() },
            five_hour_limited: limited,
            ..snap_for("a")
        }
    }

    #[test]
    fn a_big_drop_in_five_hour_utilization_is_a_reset() {
        assert!(five_hour_reset_detected(Some(60.0), &snap_with_five_hour(2.0, true)));
        assert!(!five_hour_reset_detected(Some(60.0), &snap_with_five_hour(45.0, true)), "a small dip is not a reset");
        assert!(!five_hour_reset_detected(Some(10.0), &snap_with_five_hour(0.0, true)), "a low starting point is not a reset");
        assert!(!five_hour_reset_detected(None, &snap_with_five_hour(0.0, true)), "no previous reading, nothing to compare");
    }

    #[test]
    fn a_plan_with_no_five_hour_window_never_reports_a_reset() {
        // Switching from a limited plan reads the absent window as 0%.
        assert!(!five_hour_reset_detected(Some(60.0), &snap_with_five_hour(0.0, false)));
    }

    #[test]
    fn aligns_to_10min_boundary_plus_55s() {
        // 2026-04-22 10:03:00 UTC
        let now = 1_777_198_980;
        let t = next_target_ts(600, now);
        assert_eq!(t - now, 7 * 60 + 55);
    }

    #[test]
    fn jumps_to_next_slot_when_past_offset() {
        // 2026-04-22 10:00:56 UTC - one sec past the 10:00:55 offset
        let now = 1_777_198_856;
        let t = next_target_ts(600, now);
        // Next slot should be 10:10:55, i.e. 9m4s away.
        assert_eq!(t - now, 9 * 60 + 59);
    }

    #[test]
    fn non_standard_interval_clamps_offset() {
        // 60s interval → offset = min(55, 55) = 55
        let now = 1_000_000;
        let t = next_target_ts(60, now);
        let diff = t - now;
        assert!(diff > 0 && diff <= 60);
    }
}
