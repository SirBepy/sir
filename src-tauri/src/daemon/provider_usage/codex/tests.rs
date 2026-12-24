use super::*;
use crate::accounts::model::{HarnessModel, HarnessProvider};
use crate::accounts::{Account, AccountKind};
use crate::chat_core::drivers::codex::ChatGptAccount;
use crate::daemon::provider_usage::{refresh_codex_with, ProviderUsageHub};
use crate::daemon::session::new_session_map;
use crate::daemon::settings_cache::SettingsCache;
use crate::daemon::state::DaemonState;
use crate::types::Settings;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;


fn window(used: f64, resets: Option<i64>, mins: Option<i64>) -> RateWindow {
    RateWindow { used_percent: used, resets_at: resets, duration_mins: mins }
}

fn limits() -> RateLimits {
    RateLimits { primary: Some(window(42.0, Some(1_800_000_000), Some(300))), secondary: Some(window(7.0, Some(1_800_400_000), Some(10080))) }
}

fn model(id: &str, is_default: bool) -> CodexModel {
    CodexModel { id: id.into(), label: id.to_uppercase(), efforts: vec!["low".into(), "high".into()], is_default }
}

fn info(limits: Result<RateLimits, CodexError>, models: Result<Vec<CodexModel>, CodexError>) -> CodexInfo {
    CodexInfo { account: ChatGptAccount { email: None, plan: Some("plus".into()) }, models, limits }
}

#[test]
fn the_two_windows_are_named_by_their_length_and_keep_percent_used_and_reset() {
    let w = windows_of(&limits());
    assert_eq!(w.iter().map(|w| w.label.as_str()).collect::<Vec<_>>(), ["5h limit", "Weekly limit"], "the labels the dials look for");
    assert_eq!((w[0].used_pct, w[1].used_pct), (Some(42.0), Some(7.0)));
    assert_eq!(w[0].resets_at.as_deref(), Some("2027-01-15T08:00:00+00:00"));
    assert!(w.iter().all(|w| w.group.is_none()), "Codex has one pool, so no group");
}

#[test]
fn a_window_of_another_length_or_with_none_gets_a_label_of_its_own() {
    let l = RateLimits { primary: Some(window(1.0, None, Some(2880))), secondary: Some(window(2.0, None, None)) };
    let w = windows_of(&l);
    assert_eq!(w[0].label, "2d limit");
    assert_eq!(w[1].label, "Secondary limit");
    assert_eq!(w[0].resets_at, None, "an unstarted window keeps no reset");
    assert_eq!(window_label(Some(180), "x"), "3h limit");
    assert_eq!(window_label(Some(45), "x"), "45 min limit");
}

#[test]
fn a_good_read_gives_figures_and_the_model_list() {
    let r = read_from("codex", Ok(info(Ok(limits()), Ok(vec![model("gpt-a", true)]))));
    assert_eq!((r.usage.account_id.as_str(), r.usage.source.as_str(), r.usage.error.as_deref()), ("codex", "codex", None));
    assert_eq!(r.usage.windows.len(), 2);
    assert_eq!(r.models.unwrap()[0].id, "gpt-a");
}

#[test]
fn a_failed_half_leaves_the_other_half() {
    let no_models = read_from("codex", Ok(info(Ok(limits()), Err(CodexError::other("no catalog")))));
    assert_eq!(no_models.usage.windows.len(), 2);
    assert!(no_models.models.is_none(), "a failed list is not an empty one");

    let no_limits = read_from("codex", Ok(info(Err(CodexError::other("no window")), Ok(vec![model("gpt-a", false)]))));
    assert!(no_limits.usage.windows.is_empty());
    assert_eq!(no_limits.usage.error.as_deref(), Some("no window"));
    assert_eq!(no_limits.models.unwrap().len(), 1);
}

#[test]
fn a_failed_read_is_an_unknown_that_says_why_and_never_repeats_the_servers_last_words() {
    let died = read_from("codex", Err(CodexError::died("the app-server process ended: secret stderr line")));
    assert_eq!(died.usage.error.as_deref(), Some("Codex stopped before it answered"));
    assert!(died.usage.windows.is_empty() && died.models.is_none());
    let auth = read_from("codex", Err(CodexError::auth("Codex is not signed in with ChatGPT for this account.")));
    assert_eq!(auth.usage.error.as_deref(), Some("Codex is not signed in with ChatGPT for this account."));
}

fn config(models: &[&str], default: Option<&str>) -> HarnessConfig {
    HarnessConfig {
        provider: HarnessProvider::Codex,
        models: models.iter().map(|m| HarnessModel { id: (*m).into(), label: (*m).into(), efforts: vec![] }).collect(),
        default_model: default.map(str::to_string),
        ..Default::default()
    }
}

#[test]
fn the_model_list_lands_in_the_account_with_each_models_efforts_and_the_servers_default() {
    let mut c = config(&[], None);
    assert!(apply_models(&mut c, &[model("gpt-a", false), model("gpt-b", true)]));
    assert_eq!(c.models.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), ["gpt-a", "gpt-b"]);
    assert_eq!(c.models[1].efforts, ["low", "high"]);
    assert_eq!(c.default_model.as_deref(), Some("gpt-b"));
    assert!(!apply_models(&mut c, &[model("gpt-a", false), model("gpt-b", true)]), "the same list changes nothing");
}

#[test]
fn a_default_the_user_kept_survives_a_refresh_until_the_server_drops_it() {
    let mut c = config(&["gpt-a", "gpt-b"], Some("gpt-a"));
    apply_models(&mut c, &[model("gpt-a", false), model("gpt-b", true)]);
    assert_eq!(c.default_model.as_deref(), Some("gpt-a"), "still offered, so still the pick");
    apply_models(&mut c, &[model("gpt-b", true), model("gpt-c", false)]);
    assert_eq!(c.default_model.as_deref(), Some("gpt-b"), "gone from the list, so the server's default");
}

#[test]
fn an_empty_list_changes_nothing() {
    let mut c = config(&["gpt-a"], Some("gpt-a"));
    assert!(!apply_models(&mut c, &[]));
    assert_eq!(c, config(&["gpt-a"], Some("gpt-a")));
}

// ---- the hub ----

fn codex_account() -> Account {
    Account {
        id: "codex".into(),
        label: "ChatGPT".into(),
        colour: String::new(),
        icon: String::new(),
        config_dir: PathBuf::from("C:/x"),
        chrome_profile_dir: PathBuf::from("C:/y"),
        email: String::new(),
        org_uuid: String::new(),
        subscription_tier: String::new(),
        created_at: "2026-12-24T00:00:00Z".into(),
        fleet_eligible: false,
        kind: AccountKind::Harness,
        endpoint: None,
        harness: Some(config(&[], None)),
    }
}

fn state() -> Arc<DaemonState> {
    DaemonState::new(new_session_map(), SettingsCache::new(Settings::default()))
}

#[tokio::test]
async fn a_poll_stores_the_figures_and_saves_the_models_and_a_second_one_inside_the_gap_reads_nothing() {
    let _data = crate::daemon::subchats::TempDataDir::new();
    let account = codex_account();
    crate::accounts::store::save(&crate::settings::paths::accounts_file().unwrap(), &[account.clone()]).unwrap();
    let state = state();
    let calls = AtomicUsize::new(0);
    let run = |_: &Account| {
        calls.fetch_add(1, Ordering::SeqCst);
        async { Ok(info(Ok(limits()), Ok(vec![model("gpt-a", true)]))) }
    };
    refresh_codex_with(&state, std::slice::from_ref(&account), run).await;
    refresh_codex_with(&state, std::slice::from_ref(&account), run).await;
    assert_eq!(calls.load(Ordering::SeqCst), 1, "one session per account per gap");
    let usage = state.provider_usage.get("codex").expect("stored");
    assert_eq!(usage.windows.len(), 2);
    let saved = crate::accounts::load_registry().remove(0).harness.unwrap();
    assert_eq!(saved.models.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), ["gpt-a"]);
    assert_eq!(saved.default_model.as_deref(), Some("gpt-a"));
}

#[tokio::test]
async fn one_failed_read_keeps_the_last_good_figures_instead_of_blanking_the_dials() {
    let _data = crate::daemon::subchats::TempDataDir::new();
    let account = codex_account();
    let state = state();
    refresh_codex_with(&state, std::slice::from_ref(&account), |_| async { Ok(info(Ok(limits()), Ok(vec![]))) }).await;
    // The gap is per account, so a second read needs a fresh hub clock: clear it the way a later poll would see it.
    state.provider_usage.codex_last_run.lock().unwrap().clear();
    refresh_codex_with(&state, std::slice::from_ref(&account), |_| async { Err(CodexError::died("gone")) }).await;
    let usage = state.provider_usage.get("codex").unwrap();
    assert_eq!(usage.windows.len(), 2);
    assert_eq!(usage.error, None, "the good read is still what is shown");
}

#[tokio::test]
async fn a_failed_first_read_is_stored_as_an_unknown() {
    let _data = crate::daemon::subchats::TempDataDir::new();
    let account = codex_account();
    let state = state();
    refresh_codex_with(&state, std::slice::from_ref(&account), |_| async { Err(CodexError::auth("not signed in")) }).await;
    let usage = state.provider_usage.get("codex").unwrap();
    assert!(usage.windows.is_empty());
    assert_eq!(usage.error.as_deref(), Some("not signed in"));
}

#[test]
fn a_removed_account_loses_its_gap_with_its_figures() {
    let hub = ProviderUsageHub::new();
    let t0 = std::time::Instant::now();
    assert!(hub.codex_run_due("gone", t0));
    hub.retain_accounts(&std::collections::HashSet::new());
    assert!(hub.codex_run_due("gone", t0 + Duration::from_secs(1)), "a re-added account reads at once");
}

#[test]
fn the_gap_is_kept_per_account() {
    let hub = ProviderUsageHub::new();
    let t0 = std::time::Instant::now();
    assert!(hub.codex_run_due("a", t0));
    assert!(!hub.codex_run_due("a", t0 + Duration::from_secs(299)));
    assert!(hub.codex_run_due("b", t0 + Duration::from_secs(1)), "another account has its own gap");
    assert!(hub.codex_run_due("a", t0 + Duration::from_secs(301)));
}
