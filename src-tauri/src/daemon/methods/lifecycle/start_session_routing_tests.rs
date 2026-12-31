//! `start_session`'s new chat reads the routing rules like `spawn_chat` does
//! (todo pc-1993 a). `route_new_chat` is driven directly: it runs before any child
//! starts, so none of these needs the `claude` binary. Each holds the temp data dir,
//! whose `accounts.json` is the account list.

use super::start_session::route_new_chat;
use crate::accounts::{Account, AccountKind};
use crate::daemon::lifecycle::StartSessionParams;
use crate::daemon::session::new_session_map;
use crate::daemon::settings_cache::SettingsCache;
use crate::daemon::state::DaemonState;
use crate::daemon::subchats::TempDataDir;
use crate::types::{RouteRule, RoutingConfig, Settings};
use std::sync::Arc;

fn account(id: &str, kind: AccountKind) -> Account {
    let mut a = crate::daemon::lifecycle::provider_gate_tests::endpoint_account();
    a.id = id.into();
    a.label = id.into();
    a.kind = kind;
    if kind != AccountKind::Endpoint {
        a.endpoint = None;
    }
    if kind == AccountKind::Harness {
        a.harness = Some(Default::default());
    }
    a
}

fn state_with(rules: &[(&str, RouteRule)], accounts: &[Account]) -> Arc<DaemonState> {
    crate::accounts::store::save(&crate::settings::paths::accounts_file().unwrap(), accounts).unwrap();
    let settings = Settings {
        routing: RoutingConfig { groups: [("personal".to_string(), rules.iter().map(|(k, r)| (k.to_string(), r.clone())).collect())].into() },
        ..Settings::default()
    };
    DaemonState::new(new_session_map(), SettingsCache::new(settings))
}

fn on(account: &str) -> RouteRule {
    RouteRule { account_id: Some(account.into()), effort: Some("low".into()), ..Default::default() }
}

fn params(account: Option<&str>, resume: Option<&str>) -> StartSessionParams {
    StartSessionParams {
        cwd: std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")),
        model: "opus".into(),
        effort: "high".into(),
        resume_id: resume.map(Into::into),
        account_id: account.map(Into::into),
        fork: false,
        new_session_id: None,
    }
}

fn subs() -> Vec<Account> {
    vec![account("max-1", AccountKind::Subscription), account("max-2", AccountKind::Subscription)]
}

#[test]
fn a_new_chat_with_no_account_picked_takes_the_new_chat_rules_account() {
    let _data = TempDataDir::new();
    let st = state_with(&[("new_chat", on("max-2"))], &subs());
    let mut p = params(None, None);
    let applied = route_new_chat(&st, &mut p, false).unwrap().expect("a rule applied");
    assert_eq!(p.account_id.as_deref(), Some("max-2"));
    assert_eq!(applied.kind, "new_chat");
    assert_eq!((p.model.as_str(), p.effort.as_str()), ("opus", "high"), "what the picker sent is Joe's pick, the rule does not override it");
}

#[test]
fn an_account_picked_by_hand_beats_the_rule() {
    let _data = TempDataDir::new();
    let st = state_with(&[("new_chat", on("max-2"))], &subs());
    let mut p = params(Some("max-1"), None);
    route_new_chat(&st, &mut p, false).unwrap();
    assert_eq!(p.account_id.as_deref(), Some("max-1"));
}

#[test]
fn a_chat_that_starts_with_subchats_on_follows_the_main_chat_rule() {
    let _data = TempDataDir::new();
    let st = state_with(&[("new_chat", on("max-1")), ("main_chat", on("max-2"))], &subs());
    let mut p = params(None, None);
    let applied = route_new_chat(&st, &mut p, true).unwrap().expect("a rule applied");
    assert_eq!((p.account_id.as_deref(), applied.kind.as_str()), (Some("max-2"), "main_chat"));
}

#[test]
fn a_resume_and_a_kind_with_no_rule_are_left_exactly_as_sent() {
    let _data = TempDataDir::new();
    let st = state_with(&[("new_chat", on("max-2"))], &subs());
    let mut resumed = params(None, Some("old-chat"));
    assert!(route_new_chat(&st, &mut resumed, false).unwrap().is_none());
    assert_eq!(resumed.account_id, None, "a resume continues a chat, no rule moves it");
    let mut plain = params(None, None);
    assert!(route_new_chat(&st, &mut plain, true).unwrap().is_none(), "no main_chat rule here");
    assert_eq!((plain.account_id, plain.model.as_str(), plain.effort.as_str()), (None, "opus", "high"));
}

#[test]
fn a_rule_naming_an_api_credit_account_never_moves_the_chat_there() {
    let _data = TempDataDir::new();
    let st = state_with(&[("new_chat", on("odd"))], &[account("odd", AccountKind::ApiCredit), account("max-1", AccountKind::Subscription)]);
    let mut p = params(None, None);
    route_new_chat(&st, &mut p, false).unwrap();
    assert_eq!(p.account_id, None, "the chat stays on the account it would have run on");
}

/// Joe, 2026-12-29: any row may name any provider. The Claude tier the picker sent is no model on a
/// Google account, so the chat takes that account's own default model and an effort it offers.
#[test]
fn a_rule_naming_a_google_account_moves_the_chat_there_on_the_accounts_own_model() {
    let _data = TempDataDir::new();
    let mut g = account("g1", AccountKind::Harness);
    g.harness = Some(crate::accounts::model::HarnessConfig {
        models: vec![crate::accounts::model::HarnessModel { id: "gemini-4-hydrogen".into(), label: "Gemini 4".into(), efforts: vec!["low".into(), "medium".into()] }],
        default_model: Some("gemini-4-hydrogen".into()),
        ..Default::default()
    });
    for kind in ["new_chat", "main_chat"] {
        let st = state_with(&[(kind, RouteRule { account_id: Some("g1".into()), ..Default::default() })], &[g.clone(), account("max-1", AccountKind::Subscription)]);
        let mut p = params(None, None);
        route_new_chat(&st, &mut p, kind == "main_chat").unwrap().expect("a rule applied");
        assert_eq!(p.account_id.as_deref(), Some("g1"), "{kind}");
        assert_eq!((p.model.as_str(), p.effort.as_str()), ("gemini-4-hydrogen", "medium"), "{kind}: not the picker's opus/high");
    }
}

/// A Google account with no model and no default cannot run a chat: the start fails with that
/// account's own error, never a Claude tier id on it.
#[test]
fn a_rule_naming_a_google_account_with_no_model_fails_the_start() {
    let _data = TempDataDir::new();
    let g = account("g1", AccountKind::Harness);
    let st = state_with(&[("new_chat", RouteRule { account_id: Some("g1".into()), ..Default::default() })], &[g, account("max-1", AccountKind::Subscription)]);
    let mut p = params(None, None);
    p.model = String::new();
    let err = route_new_chat(&st, &mut p, false).expect_err("no model on g1");
    assert!(err.contains("g1"), "{err}");
    assert_eq!(p.account_id, None, "nothing was changed on the params");
}
