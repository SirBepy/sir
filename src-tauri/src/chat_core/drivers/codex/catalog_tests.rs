//! The readers of `model/list` and `account/rateLimits/read` replies, on replies shaped like
//! `codex-cli` 0.180.0's generated schema.

use serde_json::json;

use super::catalog::{default_model, model_list_params, parse_model_page, parse_rate_limits, rate_limits_params, CodexModel, RateWindow};

fn model(id: &str, name: &str, efforts: &[&str], is_default: bool, hidden: bool) -> serde_json::Value {
    json!({
        "id": id, "model": id, "displayName": name, "description": "", "hidden": hidden, "isDefault": is_default,
        "defaultReasoningEffort": "medium",
        "supportedReasoningEfforts": efforts.iter().map(|e| json!({"reasoningEffort": e, "description": ""})).collect::<Vec<_>>(),
    })
}

#[test]
fn a_model_page_reads_each_models_own_effort_ladder_and_skips_hidden_ones() {
    let reply = json!({"data": [
        model("gpt-a", "GPT A", &["low", "medium", "high"], true, false),
        model("gpt-b", "GPT B", &["minimal", "low"], false, false),
        model("gpt-old", "Old", &["low"], false, true),
    ], "nextCursor": null});
    let (models, next) = parse_model_page(&reply);
    assert_eq!(next, None);
    assert_eq!(
        models,
        vec![
            CodexModel { id: "gpt-a".into(), label: "GPT A".into(), efforts: vec!["low".into(), "medium".into(), "high".into()], is_default: true },
            CodexModel { id: "gpt-b".into(), label: "GPT B".into(), efforts: vec!["minimal".into(), "low".into()], is_default: false },
        ],
        "each model keeps its own ladder; the hidden one is not offered"
    );
    assert_eq!(default_model(&models).as_deref(), Some("gpt-a"));
}

#[test]
fn a_model_without_a_name_or_ladder_still_reads_and_one_without_an_id_does_not() {
    let reply = json!({"data": [
        {"model": "gpt-x", "hidden": false, "isDefault": false},
        {"displayName": "Nameless", "hidden": false},
        {"id": "only-id", "displayName": "  ", "supportedReasoningEfforts": [{"description": "no effort word"}]},
    ], "nextCursor": "page-2"});
    let (models, next) = parse_model_page(&reply);
    assert_eq!(next.as_deref(), Some("page-2"));
    assert_eq!(models.iter().map(|m| (m.id.as_str(), m.label.as_str(), m.efforts.len())).collect::<Vec<_>>(), [("gpt-x", "gpt-x", 0), ("only-id", "only-id", 0)]);
}

#[test]
fn the_default_model_is_the_marked_one_else_the_first() {
    let a = CodexModel { id: "a".into(), label: "a".into(), efforts: vec![], is_default: false };
    let b = CodexModel { id: "b".into(), label: "b".into(), efforts: vec![], is_default: true };
    assert_eq!(default_model(&[a.clone(), b]).as_deref(), Some("b"));
    assert_eq!(default_model(std::slice::from_ref(&a)).as_deref(), Some("a"));
    assert_eq!(default_model(&[]), None);
}

#[test]
fn the_requests_ask_for_no_hidden_models_and_no_credit_detail() {
    assert_eq!(model_list_params(None), json!({"includeHidden": false}));
    assert_eq!(model_list_params(Some("c2")), json!({"includeHidden": false, "cursor": "c2"}));
    assert_eq!(model_list_params(Some("")), json!({"includeHidden": false}));
    assert_eq!(rate_limits_params(), json!({"excludeResetCreditDetails": true}));
}

#[test]
fn the_plans_two_windows_read_as_percent_used_with_their_reset_and_length() {
    let reply = json!({"rateLimits": {
        "limitId": "codex", "planType": "plus",
        "primary": {"usedPercent": 42, "windowDurationMins": 300, "resetsAt": 1_800_000_000i64},
        "secondary": {"usedPercent": 7, "windowDurationMins": 10080, "resetsAt": 1_800_400_000i64},
    }, "rateLimitsByLimitId": {"codex_other": {"primary": {"usedPercent": 99, "windowDurationMins": 300}}}});
    let limits = parse_rate_limits(&reply).expect("windows");
    assert_eq!(limits.primary, Some(RateWindow { used_percent: 42.0, resets_at: Some(1_800_000_000), duration_mins: Some(300) }));
    assert_eq!(limits.secondary, Some(RateWindow { used_percent: 7.0, resets_at: Some(1_800_400_000), duration_mins: Some(10080) }));
}

#[test]
fn a_window_with_no_reset_or_length_keeps_none_and_a_window_with_no_percent_is_dropped() {
    let reply = json!({"rateLimits": {"primary": {"usedPercent": 0}, "secondary": {"windowDurationMins": 10080}}});
    let limits = parse_rate_limits(&reply).expect("the primary reads");
    assert_eq!(limits.primary, Some(RateWindow { used_percent: 0.0, resets_at: None, duration_mins: None }));
    assert_eq!(limits.secondary, None, "no percent used is unknown, never 0");
    assert_eq!(parse_rate_limits(&json!({"rateLimits": {"primary": null, "secondary": null}})), None);
    assert_eq!(parse_rate_limits(&json!({})), None);
}

#[test]
fn a_percent_past_the_ends_is_clamped() {
    let reply = json!({"rateLimits": {"primary": {"usedPercent": 130}, "secondary": {"usedPercent": -4}}});
    let limits = parse_rate_limits(&reply).unwrap();
    assert_eq!((limits.primary.unwrap().used_percent, limits.secondary.unwrap().used_percent), (100.0, 0.0));
}
