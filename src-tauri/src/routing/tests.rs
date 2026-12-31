use super::*;
mod fallback;
use crate::accounts::EndpointConfig;
use crate::types::{RouteFallback, RoutingConfig};
use std::path::PathBuf;

fn account(id: &str, kind: AccountKind, models: &[&str]) -> Account {
    Account { harness: None,
        id: id.into(),
        label: id.into(),
        colour: "#fff".into(),
        icon: "key".into(),
        config_dir: PathBuf::from("C:/home/.claude-x"),
        chrome_profile_dir: PathBuf::from("C:/appdata/chrome-profiles/x"),
        email: String::new(),
        org_uuid: "ORG".into(),
        subscription_tier: String::new(),
        created_at: "2026-11-23T00:00:00Z".into(),
        fleet_eligible: false,
        kind,
        endpoint: (kind == AccountKind::Endpoint).then(|| EndpointConfig {
            base_url: "https://p.example".into(),
            models: models.iter().map(|m| m.to_string()).collect(),
            ..Default::default()
        }),
    }
}

fn accounts() -> Vec<Account> {
    vec![
        account("max-1", AccountKind::Subscription, &[]),
        account("max-2", AccountKind::Subscription, &[]),
        account("ds", AccountKind::Endpoint, &["deepseek-flash", "deepseek-v4-pro"]),
        account("credit", AccountKind::ApiCredit, &[]),
    ]
}

fn rule(account: Option<&str>, model: Option<&str>, effort: Option<&str>) -> RouteRule {
    RouteRule { account_id: account.map(Into::into), model: model.map(Into::into), effort: effort.map(Into::into), ..Default::default() }
}

fn ranged(min_model: Option<&str>, max_model: Option<&str>, min_effort: Option<&str>, max_effort: Option<&str>) -> RouteRule {
    RouteRule {
        range: Some(RouteRange {
            min_model: min_model.map(Into::into),
            max_model: max_model.map(Into::into),
            min_effort: min_effort.map(Into::into),
            max_effort: max_effort.map(Into::into),
        }),
        ..Default::default()
    }
}

fn project(group: Option<&str>, overrides: &[(&str, RouteRule)]) -> ProjectConfig {
    let mut p: ProjectConfig = serde_json::from_value(serde_json::json!({
        "id": "p1", "path": "C:/proj", "name": "proj", "created_at": "2026-11-23T00:00:00Z"
    }))
    .unwrap();
    p.payment_group = group.map(Into::into);
    p.routing_overrides = overrides.iter().map(|(k, r)| (k.to_string(), r.clone())).collect();
    p
}

fn settings(groups: &[(&str, &[(&str, RouteRule)])]) -> Settings {
    let mut s = Settings::default();
    s.routing = RoutingConfig {
        groups: groups.iter().map(|(g, rules)| (g.to_string(), rules.iter().map(|(k, r)| (k.to_string(), r.clone())).collect())).collect(),
    };
    s
}

fn run(s: &Settings, p: Option<&ProjectConfig>, kind: &str, explicit: Explicit<'_>) -> Resolved {
    resolve(s, p, &accounts(), kind, Some("max-1"), explicit)
}

#[test]
fn precedence_runs_explicit_then_project_override_then_group_rule_then_today() {
    let group = rule(Some("max-2"), Some("sonnet"), Some("low"));
    let over = rule(Some("ds"), Some("deepseek-flash"), Some("high"));
    let none = Explicit::default();
    let s = settings(&[("personal", &[("build", group)])]);

    // Group rule alone.
    let r = run(&s, Some(&project(None, &[])), "build", none);
    assert_eq!((r.account_id.as_deref(), r.model.as_deref(), r.effort.as_deref()), (Some("max-2"), Some("sonnet"), Some("low")));
    assert_eq!(r.sources, FieldSources { account: Source::GroupRule, model: Source::GroupRule, effort: Source::GroupRule });
    assert_eq!(r.source, Source::GroupRule);

    // A project override beats the group rule, field by field.
    let p = project(None, &[("build", over)]);
    let r = run(&s, Some(&p), "build", none);
    assert_eq!((r.account_id.as_deref(), r.model.as_deref(), r.effort.as_deref()), (Some("ds"), Some("deepseek-flash"), Some("high")));
    assert_eq!(r.source, Source::ProjectOverride);

    // An explicit pick beats both, for the field it names only.
    let explicit = Explicit { account_id: Some("max-1"), model: Some("opus"), ..Default::default() };
    let r = run(&s, Some(&p), "build", explicit);
    assert_eq!((r.account_id.as_deref(), r.model.as_deref(), r.effort.as_deref()), (Some("max-1"), Some("opus"), Some("high")));
    assert_eq!(r.sources, FieldSources { account: Source::Explicit, model: Source::Explicit, effort: Source::ProjectOverride });

    // Nothing: today's behaviour, every field left to the caller.
    let r = run(&s, Some(&project(None, &[])), "review", none);
    assert_eq!((r.account_id, r.model, r.effort, r.source), (None, None, None, Source::Default));
    let r = run(&s, None, "build", none);
    assert_eq!(r.account_id.as_deref(), Some("max-2"), "a chat in no registered project bills as personal");
}

fn binding<'a>(model: Option<&'a str>, effort: Option<&'a str>) -> Explicit<'a> {
    Explicit { model, effort, rule_binds: true, ..Default::default() }
}

#[test]
fn a_rule_with_no_range_beats_the_explicit_model_and_effort_when_it_binds() {
    let s = settings(&[("personal", &[("build", rule(None, Some("opus"), Some("high")))])]);
    // Without the flag the explicit pick still wins, exactly as before.
    let r = run(&s, None, "build", Explicit { model: Some("sonnet"), effort: Some("medium"), ..Default::default() });
    assert_eq!((r.model.as_deref(), r.effort.as_deref(), r.sources.model), (Some("sonnet"), Some("medium"), Source::Explicit));
    assert!(r.notes.is_empty());
    // With it the rule decides both, and says what it replaced.
    let r = run(&s, None, "build", binding(Some("sonnet"), Some("medium")));
    assert_eq!((r.model.as_deref(), r.effort.as_deref()), (Some("opus"), Some("high")));
    assert_eq!((r.sources.model, r.sources.effort, r.source), (Source::GroupRule, Source::GroupRule, Source::GroupRule));
    assert!(r.notes.iter().any(|n| n.contains("sonnet") && n.contains("opus")), "{:?}", r.notes);
    assert!(r.notes.iter().any(|n| n.contains("medium") && n.contains("high")), "{:?}", r.notes);
    // The same value is no change, so no note.
    let r = run(&s, None, "build", binding(Some("opus"), Some("high")));
    assert!(r.notes.is_empty(), "{:?}", r.notes);
    // A project override binds before the group rule.
    let p = project(None, &[("build", rule(None, Some("sonnet"), None))]);
    let r = run(&s, Some(&p), "build", binding(Some("haiku"), Some("low")));
    assert_eq!((r.model.as_deref(), r.effort.as_deref()), (Some("sonnet"), Some("high")));
    assert_eq!((r.sources.model, r.sources.effort), (Source::ProjectOverride, Source::GroupRule));
}

#[test]
fn a_binding_rule_decides_only_the_fields_it_sets() {
    let s = settings(&[("personal", &[("test", rule(None, None, Some("high")))])]);
    let r = run(&s, None, "test", binding(Some("sonnet"), Some("low")));
    assert_eq!((r.model.as_deref(), r.sources.model), (Some("sonnet"), Source::Explicit), "a rule with no model leaves the pick");
    assert_eq!((r.effort.as_deref(), r.sources.effort), (Some("high"), Source::GroupRule));
    // No rule at all: the flag changes nothing.
    let r = run(&s, None, "build", binding(Some("sonnet"), Some("low")));
    assert_eq!((r.model.as_deref(), r.effort.as_deref(), r.source), (Some("sonnet"), Some("low"), Source::Default));
}

#[test]
fn a_rule_with_a_range_keeps_the_explicit_pick_even_when_it_binds() {
    let ranged_rule = RouteRule { model: Some("opus".into()), effort: Some("high".into()), ..ranged(None, None, Some("medium"), None) };
    let s = settings(&[("personal", &[("build", ranged_rule)])]);
    let r = run(&s, None, "build", binding(Some("sonnet"), Some("low")));
    assert_eq!((r.model.as_deref(), r.effort.as_deref()), (Some("sonnet"), Some("medium")), "the pick stands, clamped into the range");
    assert_eq!((r.sources.model, r.sources.effort), (Source::Explicit, Source::Explicit));
    // A range on the group rule also keeps the pick under an override that has none.
    let s = settings(&[("personal", &[("build", ranged(None, None, Some("medium"), None))])]);
    let p = project(None, &[("build", rule(None, Some("opus"), Some("high")))]);
    let r = run(&s, Some(&p), "build", binding(Some("sonnet"), Some("low")));
    assert_eq!((r.model.as_deref(), r.effort.as_deref()), (Some("sonnet"), Some("medium")));
}

#[test]
fn a_binding_rule_model_the_account_cannot_run_leaves_the_explicit_pick() {
    // The base account is an Endpoint one and the rule names a Claude tier: the rule is dropped.
    let s = settings(&[("personal", &[("build", rule(None, Some("opus"), None))])]);
    let r = resolve(&s, None, &accounts(), "build", Some("ds"), binding(Some("deepseek-flash"), None));
    assert_eq!((r.model.as_deref(), r.sources.model), (Some("deepseek-flash"), Source::Explicit));
    assert!(r.notes.is_empty(), "{:?}", r.notes);
}

#[test]
fn a_binding_rule_never_moves_an_explicit_account() {
    let s = settings(&[("personal", &[("build", rule(Some("max-2"), Some("opus"), None))])]);
    let r = run(&s, None, "build", Explicit { account_id: Some("max-1"), model: Some("sonnet"), rule_binds: true, ..Default::default() });
    assert_eq!((r.account_id.as_deref(), r.sources.account), (Some("max-1"), Source::Explicit));
    assert_eq!(r.model.as_deref(), Some("opus"));
}

#[test]
fn an_old_stored_rule_with_no_range_binds_and_an_old_one_with_a_range_does_not() {
    let plain: RouteRule = serde_json::from_str(r#"{"model":"opus","effort":"high"}"#).unwrap();
    let s = settings(&[("personal", &[("review", plain)])]);
    let r = run(&s, None, "review", binding(Some("sonnet"), Some("medium")));
    assert_eq!((r.model.as_deref(), r.effort.as_deref()), (Some("opus"), Some("high")));
    let old: RouteRule = serde_json::from_str(r#"{"model":"opus","range":{"min_effort":"medium"}}"#).unwrap();
    let s = settings(&[("personal", &[("review", old)])]);
    let r = run(&s, None, "review", binding(Some("sonnet"), None));
    assert_eq!(r.model.as_deref(), Some("sonnet"));
}

#[test]
fn each_field_resolves_on_its_own() {
    let s = settings(&[("personal", &[("fix", rule(Some("max-2"), None, None)), ("test", rule(None, None, Some("high")))])]);
    let r = run(&s, None, "fix", Explicit::default());
    assert_eq!((r.account_id.as_deref(), r.model, r.effort), (Some("max-2"), None, None));
    let r = run(&s, None, "test", Explicit::default());
    assert_eq!((r.account_id, r.model, r.effort.as_deref()), (None, None, Some("high")));
    // The override sets only the model: the account still comes from the group rule.
    let s = settings(&[("personal", &[("fix", rule(Some("max-2"), Some("opus"), None))])]);
    let p = project(None, &[("fix", rule(None, Some("sonnet"), None))]);
    let r = run(&s, Some(&p), "fix", Explicit::default());
    assert_eq!((r.account_id.as_deref(), r.model.as_deref()), (Some("max-2"), Some("sonnet")));
    assert_eq!((r.sources.account, r.sources.model), (Source::GroupRule, Source::ProjectOverride));
}

#[test]
fn the_payment_group_picks_the_rule_set_and_none_reads_as_personal() {
    let s = settings(&[
        ("personal", &[("build", rule(Some("ds"), None, None))]),
        ("client", &[("build", rule(Some("max-2"), None, None))]),
    ]);
    assert_eq!(run(&s, Some(&project(None, &[])), "build", Explicit::default()).account_id.as_deref(), Some("ds"));
    assert_eq!(run(&s, Some(&project(Some("personal"), &[])), "build", Explicit::default()).account_id.as_deref(), Some("ds"));
    assert_eq!(run(&s, Some(&project(Some("client"), &[])), "build", Explicit::default()).account_id.as_deref(), Some("max-2"));
    // A group nobody configured has no rules.
    assert_eq!(run(&s, Some(&project(Some("agency"), &[])), "build", Explicit::default()).account_id, None);
}

#[test]
fn a_kind_is_any_string_and_an_unknown_one_has_no_rule() {
    let s = settings(&[("personal", &[("brand-new-kind", rule(Some("max-2"), None, None))])]);
    assert!(has_rules(&s, None, "brand-new-kind"));
    assert!(!has_rules(&s, None, "build"));
    assert_eq!(run(&s, None, "no-such-kind", Explicit::default()).source, Source::Default);
}

#[test]
fn the_kinds_the_settings_screen_lists_are_the_two_chat_kinds_and_the_one_list_of_sub_kinds() {
    let listed: Vec<&str> = include_str!("../../../src/shared/routing-kinds.ts")
        .lines()
        // A chat entry is a literal `{ id: "x"`, a job entry is a `jobKind("x"` call (label and icon come from chat-kinds.ts).
        .filter_map(|l| {
            let l = l.trim_start();
            l.strip_prefix("{ id: \"").or_else(|| l.strip_prefix("jobKind(\""))
        })
        .filter_map(|l| l.split('"').next())
        .filter(|id| *id != "chats" && *id != "jobs")
        .collect();
    let known: Vec<&str> = CHAT_KINDS.iter().chain(crate::daemon::subchats::kind::KINDS.iter()).copied().collect();
    assert_eq!(listed, known, "routing-kinds.ts and the daemon's kinds list must stay one list");
}

#[test]
fn a_model_of_another_provider_is_not_sent_to_the_claude_account_a_rule_picked() {
    // The chat ran on the Endpoint account "ds" and its model came along; the rule moves the work to a Claude account.
    let s = settings(&[("personal", &[("build", rule(Some("max-2"), None, None))])]);
    let explicit = Explicit { model: Some("deepseek-v4-pro"), ..Default::default() };
    let r = resolve(&s, None, &accounts(), "build", Some("ds"), explicit);
    assert_eq!((r.account_id.as_deref(), r.model.as_deref()), (Some("max-2"), None), "the model is left to the Claude defaults");
    assert!(r.notes.iter().any(|n| n.contains("deepseek-v4-pro") && n.contains("Claude")), "{:?}", r.notes);
    // The rule's own model stands in for it.
    let s = settings(&[("personal", &[("build", rule(Some("max-2"), Some("sonnet"), None))])]);
    let r = resolve(&s, None, &accounts(), "build", Some("ds"), explicit);
    assert_eq!((r.model.as_deref(), r.sources.model), (Some("sonnet"), Source::GroupRule));
    // A Claude tier is kept, and so is any model when no rule moved the account.
    let r = resolve(&s, None, &accounts(), "build", Some("ds"), Explicit { model: Some("opus"), ..Default::default() });
    assert_eq!((r.model.as_deref(), r.sources.model), (Some("opus"), Source::Explicit));
    let none = settings(&[("personal", &[])]);
    let r = resolve(&none, None, &accounts(), "build", Some("ds"), explicit);
    assert_eq!((r.model.as_deref(), r.sources.model), (Some("deepseek-v4-pro"), Source::Explicit), "no rule, no change");
}

#[test]
fn a_rule_naming_a_deleted_or_api_credit_account_falls_through() {
    let gone = rule(Some("deleted"), Some("sonnet"), None);
    let s = settings(&[("personal", &[("build", rule(Some("max-2"), None, None))])]);
    // The override's account is gone: the group rule's account decides, the model stays.
    let p = project(None, &[("build", gone.clone())]);
    let r = run(&s, Some(&p), "build", Explicit::default());
    assert_eq!((r.account_id.as_deref(), r.model.as_deref()), (Some("max-2"), Some("sonnet")));
    assert_eq!(r.sources.account, Source::GroupRule);
    // No other rule: the account is left to today's behaviour.
    let s = settings(&[("personal", &[("build", gone)])]);
    let r = run(&s, None, "build", Explicit::default());
    assert_eq!((r.account_id, r.model.as_deref()), (None, Some("sonnet")));
    // An API-credit account is never routable.
    let s = settings(&[("personal", &[("build", rule(Some("credit"), None, None))])]);
    assert_eq!(run(&s, None, "build", Explicit::default()).account_id, None);
}

/// A chat Joe talks to, and the push gate, never land on a Google account through a rule.
/// Joe, 2026-12-29: any row may name any provider. The chats he talks to (the main chat, which
/// Jarvis runs as, and a new chat) take a Google or ChatGPT account from a rule; only the push
/// gate stays on Claude, and an API-credit account is refused on every row.
#[test]
fn a_chat_rule_may_name_a_harness_account_but_the_gate_rule_may_not() {
    let mut accts = accounts();
    accts.push(account("g1", AccountKind::Harness, &[]));
    let mut codex = account("cx", AccountKind::Harness, &[]);
    codex.harness = Some(crate::accounts::model::HarnessConfig { provider: crate::accounts::HarnessProvider::Codex, ..Default::default() });
    accts.push(codex);
    for id in ["g1", "cx"] {
        for kind in CHAT_KINDS {
            let s = settings(&[("personal", &[(kind, rule(Some(id), None, None))])]);
            let mut r = resolve(&s, None, &accts, kind, Some("max-1"), Explicit::default());
            assert_eq!((r.account_id.as_deref(), r.sources.account), (Some(id), Source::GroupRule), "{id} {kind}");
            drop_unroutable(&mut r, &accts);
            assert_eq!(r.account_id.as_deref(), Some(id), "{id} {kind}: the chat backstop keeps it");
        }
        let s = settings(&[("personal", &[("gate", rule(Some(id), None, None))])]);
        assert_eq!(resolve(&s, None, &accts, "gate", Some("max-1"), Explicit::default()).account_id, None, "{id} gate");
    }
    for kind in ["main_chat", "new_chat", "gate"] {
        let s = settings(&[("personal", &[(kind, rule(Some("credit"), None, None))])]);
        assert_eq!(resolve(&s, None, &accts, kind, Some("max-1"), Explicit::default()).account_id, None, "credit {kind}");
    }
}

/// Settings > Models & effort offers a Google account for the jobs a sub does, so a rule on
/// `build` (the implementer) routes the sub to Gemini. Every job kind but the gate may; an
/// API-credit account is refused everywhere; a ChatGPT (Codex) account follows the Google one.
#[test]
fn a_job_kind_rule_may_name_a_google_account() {
    let mut accts = accounts();
    accts.push(account("g1", AccountKind::Harness, &[]));
    for kind in crate::daemon::subchats::kind::KINDS.iter().filter(|k| **k != "gate") {
        let s = settings(&[("personal", &[(kind, rule(Some("g1"), None, None))])]);
        let r = resolve(&s, None, &accts, kind, Some("max-1"), Explicit::default());
        assert_eq!((r.account_id.as_deref(), r.sources.account), (Some("g1"), Source::GroupRule), "{kind}");
    }
    // A project's own override works the same way.
    let p = project(None, &[("build", rule(Some("g1"), None, None))]);
    let r = resolve(&settings(&[]), Some(&p), &accts, "build", Some("max-1"), Explicit::default());
    assert_eq!((r.account_id.as_deref(), r.sources.account), (Some("g1"), Source::ProjectOverride));
    let mut codex = account("cx", AccountKind::Harness, &[]);
    codex.harness = Some(crate::accounts::model::HarnessConfig { provider: crate::accounts::HarnessProvider::Codex, ..Default::default() });
    accts.push(codex);
    for kind in crate::daemon::subchats::kind::KINDS.iter().filter(|k| **k != "gate") {
        let s = settings(&[("personal", &[(kind, rule(Some("cx"), None, None))])]);
        let r = resolve(&s, None, &accts, kind, Some("max-1"), Explicit::default());
        assert_eq!((r.account_id.as_deref(), r.sources.account), (Some("cx"), Source::GroupRule), "{kind}");
    }
    let s = settings(&[("personal", &[("gate", rule(Some("cx"), None, None))])]);
    assert_eq!(resolve(&s, None, &accts, "gate", Some("max-1"), Explicit::default()).account_id, None, "the push gate stays on Claude");
}

/// The reviewer of a Google sub may itself run on a Google account (it has no Claude to hand the
/// review to), so the `sub_reviewer` rule may name one, ChatGPT included. An API-credit account is refused for it too.
#[test]
fn the_sub_reviewer_rule_may_name_a_harness_account() {
    let mut accts = accounts();
    accts.push(account("g1", AccountKind::Harness, &[]));
    let s = settings(&[("personal", &[(SUB_REVIEWER_KIND, rule(Some("g1"), None, None))])]);
    let r = resolve(&s, None, &accts, SUB_REVIEWER_KIND, Some("max-1"), Explicit::default());
    assert_eq!((r.account_id.as_deref(), r.sources.account), (Some("g1"), Source::GroupRule));
    let s = settings(&[("personal", &[(SUB_REVIEWER_KIND, rule(Some("credit"), None, None))])]);
    assert_eq!(resolve(&s, None, &accts, SUB_REVIEWER_KIND, Some("max-1"), Explicit::default()).account_id, None);
}

/// A main chat passes a Claude tier (the voice and default spawns do); a rule that moved the sub
/// to a Google account must not turn that into "the account has no model sonnet".
#[test]
fn a_claude_tier_the_main_chat_passed_is_dropped_on_a_google_account_a_rule_picked() {
    let mut g = account("g1", AccountKind::Harness, &[]);
    g.harness = Some(crate::accounts::model::HarnessConfig {
        models: vec![crate::accounts::model::HarnessModel { id: "gemini-4-hydrogen".into(), label: "Gemini 4".into(), efforts: vec!["low".into(), "medium".into()] }],
        default_model: Some("gemini-4-hydrogen".into()),
        ..Default::default()
    });
    let mut accts = accounts();
    accts.push(g);
    let s = settings(&[("personal", &[("build", rule(Some("g1"), None, None))])]);
    let main = Explicit { model: Some("sonnet"), effort: Some("medium"), rule_binds: true, ..Default::default() };
    let r = resolve(&s, None, &accts, "build", Some("max-1"), main);
    assert_eq!(r.account_id.as_deref(), Some("g1"));
    assert_ne!(r.model.as_deref(), Some("sonnet"), "{:?}", r.notes);
    assert!(r.notes.iter().any(|n| n.contains("Google account")), "{:?}", r.notes);
    // A model the rule names for the account is kept, and one the account lists is not dropped.
    let s = settings(&[("personal", &[("build", rule(Some("g1"), Some("gemini-4-hydrogen"), Some("low")))])]);
    let r = resolve(&s, None, &accts, "build", Some("max-1"), main);
    assert_eq!((r.model.as_deref(), r.effort.as_deref()), (Some("gemini-4-hydrogen"), Some("low")));
}

/// `provider: "google"` names the account itself, so it is an explicit pick: no rule, range or
/// fallback moves it, and the rule that would have set the model for another account does not
/// reach it. The same account never comes from a rule or a default.
#[test]
fn a_google_account_the_caller_named_is_kept_and_never_chosen_for_the_caller() {
    let mut accts = accounts();
    accts.push(account("g1", AccountKind::Harness, &[]));
    let s = settings(&[("personal", &[("build", rule(Some("max-2"), Some("sonnet"), Some("high")))])]);
    let named = Explicit { account_id: Some("g1"), model: Some("fake-neon"), effort: Some("medium"), ..Default::default() };
    let mut r = resolve(&s, None, &accts, "build", Some("max-1"), named);
    assert_eq!((r.account_id.as_deref(), r.sources.account), (Some("g1"), Source::Explicit), "the rule's account does not displace it");
    assert_eq!((r.model.as_deref(), r.effort.as_deref()), (Some("fake-neon"), Some("medium")));
    drop_unroutable(&mut r, &accts);
    assert_eq!(r.account_id.as_deref(), Some("g1"), "an account the caller picked is not this guard's to drop");
    // Nothing picked: the rule's own account wins, and no default path lands on Google.
    let none = resolve(&s, None, &accts, "build", Some("max-1"), Explicit::default());
    assert_eq!(none.account_id.as_deref(), Some("max-2"));
    assert!(accts.iter().filter(|a| a.kind == AccountKind::Harness).all(|a| none.account_id.as_deref() != Some(a.id.as_str())));
}

#[test]
fn a_rule_model_is_checked_against_the_account_it_runs_on() {
    // Endpoint id on a Claude account: refused, falls through to the next rule.
    let s = settings(&[("personal", &[("build", rule(None, Some("sonnet"), None))])]);
    let p = project(None, &[("build", rule(Some("max-2"), Some("deepseek-v4-pro"), None))]);
    let r = run(&s, Some(&p), "build", Explicit::default());
    assert_eq!(r.model.as_deref(), Some("sonnet"));
    assert_eq!(r.sources.model, Source::GroupRule);
    // The same id on the Endpoint account is fine.
    let p = project(None, &[("build", rule(Some("ds"), Some("deepseek-v4-pro"), None))]);
    let r = run(&s, Some(&p), "build", Explicit::default());
    assert_eq!((r.model.as_deref(), r.sources.model), (Some("deepseek-v4-pro"), Source::ProjectOverride));
    // An unsafe id is refused on either kind.
    let s = settings(&[("personal", &[("build", rule(Some("ds"), Some("--flag"), Some("turbo")))])]);
    let r = run(&s, None, "build", Explicit::default());
    assert_eq!(r.effort, None, "an unknown effort falls through");
    assert_eq!(r.model.as_deref(), Some("deepseek-flash"), "an Endpoint account's own first model fills in");
    assert_eq!(r.sources.model, Source::Default);
    // The model is judged against the BASE account when the rule names none.
    let s = settings(&[("personal", &[("build", rule(None, Some("deepseek-v4-pro"), None))])]);
    let r = resolve(&s, None, &accounts(), "build", Some("ds"), Explicit::default());
    assert_eq!(r.model.as_deref(), Some("deepseek-v4-pro"));
    let r = resolve(&s, None, &accounts(), "build", Some("max-1"), Explicit::default());
    assert_eq!(r.model, None);
}

#[test]
fn an_explicit_claude_tier_is_not_sent_to_an_endpoint_account_a_rule_picked() {
    let s = settings(&[("personal", &[("build", rule(Some("ds"), Some("deepseek-v4-pro"), None))])]);
    let r = run(&s, None, "build", Explicit { model: Some("sonnet"), ..Default::default() });
    assert_eq!(r.model.as_deref(), Some("deepseek-v4-pro"));
    assert_eq!(r.sources.model, Source::GroupRule);
    assert!(r.notes.iter().any(|n| n.contains("sonnet")), "{:?}", r.notes);
    // A model the account does serve stands.
    let r = run(&s, None, "build", Explicit { model: Some("deepseek-flash"), ..Default::default() });
    assert_eq!((r.model.as_deref(), r.sources.model), (Some("deepseek-flash"), Source::Explicit));
}

#[test]
fn a_range_clamps_an_explicit_model_and_effort_both_ways() {
    let s = settings(&[("personal", &[("review", ranged(Some("sonnet"), Some("opus"), Some("medium"), Some("high")))])]);
    let go = |model: &str, effort: &str| {
        let r = run(&s, None, "review", Explicit { model: Some(model), effort: Some(effort), ..Default::default() });
        (r.model.unwrap(), r.effort.unwrap(), r.notes)
    };
    let (m, e, notes) = go("haiku", "low");
    assert_eq!((m.as_str(), e.as_str()), ("sonnet", "medium"), "raised to the minimum");
    assert_eq!(notes.len(), 2);
    assert!(notes[0].contains("haiku") && notes[0].contains("below") && notes[0].contains("sonnet"), "{notes:?}");
    let (m, e, notes) = go("fable", "max");
    assert_eq!((m.as_str(), e.as_str()), ("opus", "high"), "lowered to the maximum");
    assert!(notes[0].contains("above"), "{notes:?}");
    // Inside the range, and a full model id, stay untouched.
    let (m, e, notes) = go("claude-opus-4-8", "medium");
    assert_eq!((m.as_str(), e.as_str(), notes.len()), ("claude-opus-4-8", "medium", 0));
    // Only one side set.
    let s = settings(&[("personal", &[("review", ranged(None, Some("sonnet"), None, None))])]);
    let r = run(&s, None, "review", Explicit { model: Some("opus"), effort: Some("max"), ..Default::default() });
    assert_eq!((r.model.as_deref(), r.effort.as_deref()), (Some("sonnet"), Some("max")));
}

#[test]
fn a_range_ranks_an_endpoint_accounts_models_by_list_position() {
    let s = settings(&[("personal", &[("build", RouteRule { account_id: Some("ds".into()), ..ranged(None, Some("deepseek-flash"), None, None) })])]);
    let r = run(&s, None, "build", Explicit { model: Some("deepseek-v4-pro"), ..Default::default() });
    assert_eq!(r.model.as_deref(), Some("deepseek-flash"));
    // A model the list does not hold cannot be ranked, so it is left alone.
    let s = settings(&[("personal", &[("build", ranged(None, Some("deepseek-flash"), None, None))])]);
    let r = resolve(&s, None, &accounts(), "build", Some("ds"), Explicit { model: Some("other-model"), ..Default::default() });
    assert_eq!(r.model.as_deref(), Some("other-model"));
}

#[test]
fn a_range_never_touches_a_model_a_rule_chose_and_a_broken_range_is_ignored() {
    let both = RouteRule { model: Some("haiku".into()), ..ranged(Some("sonnet"), None, None, None) };
    let s = settings(&[("personal", &[("build", both)])]);
    let r = run(&s, None, "build", Explicit::default());
    assert_eq!((r.model.as_deref(), r.notes.len()), (Some("haiku"), 0));
    // Minimum above maximum: ignored, not applied half way.
    let s = settings(&[("personal", &[("build", ranged(Some("opus"), Some("sonnet"), None, None))])]);
    let r = run(&s, None, "build", Explicit { model: Some("haiku"), ..Default::default() });
    assert_eq!(r.model.as_deref(), Some("haiku"));
    // The range of the override applies when it has one, else the group's.
    let s = settings(&[("personal", &[("build", ranged(Some("opus"), None, None, None))])]);
    let p = project(None, &[("build", rule(None, None, None))]);
    let r = run(&s, Some(&p), "build", Explicit { model: Some("haiku"), ..Default::default() });
    assert_eq!(r.model.as_deref(), Some("opus"));
}

#[test]
fn old_settings_and_projects_load_unchanged_and_the_new_shapes_round_trip() {
    let s: Settings = serde_json::from_str(r#"{"pollIntervalSecs": 1, "projects": []}"#).unwrap();
    assert_eq!(s.routing, RoutingConfig::default());
    let s: Settings = serde_json::from_str("{}").unwrap();
    assert!(s.routing.groups.is_empty() && !s.extra.contains_key("routing"));
    // An old project row has neither field; a half-written routing block still loads.
    let old: ProjectConfig = serde_json::from_str(r#"{"id":"p","path":"C:/p","name":"p","created_at":"x"}"#).unwrap();
    assert!(old.routing_overrides.is_empty() && old.payment_group.is_none());
    let s: Settings = serde_json::from_str(r#"{"routing": {"groups": {"personal": {"build": {"model": "sonnet"}}}}}"#).unwrap();
    assert_eq!(s.routing.groups["personal"]["build"], rule(None, Some("sonnet"), None));
    let s: Settings = serde_json::from_str(r#"{"routing": {}}"#).unwrap();
    assert!(s.routing.groups.is_empty());

    let full = RouteRule {
        account_id: Some("a".into()),
        model: Some("m".into()),
        effort: Some("high".into()),
        fallback: Some(RouteFallback::Account { account_id: "b".into() }),
        range: Some(RouteRange { min_model: Some("sonnet".into()), ..Default::default() }),
    };
    let json = serde_json::to_value(&full).unwrap();
    assert_eq!(json["fallback"], serde_json::json!({"kind": "account", "account_id": "b"}));
    assert_eq!(serde_json::from_value::<RouteRule>(json).unwrap(), full);
    let wait: RouteRule = serde_json::from_str(r#"{"fallback": {"kind": "wait"}}"#).unwrap();
    assert_eq!(wait.fallback, Some(RouteFallback::Wait));
}

fn picked(account: &str, source: Source) -> Resolved {
    Resolved {
        account_id: Some(account.into()),
        model: None,
        effort: None,
        sources: FieldSources { account: source, model: Source::Default, effort: Source::Default },
        source: Source::Default,
        notes: Vec::new(),
    }
}

#[test]
fn an_account_a_rule_picked_that_is_api_credit_is_dropped_with_a_note() {
    let mut list = accounts();
    list.push(account("g-1", AccountKind::Harness, &[]));
    let mut r = picked("credit", Source::GroupRule);
    r.source = Source::GroupRule;
    drop_unroutable(&mut r, &list);
    assert_eq!((r.account_id, r.sources.account), (None, Source::Default));
    assert_eq!(r.notes, vec![UNROUTABLE_NOTE.to_string()]);
    assert_eq!(r.source, Source::Default, "no field is left that a rule decided");
    // A subscription, an Endpoint and a Google account stay.
    for id in ["max-1", "ds", "g-1"] {
        let mut r = picked(id, Source::ProjectOverride);
        drop_unroutable(&mut r, &list);
        assert_eq!(r.account_id.as_deref(), Some(id));
        assert!(r.notes.is_empty());
    }
    // Joe's own pick is not this guard's to judge: it is refused where the chat spawns.
    let mut hand = picked("credit", Source::Explicit);
    drop_unroutable(&mut hand, &list);
    assert_eq!(hand.account_id.as_deref(), Some("credit"));
}
