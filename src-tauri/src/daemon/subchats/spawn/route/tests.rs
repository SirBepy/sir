use super::*;
use crate::daemon::lifecycle::provider_gate_tests::endpoint_account;
use crate::daemon::session::new_session_map;
use crate::daemon::settings_cache::SettingsCache;
use crate::daemon::subchats::{spawn::plan, spawn::plan_remote, SubchatArgs};
use crate::types::{RouteRange, RouteRule, RoutingConfig, Settings};
use std::sync::Arc;

const ROOT: &str = env!("CARGO_MANIFEST_DIR");

fn rule(account: Option<&str>, model: Option<&str>, effort: Option<&str>) -> RouteRule {
    RouteRule { account_id: account.map(Into::into), model: model.map(Into::into), effort: effort.map(Into::into), ..Default::default() }
}

fn accounts() -> Vec<Account> {
    let mut ep = endpoint_account();
    ep.endpoint.as_mut().unwrap().models = vec!["deepseek-flash".into(), "deepseek-v4-pro".into()];
    vec![ep]
}

/// A state whose project at `ROOT` bills under personal with `rules`.
fn state_with(rules: &[(&str, RouteRule)]) -> Arc<DaemonState> {
    let mut settings = Settings::default();
    crate::settings::upsert_project_for_cwd(&mut settings, std::path::Path::new(ROOT), "2026-11-23T00:00:00Z");
    settings.routing = RoutingConfig {
        groups: [("personal".to_string(), rules.iter().map(|(k, r)| (k.to_string(), r.clone())).collect())].into(),
    };
    DaemonState::new(new_session_map(), SettingsCache::new(settings))
}

fn main_row(st: &DaemonState, id: &str) {
    st.registry.upsert_interactive(id, std::path::Path::new(ROOT), "proj", "2026-11-23T00:00:00Z");
}

fn args(writes: bool) -> SubchatArgs {
    SubchatArgs {
        task: Some("t".into()),
        goal: Some("g".into()),
        done_when: Some("d".into()),
        writes: Some(writes),
        files: writes.then(|| vec!["a.rs".into()]),
        ..Default::default()
    }
}

fn cfg() -> ChatConfig {
    ChatConfig { subchats_on: true, ..Default::default() }
}

fn plan_for(
    st: &DaemonState,
    parent: &str,
    writes: bool,
    model: Option<&str>,
    effort: Option<&str>,
) -> Result<crate::daemon::subchats::spawn::SubPlan, String> {
    main_row(st, parent);
    plan(st, parent, &cfg(), ROOT, None, model, effort, Some("job"), &args(writes), &accounts()).map(|p| p.expect("a sub plan"))
}

#[test]
fn a_sub_follows_the_rule_of_the_kind_it_was_spawned_with() {
    let st = state_with(&[("review", rule(None, Some("opus"), Some("high"))), ("research", rule(None, Some("sonnet"), Some("high")))]);
    main_row(&st, "rt-kind");
    let mut review = args(false);
    review.kind = Some("review".into());
    let p = plan(&st, "rt-kind", &cfg(), ROOT, None, None, None, Some("job"), &review, &accounts()).unwrap().expect("a sub plan");
    assert_eq!(p.model, "opus", "the review rule applies, not the research rule a read-only sub used to get");
    assert_eq!(p.routing.expect("applied").kind, "review");
    // No kind named: the name and flags decide, as they do for the Plan card's icon.
    let named = plan(&st, "rt-kind", &cfg(), ROOT, None, None, None, Some("review-header"), &args(false), &accounts()).unwrap().expect("a sub plan");
    assert_eq!((named.model.as_str(), named.routing.expect("applied").kind.as_str()), ("opus", "review"));
    let plain = plan_for(&st, "rt-kind2", false, None, None).unwrap();
    assert_eq!((plain.model.as_str(), plain.routing.expect("applied").kind.as_str()), ("sonnet", "research"));
}

#[test]
fn a_sub_with_no_rule_plans_exactly_as_before() {
    let st = state_with(&[]);
    let p = plan_for(&st, "rt-none", true, None, None).unwrap();
    assert_eq!((p.model.as_str(), p.effort.as_str(), p.account_id.clone(), p.routing.is_none()), ("sonnet", "medium", None, true));
}

#[test]
fn a_writing_sub_follows_the_build_rule_and_a_read_only_one_the_research_rule() {
    let st = state_with(&[("build", rule(Some("ep-1"), Some("deepseek-v4-pro"), Some("high"))), ("research", rule(None, Some("opus"), None))]);
    let w = plan_for(&st, "rt-build", true, Some("sonnet"), Some("high")).unwrap();
    // An Endpoint account: no tier rules, the rule's model, and the main chat's Claude tier is not sent.
    assert_eq!((w.model.as_str(), w.effort.as_str(), w.account_id.as_deref()), ("deepseek-v4-pro", "high", Some("ep-1")));
    let applied = w.routing.expect("applied");
    assert_eq!(applied.kind, "build");
    assert!(applied.notes.iter().any(|n| n.contains("sonnet")), "{:?}", applied.notes);
    let r = plan_for(&st, "rt-research", false, None, None).unwrap();
    assert_eq!((r.model.as_str(), r.effort.as_str(), r.account_id.clone()), ("opus", "high", None));
    assert_eq!(r.routing.expect("applied").kind, "research");
}

#[test]
fn an_opus_rule_for_a_writing_sub_runs_opus() {
    let st = state_with(&[("build", rule(None, Some("opus"), Some("high")))]);
    let p = plan_for(&st, "rt-opus", true, None, None).unwrap();
    assert_eq!((p.model.as_str(), p.effort.as_str()), ("opus", "high"), "Joe's rule may name Opus for a writer");
    assert_eq!(p.routing.expect("applied").kind, "build");
    // The rule beats the main chat's own pick, so its Sonnet is not what runs.
    let beaten = plan_for(&st, "rt-opus3", true, Some("sonnet"), Some("high")).unwrap();
    assert_eq!((beaten.model.as_str(), beaten.effort.as_str()), ("opus", "high"));
}

#[test]
fn the_main_chats_own_opus_pick_for_a_writer_is_still_refused_when_no_rule_names_a_model() {
    let st = state_with(&[("build", rule(None, None, None))]);
    let err = plan_for(&st, "rt-opus2", true, Some("opus"), Some("high")).err().expect("refused");
    assert!(err.contains("cannot edit files"), "{err}");
    let no_rule = state_with(&[]);
    let err = plan_for(&no_rule, "rt-opus4", true, Some("opus"), Some("high")).err().expect("refused");
    assert!(err.contains("cannot edit files"), "{err}");
}

#[test]
fn a_rule_never_lifts_the_haiku_refusal() {
    let st = state_with(&[("build", rule(None, Some("haiku"), Some("high")))]);
    let p = plan_for(&st, "rt-haiku", true, None, None).unwrap();
    assert_eq!(p.model, "sonnet", "a rule's haiku falls back to the tier default");
}

#[test]
fn a_rule_with_no_range_beats_the_model_and_effort_the_main_chat_passed() {
    let st = state_with(&[("research", rule(None, Some("opus"), Some("high")))]);
    let p = plan_for(&st, "rt-bind", false, Some("sonnet"), Some("medium")).unwrap();
    assert_eq!((p.model.as_str(), p.effort.as_str()), ("opus", "high"), "the kind's default decides, not the main chat's pick");
    let applied = p.routing.expect("applied");
    assert_eq!(applied.source, crate::routing::Source::GroupRule);
    assert!(applied.notes.iter().any(|n| n.contains("sonnet") && n.contains("opus")), "{:?}", applied.notes);
}

#[test]
fn a_rule_with_a_range_still_lets_the_main_chats_pick_stand() {
    let ranged_rule = RouteRule { model: Some("opus".into()), effort: Some("high".into()), range: Some(RouteRange::default()), ..Default::default() };
    let st = state_with(&[("research", ranged_rule)]);
    let p = plan_for(&st, "rt-range", false, Some("sonnet"), Some("medium")).unwrap();
    assert_eq!((p.model.as_str(), p.effort.as_str()), ("sonnet", "medium"));
}

#[test]
fn a_rule_tier_no_sub_may_run_falls_back_to_the_main_chats_own_pick() {
    // Opus offers only high, so a rule's Opus at medium is no tier: the main chat's pick runs.
    let st = state_with(&[("build", rule(None, Some("opus"), Some("medium")))]);
    let p = plan_for(&st, "rt-bind-w", true, Some("sonnet"), Some("high")).unwrap();
    assert_eq!((p.model.as_str(), p.effort.as_str()), ("sonnet", "high"), "the rule is refused, so what the main chat passed runs");
    let notes = p.routing.expect("a note says why").notes;
    assert!(notes.iter().any(|n| n.contains("tier default") && n.contains("opus")), "{notes:?}");
}

#[test]
fn a_rule_that_only_sets_the_account_runs_the_accounts_own_first_model() {
    let st = state_with(&[("build", rule(Some("ep-1"), None, None))]);
    let p = plan_for(&st, "rt-acct", true, Some("sonnet"), Some("high")).unwrap();
    assert_eq!((p.model.as_str(), p.account_id.as_deref()), ("deepseek-flash", Some("ep-1")));
}

#[test]
fn the_range_clamps_a_main_chats_tier_and_the_spawn_result_says_so() {
    let ranged = RouteRule { range: Some(RouteRange { min_effort: Some("high".into()), ..Default::default() }), ..Default::default() };
    let st = state_with(&[("build", ranged)]);
    let p = plan_for(&st, "rt-clamp", true, Some("sonnet"), Some("medium")).unwrap();
    assert_eq!((p.model.as_str(), p.effort.as_str()), ("sonnet", "high"));
    let applied = p.routing.expect("applied");
    let mut body = serde_json::json!({"ok": true});
    applied.attach(&mut body);
    assert!(body["routing_note"].as_str().unwrap().contains("medium"), "{body}");
    assert_eq!(body["routing"]["effort"], "high");
}

// ---- provider: a Google (Harness) account, only where asked ----------------------

fn google() -> Account {
    use crate::accounts::model::{HarnessConfig, HarnessModel};
    let model = |id: &str, efforts: &[&str]| HarnessModel { id: id.into(), label: id.into(), efforts: efforts.iter().map(|e| e.to_string()).collect() };
    let mut a = endpoint_account();
    a.endpoint = None;
    a.id = "g-1".into();
    a.label = "Google".into();
    a.kind = AccountKind::Harness;
    a.harness = Some(HarnessConfig {
        models: vec![model("fake-hydrogen", &["minimal", "deep"]), model("fake-neon", &["low", "medium", "high"])],
        default_model: Some("fake-neon".into()),
        ..Default::default()
    });
    a
}

fn subscription() -> Account {
    let mut a = google();
    a.harness = None;
    a.id = "sub-1".into();
    a.label = "Claude".into();
    a.kind = AccountKind::Subscription;
    a
}

fn with_provider(provider: Option<&str>) -> SubchatArgs {
    SubchatArgs { provider: provider.map(Into::into), ..args(false) }
}

fn plan_on(
    st: &DaemonState,
    parent: &str,
    main_account: &str,
    a: &SubchatArgs,
    model: Option<&str>,
    effort: Option<&str>,
    accounts: &[Account],
) -> Result<crate::daemon::subchats::spawn::SubPlan, String> {
    main_row(st, parent);
    let cfg = ChatConfig { subchats_on: true, account_id: main_account.into(), ..Default::default() };
    plan(st, parent, &cfg, ROOT, None, model, effort, Some("job"), a, accounts).map(|p| p.expect("a sub plan"))
}

#[test]
fn provider_google_runs_a_claude_mains_sub_on_the_google_accounts_own_default_model() {
    let st = state_with(&[]);
    let accounts = vec![subscription(), google()];
    let p = plan_on(&st, "pg-1", "sub-1", &with_provider(Some("google")), None, None, &accounts).unwrap();
    assert_eq!((p.model.as_str(), p.effort.as_str(), p.account_id.as_deref()), ("fake-neon", "medium", Some("g-1")));
}

#[test]
fn provider_google_takes_a_model_and_effort_from_the_google_accounts_own_list() {
    let st = state_with(&[]);
    let accounts = vec![subscription(), google()];
    let p = plan_on(&st, "pg-2", "sub-1", &with_provider(Some("google")), Some("fake-hydrogen"), Some("deep"), &accounts).unwrap();
    assert_eq!((p.model.as_str(), p.effort.as_str()), ("fake-hydrogen", "deep"));
    // An effort the model does not offer is not sent: it falls to the first one it lists, with a note.
    let p = plan_on(&st, "pg-3", "sub-1", &with_provider(Some("google")), Some("fake-hydrogen"), Some("high"), &accounts).unwrap();
    assert_eq!((p.model.as_str(), p.effort.as_str()), ("fake-hydrogen", "minimal"));
    assert!(p.routing.expect("a note").notes.iter().any(|n| n.contains("high")));
}

#[test]
fn a_model_the_google_account_does_not_have_is_refused_when_the_caller_named_it() {
    let st = state_with(&[]);
    let accounts = vec![subscription(), google()];
    let err = plan_on(&st, "pg-4", "sub-1", &with_provider(Some("google")), Some("sonnet"), None, &accounts).err().expect("refused");
    assert!(err.contains("fake-neon") && err.contains("sonnet"), "{err}");
}

#[test]
fn a_rule_never_replaces_a_model_or_effort_the_google_account_has_with_one_it_lacks() {
    let st = state_with(&[("research", rule(None, Some("opus"), Some("high")))]);
    let accounts = vec![subscription(), google()];
    // opus is no Google model, and fake-hydrogen offers no "high": the pick stands.
    let p = plan_on(&st, "pg-bind", "sub-1", &with_provider(Some("google")), Some("fake-hydrogen"), Some("deep"), &accounts).unwrap();
    assert_eq!((p.model.as_str(), p.effort.as_str()), ("fake-hydrogen", "deep"));
    // A Google account with no model list serves any id, yet a rule's Claude tier still does not replace the pick.
    let mut open = google();
    open.harness.as_mut().unwrap().models.clear();
    let p = plan_on(&st, "pg-bind-open", "sub-1", &with_provider(Some("google")), Some("fake-neon"), Some("low"), &[subscription(), open]).unwrap();
    assert_eq!(p.model.as_str(), "fake-neon");
    // fake-neon offers high, so an effort rule binds there.
    let st = state_with(&[("research", rule(None, None, Some("high")))]);
    let p = plan_on(&st, "pg-bind2", "sub-1", &with_provider(Some("google")), Some("fake-neon"), Some("low"), &accounts).unwrap();
    assert_eq!((p.model.as_str(), p.effort.as_str()), ("fake-neon", "high"));
}

#[test]
fn provider_google_with_no_google_account_is_refused_naming_that() {
    let st = state_with(&[]);
    let err = plan_on(&st, "pg-5", "sub-1", &with_provider(Some("google")), None, None, &[subscription()]).err().expect("refused");
    assert!(err.contains("Google account"), "{err}");
}

#[test]
fn provider_google_never_lands_on_a_chatgpt_account() {
    let st = state_with(&[]);
    let mut codex = google();
    codex.id = "c-1".into();
    codex.label = "ChatGPT".into();
    codex.harness.as_mut().unwrap().provider = crate::accounts::model::HarnessProvider::Codex;
    // Only a ChatGPT account beside the subscription: there is no Google account to run on.
    let err = plan_on(&st, "pg-codex-1", "sub-1", &with_provider(Some("google")), None, None, &[subscription(), codex.clone()]).err().expect("refused");
    assert!(err.contains("Google account"), "{err}");
    // With the ChatGPT account first in the list, the Google one still wins.
    let p = plan_on(&st, "pg-codex-2", "sub-1", &with_provider(Some("google")), None, None, &[subscription(), codex, google()]).unwrap();
    assert_eq!(p.account_id.as_deref(), Some("g-1"));
}

#[test]
fn a_google_mains_sub_inherits_google_and_provider_claude_goes_back_to_a_subscription() {
    let st = state_with(&[]);
    let accounts = vec![subscription(), google()];
    let inherited = plan_on(&st, "pg-6", "g-1", &with_provider(None), None, None, &accounts).unwrap();
    assert_eq!((inherited.model.as_str(), inherited.account_id.as_deref()), ("fake-neon", None), "no provider: the sub keeps the main chat's own account (no id is set) and runs its default model");
    let back = plan_on(&st, "pg-7", "g-1", &with_provider(Some("claude")), None, None, &accounts).unwrap();
    assert_eq!((back.model.as_str(), back.account_id.as_deref()), ("sonnet", Some("sub-1")));
}

fn chatgpt() -> Account {
    let mut a = google();
    a.id = "c-1".into();
    a.label = "ChatGPT".into();
    let h = a.harness.as_mut().unwrap();
    h.provider = crate::accounts::model::HarnessProvider::Codex;
    h.models = vec![crate::accounts::model::HarnessModel { id: "gpt-a".into(), label: "GPT A".into(), efforts: vec!["low".into(), "high".into()] }];
    h.default_model = Some("gpt-a".into());
    a
}

#[test]
fn provider_codex_runs_a_claude_mains_sub_on_the_chatgpt_accounts_own_default_model() {
    let st = state_with(&[]);
    let accounts = vec![subscription(), google(), chatgpt()];
    let p = plan_on(&st, "pc-1", "sub-1", &with_provider(Some("codex")), None, None, &accounts).unwrap();
    assert_eq!((p.model.as_str(), p.effort.as_str(), p.account_id.as_deref()), ("gpt-a", "low", Some("c-1")), "the Google account beside it is not taken");
    // A model the account does not list is refused when the caller named it; one it lists is used.
    let err = plan_on(&st, "pc-2", "sub-1", &with_provider(Some("codex")), Some("fake-neon"), None, &accounts).err().expect("refused");
    assert!(err.contains("gpt-a"), "{err}");
    let p = plan_on(&st, "pc-3", "sub-1", &with_provider(Some("codex")), Some("gpt-a"), Some("high"), &accounts).unwrap();
    assert_eq!((p.model.as_str(), p.effort.as_str()), ("gpt-a", "high"));
}

#[test]
fn provider_codex_with_no_chatgpt_account_is_refused_naming_that() {
    let st = state_with(&[]);
    let err = plan_on(&st, "pc-4", "sub-1", &with_provider(Some("codex")), None, None, &[subscription(), google()]).err().expect("refused");
    assert!(err.contains("ChatGPT account"), "{err}");
}

#[test]
fn a_gate_and_a_paired_machine_never_take_provider_codex() {
    let st = state_with(&[]);
    let accounts = vec![subscription(), chatgpt()];
    let gate = SubchatArgs { gate: Some(true), provider: Some("codex".into()), ..Default::default() };
    main_row(&st, "pc-5");
    let cfg = ChatConfig { subchats_on: true, account_id: "sub-1".into(), ..Default::default() };
    let err = plan(&st, "pc-5", &cfg, ROOT, Some("push it"), None, None, Some("push"), &gate, &accounts).err().expect("refused");
    assert!(err.contains("gate"), "{err}");
    let err = plan_remote(&st, "pc-5", &cfg, None, None, None, Some("job"), &with_provider(Some("codex")), &accounts).err().expect("refused");
    assert!(err.contains("ChatGPT sub"), "{err}");
}

#[test]
fn a_gate_never_runs_on_google_even_from_a_google_main() {
    let st = state_with(&[]);
    let accounts = vec![subscription(), google()];
    let gate = SubchatArgs { gate: Some(true), provider: Some("google".into()), ..Default::default() };
    main_row(&st, "pg-9");
    let cfg = ChatConfig { subchats_on: true, account_id: "g-1".into(), ..Default::default() };
    let err = plan(&st, "pg-9", &cfg, ROOT, Some("push it"), None, None, Some("push"), &gate, &accounts).err().expect("refused");
    assert!(err.contains("gate"), "{err}");
    // From a Google main, a gate with no provider is placed on the Claude account.
    let gate = SubchatArgs { provider: None, ..gate };
    let p = plan(&st, "pg-9", &cfg, ROOT, Some("push it"), None, None, Some("push"), &gate, &accounts).unwrap().expect("a sub plan");
    assert_eq!(p.account_id.as_deref(), Some("sub-1"));
}

/// A state whose default account is `default_id`, for a chat that names no account of its own.
fn state_with_default(default_id: &str) -> Arc<DaemonState> {
    let mut settings = Settings::default();
    crate::settings::upsert_project_for_cwd(&mut settings, std::path::Path::new(ROOT), "2026-11-23T00:00:00Z");
    settings.default_account_id = Some(default_id.into());
    DaemonState::new(new_session_map(), SettingsCache::new(settings))
}

#[test]
fn provider_claude_from_a_chat_on_an_endpoint_default_account_goes_to_a_subscription() {
    let st = state_with_default("ep-1");
    let mut accounts = accounts();
    accounts.push(subscription());
    // The chat names no account, so the default (an Endpoint one) is what it runs on.
    let p = plan_on(&st, "pc-1", "", &with_provider(Some("claude")), None, None, &accounts).unwrap();
    assert_eq!((p.model.as_str(), p.account_id.as_deref()), ("sonnet", Some("sub-1")));
    let kept = plan_on(&st, "pc-2", "", &with_provider(None), None, None, &accounts).unwrap();
    assert_eq!(kept.account_id, None, "no provider: the sub keeps the chat's own account");
}

#[test]
fn a_gate_on_an_endpoint_main_keeps_that_account_and_only_a_google_mains_gate_moves() {
    let st = state_with(&[]);
    let mut accounts = accounts();
    accounts.push(subscription());
    let gate = SubchatArgs { gate: Some(true), ..Default::default() };
    main_row(&st, "pc-3");
    let cfg = ChatConfig { subchats_on: true, account_id: "ep-1".into(), ..Default::default() };
    let p = plan(&st, "pc-3", &cfg, ROOT, Some("push it"), None, None, Some("push"), &gate, &accounts).unwrap().expect("a sub plan");
    assert_eq!(p.account_id, None, "an Endpoint main's gate runs where it ran before, on the main chat's own account");
}

/// Settings > Models & effort: a `build` rule naming the Google account runs the implementer on
/// Gemini, with the rule's model and effort, whatever Claude tier the main chat passed.
#[test]
fn a_build_rule_naming_google_runs_the_writing_sub_on_gemini() {
    let st = state_with(&[("build", rule(Some("g-1"), Some("fake-hydrogen"), Some("deep")))]);
    let accounts = vec![subscription(), google()];
    let writer = SubchatArgs { provider: None, ..args(true) };
    let p = plan_on(&st, "pg-10", "sub-1", &writer, Some("sonnet"), Some("medium"), &accounts).unwrap();
    assert_eq!(p.account_id.as_deref(), Some("g-1"), "the rule moved the implementer to the Google account");
    assert_eq!((p.model.as_str(), p.effort.as_str()), ("fake-hydrogen", "deep"));
    // With the rule naming only the account, the main chat's Claude tier is not a Gemini model: the account's default runs.
    let st = state_with(&[("build", rule(Some("g-1"), None, None))]);
    let p = plan_on(&st, "pg-11", "sub-1", &writer, Some("sonnet"), Some("medium"), &accounts).unwrap();
    assert_eq!((p.account_id.as_deref(), p.model.as_str(), p.effort.as_str()), (Some("g-1"), "fake-neon", "medium"));
    // A read-only sub is another kind, so the build rule leaves it alone.
    let reader = plan_on(&st, "pg-12", "sub-1", &with_provider(None), None, None, &accounts).unwrap();
    assert_ne!(reader.account_id.as_deref(), Some("g-1"));
}

/// The push gate stays on Claude, even when its rule names the Google account.
#[test]
fn a_gate_rule_naming_google_is_not_used() {
    let st = state_with(&[("gate", rule(Some("g-1"), None, None))]);
    let accounts = vec![subscription(), google()];
    let gate = SubchatArgs { gate: Some(true), ..Default::default() };
    main_row(&st, "pg-13");
    let cfg = ChatConfig { subchats_on: true, account_id: "sub-1".into(), ..Default::default() };
    let p = plan(&st, "pg-13", &cfg, ROOT, Some("push it"), None, None, Some("push"), &gate, &accounts).unwrap().expect("a sub plan");
    assert_ne!(p.account_id.as_deref(), Some("g-1"));
}

/// A peer-forwarded sub carries the provider kind and never an account id: the host maps it to its own account.
#[test]
fn a_google_sub_placed_on_another_machine_carries_only_the_provider() {
    let st = state_with(&[]);
    main_row(&st, "pg-11");
    let cfg = ChatConfig { subchats_on: true, account_id: "sub-1".into(), ..Default::default() };
    let accounts = vec![subscription(), google()];
    let p = plan_remote(&st, "pg-11", &cfg, None, None, None, Some("job"), &with_provider(Some("google")), &accounts).unwrap().unwrap();
    assert_eq!(p.account_id, None, "no account id leaves this machine");
    assert_eq!(p.brief.provider.as_deref(), Some("google"));
    let named = plan_remote(&st, "pg-11", &cfg, None, Some("fake-neon"), None, Some("job"), &with_provider(Some("google")), &accounts).err().expect("refused");
    assert!(named.contains("another machine"), "{named}");
}

#[test]
fn a_sub_placed_on_another_machine_ignores_this_machines_rules() {
    let st = state_with(&[("build", rule(Some("ep-1"), Some("deepseek-v4-pro"), None))]);
    main_row(&st, "rt-remote");
    let p = plan_remote(&st, "rt-remote", &cfg(), None, None, None, Some("job"), &args(true), &accounts()).unwrap().unwrap();
    assert_eq!((p.model.as_str(), p.account_id, p.routing.is_none()), ("sonnet", None, true));
}
