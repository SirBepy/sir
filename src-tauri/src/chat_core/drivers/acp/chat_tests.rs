//! The core Google chat's turn loop against the scenario fake agent: what a turn reports live,
//! what it writes to the journal, and that the journal reads back as history and context.

use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};
use tempfile::TempDir;

use super::super::decode_tests::{chunk, end_turn, session, update, EXECUTE};
use super::super::open_tests::Rig;
use super::{AcpChat, CoreChat, StartParams, UserTurn};
use crate::chat_core::drivers::{Driver, DriverEvents};
use crate::chat_core::event::CcpEvent;
use crate::chat_core::ext::StopReason;
use crate::chat_core::hooks::TurnHooks;
use crate::chat_core::journal;
use crate::chat_core::policy::open_rules;
use crate::chat_core::project::project_all;
use crate::context_status::{compute_context_status, WindowHint};

const TIMEOUT: Duration = Duration::from_secs(40);

/// A daemon that allows everything and says what it was asked.
#[derive(Clone, Default)]
struct Stub {
    /// What the Stop check answers, one per ask that is not the loop-guard one.
    stops: Arc<Mutex<VecDeque<String>>>,
    stop_asks: Arc<Mutex<Vec<bool>>>,
    released: Arc<Mutex<Vec<String>>>,
    /// How many prompts ended with every lock given back, error and drift ends included.
    released_all: Arc<AtomicUsize>,
    permissions: Arc<Mutex<Vec<String>>>,
    deny: Arc<AtomicBool>,
    ended: Arc<AtomicBool>,
    /// The hook ("riders" or "stop") that waits for `gate`, as one of Joe's slow scripts would;
    /// `entered` says it has started.
    hold: Arc<Mutex<Option<&'static str>>>,
    entered: Arc<tokio::sync::Notify>,
    gate: Arc<tokio::sync::Notify>,
}

impl Stub {
    async fn held(&self, hook: &str) {
        let holds = *self.hold.lock().unwrap() == Some(hook);
        if holds {
            self.entered.notify_one();
            self.gate.notified().await;
        }
    }
}

impl TurnHooks for Stub {
    async fn guard(&self, _tool: &str, _input: &Value, _call_id: &str) -> Result<(), String> {
        Ok(())
    }
    async fn commit_lock(&self, _tool: &str, _input: &Value, _call_id: &str) -> Result<(), String> {
        Ok(())
    }
    async fn release(&self, call_id: &str) {
        self.released.lock().unwrap().push(call_id.to_string());
    }
    async fn release_all(&self) {
        self.released_all.fetch_add(1, Ordering::SeqCst);
    }
    async fn permission(&self, tool: &str, _input: &Value) -> Result<Value, String> {
        self.permissions.lock().unwrap().push(tool.to_string());
        Ok(if self.deny.load(Ordering::SeqCst) { json!({"behavior": "deny", "message": "no"}) } else { json!({"behavior": "allow"}) })
    }
    async fn riders(&self, _prompt: &str) -> Option<String> {
        self.held("riders").await;
        None
    }
    async fn stop(&self, active: bool) -> Option<String> {
        self.stop_asks.lock().unwrap().push(active);
        self.held("stop").await;
        if active {
            return None;
        }
        self.stops.lock().unwrap().pop_front()
    }
    async fn session_end(&self) {
        self.ended.store(true, Ordering::SeqCst);
    }
}

struct Harness {
    _rig: Rig,
    _dirs: Vec<TempDir>,
    journal: PathBuf,
}

async fn start(steps: Vec<Value>, stub: &Stub) -> (Harness, CoreChat) {
    let rig = Rig::new();
    let home = tempfile::tempdir().unwrap();
    let hub = tempfile::tempdir().unwrap();
    let jdir = tempfile::tempdir().unwrap();
    let path = jdir.path().join("journal").join("sess-1.jsonl");
    let env = rig.env(steps);
    let rules = open_rules(home.path(), rig.cfg.path(), hub.path(), "sess-1", &rig.cwd_str(), &path.to_string_lossy(), false);
    let chat = AcpChat::start(
        &env,
        StartParams {
            session_id: "sess-1".into(),
            resume: false,
            model: Some("m-b".into()),
            effort: Some("low".into()),
            append: "append".into(),
            mcp: Vec::new(),
            servers: vec!["cc_conductor".into()],
            hooks: stub.clone(),
            rules,
            journal: Some(journal::shared_writer(&path).unwrap()),
        },
    )
    .await
    .map_err(|e| e.text)
    .unwrap();
    (Harness { _rig: rig, _dirs: vec![home, hub, jdir], journal: path }, chat.spawn())
}

fn turn(text: &str) -> UserTurn {
    UserTurn { wire: text.into(), clean: text.into(), ..Default::default() }
}

async fn next(chat: &mut CoreChat) -> Option<CcpEvent> {
    let got = tokio::time::timeout(TIMEOUT, chat.events.next_event()).await.expect("the chat went quiet").unwrap();
    got.and_then(|i| i.events.into_iter().next())
}

/// Reads until `done` says an event is the one wanted, returning everything read.
async fn until(chat: &mut CoreChat, done: impl Fn(&CcpEvent) -> bool) -> Vec<CcpEvent> {
    let mut seen = Vec::new();
    while let Some(ev) = next(chat).await {
        let stop = done(&ev);
        seen.push(ev);
        if stop {
            return seen;
        }
    }
    panic!("the chat ended first: {seen:?}");
}

fn is_end(ev: &CcpEvent) -> bool {
    matches!(ev, CcpEvent::TurnEnd(_))
}

/// Closes the chat and reads what is left, then the exit code.
async fn close(mut chat: CoreChat) -> (Vec<CcpEvent>, i32) {
    let _ = chat.driver.close_input().await;
    let mut rest = Vec::new();
    while let Some(ev) = next(&mut chat).await {
        rest.push(ev);
    }
    let code = tokio::time::timeout(TIMEOUT, chat.task).await.expect("the chat did not stop").unwrap();
    (rest, code)
}

fn journal_events(path: &PathBuf) -> Vec<CcpEvent> {
    std::fs::read_to_string(path)
        .unwrap()
        .lines()
        .map(|l| serde_json::from_str::<Value>(l).unwrap())
        .map(|v| serde_json::from_value::<CcpEvent>(v["event"].clone()).unwrap())
        .collect()
}

fn kinds(evs: &[CcpEvent]) -> Vec<&'static str> {
    evs.iter()
        .map(|e| match e {
            CcpEvent::UserMessage { .. } => "user",
            CcpEvent::AgentMessage { .. } => "agent",
            CcpEvent::ToolCall(_) => "call",
            CcpEvent::ToolCallUpdate(_) => "result",
            CcpEvent::UsageUpdate { .. } => "usage",
            CcpEvent::TurnEnd(_) => "end",
            CcpEvent::SessionEnded { .. } => "ended",
            _ => "other",
        })
        .collect()
}

fn text_of(ev: &CcpEvent) -> String {
    match ev {
        CcpEvent::AgentMessage { content, .. } => serde_json::to_string(content).unwrap(),
        CcpEvent::TurnEnd(e) => e.result_text.clone(),
        _ => String::new(),
    }
}

fn prompt(ops: Vec<Value>) -> Value {
    json!({"expect": "session/prompt", "ops": ops, "reply": end_turn()})
}

/// An S1 fixture as ops: its updates replayed, each permission request asked with the recorded id.
fn fixture_ops(fixture: &str, option: &str) -> Vec<Value> {
    fixture
        .lines()
        .map(|l| serde_json::from_str::<Value>(l).unwrap())
        .filter(|l| l["dir"] == "in")
        .filter_map(|l| {
            let msg = &l["msg"];
            match msg["method"].as_str() {
                Some("session/update") => Some(json!({"op": "update", "update": msg["params"]["update"]})),
                Some("session/request_permission") => Some(json!({"op": "permission", "id": msg["id"], "tool_call": msg["params"]["toolCall"],
                    "options": msg["params"]["options"], "expect_outcome": {"outcome": {"outcome": "selected", "optionId": option}}})),
                _ => None,
            }
        })
        .collect()
}

#[tokio::test]
async fn a_text_turn_streams_live_and_the_journal_holds_the_user_and_the_end_only() {
    let stub = Stub::default();
    let (h, mut chat) = start(session(vec![prompt(vec![chunk("Hello "), chunk("there")])]), &stub).await;
    chat.driver.send_turn(turn("hi")).unwrap();
    let live = until(&mut chat, is_end).await;
    assert!(matches!(live[0], CcpEvent::TurnStarted), "{live:?}");
    assert_eq!(live.iter().filter(|e| matches!(e, CcpEvent::AgentMessageChunk { .. })).count(), 2, "{live:?}");
    let (rest, code) = close(chat).await;
    assert_eq!(code, 0);
    assert!(matches!(rest.last(), Some(CcpEvent::SessionEnded { exit_code: Some(0), .. })), "{rest:?}");
    assert!(stub.ended.load(Ordering::SeqCst), "SessionEnd ran");

    // The closing text rides on the turn's end, so no message repeats it.
    let j = journal_events(&h.journal);
    assert_eq!(kinds(&j), vec!["user", "end", "ended"], "{j:?}");
    assert_eq!(text_of(&j[1]), "Hello there");
}

#[tokio::test]
async fn a_tool_turn_writes_the_text_before_the_call_then_the_call_its_result_and_the_closing_end() {
    let stub = Stub::default();
    let mut turn_ops = vec![chunk("Let me check. ")];
    turn_ops.extend(fixture_ops(EXECUTE, "allow"));
    turn_ops.push(chunk("All done."));
    let (h, mut chat) = start(session(vec![prompt(turn_ops)]), &stub).await;
    chat.driver.send_turn(turn("run it")).unwrap();
    until(&mut chat, is_end).await;
    let (_, code) = close(chat).await;
    assert_eq!(code, 0);

    let j = journal_events(&h.journal);
    let k = kinds(&j);
    assert_eq!(k.first(), Some(&"user"), "{k:?}");
    let call = k.iter().position(|x| *x == "call").expect("the call is written");
    assert_eq!(k[call - 1], "agent", "the text before the call comes first: {k:?}");
    assert!(text_of(&j[call - 1]).contains("Let me check."), "{j:?}");
    assert!(k.contains(&"result"), "{k:?}");
    let end = k.iter().position(|x| *x == "end").unwrap();
    assert!(end > call);
    assert_eq!(text_of(&j[end]), "All done.");
    assert_eq!(stub.permissions.lock().unwrap().len(), 1, "the permission went through the daemon's card");
    assert!(!stub.released.lock().unwrap().is_empty(), "the finished call's lock was given back");
    // A journal read back as history shows the user's words, the text, the call and the closing text.
    let shown = format!("{:?}", project_all(&j));
    for want in ["run it", "Let me check.", "All done."] {
        assert!(shown.contains(want), "{want} missing from {shown}");
    }
}

#[tokio::test]
async fn a_denied_call_is_refused_to_agy_and_the_turn_still_ends() {
    let stub = Stub::default();
    stub.deny.store(true, Ordering::SeqCst);
    let (_h, mut chat) = start(session(vec![prompt(fixture_ops(EXECUTE, "deny"))]), &stub).await;
    chat.driver.send_turn(turn("run it")).unwrap();
    let live = until(&mut chat, is_end).await;
    assert!(is_end(live.last().unwrap()));
    let (_, code) = close(chat).await;
    assert_eq!(code, 0);
    assert_eq!(stub.permissions.lock().unwrap().len(), 1);
    assert!(!stub.released.lock().unwrap().is_empty(), "a refused call gives back what it took");
    assert_eq!(stub.released_all.load(Ordering::SeqCst), 1, "the round ends with every lock given back");
}

#[tokio::test]
async fn the_journals_usage_rows_give_the_context_percent_of_a_core_chat() {
    let stub = Stub::default();
    let usage = update(json!({"sessionUpdate": "usage_update", "used": 104_858, "size": 1_048_576}));
    let (h, mut chat) = start(session(vec![prompt(vec![usage, chunk("ok")])]), &stub).await;
    chat.driver.send_turn(turn("hi")).unwrap();
    until(&mut chat, is_end).await;
    close(chat).await;
    let j = journal_events(&h.journal);
    assert!(kinds(&j).contains(&"usage"), "{j:?}");
    // A Google chat's window is the account's fixed one, which the readers apply on top.
    let ctx = compute_context_status(&h.journal).expect("a journal with a usage row has a context");
    let ctx = ctx.with_hint(WindowHint::Fixed(crate::harness::AGY_CONTEXT_WINDOW));
    assert_eq!(ctx.occupancy, 104_858);
    assert_eq!(ctx.window, 1_048_576);
    assert_eq!(ctx.pct_used, 10);
}

#[tokio::test]
async fn an_interrupt_is_acked_ahead_of_the_cancelled_end_and_the_chat_goes_on() {
    let stub = Stub::default();
    let working = json!({"expect": "session/prompt", "ops": [chunk("working"), {"op": "wait_for", "method": "session/cancel"}],
        "reply": {"stopReason": "cancelled"}});
    let (_h, mut chat) = start(session(vec![working, prompt(vec![chunk("back")])]), &stub).await;
    chat.driver.send_turn(turn("go")).unwrap();
    until(&mut chat, |e| matches!(e, CcpEvent::AgentMessageChunk { .. })).await;
    chat.driver.interrupt().await.unwrap();
    let seen = until(&mut chat, is_end).await;
    let ack = seen.iter().position(|e| matches!(e, CcpEvent::InterruptAck { ok: true, .. })).expect("the ack");
    assert!(ack < seen.len() - 1, "the ack comes before the end: {seen:?}");
    let CcpEvent::TurnEnd(end) = seen.last().unwrap() else { panic!() };
    assert_eq!(end.stop_reason, StopReason::Cancelled);
    // The chat is still there for the next prompt.
    chat.driver.send_turn(turn("again")).unwrap();
    let again = until(&mut chat, is_end).await;
    let CcpEvent::TurnEnd(end) = again.last().unwrap() else { panic!() };
    assert_eq!(end.result_text, "back");
    let (_, code) = close(chat).await;
    assert_eq!(code, 0);
    assert_eq!(stub.released_all.load(Ordering::SeqCst), 2, "a cancelled round gives its locks back too");
}

#[tokio::test]
async fn an_interrupt_sent_behind_a_close_is_still_answered_and_stops_the_turn() {
    let stub = Stub::default();
    let working = json!({"expect": "session/prompt", "ops": [chunk("working"), {"op": "wait_for", "method": "session/cancel"}],
        "reply": {"stopReason": "cancelled"}});
    let (_h, mut chat) = start(session(vec![working]), &stub).await;
    chat.driver.send_turn(turn("go")).unwrap();
    until(&mut chat, |e| matches!(e, CcpEvent::AgentMessageChunk { .. })).await;
    chat.driver.close_input().await.unwrap();
    chat.driver.interrupt().await.unwrap();
    let seen = until(&mut chat, is_end).await;
    assert!(seen.iter().any(|e| matches!(e, CcpEvent::InterruptAck { ok: true, .. })), "the ack: {seen:?}");
    let CcpEvent::TurnEnd(end) = seen.last().unwrap() else { panic!() };
    assert_eq!(end.stop_reason, StopReason::Cancelled);
    let code = tokio::time::timeout(TIMEOUT, chat.task).await.expect("the chat did not stop").unwrap();
    assert_eq!(code, 0);
}

/// How long an interrupt may wait for its ack while a hook is still running: far below the hook.
const ACK_WAIT: Duration = Duration::from_secs(5);

/// pc-2024: Joe's prompt hooks run before the prompt goes out and can take as long as his script.
/// An interrupt sent meanwhile is acked at once, and the prompt that follows is cancelled.
#[tokio::test]
async fn an_interrupt_while_the_prompt_hooks_run_is_acked_at_once_and_cancels_the_turn() {
    let stub = Stub::default();
    *stub.hold.lock().unwrap() = Some("riders");
    let working = json!({"expect": "session/prompt", "ops": [{"op": "wait_for", "method": "session/cancel"}],
        "reply": {"stopReason": "cancelled"}});
    let (_h, mut chat) = start(session(vec![working]), &stub).await;
    chat.driver.send_turn(turn("go")).unwrap();
    tokio::time::timeout(ACK_WAIT, stub.entered.notified()).await.expect("the prompt hook ran");
    chat.driver.interrupt().await.unwrap();
    tokio::time::timeout(ACK_WAIT, until(&mut chat, |e| matches!(e, CcpEvent::InterruptAck { ok: true, .. })))
        .await
        .expect("the ack does not wait for the hook");
    stub.gate.notify_one();
    let seen = until(&mut chat, is_end).await;
    let CcpEvent::TurnEnd(end) = seen.last().unwrap() else { panic!() };
    assert_eq!(end.stop_reason, StopReason::Cancelled, "{seen:?}");
    assert!(stub.stop_asks.lock().unwrap().is_empty(), "an interrupted turn asks no Stop");
    let (_, code) = close(chat).await;
    assert_eq!(code, 0);
}

/// pc-2024: an interrupt while Joe's Stop hook runs is acked at once, and the turn ends as it
/// stands: the block the hook then gives makes no follow-up prompt.
#[tokio::test]
async fn an_interrupt_while_the_stop_hook_runs_is_acked_at_once_and_drops_its_follow_up() {
    let stub = Stub::default();
    *stub.hold.lock().unwrap() = Some("stop");
    stub.stops.lock().unwrap().push_back("Not done yet".into());
    let (_h, mut chat) = start(session(vec![prompt(vec![chunk("First.")])]), &stub).await;
    chat.driver.send_turn(turn("go")).unwrap();
    tokio::time::timeout(ACK_WAIT, stub.entered.notified()).await.expect("the Stop hook ran");
    chat.driver.interrupt().await.unwrap();
    tokio::time::timeout(ACK_WAIT, until(&mut chat, |e| matches!(e, CcpEvent::InterruptAck { ok: true, .. })))
        .await
        .expect("the ack does not wait for the hook");
    stub.gate.notify_one();
    let seen = until(&mut chat, is_end).await;
    let CcpEvent::TurnEnd(end) = seen.last().unwrap() else { panic!() };
    assert!(!end.is_error, "{end:?}");
    assert_eq!(end.result_text, "First.");
    assert_eq!(*stub.stop_asks.lock().unwrap(), vec![false], "no follow-up, so no loop-guard Stop");
    let (_, code) = close(chat).await;
    assert_eq!(code, 0);
}

#[tokio::test]
async fn an_interrupt_with_no_turn_is_answered_and_starts_nothing() {
    let stub = Stub::default();
    let (h, mut chat) = start(session(vec![]), &stub).await;
    chat.driver.interrupt().await.unwrap();
    let seen = until(&mut chat, |e| matches!(e, CcpEvent::InterruptAck { .. })).await;
    assert!(matches!(seen.last(), Some(CcpEvent::InterruptAck { ok: true, .. })));
    close(chat).await;
    assert_eq!(kinds(&journal_events(&h.journal)), vec!["ended"]);
}

#[tokio::test]
async fn a_stop_block_makes_one_follow_up_whose_usage_is_added_and_whose_first_text_is_kept() {
    let stub = Stub::default();
    stub.stops.lock().unwrap().push_back("Not done yet".into());
    let steps = session(vec![prompt(vec![chunk("First.")]), prompt(vec![chunk("Second.")])]);
    let (h, mut chat) = start(steps, &stub).await;
    chat.driver.send_turn(turn("go")).unwrap();
    let seen = until(&mut chat, is_end).await;
    let CcpEvent::TurnEnd(end) = seen.last().unwrap() else { panic!() };
    // Two prompts of the fixture's 11 input tokens each.
    assert_eq!(end.usage.input, 22, "{end:?}");
    assert_eq!(end.result_text, "Second.");
    close(chat).await;
    assert_eq!(*stub.stop_asks.lock().unwrap(), vec![false, true], "the second Stop is the loop-guard one");
    let j = journal_events(&h.journal);
    assert_eq!(kinds(&j), vec!["user", "agent", "end", "ended"], "{j:?}");
    assert!(text_of(&j[1]).contains("First."));
}

#[tokio::test]
async fn a_failed_prompt_ends_the_turn_in_an_error_and_the_chat_carries_on() {
    let stub = Stub::default();
    let failing = json!({"expect": "session/prompt", "error": {"code": -32603, "message": "Service unavailable, try again"}});
    let (h, mut chat) = start(session(vec![failing, prompt(vec![chunk("fine")])]), &stub).await;
    chat.driver.send_turn(turn("one")).unwrap();
    let first = until(&mut chat, is_end).await;
    let CcpEvent::TurnEnd(end) = first.last().unwrap() else { panic!() };
    assert!(end.is_error);
    chat.driver.send_turn(turn("two")).unwrap();
    let second = until(&mut chat, is_end).await;
    let CcpEvent::TurnEnd(end) = second.last().unwrap() else { panic!() };
    assert!(!end.is_error);
    let (_, code) = close(chat).await;
    assert_eq!(code, 0);
    assert_eq!(kinds(&journal_events(&h.journal)), vec!["user", "end", "user", "end", "ended"]);
    assert_eq!(stub.released_all.load(Ordering::SeqCst), 2, "the failed round gives its locks back too");
}

#[tokio::test]
async fn prompts_sent_during_a_turn_run_in_order_after_it() {
    let stub = Stub::default();
    let slow = json!({"expect": "session/prompt", "ops": [chunk("one"), {"op": "delay_ms", "ms": 300}], "reply": end_turn()});
    let (h, mut chat) = start(session(vec![slow, prompt(vec![chunk("two")])]), &stub).await;
    chat.driver.send_turn(turn("first")).unwrap();
    until(&mut chat, |e| matches!(e, CcpEvent::AgentMessageChunk { .. })).await;
    chat.driver.send_turn(turn("second")).unwrap();
    let (rest, code) = close(chat).await;
    assert_eq!(code, 0);
    assert_eq!(rest.iter().filter(|e| is_end(e)).count(), 2, "{rest:?}");
    let j = journal_events(&h.journal);
    assert_eq!(kinds(&j), vec!["user", "end", "user", "end", "ended"]);
    assert_eq!(text_of(&j[1]), "one");
    assert_eq!(text_of(&j[3]), "two");
}

#[tokio::test]
async fn agy_switching_its_own_mode_ends_the_chat_with_an_error_the_journal_keeps() {
    let stub = Stub::default();
    let drift = json!({"expect": "session/prompt", "ops": [
        chunk("let me edit"),
        update(json!({"sessionUpdate": "current_mode_update", "currentModeId": "accept-edits"})),
        {"op": "delay_ms", "ms": 30000}]});
    let (h, mut chat) = start(session(vec![drift]), &stub).await;
    chat.driver.send_turn(turn("go")).unwrap();
    let seen = until(&mut chat, is_end).await;
    let CcpEvent::TurnEnd(end) = seen.last().unwrap() else { panic!() };
    assert!(end.is_error && end.result_text.contains("switched itself"), "{end:?}");
    let mut rest = Vec::new();
    while let Some(ev) = next(&mut chat).await {
        rest.push(ev);
    }
    let code = tokio::time::timeout(TIMEOUT, chat.task).await.unwrap().unwrap();
    assert_eq!(code, 1);
    assert!(matches!(rest.last(), Some(CcpEvent::SessionEnded { exit_code: Some(1), .. })), "{rest:?}");
    let j = journal_events(&h.journal);
    assert_eq!(kinds(&j), vec!["user", "agent", "end", "ended"], "the partial text is kept ahead of the error: {j:?}");
    assert_eq!(stub.released_all.load(Ordering::SeqCst), 1, "the killed round gives its locks back too");
}

#[tokio::test]
async fn a_journal_that_ends_in_a_session_end_is_flushed_and_read_by_the_chat_log() {
    let stub = Stub::default();
    let (h, mut chat) = start(session(vec![prompt(vec![chunk("hi")])]), &stub).await;
    chat.driver.send_turn(turn("hello")).unwrap();
    until(&mut chat, is_end).await;
    close(chat).await;
    // `ChatLog::at` tells a journal by its folder and decodes it as one.
    let log = crate::chat_core::log::ChatLog::at(&h.journal);
    let lines: Vec<_> = log.lines_from(0, crate::chat_core::log::Partial::Take).unwrap().map(|l| l.unwrap()).collect();
    assert_eq!(lines.len(), 3, "{lines:?}");
    assert!(matches!(lines[0].events[0], CcpEvent::UserMessage { .. }));
}
