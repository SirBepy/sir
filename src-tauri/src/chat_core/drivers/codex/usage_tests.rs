//! The account read against the fake app-server: which requests it sends, in which order, and
//! what it does when one of the two reads fails or the sign-in is not ChatGPT's.

use serde_json::{json, Value};

use super::error::CodexErrorKind;
use super::rig_tests::{chatgpt_step, init_steps, Rig};
use super::usage::read_info_in;

fn models_step(cursor: Option<&str>, next: Option<&str>, ids: &[&str]) -> Value {
    let data: Vec<Value> = ids
        .iter()
        .map(|id| json!({"id": id, "model": id, "displayName": id.to_uppercase(), "hidden": false, "isDefault": false,
            "supportedReasoningEfforts": [{"reasoningEffort": "low", "description": ""}, {"reasoningEffort": "high", "description": ""}]}))
        .collect();
    let mut step = json!({"expect": "model/list", "reply": {"data": data, "nextCursor": next}});
    if let Some(c) = cursor {
        step["expect_params"] = json!({"cursor": c});
    }
    step
}

fn limits_step() -> Value {
    json!({"expect": "account/rateLimits/read", "expect_params": {"excludeResetCreditDetails": true},
        "reply": {"rateLimits": {"primary": {"usedPercent": 30, "windowDurationMins": 300, "resetsAt": 1_800_000_000i64},
                                  "secondary": {"usedPercent": 5, "windowDurationMins": 10080, "resetsAt": 1_800_400_000i64}}}})
}

fn steps(rest: Vec<Value>) -> Vec<Value> {
    let mut all = init_steps();
    all.push(chatgpt_step());
    all.extend(rest);
    all
}

#[tokio::test]
async fn one_session_reads_the_sign_in_every_model_page_and_the_limits_and_starts_nothing() {
    let rig = Rig::new();
    let env = rig.env(steps(vec![models_step(None, Some("p2"), &["a"]), models_step(Some("p2"), None, &["b"]), limits_step()]));
    let info = read_info_in(&env).await.map_err(|e| e.message).unwrap();
    assert_eq!(info.account.plan.as_deref(), Some("plus"));
    let models = info.models.unwrap();
    assert_eq!(models.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), ["a", "b"]);
    assert_eq!(models[0].efforts, ["low", "high"]);
    assert_eq!(info.limits.unwrap().primary.unwrap().used_percent, 30.0);
    assert_eq!(
        rig.methods(),
        ["initialize", "initialized", "account/read", "model/list", "model/list", "account/rateLimits/read"],
        "no thread, no turn, nothing that runs a command"
    );
    assert!(rig.failures().is_empty(), "{:?}", rig.failures());
}

#[tokio::test]
async fn a_failing_model_list_does_not_hide_the_limits_and_the_other_way_round() {
    let rig = Rig::new();
    let broken = json!({"expect": "model/list", "error": {"code": -32603, "message": "no catalog"}});
    let info = read_info_in(&rig.env(steps(vec![broken, limits_step()]))).await.map_err(|e| e.message).unwrap();
    assert_eq!(info.models.unwrap_err().message, "no catalog");
    assert!(info.limits.is_ok());

    let rig = Rig::new();
    let empty = json!({"expect": "account/rateLimits/read", "reply": {"rateLimits": {"primary": null, "secondary": null}}});
    let info = read_info_in(&rig.env(steps(vec![models_step(None, None, &["a"]), empty]))).await.map_err(|e| e.message).unwrap();
    assert_eq!(info.models.unwrap().len(), 1);
    assert!(info.limits.unwrap_err().message.contains("no usage window"), "a reply with no window is not drawn as a limit");
}

#[tokio::test]
async fn a_server_that_keeps_handing_out_the_same_cursor_is_read_once_more_then_stopped() {
    let rig = Rig::new();
    let env = rig.env(steps(vec![models_step(None, Some("same"), &["a"]), models_step(Some("same"), Some("same"), &["b"]), limits_step()]));
    let info = read_info_in(&env).await.map_err(|e| e.message).unwrap();
    assert_eq!(info.models.unwrap().len(), 2);
    assert_eq!(rig.methods().iter().filter(|m| *m == "model/list").count(), 2);
}

#[tokio::test]
async fn a_signed_out_server_is_an_auth_error_and_neither_read_is_sent() {
    let rig = Rig::new();
    let signed_out = json!({"expect": "account/read", "reply": {"account": null, "requiresOpenaiAuth": true}});
    let mut all = init_steps();
    all.push(signed_out);
    let err = read_info_in(&rig.env(all)).await.map(|_| ()).unwrap_err();
    assert_eq!(err.kind, CodexErrorKind::Auth);
    assert_eq!(rig.methods(), ["initialize", "initialized", "account/read"]);
}

#[tokio::test]
async fn a_server_that_cannot_start_says_so() {
    let rig = Rig::new();
    let env = super::env::CodexEnv::with_command(rig.cfg.path().to_path_buf(), rig.cwd.path().to_path_buf(), Box::new(|| tokio::process::Command::new("cc-no-such-codex-for-c2c")));
    let err = read_info_in(&env).await.map(|_| ()).unwrap_err();
    assert!(err.message.contains("Could not start Codex"), "{}", err.message);
}
