//! A whole Codex chat against the fake app-server: a turn's events and journal, an approval card,
//! an interrupt, a queued prompt, the Stop follow-up and a server that dies.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};

use super::*;
use crate::chat_core::drivers::acp::chat::UserTurn;
use crate::chat_core::drivers::codex::rig_tests::{notify, open_steps, text_delta, turn_completed, turn_steps, Rig};
use crate::chat_core::drivers::{Driver, DriverEvents};
use crate::chat_core::event::ToolStatus;
use crate::chat_core::ext::{StopReason, TurnEnd};
use crate::chat_core::hooks::NO_PORT;
use crate::chat_core::policy::open_rules;

#[derive(Clone, Default)]
struct Stub {
    /// What the card answers; `None` is a relay that cannot be reached.
    card: Arc<Mutex<Option<Value>>>,
    asked: Arc<Mutex<Vec<String>>>,
    released: Arc<Mutex<Vec<String>>>,
    /// One Stop block, given to the first `stop(false)`.
    stop_block: Arc<Mutex<Option<String>>>,
    stops: Arc<Mutex<Vec<bool>>>,
    ended: Arc<AtomicBool>,
    /// When set, the prompt hook waits for `gate`, as one of Joe's slow scripts would; `entered`
    /// says it has started.
    hold_riders: Arc<AtomicBool>,
    entered: Arc<tokio::sync::Notify>,
    gate: Arc<tokio::sync::Notify>,
}

impl Stub {
    fn allowing() -> Stub {
        let s = Stub::default();
        *s.card.lock().unwrap() = Some(json!({"behavior": "allow"}));
        s
    }
}

impl TurnHooks for Stub {
    async fn guard(&self, tool: &str, _input: &Value, _call_id: &str) -> Result<(), String> {
        self.asked.lock().unwrap().push(format!("guard:{tool}"));
        Ok(())
    }
    async fn commit_lock(&self, tool: &str, _input: &Value, _call_id: &str) -> Result<(), String> {
        self.asked.lock().unwrap().push(format!("lock:{tool}"));
        Ok(())
    }
    async fn release(&self, call_id: &str) {
        self.released.lock().unwrap().push(call_id.to_string());
    }
    async fn release_all(&self) {}
    async fn permission(&self, tool: &str, _input: &Value) -> Result<Value, String> {
        self.asked.lock().unwrap().push(format!("card:{tool}"));
        self.card.lock().unwrap().clone().ok_or_else(|| NO_PORT.to_string())
    }
    async fn riders(&self, _prompt: &str) -> Option<String> {
        if self.hold_riders.load(Ordering::SeqCst) {
            self.entered.notify_one();
            self.gate.notified().await;
        }
        None
    }
    async fn stop(&self, active: bool) -> Option<String> {
        self.stops.lock().unwrap().push(active);
        if active {
            return None;
        }
        self.stop_block.lock().unwrap().take()
    }
    async fn session_end(&self) {
        self.ended.store(true, Ordering::SeqCst);
    }
}

async fn start(rig: &Rig, steps: Vec<Value>, stub: &Stub, journal: Option<&std::path::Path>) -> CoreChat {
    let rules = open_rules(rig.cfg.path(), rig.cfg.path(), rig.cfg.path(), "sess-1", "/w", "/t", false);
    let writer = journal.map(|p| crate::chat_core::journal::shared_writer(p).unwrap());
    let chat = CodexChat::start(
        &rig.env(steps),
        StartParams {
            session_id: "sess-1".to_string(),
            resume: false,
            model: Some("gpt-x".to_string()),
            effort: Some("high".to_string()),
            instructions: "be brief".to_string(),
            mcp: Vec::new(),
            hooks: stub.clone(),
            rules,
            journal: writer,
            approval: ApprovalPolicy::OnRequest,
        },
    )
    .await
    .map_err(|e| e.text)
    .unwrap();
    chat.spawn()
}

fn say(text: &str) -> UserTurn {
    UserTurn { wire: text.to_string(), clean: text.to_string(), ..Default::default() }
}

/// Reads events until `stop` accepts one, with a bound so a hung chat fails the test.
async fn until(events: &mut AcpEvents, stop: impl Fn(&CcpEvent) -> bool) -> Vec<CcpEvent> {
    let mut seen = Vec::new();
    loop {
        let next = tokio::time::timeout(Duration::from_secs(30), events.next_event()).await.expect("the chat went quiet");
        let Some(incoming) = next.unwrap() else { panic!("the chat ended without the event: {seen:?}") };
        for ev in incoming.events {
            let done = stop(&ev);
            seen.push(ev);
            if done {
                return seen;
            }
        }
    }
}

fn is_end(ev: &CcpEvent) -> bool {
    matches!(ev, CcpEvent::TurnEnd(_))
}

fn turn_end(evs: &[CcpEvent]) -> &TurnEnd {
    evs.iter().find_map(|e| if let CcpEvent::TurnEnd(t) = e { Some(t) } else { None }).expect("a turn end")
}

fn command_item(status: &str, output: &str) -> Value {
    json!({"threadId": "thr-1", "turnId": "t1", "item": {"type": "commandExecution", "id": "c1", "command": "git status", "cwd": "/w",
        "aggregatedOutput": output, "exitCode": if status == "completed" { json!(0) } else { Value::Null }, "status": status, "commandActions": [], "source": "agent"}})
}

fn prompt_texts(rig: &Rig) -> Vec<String> {
    rig.sent()
        .iter()
        .filter(|m| m["method"] == "turn/start")
        .map(|m| m["params"]["input"][0]["text"].as_str().unwrap_or_default().to_string())
        .collect()
}

#[tokio::test]
async fn a_turn_shows_its_text_and_tool_call_then_ends_and_journals_them() {
    let rig = Rig::new();
    let mut steps = open_steps("thr-1");
    steps.push(turn_steps(
        "t1",
        vec![
            notify("item/started", command_item("inProgress", "")),
            notify("item/completed", command_item("completed", "On branch main")),
            text_delta("m1", "All clean."),
            turn_completed("t1", "completed"),
        ],
    ));
    let journal = rig.dir.path().join("chat.jsonl");
    let stub = Stub::allowing();
    let mut chat = start(&rig, steps, &stub, Some(&journal)).await;
    chat.driver.send_turn(say("status?")).unwrap();
    let evs = until(&mut chat.events, is_end).await;

    assert_eq!(evs[0], CcpEvent::TurnStarted);
    let call = evs.iter().find_map(|e| if let CcpEvent::ToolCall(c) = e { Some(c) } else { None }).expect("a tool call");
    assert_eq!((call.tool_call_id.as_str(), call.meta.conductor.tool_name.as_str()), ("c1", "Bash"));
    let update = evs.iter().find_map(|e| if let CcpEvent::ToolCallUpdate(u) = e { Some(u) } else { None }).expect("its result");
    assert_eq!(update.status, ToolStatus::Completed);
    assert!(evs.iter().any(|e| matches!(e, CcpEvent::AgentMessageChunk { .. })));
    let end = turn_end(&evs);
    assert!((end.is_error, end.interrupted) == (false, false), "{end:?}");
    assert_eq!(stub.released.lock().unwrap().as_slice(), ["c1"], "the call's lock goes back when it ends");

    // The prompt and the pins reached the server.
    let sent = rig.params_of("turn/start");
    assert_eq!(sent["input"][0]["text"], "status?");
    assert_eq!((sent["model"].as_str(), sent["effort"].as_str(), sent["approvalPolicy"].as_str()), (Some("gpt-x"), Some("high"), Some("on-request")));

    chat.driver.close_input().await.unwrap();
    assert_eq!(chat.task.await.unwrap(), 0);
    assert!(stub.ended.load(Ordering::SeqCst), "the chat's own SessionEnd ran");
    let text = std::fs::read_to_string(&journal).unwrap();
    assert!(text.contains("status?") && text.contains("git status") && text.contains("All clean."), "{text}");
    assert!(rig.failures().is_empty(), "{:?}", rig.failures());
}

#[tokio::test]
async fn an_approval_request_asks_the_card_and_the_answer_goes_back() {
    for (card, decision) in [(json!({"behavior": "allow"}), "accept"), (json!({"behavior": "deny", "message": "no"}), "decline")] {
        let rig = Rig::new();
        let ask = json!({"op": "request", "id": 31, "method": "item/commandExecution/requestApproval",
            "params": {"threadId": "thr-1", "turnId": "t1", "itemId": "c1", "command": "bash -lc 'git push'", "cwd": "/w", "reason": "network"},
            "expect_result": {"decision": decision}});
        let mut steps = open_steps("thr-1");
        steps.push(turn_steps("t1", vec![notify("item/started", command_item("inProgress", "")), ask, turn_completed("t1", "completed")]));
        let stub = Stub::default();
        *stub.card.lock().unwrap() = Some(card);
        let mut chat = start(&rig, steps, &stub, None).await;
        chat.driver.send_turn(say("push it")).unwrap();
        until(&mut chat.events, is_end).await;
        assert_eq!(stub.asked.lock().unwrap().as_slice(), ["guard:Bash", "lock:Bash", "card:Bash"], "{decision}");
        assert!(rig.failures().is_empty(), "{decision}: {:?}", rig.failures());
        chat.driver.close_input().await.unwrap();
        chat.task.await.unwrap();
    }
}

#[tokio::test]
async fn an_unreachable_card_declines_the_request() {
    let rig = Rig::new();
    let ask = json!({"op": "request", "id": 32, "method": "item/fileChange/requestApproval",
        "params": {"threadId": "thr-1", "turnId": "t1", "itemId": "p1", "reason": "edit", "grantRoot": "/w"},
        "expect_result": {"decision": "decline"}});
    let mut steps = open_steps("thr-1");
    steps.push(turn_steps("t1", vec![ask, turn_completed("t1", "completed")]));
    let stub = Stub::default();
    let mut chat = start(&rig, steps, &stub, None).await;
    chat.driver.send_turn(say("edit")).unwrap();
    until(&mut chat.events, is_end).await;
    assert!(rig.failures().is_empty(), "{:?}", rig.failures());
    assert_eq!(stub.asked.lock().unwrap().as_slice(), ["guard:Edit", "lock:Edit", "card:Edit"], "the card was tried");
    assert_eq!(stub.released.lock().unwrap().as_slice(), ["p1"], "a declined call gives its lock back");
    chat.driver.close_input().await.unwrap();
    chat.task.await.unwrap();
}

#[tokio::test]
async fn the_end_of_an_earlier_turn_does_not_end_this_one() {
    let rig = Rig::new();
    let mut steps = open_steps("thr-1");
    steps.push(turn_steps("t1", vec![turn_completed("old", "completed"), text_delta("m1", "still going"), turn_completed("t1", "completed")]));
    let stub = Stub::allowing();
    let mut chat = start(&rig, steps, &stub, None).await;
    chat.driver.send_turn(say("go")).unwrap();
    let evs = until(&mut chat.events, is_end).await;
    assert!(evs.iter().any(|e| matches!(e, CcpEvent::AgentMessageChunk { .. })), "the stale end cut the turn short: {evs:?}");
    chat.driver.close_input().await.unwrap();
    chat.task.await.unwrap();
}

#[tokio::test]
async fn an_interrupt_is_acknowledged_and_ends_the_turn_cancelled() {
    let rig = Rig::new();
    let mut steps = open_steps("thr-1");
    steps.push(turn_steps("t1", vec![text_delta("m1", "working")]));
    steps.push(json!({"expect": "turn/interrupt", "expect_params": {"threadId": "thr-1", "turnId": "t1"}, "reply": {},
        "after": [turn_completed("t1", "interrupted")]}));
    let stub = Stub::allowing();
    let mut chat = start(&rig, steps, &stub, None).await;
    chat.driver.send_turn(say("long job")).unwrap();
    until(&mut chat.events, |e| matches!(e, CcpEvent::AgentMessageChunk { .. })).await;
    chat.driver.interrupt_with("i-1".to_string()).unwrap();
    let evs = until(&mut chat.events, is_end).await;
    assert!(evs.iter().any(|e| matches!(e, CcpEvent::InterruptAck { request_id, ok: true } if request_id == "i-1")), "{evs:?}");
    let end = turn_end(&evs);
    assert_eq!(end.stop_reason, StopReason::Cancelled);
    assert!(!end.is_error, "{end:?}");
    assert!(rig.failures().is_empty(), "{:?}", rig.failures());
    chat.driver.close_input().await.unwrap();
    chat.task.await.unwrap();
}

/// pc-2024: an interrupt while Joe's prompt hooks still run is acked at once, not once the hook
/// is done, and the turn it starts is interrupted as soon as it has an id.
#[tokio::test]
async fn an_interrupt_while_the_prompt_hooks_run_is_acked_at_once_and_stops_the_turn() {
    let rig = Rig::new();
    let mut steps = open_steps("thr-1");
    steps.push(turn_steps("t1", vec![]));
    steps.push(json!({"expect": "turn/interrupt", "expect_params": {"threadId": "thr-1", "turnId": "t1"}, "reply": {},
        "after": [turn_completed("t1", "interrupted")]}));
    let stub = Stub::allowing();
    stub.hold_riders.store(true, Ordering::SeqCst);
    let mut chat = start(&rig, steps, &stub, None).await;
    chat.driver.send_turn(say("long job")).unwrap();
    tokio::time::timeout(Duration::from_secs(5), stub.entered.notified()).await.expect("the prompt hook ran");
    chat.driver.interrupt_with("i-3".to_string()).unwrap();
    let wait = tokio::time::timeout(Duration::from_secs(5), until(&mut chat.events, |e| matches!(e, CcpEvent::InterruptAck { .. })));
    let evs = wait.await.expect("the ack does not wait for the hook");
    assert!(matches!(evs.last(), Some(CcpEvent::InterruptAck { request_id, ok: true }) if request_id == "i-3"), "{evs:?}");
    stub.gate.notify_one();
    let evs = until(&mut chat.events, is_end).await;
    assert_eq!(turn_end(&evs).stop_reason, StopReason::Cancelled);
    assert!(stub.stops.lock().unwrap().is_empty(), "an interrupted turn asks no Stop");
    assert!(rig.failures().is_empty(), "{:?}", rig.failures());
    chat.driver.close_input().await.unwrap();
    chat.task.await.unwrap();
}

#[tokio::test]
async fn an_interrupt_with_no_turn_running_is_answered_and_starts_nothing() {
    let rig = Rig::new();
    let stub = Stub::allowing();
    let mut chat = start(&rig, open_steps("thr-1"), &stub, None).await;
    chat.driver.interrupt_with("i-2".to_string()).unwrap();
    let evs = until(&mut chat.events, |e| matches!(e, CcpEvent::InterruptAck { .. })).await;
    assert!(matches!(&evs[0], CcpEvent::InterruptAck { request_id, ok: true } if request_id == "i-2"));
    assert!(!rig.methods().iter().any(|m| m == "turn/start" || m == "turn/interrupt"));
    chat.driver.close_input().await.unwrap();
    chat.task.await.unwrap();
}

#[tokio::test]
async fn a_prompt_sent_during_a_turn_waits_for_it() {
    let rig = Rig::new();
    let mut steps = open_steps("thr-1");
    steps.push(turn_steps("t1", vec![text_delta("m1", "one"), json!({"op": "delay_ms", "ms": 300}), turn_completed("t1", "completed")]));
    steps.push(turn_steps("t2", vec![text_delta("m2", "two"), turn_completed("t2", "completed")]));
    let stub = Stub::allowing();
    let mut chat = start(&rig, steps, &stub, None).await;
    chat.driver.send_turn(say("first")).unwrap();
    until(&mut chat.events, |e| matches!(e, CcpEvent::AgentMessageChunk { .. })).await;
    chat.driver.send_turn(say("second")).unwrap();
    until(&mut chat.events, is_end).await;
    until(&mut chat.events, is_end).await;
    assert_eq!(prompt_texts(&rig), ["first", "second"]);
    chat.driver.close_input().await.unwrap();
    chat.task.await.unwrap();
}

/// pc-2042 item 1: the queue was read before the close flag, so a prompt that waited behind the
/// turn a close arrived in still started a fresh turn after Joe closed the chat.
#[tokio::test]
async fn a_prompt_waiting_behind_a_turn_is_dropped_when_the_chat_is_closed_in_it() {
    let rig = Rig::new();
    let mut steps = open_steps("thr-1");
    steps.push(turn_steps("t1", vec![text_delta("m1", "one"), json!({"op": "delay_ms", "ms": 300}), turn_completed("t1", "completed")]));
    steps.push(turn_steps("t2", vec![text_delta("m2", "two"), turn_completed("t2", "completed")]));
    let stub = Stub::allowing();
    let mut chat = start(&rig, steps, &stub, None).await;
    chat.driver.send_turn(say("first")).unwrap();
    until(&mut chat.events, |e| matches!(e, CcpEvent::AgentMessageChunk { .. })).await;
    chat.driver.send_turn(say("second")).unwrap();
    chat.driver.close_input().await.unwrap();
    until(&mut chat.events, is_end).await;
    assert_eq!(chat.task.await.unwrap(), 0);
    assert_eq!(prompt_texts(&rig), ["first"], "nothing starts after the close");
}

#[tokio::test]
async fn a_stop_block_runs_one_follow_up_turn_and_its_own_stop_is_told_so() {
    let rig = Rig::new();
    let mut steps = open_steps("thr-1");
    steps.push(turn_steps("t1", vec![text_delta("m1", "done"), turn_completed("t1", "completed")]));
    steps.push(turn_steps("t2", vec![text_delta("m2", "fixed"), turn_completed("t2", "completed")]));
    let stub = Stub::allowing();
    *stub.stop_block.lock().unwrap() = Some("run the tests first".to_string());
    let mut chat = start(&rig, steps, &stub, None).await;
    chat.driver.send_turn(say("ship it")).unwrap();
    until(&mut chat.events, is_end).await;
    let prompts = prompt_texts(&rig);
    assert_eq!(prompts.len(), 2, "{prompts:?}");
    assert!(prompts[1].contains("run the tests first"), "{prompts:?}");
    assert_eq!(stub.stops.lock().unwrap().as_slice(), [false, true]);
    chat.driver.close_input().await.unwrap();
    chat.task.await.unwrap();
}

#[tokio::test]
async fn a_failed_turn_is_an_error_end_and_the_chat_goes_on() {
    let rig = Rig::new();
    let mut steps = open_steps("thr-1");
    let failed = notify(
        "turn/completed",
        json!({"threadId": "thr-1", "turn": {"id": "t1", "status": "failed", "items": [], "error": {"message": "boom", "codexErrorInfo": "other"}}}),
    );
    steps.push(turn_steps("t1", vec![failed]));
    steps.push(turn_steps("t2", vec![text_delta("m2", "fine"), turn_completed("t2", "completed")]));
    let stub = Stub::allowing();
    let mut chat = start(&rig, steps, &stub, None).await;
    chat.driver.send_turn(say("a")).unwrap();
    let first = until(&mut chat.events, is_end).await;
    assert!(turn_end(&first).is_error, "{first:?}");
    chat.driver.send_turn(say("b")).unwrap();
    let second = until(&mut chat.events, is_end).await;
    assert!(!turn_end(&second).is_error, "{second:?}");
    chat.driver.close_input().await.unwrap();
    chat.task.await.unwrap();
}

#[tokio::test]
async fn a_server_that_dies_mid_turn_ends_the_turn_in_error_and_the_chat() {
    let rig = Rig::new();
    let mut steps = open_steps("thr-1");
    steps.push(turn_steps("t1", vec![text_delta("m1", "half"), json!({"op": "die", "code": 3})]));
    let stub = Stub::allowing();
    let mut chat = start(&rig, steps, &stub, None).await;
    chat.driver.send_turn(say("go")).unwrap();
    let evs = until(&mut chat.events, |e| matches!(e, CcpEvent::SessionEnded { .. })).await;
    assert!(turn_end(&evs).is_error, "{evs:?}");
    assert!(matches!(evs.last(), Some(CcpEvent::SessionEnded { exit_code: Some(1), .. })), "{evs:?}");
    assert_eq!(chat.task.await.unwrap(), 1);
    assert!(stub.ended.load(Ordering::SeqCst));
    // The open flag stays set, so the next open tells the model its last turn was cut off.
    let saved = crate::harness::shim::session_map::load(rig.cfg.path(), "sess-1").unwrap();
    assert!(saved.turn_open);
}
