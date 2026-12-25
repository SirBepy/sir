//! The decoder over the shapes `codex app-server generate-json-schema` (codex-cli 0.180.0) lists:
//! one fixture per item type and per way a turn ends. No live turn has been read (C4).

use serde_json::{json, Value};

use super::*;
use crate::chat_core::event::ToolStatus;

fn started(item: Value) -> Value {
    json!({"threadId": "t", "turnId": "u", "item": item})
}

fn delta(item: &str, text: &str) -> Value {
    json!({"threadId": "t", "turnId": "u", "itemId": item, "delta": text})
}

fn text_of_chunk(ev: &CcpEvent) -> (&str, u64) {
    match ev {
        CcpEvent::AgentMessageChunk { content: ChatBlock::Text { text }, block, .. } => (text.as_str(), *block),
        other => panic!("not a message chunk: {other:?}"),
    }
}

fn end_of(evs: &[CcpEvent]) -> &TurnEnd {
    evs.iter()
        .find_map(|e| if let CcpEvent::TurnEnd(t) = e { Some(t) } else { None })
        .unwrap_or_else(|| panic!("no turn end in {evs:?}"))
}

fn completed(status: &str, error: Value) -> Value {
    json!({"threadId": "t", "turn": {"id": "u", "status": status, "error": error, "items": []}})
}

fn done(d: &mut CodexDecoder, params: &Value) -> Completed {
    d.notification("turn/completed", params).completed.expect("a turn/completed decodes to an end")
}

fn finish(d: &mut CodexDecoder, params: &Value, ms: u64) -> Vec<CcpEvent> {
    let c = done(d, params);
    d.finish_turn(c, ms)
}

fn command(id: &str, status: &str, output: &str, code: Option<i64>) -> Value {
    json!({"type": "commandExecution", "id": id, "command": "git status", "cwd": "/w", "aggregatedOutput": output,
        "exitCode": code, "status": status, "commandActions": [], "source": "agent"})
}

#[test]
fn a_turn_begins_with_the_started_event() {
    assert_eq!(CodexDecoder::new().begin_turn(), vec![CcpEvent::TurnStarted]);
}

#[test]
fn text_deltas_are_chunks_and_a_tool_call_opens_a_new_text_block() {
    let mut d = CodexDecoder::new();
    d.begin_turn();
    let a = d.notification("item/agentMessage/delta", &delta("m1", "Hel")).events;
    let b = d.notification("item/agentMessage/delta", &delta("m1", "lo")).events;
    assert_eq!((text_of_chunk(&a[0]), text_of_chunk(&b[0])), (("Hel", 1), ("lo", 1)));
    d.notification("item/started", &started(command("c1", "inProgress", "", None)));
    d.notification("item/completed", &started(command("c1", "completed", "", Some(0))));
    let c = d.notification("item/agentMessage/delta", &delta("m2", "Done")).events;
    assert_eq!(text_of_chunk(&c[0]), ("Done", 2));
}

#[test]
fn a_message_that_never_streamed_is_said_whole_and_a_streamed_one_is_not_said_twice() {
    let mut d = CodexDecoder::new();
    d.begin_turn();
    let whole = d.notification("item/completed", &started(json!({"type": "agentMessage", "id": "m1", "text": "All at once", "phase": null})));
    assert_eq!(text_of_chunk(&whole.events[0]), ("All at once", 1));
    d.notification("item/agentMessage/delta", &delta("m2", "Streamed"));
    let again = d.notification("item/completed", &started(json!({"type": "agentMessage", "id": "m2", "text": "Streamed"})));
    assert!(again.events.is_empty(), "{:?}", again.events);
}

#[test]
fn reasoning_deltas_are_thought_chunks() {
    let mut d = CodexDecoder::new();
    for method in ["item/reasoning/summaryTextDelta", "item/reasoning/textDelta"] {
        let evs = d.notification(method, &delta("r1", "thinking")).events;
        assert!(matches!(&evs[0], CcpEvent::AgentThoughtChunk { content: ChatBlock::Text { text }, .. } if text == "thinking"), "{method}");
    }
}

#[test]
fn a_command_is_a_bash_call_with_its_output_as_the_result() {
    let mut d = CodexDecoder::new();
    d.begin_turn();
    let call = d.notification("item/started", &started(command("c1", "inProgress", "", None))).events;
    let CcpEvent::ToolCall(call) = &call[0] else { panic!("{call:?}") };
    assert_eq!((call.tool_call_id.as_str(), call.meta.conductor.tool_name.as_str()), ("c1", "Bash"));
    assert_eq!(call.raw_input["command"], "git status");
    assert_eq!(call.status, ToolStatus::InProgress);

    let end = d.notification("item/completed", &started(command("c1", "completed", "On branch x", Some(0))));
    let CcpEvent::ToolCallUpdate(u) = &end.events[0] else { panic!("{:?}", end.events) };
    assert_eq!((u.tool_call_id.as_str(), u.status), ("c1", ToolStatus::Completed));
    assert_eq!(u.content, vec![ChatBlock::Text { text: "On branch x".to_string() }]);
    assert_eq!(end.finished, vec![Finished { item_id: "c1".to_string(), output: Some("On branch x".to_string()) }]);
}

#[test]
fn a_command_that_failed_or_was_declined_is_a_failed_result_with_no_output_for_the_hooks() {
    let mut d = CodexDecoder::new();
    d.begin_turn();
    for (id, status, code, want) in [("c1", "completed", Some(2), "Exit code 2"), ("c2", "failed", None, "The command failed."), ("c3", "declined", None, "The command was declined.")] {
        d.notification("item/started", &started(command(id, "inProgress", "", None)));
        let end = d.notification("item/completed", &started(command(id, status, "", code)));
        let CcpEvent::ToolCallUpdate(u) = &end.events[0] else { panic!() };
        assert_eq!(u.status, ToolStatus::Failed, "{id}");
        assert_eq!(u.content, vec![ChatBlock::Text { text: want.to_string() }], "{id}");
        assert_eq!(end.finished[0].output, None, "{id}: a failed call reports nothing to after-tool hooks");
    }
}

#[test]
fn a_patch_is_one_write_or_edit_per_file_under_ids_the_first_of_which_is_the_items() {
    let mut d = CodexDecoder::new();
    d.begin_turn();
    let item = |status: &str| {
        json!({"type": "fileChange", "id": "p1", "status": status, "changes": [
            {"path": "/w/new.txt", "kind": {"type": "add"}, "diff": "hello"},
            {"path": "/w/old.txt", "kind": {"type": "update", "move_path": null}, "diff": "@@ -1 +1 @@"},
        ]})
    };
    let calls = d.notification("item/started", &started(item("inProgress"))).events;
    let names: Vec<(&str, &str)> = calls
        .iter()
        .map(|e| match e {
            CcpEvent::ToolCall(c) => (c.tool_call_id.as_str(), c.meta.conductor.tool_name.as_str()),
            other => panic!("{other:?}"),
        })
        .collect();
    assert_eq!(names, [("p1", "Write"), ("p1:2", "Edit")]);
    let CcpEvent::ToolCall(write) = &calls[0] else { panic!() };
    assert_eq!((write.raw_input["file_path"].as_str(), write.raw_input["content"].as_str()), (Some("/w/new.txt"), Some("hello")));
    let CcpEvent::ToolCall(edit) = &calls[1] else { panic!() };
    assert_eq!(edit.raw_input["new_string"], "@@ -1 +1 @@");

    let end = d.notification("item/completed", &started(item("completed")));
    assert_eq!(end.events.len(), 2, "a result for each file");
    assert_eq!(end.finished.len(), 1, "one item to give its locks back");
    assert_eq!(end.finished[0].item_id, "p1");
}

/// pc-2040: the `item/completed` of an approved patch, every field as the codex-cli 0.180.0
/// schema names it (`ItemCompletedNotification`, `FileChangeThreadItem`, `FileUpdateChange`),
/// closes the Write card as a completed result, which the facts scan counts as a landed edit.
#[test]
fn a_schema_shaped_patch_completion_closes_its_write_as_completed() {
    let mut d = CodexDecoder::new();
    d.begin_turn();
    let item = |status: &str| {
        json!({"type": "fileChange", "id": "call_9", "status": status,
            "changes": [{"path": "C:\\w\\notes.txt", "kind": {"type": "add"}, "diff": "PELICAN\n"}]})
    };
    let start = d.notification("item/started", &json!({"threadId": "t", "turnId": "u", "startedAtMs": 1, "item": item("inProgress")}));
    assert_eq!(tool_names(&start.events), [("call_9".to_string(), "Write".to_string())]);
    let done = d.notification("item/completed", &json!({"threadId": "t", "turnId": "u", "completedAtMs": 2, "item": item("completed")}));
    let [CcpEvent::ToolCallUpdate(u)] = &done.events[..] else { panic!("{:?}", done.events) };
    assert_eq!((u.tool_call_id.as_str(), u.status), ("call_9", ToolStatus::Completed));
    assert_eq!(u.content, vec![ChatBlock::Text { text: "The file C:\\w\\notes.txt has been updated.".to_string() }]);
    assert_eq!(done.finished, vec![Finished { item_id: "call_9".to_string(), output: Some("The file C:\\w\\notes.txt has been updated.".to_string()) }]);
}

fn tool_names(evs: &[CcpEvent]) -> Vec<(String, String)> {
    evs.iter()
        .filter_map(|e| match e {
            CcpEvent::ToolCall(c) => Some((c.tool_call_id.clone(), c.meta.conductor.tool_name.clone())),
            _ => None,
        })
        .collect()
}

/// pc-2042 item 3: a patch that started with no changes gave no call at all, so its result had
/// nothing to land on and the transcript never showed the write.
#[test]
fn a_patch_that_starts_with_no_changes_gets_its_call_from_the_update_or_from_its_completion() {
    let changes = json!([{"path": "/w/a.txt", "kind": {"type": "add"}, "diff": "hi"}]);
    let empty = json!({"type": "fileChange", "id": "p1", "status": "inProgress", "changes": []});
    let done = json!({"type": "fileChange", "id": "p1", "status": "completed", "changes": changes});

    // The changes come in `item/fileChange/patchUpdated` (codex-cli 0.180.0).
    let mut d = CodexDecoder::new();
    d.begin_turn();
    assert!(d.notification("item/started", &started(empty.clone())).events.is_empty());
    let update = d.notification("item/fileChange/patchUpdated", &json!({"threadId": "t", "turnId": "u", "itemId": "p1", "changes": changes}));
    assert_eq!(tool_names(&update.events), [("p1".to_string(), "Write".to_string())]);
    let end = d.notification("item/completed", &started(done.clone()));
    assert!(tool_names(&end.events).is_empty(), "no second call");
    assert!(matches!(&end.events[..], [CcpEvent::ToolCallUpdate(u)] if u.status == ToolStatus::Completed));
    assert_eq!(end.finished[0].item_id, "p1");

    // No update: the completed item carries them.
    let mut d = CodexDecoder::new();
    d.begin_turn();
    d.notification("item/started", &started(empty));
    let end = d.notification("item/completed", &started(done));
    assert_eq!(tool_names(&end.events), [("p1".to_string(), "Write".to_string())]);
    assert!(matches!(&end.events[1], CcpEvent::ToolCallUpdate(u) if u.tool_call_id == "p1" && u.status == ToolStatus::Completed));
    assert_eq!(end.finished.len(), 1, "the item still gives its locks back");
}

#[test]
fn an_mcp_call_is_named_for_its_server_and_tool_and_reports_its_text() {
    let mut d = CodexDecoder::new();
    d.begin_turn();
    let item = |status: &str, error: Value| {
        json!({"type": "mcpToolCall", "id": "k1", "server": "cc_conductor", "tool": "send_message", "arguments": {"text": "hi"},
            "status": status, "result": {"content": [{"type": "text", "text": "sent"}]}, "error": error})
    };
    let call = d.notification("item/started", &started(item("inProgress", Value::Null))).events;
    let CcpEvent::ToolCall(c) = &call[0] else { panic!() };
    assert_eq!(c.meta.conductor.tool_name, "mcp__cc_conductor__send_message");
    assert_eq!(c.raw_input["text"], "hi");
    let ok = d.notification("item/completed", &started(item("completed", Value::Null)));
    let CcpEvent::ToolCallUpdate(u) = &ok.events[0] else { panic!() };
    assert_eq!((u.status, u.content.clone()), (ToolStatus::Completed, vec![ChatBlock::Text { text: "sent".to_string() }]));

    d.notification("item/started", &started(json!({"type": "mcpToolCall", "id": "k2", "server": "s", "tool": "t", "status": "inProgress"})));
    let bad = d.notification("item/completed", &started(json!({"type": "mcpToolCall", "id": "k2", "server": "s", "tool": "t", "status": "failed", "error": {"message": "boom"}})));
    let CcpEvent::ToolCallUpdate(u) = &bad.events[0] else { panic!() };
    assert_eq!((u.status, u.content.clone()), (ToolStatus::Failed, vec![ChatBlock::Text { text: "boom".to_string() }]));
}

#[test]
fn items_with_no_card_decode_to_nothing_and_a_result_with_no_start_is_dropped() {
    let mut d = CodexDecoder::new();
    for item in [json!({"type": "userMessage", "id": "u1", "content": []}), json!({"type": "contextCompaction", "id": "x1"}), json!({"type": "plan", "id": "p", "text": "t"})] {
        assert_eq!(d.notification("item/started", &started(item.clone())), Decoded::default(), "{item}");
        assert_eq!(d.notification("item/completed", &started(item.clone())).events, vec![], "{item}");
    }
    assert_eq!(d.notification("item/completed", &started(command("lost", "completed", "x", Some(0)))), Decoded::default());
    assert_eq!(d.notification("turn/started", &json!({})), Decoded::default());
}

#[test]
fn a_web_search_is_a_search_call() {
    let mut d = CodexDecoder::new();
    let call = d.notification("item/started", &started(json!({"type": "webSearch", "id": "w1", "query": "rust async", "action": null})));
    let CcpEvent::ToolCall(c) = &call.events[0] else { panic!() };
    assert_eq!((c.meta.conductor.tool_name.as_str(), c.raw_input["query"].as_str()), ("WebSearch", Some("rust async")));
}

#[test]
fn the_turns_bill_is_the_sum_of_every_request_and_the_context_is_the_last_one() {
    let mut d = CodexDecoder::new();
    d.begin_turn();
    let usage = |input: u64, cached: u64, out: u64, total: u64| {
        json!({"threadId": "t", "turnId": "u", "tokenUsage": {
            "last": {"inputTokens": input, "cachedInputTokens": cached, "cacheWriteInputTokens": 0, "outputTokens": out, "reasoningOutputTokens": 0, "totalTokens": total},
            "total": {"inputTokens": 0, "cachedInputTokens": 0, "outputTokens": 0, "reasoningOutputTokens": 0, "totalTokens": 0},
            "modelContextWindow": 200000}})
    };
    let a = d.notification("thread/tokenUsage/updated", &usage(1000, 400, 50, 1050)).events;
    assert_eq!(a, vec![CcpEvent::UsageUpdate { used: 1050, size: Some(200000), model: None }]);
    d.notification("thread/tokenUsage/updated", &usage(2000, 1000, 70, 2070));
    let end = finish(&mut d, &completed("completed", Value::Null), 10);
    let t = end_of(&end);
    assert_eq!((t.usage.input, t.usage.cache_read, t.usage.output), (600 + 1000, 1400, 120));
    // A new turn starts a new bill.
    d.begin_turn();
    assert_eq!(end_of(&d.finish_turn(Completed { status: Status::Completed, error: None }, 1)).usage, TokenUsage::default());
}

#[test]
fn a_zero_usage_says_nothing_about_the_context() {
    let mut d = CodexDecoder::new();
    let evs = d.notification("thread/tokenUsage/updated", &json!({"tokenUsage": {"last": {"totalTokens": 0}, "modelContextWindow": 100}})).events;
    assert!(evs.is_empty());
}

#[test]
fn a_completed_turn_ends_with_the_text_after_its_last_call() {
    let mut d = CodexDecoder::new();
    d.begin_turn();
    d.notification("item/agentMessage/delta", &delta("m1", "Looking."));
    d.notification("item/started", &started(command("c1", "inProgress", "", None)));
    d.notification("item/completed", &started(command("c1", "completed", "ok", Some(0))));
    d.notification("item/agentMessage/delta", &delta("m2", "All done."));
    let evs = finish(&mut d, &completed("completed", Value::Null), 42);
    let t = end_of(&evs);
    assert_eq!((t.result_text.as_str(), t.is_error, t.ok_stated, t.stop_reason, t.duration_ms), ("All done.", false, true, StopReason::EndTurn, 42));
}

#[test]
fn an_interrupted_turn_is_a_cancelled_stop_and_not_an_error() {
    let mut d = CodexDecoder::new();
    d.begin_turn();
    let evs = finish(&mut d, &completed("interrupted", Value::Null), 5);
    let t = end_of(&evs);
    assert_eq!((t.stop_reason, t.is_error), (StopReason::Cancelled, false));
}

#[test]
fn a_failed_turn_is_an_error_end_whose_kind_follows_codexs_own_word() {
    let cases = [
        (json!("serverOverloaded"), ErrorKind::Transient),
        (json!("internalServerError"), ErrorKind::Transient),
        (json!({"httpConnectionFailed": {"httpStatusCode": 502}}), ErrorKind::Transient),
        (json!({"responseStreamConnectionFailed": {"httpStatusCode": null}}), ErrorKind::Transient),
        (json!("unauthorized"), ErrorKind::Auth),
        (json!("usageLimitExceeded"), ErrorKind::UsageLimit { reset: None }),
        (json!("rateLimitExceeded"), ErrorKind::UsageLimit { reset: None }),
        (json!("contextWindowExceeded"), ErrorKind::Other),
        (Value::Null, ErrorKind::Other),
    ];
    for (info, want) in cases {
        let mut d = CodexDecoder::new();
        d.begin_turn();
        let c = done(&mut d, &completed("failed", json!({"message": "it broke", "codexErrorInfo": info})));
        let evs = d.finish_turn(c, 7);
        let t = end_of(&evs);
        assert!(t.is_error && !t.ok_stated, "{info}");
        assert_eq!(t.error_kind, Some(want.clone()), "{info}: {}", t.result_text);
        if want == ErrorKind::Transient {
            assert!(crate::daemon::net_retry::classify::is_transient(&t.result_text), "net_retry must retry: {}", t.result_text);
        } else {
            assert!(!crate::daemon::net_retry::classify::is_transient(&t.result_text), "{}", t.result_text);
        }
    }
}

/// `account/rateLimits/updated` as codex-cli 0.180.0's schema shapes it (`RateLimitSnapshot`).
fn rate_limits(primary: Value, secondary: Value) -> Value {
    json!({"rateLimits": {"limitId": "codex", "limitName": null, "planType": "plus", "credits": null,
        "primary": primary, "secondary": secondary, "rateLimitReachedType": null}})
}

fn window(used: i64, mins: i64, resets_at: i64) -> Value {
    json!({"usedPercent": used, "windowDurationMins": mins, "resetsAt": resets_at})
}

const NOW_MS: i64 = 1_800_000_000_000;
const NOW: i64 = NOW_MS / 1000;

fn usage_limit_end(d: &mut CodexDecoder) -> Vec<CcpEvent> {
    let c = done(d, &completed("failed", json!({"message": "You've hit your usage limit.", "codexErrorInfo": "usageLimitExceeded"})));
    d.finish_turn_at(c, 3, NOW_MS)
}

#[test]
fn a_usage_limit_end_blocks_the_account_until_the_full_window_resets() {
    let mut d = CodexDecoder::new();
    d.begin_turn();
    // A sparse update: the second one names only the weekly window, the 5-hour one stays as told.
    d.notification("account/rateLimits/updated", &rate_limits(window(100, 300, NOW + 3600), Value::Null));
    d.notification("account/rateLimits/updated", &rate_limits(Value::Null, window(40, 10080, NOW + 86_400)));
    let evs = usage_limit_end(&mut d);
    let at = NOW + 3600;
    assert_eq!(
        evs.iter().find(|e| matches!(e, CcpEvent::RateLimit { .. })),
        Some(&CcpEvent::RateLimit { info: json!({"status": "rejected", "rateLimitType": "five_hour", "resetsAt": at}), resets_at: Some(at) }),
        "{evs:?}"
    );
    let rate_at = evs.iter().position(|e| matches!(e, CcpEvent::RateLimit { .. })).unwrap();
    let end_at = evs.iter().position(|e| matches!(e, CcpEvent::TurnEnd(_))).unwrap();
    assert!(rate_at < end_at, "the block is set before the end is read: {evs:?}");
    assert_eq!(end_of(&evs).error_kind, Some(ErrorKind::UsageLimit { reset: Some(at) }));
}

#[test]
fn a_full_weekly_window_names_the_weekly_limit_and_its_later_reset() {
    let mut d = CodexDecoder::new();
    d.begin_turn();
    d.notification("account/rateLimits/updated", &rate_limits(window(100, 300, NOW + 3600), window(100, 10080, NOW + 86_400)));
    let evs = usage_limit_end(&mut d);
    let at = NOW + 86_400;
    assert!(evs.contains(&CcpEvent::RateLimit { info: json!({"status": "rejected", "rateLimitType": "seven_day", "resetsAt": at}), resets_at: Some(at) }), "{evs:?}");
    assert_eq!(end_of(&evs).error_kind, Some(ErrorKind::UsageLimit { reset: Some(at) }));
}

#[test]
fn a_usage_limit_with_no_full_window_or_a_past_reset_blocks_nothing() {
    for limits in [rate_limits(window(80, 300, NOW + 3600), Value::Null), rate_limits(window(100, 300, NOW - 60), Value::Null)] {
        let mut d = CodexDecoder::new();
        d.begin_turn();
        d.notification("account/rateLimits/updated", &limits);
        let evs = usage_limit_end(&mut d);
        assert!(!evs.iter().any(|e| matches!(e, CcpEvent::RateLimit { .. })), "{evs:?}");
        assert_eq!(end_of(&evs).error_kind, Some(ErrorKind::UsageLimit { reset: None }));
    }
}

#[test]
fn a_full_window_on_a_turn_that_failed_for_another_reason_blocks_nothing() {
    let mut d = CodexDecoder::new();
    d.begin_turn();
    d.notification("account/rateLimits/updated", &rate_limits(window(100, 300, NOW + 3600), Value::Null));
    let c = done(&mut d, &completed("failed", json!({"message": "it broke", "codexErrorInfo": "internalServerError"})));
    let evs = d.finish_turn_at(c, 3, NOW_MS);
    assert!(!evs.iter().any(|e| matches!(e, CcpEvent::RateLimit { .. })), "{evs:?}");
}

#[test]
fn a_failed_turn_with_no_error_object_still_ends_in_an_error() {
    let mut d = CodexDecoder::new();
    d.begin_turn();
    let c = done(&mut d, &json!({"turn": {"id": "u", "status": "failed"}}));
    let evs = d.finish_turn(c, 1);
    assert!(end_of(&evs).is_error);
}

#[test]
fn calls_still_open_at_the_end_of_a_turn_get_a_failed_result() {
    let mut d = CodexDecoder::new();
    d.begin_turn();
    d.notification("item/started", &started(command("c1", "inProgress", "", None)));
    let evs = d.finish_turn(Completed { status: Status::Interrupted, error: None }, 1);
    let CcpEvent::ToolCallUpdate(u) = &evs[0] else { panic!("{evs:?}") };
    assert_eq!((u.tool_call_id.as_str(), u.status), ("c1", ToolStatus::Failed));
    assert!(matches!(evs.last(), Some(CcpEvent::TurnEnd(_))));
    assert!(d.close_open_tools().is_empty(), "closed once");
}

#[test]
fn the_driver_can_end_a_turn_with_its_own_words_and_kind() {
    let mut d = CodexDecoder::new();
    d.begin_turn();
    let evs = d.finish_turn_with_error_text("signed out".to_string(), Some(ErrorKind::Auth), 3);
    let t = end_of(&evs);
    assert_eq!((t.result_text.as_str(), t.error_kind.clone(), t.is_error), ("signed out", Some(ErrorKind::Auth), true));
}

#[test]
fn a_plan_a_thread_name_a_retry_and_a_warning_are_carried() {
    let mut d = CodexDecoder::new();
    let plan = d.notification("turn/plan/updated", &json!({"threadId": "t", "turnId": "u", "explanation": null,
        "plan": [{"step": "one", "status": "completed"}, {"step": "two", "status": "inProgress"}, {"step": "three", "status": "pending"}]}));
    let CcpEvent::Plan { entries } = &plan.events[0] else { panic!() };
    assert_eq!(entries.iter().map(|e| e.status.as_str()).collect::<Vec<_>>(), ["completed", "in_progress", "pending"]);
    assert_eq!(entries[1].content, "two");
    let name = d.notification("thread/name/updated", &json!({"threadId": "t", "threadName": "Fix the thing"}));
    assert_eq!(name.events, vec![CcpEvent::SessionInfoUpdate { title: Some("Fix the thing".to_string()) }]);
    let retry = d.notification("error", &json!({"error": {"message": "overloaded"}, "willRetry": true, "threadId": "t", "turnId": "u"}));
    assert!(matches!(&retry.events[0], CcpEvent::Notification { kind, .. } if kind == "codex_retry"));
    let gives_up = d.notification("error", &json!({"error": {"message": "x"}, "willRetry": false, "threadId": "t", "turnId": "u"}));
    assert!(gives_up.events.is_empty(), "the turn's own end carries it");
    let warning = d.notification("warning", &json!({"message": "careful"}));
    assert!(matches!(&warning.events[0], CcpEvent::Notification { kind, body } if kind == "codex_warning" && body == "careful"));
}
