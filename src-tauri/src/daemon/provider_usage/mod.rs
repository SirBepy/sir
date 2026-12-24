//! Daemon-side home of provider usage: what an Endpoint account (DeepSeek,
//! OpenRouter, later Kimi Code and Z.ai) has left, read from the provider's own
//! usage endpoint with the key Conductor already stores, and what a Google
//! (Harness) account has left, read from `agy usage --json` (see `agy.rs`; no key,
//! no provider endpoint, one run per `agy::MIN_GAP`), and what a ChatGPT (Codex) account has
//! left, read from `codex app-server` (see `codex.rs`, one session per account per
//! `codex::MIN_GAP`). Built like
//! `daemon::api_credit` (cache, poller, turn-end nudge, change event) but with
//! no gate: provider usage never refuses a turn. Read
//! docs/architecture/providers.md ("Provider usage") before editing.
//!
//! It lives in the daemon, not the app's usage scheduler, because routing reads
//! it at spawn time and the daemon outlives the window. An unknown figure (no
//! read yet, an error, a stale read) is never a limit.

pub mod agy;
pub mod codex;
pub mod fetch;
pub mod model;
mod switch;

pub use model::{ProviderUsage, ProviderUsageView, UsageBalance, UsageSpend, UsageWindow};

use crate::accounts::api_credit::load_api_key;
use crate::accounts::Account;
use crate::daemon::state::DaemonState;
use fetch::{fetch as fetch_usage, pinned_origin, Fetcher};
use serde_json::json;
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// How often every fetchable Endpoint account is re-read. These endpoints are
/// balances and caps that move per turn at most, so a slow poll is plenty.
pub const POLL_INTERVAL: Duration = Duration::from_secs(600);
/// At most one turn-end refresh per account in this window.
const NUDGE_MIN_GAP: Duration = Duration::from_secs(60);

/// Notifier event published when an account's figures change. Needs the three
/// registrations: this publish, `daemon_link`'s match arm, `GLOBAL_EVENT_MAP`.
pub const USAGE_CHANGED_EVENT: &str = "provider_usage_changed";

#[derive(Default)]
pub struct ProviderUsageHub {
    usage: Mutex<HashMap<String, ProviderUsage>>,
    last_try: Mutex<HashMap<String, Instant>>,
    /// "Show plan usage" per account; read by `read_account` before any call.
    switches: Mutex<switch::Switches>,
    /// When `agy usage` last started. One login per machine, so one run serves
    /// every Google account and one gap guards all of them.
    agy_last_run: Mutex<Option<Instant>>,
    /// When each ChatGPT (Codex) account's read last started. Every account has its own login, so
    /// the gap is per account.
    codex_last_run: Mutex<HashMap<String, Instant>>,
}

impl ProviderUsageHub {
    pub fn new() -> Self {
        Self::default()
    }

    /// Reads the saved switches (once, at daemon start).
    pub fn load_switches(&self) {
        self.switches.lock().unwrap_or_else(|e| e.into_inner()).load();
    }

    /// True when `fetcher` may call for `account_id`: always for a documented
    /// route, only with the account's switch on for the rest.
    pub fn may_fetch(&self, account_id: &str, fetcher: Fetcher) -> bool {
        !fetcher.needs_opt_in() || self.switches.lock().unwrap_or_else(|e| e.into_inner()).is_on(account_id)
    }

    /// The saved answers, keyed by account id, for the view.
    pub fn switch_snapshot(&self) -> HashMap<String, bool> {
        self.switches.lock().unwrap_or_else(|e| e.into_inner()).snapshot()
    }

    fn set_switch(&self, account_id: &str, on: bool) -> Result<(), String> {
        self.switches.lock().unwrap_or_else(|e| e.into_inner()).set(account_id, on)
    }

    pub fn snapshot(&self) -> HashMap<String, ProviderUsage> {
        self.usage.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    pub fn get(&self, account_id: &str) -> Option<ProviderUsage> {
        self.usage.lock().unwrap_or_else(|e| e.into_inner()).get(account_id).cloned()
    }

    /// Stores `usage`; true when anything but `fetched_at` differs from what
    /// was there, i.e. when listeners need telling.
    pub fn set(&self, usage: ProviderUsage) -> bool {
        let mut map = self.usage.lock().unwrap_or_else(|e| e.into_inner());
        let changed = map.get(&usage.account_id).map_or(true, |old| !old.same_content(&usage));
        map.insert(usage.account_id.clone(), usage);
        changed
    }

    /// Drops every entry whose account is gone or no longer fetchable.
    pub fn retain_accounts(&self, keep: &HashSet<String>) {
        self.usage.lock().unwrap_or_else(|e| e.into_inner()).retain(|id, _| keep.contains(id));
        self.last_try.lock().unwrap_or_else(|e| e.into_inner()).retain(|id, _| keep.contains(id));
        self.codex_last_run.lock().unwrap_or_else(|e| e.into_inner()).retain(|id, _| keep.contains(id));
    }

    /// True when `account_id` has figures and its last turn-end refresh is
    /// older than `NUDGE_MIN_GAP`; records `now`. An account with no entry
    /// (every Claude account, every Custom endpoint) costs nothing here.
    fn nudge_due(&self, account_id: &str, now: Instant) -> bool {
        if !self.usage.lock().unwrap_or_else(|e| e.into_inner()).contains_key(account_id) {
            return false;
        }
        self.try_due(account_id, now)
    }

    /// True when `account_id` was not tried in the last `NUDGE_MIN_GAP`;
    /// records `now`. Lets a read kick off the first fetch of a new account
    /// without a page that polls `get_provider_usage` hammering the provider.
    pub(crate) fn try_due(&self, account_id: &str, now: Instant) -> bool {
        let mut last = self.last_try.lock().unwrap_or_else(|e| e.into_inner());
        if last.get(account_id).is_some_and(|t| now.saturating_duration_since(*t) < NUDGE_MIN_GAP) {
            return false;
        }
        last.insert(account_id.to_string(), now);
        true
    }
}

impl ProviderUsageHub {
    /// True when `agy usage` may run now (none ran in the last `agy::MIN_GAP`);
    /// records `now`. The gate every Antigravity read passes, so the poll, a
    /// turn-end nudge and a page's first read together cost one run per gap.
    pub(crate) fn agy_run_due(&self, now: Instant) -> bool {
        let mut last = self.agy_last_run.lock().unwrap_or_else(|e| e.into_inner());
        if last.is_some_and(|t| now.saturating_duration_since(t) < agy::MIN_GAP) {
            return false;
        }
        *last = Some(now);
        true
    }
}

impl ProviderUsageHub {
    /// True when `account_id`'s Codex read may start now (none started in the last
    /// `codex::MIN_GAP`); records `now`. The gate the poll, a turn-end nudge and a page's first
    /// read all pass.
    pub(crate) fn codex_run_due(&self, account_id: &str, now: Instant) -> bool {
        let mut last = self.codex_last_run.lock().unwrap_or_else(|e| e.into_inner());
        if last.get(account_id).is_some_and(|t| now.saturating_duration_since(*t) < codex::MIN_GAP) {
            return false;
        }
        last.insert(account_id.to_string(), now);
        true
    }
}

/// The ChatGPT (Codex) accounts: they read `codex app-server`, not a provider endpoint.
fn codex_accounts() -> Vec<Account> {
    crate::accounts::load_registry()
        .into_iter()
        .filter(|a| {
            a.kind == crate::accounts::AccountKind::Harness
                && a.harness.as_ref().is_some_and(|h| h.provider == crate::accounts::HarnessProvider::Codex)
        })
        .collect()
}

/// Reads each of `accounts` once (when its gap allows) and stores its figures; the models a read
/// found go into the account's config. `run` is the read; a test hands a fixture.
pub(crate) async fn refresh_codex_with<F, Fut>(state: &Arc<DaemonState>, accounts: &[Account], run: F)
where
    F: Fn(&Account) -> Fut,
    Fut: std::future::Future<Output = Result<crate::chat_core::drivers::codex::CodexInfo, crate::chat_core::drivers::codex::CodexError>>,
{
    for account in accounts {
        if !state.provider_usage.codex_run_due(&account.id, Instant::now()) {
            continue;
        }
        let read = codex::read_from(&account.id, run(account).await);
        if let Some(models) = read.models.as_deref() {
            if let Err(e) = crate::accounts::harness::update_config(&account.id, |c| codex::apply_models(c, models)) {
                log::warn!("daemon: could not save {}'s Codex model list: {e}", account.id);
            }
        }
        if read.usage.error.is_some() && read.usage.windows.is_empty() && keeps_last_good(state.provider_usage.get(&account.id)) {
            // One failed read must not blank dials that were good a moment ago; routing stops
            // counting the old figures once they are three polls old (`routing::limits`).
            log::warn!("daemon: codex usage failed for {}, keeping its last figures: {}", account.id, read.usage.error.as_deref().unwrap_or(""));
            continue;
        }
        store(state, read.usage);
    }
}

async fn refresh_codex(state: &Arc<DaemonState>, accounts: &[Account]) {
    refresh_codex_with(state, accounts, |a| {
        let account = a.clone();
        async move { codex::read_account(&account).await }
    })
    .await;
}

/// The Google (Antigravity) accounts: they read `agy usage`, not a provider endpoint.
fn harness_accounts() -> Vec<Account> {
    crate::accounts::load_registry()
        .into_iter()
        .filter(|a| {
            a.kind == crate::accounts::AccountKind::Harness
                && a.harness.as_ref().is_some_and(|h| h.provider == crate::accounts::HarnessProvider::Antigravity)
        })
        .collect()
}

/// Reads `agy usage` once (when the gap allows) and stores the figures for every
/// account in `accounts`. `run` is the command; a test hands a fixture.
pub(crate) async fn refresh_harness_with<F, Fut>(state: &Arc<DaemonState>, accounts: &[Account], run: F)
where
    F: FnOnce() -> Fut,
    Fut: std::future::Future<Output = Result<String, String>>,
{
    if accounts.is_empty() || !state.provider_usage.agy_run_due(Instant::now()) {
        return;
    }
    let read = agy::fetch("", run).await;
    for account in accounts {
        if read.error.is_some() && read.windows.is_empty() && keeps_last_good(state.provider_usage.get(&account.id)) {
            // One failed `agy usage` run must not blank dials that were good a moment ago. The
            // old figures keep their own `fetched_at`, so routing stops counting them once they
            // are three polls old (`routing::limits`) and the next good read replaces them.
            log::warn!("daemon: agy usage failed for {}, keeping its last figures: {}", account.id, read.error.as_deref().unwrap_or(""));
            continue;
        }
        store(state, ProviderUsage { account_id: account.id.clone(), ..read.clone() });
    }
}

/// Whether `previous` still holds figures worth showing over a failed read: some windows, no
/// error of its own, and read within the last three polls (the age routing stops trusting one at).
fn keeps_last_good(previous: Option<ProviderUsage>) -> bool {
    let max_age = POLL_INTERVAL.as_secs() as i64 * 3;
    previous.is_some_and(|p| p.error.is_none() && !p.windows.is_empty() && p.is_fresh(chrono::Utc::now().timestamp(), max_age))
}

async fn refresh_harness(state: &Arc<DaemonState>, accounts: &[Account]) {
    refresh_harness_with(state, accounts, agy::run_usage_command).await;
}

/// The Endpoint accounts that have a fetcher, with it.
fn fetchable_accounts() -> Vec<(Account, Fetcher)> {
    crate::accounts::load_registry()
        .into_iter()
        .filter_map(|a| {
            let fetcher = a.endpoint.as_ref().and_then(|e| Fetcher::for_preset(e.preset))?;
            a.is_endpoint().then_some((a, fetcher))
        })
        .collect()
}

/// Reads `account`'s figures now, stores them and tells listeners if they
/// changed. A missing key or an address off the preset's host list is stored as
/// an "unknown" with its reason, and makes no call.
pub async fn refresh_account(state: &Arc<DaemonState>, account: &Account, fetcher: Fetcher) -> ProviderUsage {
    let usage = if state.provider_usage.may_fetch(&account.id, fetcher) {
        let read = read_account(account, fetcher, load_api_key(&account.id)).await;
        // The switch can be turned off while the call is in flight; its figures
        // must not land over the "off" the switch just stored.
        if state.provider_usage.may_fetch(&account.id, fetcher) {
            read
        } else {
            ProviderUsage::unknown(&account.id, fetcher.source(), SWITCH_OFF_NOTE)
        }
    } else {
        ProviderUsage::unknown(&account.id, fetcher.source(), SWITCH_OFF_NOTE)
    };
    store(state, usage.clone());
    usage
}

/// The "unknown" an opt-in account carries while its switch is off. Shown as a
/// tooltip; the row's own switch is what says "off".
pub const SWITCH_OFF_NOTE: &str = "Show plan usage is off for this account, so Sir does not ask the provider";

/// Turns an opt-in account's "Show plan usage" on or off, then reads (or
/// clears) its figures at once. `Err` names why nothing changed.
pub async fn set_plan_usage(state: &Arc<DaemonState>, account_id: &str, on: bool) -> Result<(), String> {
    set_plan_usage_among(state, fetchable_accounts(), account_id, on).await
}

async fn set_plan_usage_among(
    state: &Arc<DaemonState>,
    accounts: Vec<(Account, Fetcher)>,
    account_id: &str,
    on: bool,
) -> Result<(), String> {
    let (account, fetcher) = accounts
        .into_iter()
        .find(|(a, _)| a.id == account_id)
        .ok_or_else(|| "no Endpoint account with that id has a usage reader".to_string())?;
    if !fetcher.needs_opt_in() {
        return Err("this account's usage is always shown; it has no switch".to_string());
    }
    let saved = state.provider_usage.set_switch(account_id, on);
    // A turn-off the disk refused is still off in memory, so its figures clear
    // before the error goes back; a refused turn-on was taken back and reads nothing.
    if saved.is_ok() || !on {
        refresh_account(state, &account, fetcher).await;
    }
    saved
}

async fn read_account(account: &Account, fetcher: Fetcher, key: Option<String>) -> ProviderUsage {
    let Some(config) = account.endpoint.as_ref() else {
        return ProviderUsage::unknown(&account.id, fetcher.source(), "not an endpoint account");
    };
    let Some(key) = key else {
        return ProviderUsage::unknown(&account.id, fetcher.source(), "no key stored for this account");
    };
    let Some(origin) = pinned_origin(config, fetcher) else {
        return ProviderUsage::unknown(
            &account.id,
            fetcher.source(),
            "this account's address is not the provider's own, so its key is not sent there",
        );
    };
    fetch_usage(fetcher, &origin, &account.id, &key).await
}

/// Stores `usage` and publishes `USAGE_CHANGED_EVENT` when its content changed.
pub fn store(state: &DaemonState, usage: ProviderUsage) {
    let payload = json!({ "account_id": usage.account_id, "usage": usage });
    if state.provider_usage.set(usage) {
        state.notifier.publish(USAGE_CHANGED_EVENT, payload);
    }
}

async fn poll_all(state: &Arc<DaemonState>) {
    let accounts = fetchable_accounts();
    let harness = harness_accounts();
    let codex = codex_accounts();
    let keep: HashSet<String> =
        accounts.iter().map(|(a, _)| a.id.clone()).chain(harness.iter().map(|a| a.id.clone())).chain(codex.iter().map(|a| a.id.clone())).collect();
    state.provider_usage.retain_accounts(&keep);
    for (account, fetcher) in &accounts {
        refresh_account(state, account, *fetcher).await;
    }
    refresh_harness(state, &harness).await;
    refresh_codex(state, &codex).await;
}

/// Starts the poll over every fetchable Endpoint account. The first tick runs
/// at once, so the cache is warm before the Accounts page opens.
pub fn spawn_poller(state: Arc<DaemonState>) {
    state.provider_usage.load_switches();
    tokio::spawn(async move {
        let mut ticker = tokio::time::interval(POLL_INTERVAL);
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            ticker.tick().await;
            poll_all(&state).await;
        }
    });
}

/// A chat on `account_id` just finished a turn, so its spend moved: refresh
/// now rather than waiting for the poll. Fire-and-forget and debounced; a no-op
/// for any account the hub does not track.
pub fn nudge_after_turn(state: &Arc<DaemonState>, account_id: &str) {
    if !state.provider_usage.nudge_due(account_id, Instant::now()) {
        return;
    }
    refresh_in_background(state, account_id);
}

/// Starts the first read for every fetchable account that has none yet, so a
/// freshly added account shows figures without waiting for the next poll.
/// Debounced per account.
pub fn kick_missing(state: &Arc<DaemonState>) {
    let have = state.provider_usage.snapshot();
    let ids = fetchable_accounts()
        .into_iter()
        .map(|(a, _)| a.id)
        .chain(harness_accounts().into_iter().map(|a| a.id))
        .chain(codex_accounts().into_iter().map(|a| a.id));
    for id in ids {
        if !have.contains_key(&id) && state.provider_usage.try_due(&id, Instant::now()) {
            refresh_in_background(state, &id);
        }
    }
}

fn refresh_in_background(state: &Arc<DaemonState>, account_id: &str) {
    let state = state.clone();
    let account_id = account_id.to_string();
    tokio::spawn(async move {
        if let Some((account, fetcher)) = fetchable_accounts().into_iter().find(|(a, _)| a.id == account_id) {
            refresh_account(&state, &account, fetcher).await;
        } else if harness_accounts().iter().any(|a| a.id == account_id) {
            // One `agy usage` run serves every Google account, behind the 5 minute gap.
            refresh_harness(&state, &harness_accounts()).await;
        } else if let Some(account) = codex_accounts().into_iter().find(|a| a.id == account_id) {
            // One session per account, behind the 5 minute gap.
            refresh_codex(&state, &[account]).await;
        }
    });
}

#[cfg(test)]
mod tests;
