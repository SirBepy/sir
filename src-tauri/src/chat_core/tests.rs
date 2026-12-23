//! The CCP types: every kind survives its own JSON, the wire names are the ones the doc lists, and
//! the kinds with no `ChatEvent` shape project to nothing.

use super::event::*;
use super::ext::*;
use super::project::project;
use crate::types::chat::{ChatEvent, ContentBlock};
use serde_json::{json, Value};

fn text(t: &str) -> ContentBlock {
    ContentBlock::Text { text: t.into() }
}

fn one_of_each() -> Vec<CcpEvent> {
    let usage = TokenUsage { input: 1, output: 2, cache_creation: 3, cache_read: 4 };
    vec![
        CcpEvent::UserMessageChunk { content: text("u"), timestamp: 1 },
        CcpEvent::AgentMessageChunk { content: text("a"), block: 2, timestamp: 1 },
        CcpEvent::AgentThoughtChunk { content: text("t"), block: 1, timestamp: 1 },
        CcpEvent::ToolCall(ToolCall {
            tool_call_id: "t1".into(),
            title: "Bash".into(),
            kind: ToolKind::Execute,
            status: ToolStatus::InProgress,
            raw_input: json!({"command": "ls"}),
            meta: ToolMeta { conductor: ToolConductorMeta { tool_name: "Bash".into(), parent_tool_use_id: Some("p".into()) } },
            timestamp: 3,
        }),
        CcpEvent::ToolCallUpdate(ToolCallUpdate {
            tool_call_id: "t1".into(),
            status: ToolStatus::Failed,
            content: vec![text("boom")],
            timestamp: 4,
        }),
        CcpEvent::Plan { entries: vec![PlanEntry { content: "c".into(), priority: "high".into(), status: "pending".into() }] },
        CcpEvent::UsageUpdate { used: 10, size: Some(1_048_576), model: Some("m".into()) },
        CcpEvent::SessionInfoUpdate { title: Some("a title".into()) },
        CcpEvent::AvailableCommandsUpdate { available_commands: json!([{"name": "goal"}]) },
        CcpEvent::ConfigOptionUpdate { config_options: json!({"mode": "default"}) },
        CcpEvent::CurrentModeUpdate { current_mode_id: "default".into() },
        CcpEvent::TurnStarted,
        CcpEvent::TurnEnd(TurnEnd {
            stop_reason: StopReason::Cancelled,
            usage,
            is_error: true,
            ok_stated: false,
            error_kind: Some(ErrorKind::UsageLimit { reset: Some(1_781_274_600) }),
            interrupted: true,
            awaiting: Some("question".into()),
            autopilot_changed: Some(true),
            has_thinking: true,
            cost_usd: 0.25,
            duration_ms: 99,
            result_text: "limit".into(),
            timestamp: 5,
        }),
        CcpEvent::InterruptAck { request_id: "interrupt-1".into(), ok: true },
        CcpEvent::ApiRetry { status: "529".into() },
        CcpEvent::Compacted { pre_tokens: 9, post_tokens: 1, duration_ms: 2, trigger: "auto".into(), timestamp: 6 },
        CcpEvent::RateLimit { info: json!({"status": "rejected", "resetsAt": 5}), resets_at: Some(5) },
        CcpEvent::Notification { kind: "waiting_on".into(), body: "CI".into() },
        CcpEvent::SessionStarted { session_id: "s".into(), model: "m".into(), cwd: "/c".into(), timestamp: 7 },
        CcpEvent::SessionEnded { exit_code: Some(1), timestamp: 8 },
        CcpEvent::ReviewRun(ReviewRun { reviewer: Some("r".into()), state: "finished".into(), summary: None, timestamp: 9 }),
        CcpEvent::UserMessage {
            content: vec![text("hi")],
            timestamp: 10,
            remote_echo: true,
            is_meta: true,
            author_session_id: Some("a".into()),
            client_msg_id: Some("c".into()),
        },
        CcpEvent::AgentMessage { content: vec![text("x")], streaming: true, timestamp: 11 },
        CcpEvent::MessageUsage(MessageUsage { usage, model: Some("m".into()), has_thinking: false, awaiting: None }),
    ]
}

#[test]
fn every_kind_round_trips_through_json() {
    for ev in one_of_each() {
        let text = serde_json::to_string(&ev).unwrap();
        let back: CcpEvent = serde_json::from_str(&text).unwrap_or_else(|e| panic!("{text}: {e}"));
        assert_eq!(back, ev, "{text}");
    }
}

#[test]
fn the_wire_names_are_acps_plus_the_conductor_namespace() {
    let tags: Vec<String> = one_of_each()
        .iter()
        .map(|e| serde_json::to_value(e).unwrap()["sessionUpdate"].as_str().unwrap().to_string())
        .collect();
    assert_eq!(
        tags,
        [
            "user_message_chunk", "agent_message_chunk", "agent_thought_chunk", "tool_call", "tool_call_update",
            "plan", "usage_update", "session_info_update", "available_commands_update", "config_option_update",
            "current_mode_update", "_conductor/turn_started", "_conductor/turn_end", "_conductor/interrupt_ack",
            "_conductor/api_retry", "_conductor/compacted", "_conductor/rate_limit", "_conductor/notification",
            "_conductor/session_started", "_conductor/session_ended", "_conductor/review_run",
            "_conductor/user_message", "_conductor/agent_message", "_conductor/message_usage",
        ]
    );
}

#[test]
fn a_turn_end_has_the_documented_json_shape() {
    let end = one_of_each().into_iter().find(|e| matches!(e, CcpEvent::TurnEnd(_))).unwrap();
    assert_eq!(
        serde_json::to_value(&end).unwrap(),
        json!({
            "sessionUpdate": "_conductor/turn_end",
            "stopReason": "cancelled",
            "usage": {"input": 1, "output": 2, "cacheCreation": 3, "cacheRead": 4},
            "isError": true,
            "errorKind": {"usage_limit": {"reset": 1781274600}},
            "interrupted": true,
            "awaiting": "question",
            "autopilotChanged": true,
            "hasThinking": true,
            "costUsd": 0.25,
            "durationMs": 99,
            "resultText": "limit",
            "timestamp": 5
        })
    );
}

#[test]
fn the_kinds_with_no_chat_event_project_to_nothing() {
    let silent = [
        "user_message_chunk", "agent_thought_chunk", "plan", "usage_update", "session_info_update",
        "config_option_update", "current_mode_update", "_conductor/turn_started", "_conductor/interrupt_ack",
        "_conductor/review_run",
    ];
    for ev in one_of_each() {
        let tag = serde_json::to_value(&ev).unwrap()["sessionUpdate"].as_str().unwrap().to_string();
        assert_eq!(project(&ev).is_empty(), silent.contains(&tag.as_str()), "{tag}");
    }
}

#[test]
fn a_turn_end_projects_its_text_then_its_usage() {
    let end = one_of_each().into_iter().find(|e| matches!(e, CcpEvent::TurnEnd(_))).unwrap();
    let out = project(&end);
    assert_eq!(out.len(), 2);
    assert!(matches!(&out[0], ChatEvent::AssistantMessage { streaming: false, .. }));
    assert!(matches!(&out[1], ChatEvent::TurnUsage { total_cost_usd, model: None, .. } if *total_cost_usd == 0.25));
    // No text, no message: a compaction's empty result raises the usage alone.
    let CcpEvent::TurnEnd(mut e) = end else { unreachable!() };
    e.result_text.clear();
    assert_eq!(project(&CcpEvent::TurnEnd(e)).len(), 1);
}

#[test]
fn riders_and_the_sub_role_serialize_as_documented() {
    let block = PromptBlock { content: text("note"), kind: PromptBlockKind::Rider };
    let v: Value = serde_json::to_value(&block).unwrap();
    assert_eq!(v["kind"], "rider");
    // A block with no `kind` is plain text.
    let plain: PromptBlock = serde_json::from_value(json!({"content": {"type": "text", "text": "x"}})).unwrap();
    assert_eq!(plain.kind, PromptBlockKind::Text);

    let meta = SessionMeta { sub: Some(SubRole { parent_session_id: "main-1".into() }) };
    assert_eq!(serde_json::to_value(&meta).unwrap(), json!({"sub": {"parentSessionId": "main-1"}}));
    let none: SessionMeta = serde_json::from_value(json!({})).unwrap();
    assert_eq!(none, SessionMeta::default(), "an old session with no meta reads as no role");
}
