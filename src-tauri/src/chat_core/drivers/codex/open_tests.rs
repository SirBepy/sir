//! Opening a Codex chat's thread against the fake app-server: the account check ahead of every
//! thread call, what a start and a resume send, and the session map.

use serde_json::{json, Value};
use tokio::process::Command;

use super::{open, OpenParams};
use crate::chat_core::drivers::codex::client::decline_all;
use crate::chat_core::drivers::codex::env::CodexEnv;
use crate::chat_core::drivers::codex::error::CodexErrorKind;
use crate::chat_core::drivers::codex::rig_tests::{chatgpt_step, init_steps, thread_steps, Rig};
use crate::chat_core::drivers::codex::wire::ApprovalPolicy;
use crate::harness::shim::session_map::{self, SessionRecord};
use crate::harness::shim::{CUT_OFF_NOTE, FRESH_START_NOTE};

fn params<'a>(instructions: &'a str, config: Option<&'a Value>, resume: bool) -> OpenParams<'a> {
    OpenParams { session_id: "sess-1", resume, model: Some("gpt-x"), instructions, config, approval: ApprovalPolicy::OnRequest }
}

#[tokio::test]
async fn a_new_chat_starts_a_thread_with_its_instructions_and_servers_and_records_it() {
    let rig = Rig::new();
    let mut steps = init_steps();
    steps.extend(thread_steps("thread/start", "thr-1"));
    let config = json!({"mcp_servers": {"cc_conductor": {"command": "node", "args": []}}});
    let opened = open(&rig.env(steps), params("be brief", Some(&config), false), decline_all()).await.map_err(|e| e.text).unwrap();
    assert_eq!(opened.thread_id, "thr-1");
    assert_eq!(opened.note, None);

    let sent = rig.params_of("thread/start");
    assert_eq!(sent["developerInstructions"], "be brief");
    assert_eq!(sent["config"], config);
    assert_eq!((sent["approvalPolicy"].as_str(), sent["sandbox"].as_str(), sent["model"].as_str()), (Some("on-request"), Some("workspace-write"), Some("gpt-x")));
    assert_eq!(rig.methods(), ["initialize", "initialized", "account/read", "thread/start"], "the account is read before the thread");

    let saved = session_map::load(rig.cfg.path(), "sess-1").expect("the session map has the chat");
    assert_eq!(saved.agy_session_id, "thr-1");
    assert_eq!(saved.prompt_hash, session_map::fingerprint("be brief"));
    assert!(rig.failures().is_empty(), "{:?}", rig.failures());
    opened.client.kill().await;
}

#[tokio::test]
async fn a_resume_reopens_the_recorded_thread_and_sends_the_instructions_only_when_they_changed() {
    for (instructions, sends) in [("same", false), ("changed", true)] {
        let rig = Rig::new();
        let rec = SessionRecord { agy_session_id: "thr-9".into(), prompt_hash: session_map::fingerprint("same"), turn_open: false };
        session_map::save(rig.cfg.path(), "sess-1", &rec).unwrap();
        let mut steps = init_steps();
        steps.extend(thread_steps("thread/resume", "thr-9"));
        let opened = open(&rig.env(steps), params(instructions, None, true), decline_all()).await.map_err(|e| e.text).unwrap();
        assert_eq!((opened.thread_id.as_str(), opened.note), ("thr-9", None));
        let sent = rig.params_of("thread/resume");
        assert_eq!(sent["threadId"], "thr-9");
        assert_eq!(sent.get("developerInstructions").is_some(), sends, "{instructions}");
        assert_eq!(sent["sandbox"], "workspace-write", "the sandbox is sent again on a resume");
        assert_eq!(session_map::load(rig.cfg.path(), "sess-1").unwrap().prompt_hash, session_map::fingerprint(instructions));
        opened.client.kill().await;
    }
}

#[tokio::test]
async fn a_turn_a_kill_cut_off_is_told_to_the_model() {
    let rig = Rig::new();
    let rec = SessionRecord { agy_session_id: "thr-9".into(), prompt_hash: session_map::fingerprint("x"), turn_open: true };
    session_map::save(rig.cfg.path(), "sess-1", &rec).unwrap();
    let mut steps = init_steps();
    steps.extend(thread_steps("thread/resume", "thr-9"));
    let opened = open(&rig.env(steps), params("x", None, true), decline_all()).await.map_err(|e| e.text).unwrap();
    assert_eq!(opened.note, Some(CUT_OFF_NOTE));
    opened.client.kill().await;
}

#[tokio::test]
async fn a_thread_that_cannot_be_reopened_starts_over_and_says_so() {
    let rig = Rig::new();
    let rec = SessionRecord { agy_session_id: "gone".into(), prompt_hash: session_map::fingerprint("x"), turn_open: false };
    session_map::save(rig.cfg.path(), "sess-1", &rec).unwrap();
    let mut steps = init_steps();
    steps.push(chatgpt_step());
    steps.push(json!({"expect": "thread/resume", "error": {"code": -32600, "message": "no rollout found for thread id gone"}}));
    steps.extend(thread_steps("thread/start", "thr-new"));
    let opened = open(&rig.env(steps), params("x", None, true), decline_all()).await.map_err(|e| e.text).unwrap();
    assert_eq!((opened.thread_id.as_str(), opened.note), ("thr-new", Some(FRESH_START_NOTE)));
    assert_eq!(session_map::load(rig.cfg.path(), "sess-1").unwrap().agy_session_id, "thr-new");
    opened.client.kill().await;
}

#[tokio::test]
async fn a_signed_out_account_opens_no_thread() {
    let rig = Rig::new();
    let mut steps = init_steps();
    steps.push(json!({"expect": "account/read", "reply": {"account": null, "requiresOpenaiAuth": true}}));
    let err = open(&rig.env(steps), params("x", None, false), decline_all()).await.map(|_| ()).unwrap_err();
    assert_eq!(err.kind, Some(CodexErrorKind::Auth));
    assert!(rig.methods().iter().all(|m| m != "thread/start" && m != "thread/resume"), "no thread call after a failed account check");
    assert!(session_map::load(rig.cfg.path(), "sess-1").is_none());
}

#[tokio::test]
async fn a_server_that_cannot_start_is_a_text_not_a_panic() {
    let rig = Rig::new();
    let env = CodexEnv::with_command(
        rig.cfg.path().to_path_buf(),
        rig.cwd.path().to_path_buf(),
        Box::new(|| Command::new("this-program-does-not-exist-codex-test")),
    );
    let err = open(&env, params("x", None, false), decline_all()).await.map(|_| ()).unwrap_err();
    assert!(!err.text.is_empty());
}
