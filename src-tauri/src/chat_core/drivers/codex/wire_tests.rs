//! The wire builders as bytes: what a thread, a turn and an approval answer look like.

use serde_json::{json, Value};

use super::wire::*;

#[test]
fn a_request_line_has_no_jsonrpc_header_and_a_notification_no_id() {
    let v: Value = serde_json::from_str(&request_line(3, "thread/start", json!({"a": 1}))).unwrap();
    assert_eq!(v, json!({"id": 3, "method": "thread/start", "params": {"a": 1}}));
    let n: Value = serde_json::from_str(&notification_line("initialized")).unwrap();
    assert_eq!(n, json!({"method": "initialized"}));
}

#[test]
fn a_thread_start_names_the_policy_and_the_sandbox_and_a_model_only_when_given() {
    let p = ThreadParams { cwd: "C:/work", model: Some("gpt-x"), approval: ApprovalPolicy::Untrusted, ..Default::default() };
    assert_eq!(
        thread_start_params(&p),
        json!({"cwd": "C:/work", "approvalPolicy": "untrusted", "sandbox": "workspace-write", "model": "gpt-x"})
    );
    let bare = ThreadParams { cwd: "C:/work", ..Default::default() };
    assert_eq!(thread_start_params(&bare), json!({"cwd": "C:/work", "approvalPolicy": "on-request", "sandbox": "workspace-write"}));
    let empty = ThreadParams { model: Some(""), ..bare };
    assert!(thread_start_params(&empty).get("model").is_none());
}

#[test]
fn a_thread_resume_sends_the_policy_and_the_sandbox_again() {
    let p = ThreadParams { cwd: "/w", ..Default::default() };
    assert_eq!(
        thread_resume_params("t-1", &p),
        json!({"threadId": "t-1", "cwd": "/w", "approvalPolicy": "on-request", "sandbox": "workspace-write"})
    );
}

#[test]
fn a_turn_start_names_the_policy_and_the_sandbox_policy() {
    let p = TurnParams { cwd: "/w", model: Some("m"), effort: Some("high"), approval: ApprovalPolicy::Untrusted };
    assert_eq!(
        turn_start_params("t-1", &[text_input("hi")], &p),
        json!({
            "threadId": "t-1", "input": [{"type": "text", "text": "hi"}], "cwd": "/w",
            "approvalPolicy": "untrusted", "sandboxPolicy": {"type": "workspaceWrite"},
            "model": "m", "effort": "high",
        })
    );
    let bare = TurnParams { cwd: "/w", ..Default::default() };
    let v = turn_start_params("t-1", &[], &bare);
    assert!(v.get("model").is_none() && v.get("effort").is_none());
    assert_eq!(v["approvalPolicy"], "on-request");
}

/// Adding a policy breaks this match at build time, so it cannot join `ALL` unreviewed.
fn every_policy_is_listed(p: ApprovalPolicy) -> bool {
    match p {
        ApprovalPolicy::Untrusted | ApprovalPolicy::OnRequest => ApprovalPolicy::ALL.contains(&p),
    }
}

#[test]
fn no_approval_policy_is_the_one_that_never_asks() {
    assert!(ApprovalPolicy::ALL.iter().all(|p| every_policy_is_listed(*p)));
    for policy in ApprovalPolicy::ALL {
        assert_ne!(policy.wire(), concat!("ne", "ver"));
    }
    assert_eq!(ApprovalPolicy::default(), ApprovalPolicy::OnRequest);
}

#[test]
fn the_last_gate_refuses_a_thread_or_turn_without_the_policy_or_the_sandbox() {
    let ok_thread = json!({"approvalPolicy": "on-request", "sandbox": "workspace-write"});
    let ok_turn = json!({"approvalPolicy": "untrusted", "sandboxPolicy": {"type": "workspaceWrite"}});
    for m in ["thread/start", "thread/resume"] {
        assert_eq!(check_pinned(m, &ok_thread), Ok(()));
        assert!(check_pinned(m, &json!({"sandbox": "workspace-write"})).is_err(), "{m} without a policy");
        assert!(check_pinned(m, &json!({"approvalPolicy": "on-request"})).is_err(), "{m} without a sandbox");
        assert!(check_pinned(m, &json!({"approvalPolicy": concat!("ne", "ver"), "sandbox": "workspace-write"})).is_err(), "{m} with an open policy");
        assert!(check_pinned(m, &json!({"approvalPolicy": "on-request", "sandbox": "read-only"})).is_err(), "{m} in another sandbox");
    }
    assert_eq!(check_pinned("turn/start", &ok_turn), Ok(()));
    assert!(check_pinned("turn/start", &json!({"approvalPolicy": "on-request"})).is_err());
    assert!(check_pinned("turn/start", &json!({"approvalPolicy": "on-request", "sandboxPolicy": {"type": "dangerFullAccess"}})).is_err());
    assert!(check_pinned("turn/start", &json!({"sandboxPolicy": {"type": "workspaceWrite"}})).is_err());
    assert_eq!(check_pinned("turn/interrupt", &json!({})), Ok(()));
}

#[test]
fn instructions_and_config_ride_on_the_thread_calls_and_a_blank_instruction_is_left_out() {
    let config = json!({"mcp_servers": {"cc_conductor": {"command": "x", "args": []}}});
    let p = ThreadParams { cwd: "/w", developer_instructions: Some("be brief"), config: Some(&config), ..Default::default() };
    let start = thread_start_params(&p);
    assert_eq!(start["developerInstructions"], "be brief");
    assert_eq!(start["config"], config);
    assert_eq!(thread_resume_params("t-1", &p)["config"], config);
    let blank = ThreadParams { cwd: "/w", developer_instructions: Some("  "), ..Default::default() };
    assert!(thread_start_params(&blank).get("developerInstructions").is_none());
}

/// A config key that routes a request or names a credential would bypass the billing guard's scan
/// of the config files, so a thread's `config` may hold `mcp_servers` and nothing else.
#[test]
fn a_thread_config_with_any_key_but_mcp_servers_is_refused() {
    let pinned = |config: Value| {
        let mut p = json!({"approvalPolicy": "on-request", "sandbox": "workspace-write"});
        p["config"] = config;
        p
    };
    for m in ["thread/start", "thread/resume"] {
        assert_eq!(check_pinned(m, &pinned(json!({"mcp_servers": {}}))), Ok(()), "{m}");
        assert_eq!(check_pinned(m, &pinned(Value::Null)), Ok(()), "{m}");
        for bad in [
            json!({"model_provider": "x"}),
            json!({"mcp_servers": {}, "model_providers": {}}),
            json!({"profile": "y"}),
            json!("mcp_servers"),
            json!(["mcp_servers"]),
        ] {
            assert!(check_pinned(m, &pinned(bad.clone())).is_err(), "{m} with {bad}");
        }
    }
    assert_eq!(ALLOWED_CONFIG_KEYS, ["mcp_servers"]);
}

#[test]
fn the_allowed_methods_hold_no_command_runner() {
    assert_eq!(
        ALLOWED_METHODS,
        ["initialize", "account/read", "model/list", "account/rateLimits/read", "thread/start", "thread/resume", "turn/start", "turn/interrupt"]
    );
    // The two read-only calls C2c added start nothing: no thread, no turn, no command.
    for m in ["model/list", "account/rateLimits/read"] {
        assert!(!m.contains("thread") && !m.contains("turn") && !m.to_lowercase().contains("shell") && !m.contains("exec"), "{m}");
    }
}

/// The wire strings are the ones the real schema (codex-cli 0.180.0) names: it has no
/// `on-failure`.
#[test]
fn the_policy_words_are_the_two_the_real_schema_has() {
    let words: Vec<&str> = ApprovalPolicy::ALL.iter().map(|p| p.wire()).collect();
    assert_eq!(words, ["untrusted", "on-request"]);
}

#[test]
fn the_account_read_asks_for_no_token_refresh() {
    assert_eq!(account_read_params(), json!({"refreshToken": false}));
}

#[test]
fn only_a_chatgpt_account_passes_and_every_other_answer_is_a_named_problem() {
    let ok = chatgpt_account(&json!({"account": {"type": "chatgpt", "email": "me@x.y", "planType": "pro"}, "requiresOpenaiAuth": true})).unwrap();
    assert_eq!((ok.email.as_deref(), ok.plan.as_deref()), (Some("me@x.y"), Some("pro")));
    let bare = chatgpt_account(&json!({"account": {"type": "chatgpt"}})).unwrap();
    assert_eq!((bare.email, bare.plan), (None, None));
    for signed_out in [json!({"account": null}), json!({}), json!({"account": null, "requiresOpenaiAuth": false})] {
        assert_eq!(chatgpt_account(&signed_out), Err(AccountProblem::SignedOut), "{signed_out}");
    }
    for (value, kind) in [
        (json!({"account": {"type": "apiKey"}}), "apiKey"),
        (json!({"account": {"type": "amazonBedrock"}}), "amazonBedrock"),
        (json!({"account": {"type": "gcp"}}), "gcp"),
        (json!({"account": {"type": "ChatGPT"}}), "ChatGPT"),
        (json!({"account": {"email": "x"}}), "unknown"),
        (json!({"account": {"type": 7}}), "unknown"),
    ] {
        assert_eq!(chatgpt_account(&value), Err(AccountProblem::NotChatGpt(kind.to_string())), "{value}");
    }
}

#[test]
fn ids_come_from_the_reply_and_an_empty_id_is_none() {
    assert_eq!(thread_id_of(&json!({"thread": {"id": "t-9"}})).as_deref(), Some("t-9"));
    assert_eq!(thread_id_of(&json!({"thread": {"id": ""}})), None);
    assert_eq!(thread_id_of(&json!({})), None);
    assert_eq!(turn_id_of(&json!({"turn": {"id": "u-1", "status": "inProgress"}})).as_deref(), Some("u-1"));
    assert_eq!(turn_id_of(&json!({"thread": {"id": "t"}})), None);
}

#[test]
fn the_three_approval_methods_are_recognised_and_nothing_else() {
    assert_eq!(ApprovalKind::from_method("item/commandExecution/requestApproval"), Some(ApprovalKind::Command));
    assert_eq!(ApprovalKind::from_method("item/fileChange/requestApproval"), Some(ApprovalKind::FileChange));
    assert_eq!(ApprovalKind::from_method("item/permissions/requestApproval"), Some(ApprovalKind::Permissions));
    assert_eq!(ApprovalKind::from_method("item/tool/call"), None);
}

#[test]
fn a_command_or_file_change_answer_is_one_decision_word() {
    for kind in [ApprovalKind::Command, ApprovalKind::FileChange] {
        let r = |d: ApprovalDecision| d.result(kind, &json!({}));
        assert_eq!(r(ApprovalDecision::Accept), json!({"decision": "accept"}));
        assert_eq!(r(ApprovalDecision::Decline), json!({"decision": "decline"}));
        assert_eq!(r(ApprovalDecision::Cancel), json!({"decision": "cancel"}));
    }
}

/// A grant is scoped to the turn and carries only what was asked; a refusal grants nothing.
#[test]
fn a_permissions_answer_grants_the_asked_set_for_the_turn_or_nothing() {
    let asked = json!({"permissions": {"fileSystem": {"write": ["/x"]}}});
    assert_eq!(
        ApprovalDecision::Accept.result(ApprovalKind::Permissions, &asked),
        json!({"permissions": {"fileSystem": {"write": ["/x"]}}, "scope": "turn"})
    );
    for d in [ApprovalDecision::Decline, ApprovalDecision::Cancel] {
        assert_eq!(d.result(ApprovalKind::Permissions, &asked), json!({"permissions": {}, "scope": "turn"}));
    }
}

#[test]
fn an_approval_request_keeps_its_ids_and_raw_params() {
    let params = json!({"threadId": "t", "turnId": "u", "itemId": "i", "command": "ls"});
    let r = ApprovalRequest::parse(json!("srv-1"), ApprovalKind::Command, params.clone());
    assert_eq!((r.thread_id.as_str(), r.turn_id.as_str(), r.item_id.as_str()), ("t", "u", "i"));
    assert_eq!(r.id, json!("srv-1"));
    assert_eq!(r.params, params);
}
