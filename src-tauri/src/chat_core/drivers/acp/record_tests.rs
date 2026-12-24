//! What the journal keeps of a core chat's live events.

use super::Recorder;
use crate::chat_core::event::{CcpEvent, TokenUsage, ToolCall, ToolConductorMeta, ToolKind, ToolMeta, ToolStatus};
use crate::chat_core::ext::{ErrorKind, StopReason, TurnEnd};
use crate::types::chat::ContentBlock;
use serde_json::json;

fn chunk(text: &str) -> CcpEvent {
    CcpEvent::AgentMessageChunk { content: ContentBlock::Text { text: text.into() }, block: 0, timestamp: 1 }
}

fn call(id: &str) -> CcpEvent {
    CcpEvent::ToolCall(ToolCall {
        tool_call_id: id.into(),
        title: "Bash".into(),
        kind: ToolKind::Execute,
        status: ToolStatus::InProgress,
        raw_input: json!({"command": "ls"}),
        meta: ToolMeta { conductor: ToolConductorMeta { tool_name: "Bash".into(), parent_tool_use_id: None } },
        timestamp: 5,
    })
}

fn end(is_error: bool, text: &str) -> CcpEvent {
    CcpEvent::TurnEnd(TurnEnd {
        stop_reason: StopReason::EndTurn,
        usage: TokenUsage::default(),
        is_error,
        ok_stated: !is_error,
        error_kind: is_error.then_some(ErrorKind::Other),
        interrupted: false,
        awaiting: None,
        autopilot_changed: None,
        has_thinking: false,
        cost_usd: 0.0,
        duration_ms: 3,
        result_text: text.into(),
        timestamp: 9,
    })
}

fn texts(evs: &[CcpEvent]) -> Vec<String> {
    evs.iter()
        .filter_map(|e| match e {
            CcpEvent::AgentMessage { content, .. } => match content.first() {
                Some(ContentBlock::Text { text }) => Some(text.clone()),
                _ => None,
            },
            _ => None,
        })
        .collect()
}

#[test]
fn chunks_are_held_back_and_the_text_before_a_call_is_one_message_ahead_of_it() {
    let mut r = Recorder::new();
    assert!(r.record(&chunk("Let me ")).is_empty());
    assert!(r.record(&chunk("look.")).is_empty());
    assert_eq!(r.pending_text(), "Let me look.");
    let out = r.record(&call("t1"));
    assert_eq!(out.len(), 2, "{out:?}");
    assert_eq!(texts(&out), vec!["Let me look."]);
    assert!(matches!(out[1], CcpEvent::ToolCall(_)));
    assert_eq!(r.pending_text(), "");
}

#[test]
fn a_call_with_no_text_before_it_is_written_alone() {
    let mut r = Recorder::new();
    let out = r.record(&call("t1"));
    assert_eq!(out.len(), 1);
}

#[test]
fn a_good_turn_end_carries_its_closing_text_so_no_message_repeats_it() {
    let mut r = Recorder::new();
    r.record(&chunk("All done."));
    let out = r.record(&end(false, "All done."));
    assert_eq!(out.len(), 1, "{out:?}");
    assert!(matches!(out[0], CcpEvent::TurnEnd(_)));
    assert_eq!(r.pending_text(), "", "the next turn starts with no text");
}

#[test]
fn a_failed_turn_keeps_the_text_it_had_written_ahead_of_its_error() {
    let mut r = Recorder::new();
    r.record(&chunk("Half an answ"));
    let out = r.record(&end(true, "boom"));
    assert_eq!(texts(&out), vec!["Half an answ"]);
    assert!(matches!(out.last(), Some(CcpEvent::TurnEnd(_))));
}

#[test]
fn what_the_live_stream_shows_alone_is_not_written() {
    let mut r = Recorder::new();
    for ev in [
        CcpEvent::TurnStarted,
        CcpEvent::AgentThoughtChunk { content: ContentBlock::Text { text: "hm".into() }, block: 0, timestamp: 1 },
        CcpEvent::Plan { entries: vec![] },
        CcpEvent::Notification { kind: "k".into(), body: "b".into() },
        CcpEvent::InterruptAck { request_id: "interrupt-1".into(), ok: true },
        CcpEvent::CurrentModeUpdate { current_mode_id: "default".into() },
    ] {
        assert!(r.record(&ev).is_empty(), "{ev:?}");
    }
}

#[test]
fn usage_session_end_and_the_users_message_pass_through_as_they_are() {
    let mut r = Recorder::new();
    for ev in [
        CcpEvent::UsageUpdate { used: 10, size: Some(100), model: None },
        CcpEvent::SessionEnded { exit_code: Some(0), timestamp: 4 },
        Recorder::user("hi", false, None, 2),
    ] {
        assert_eq!(r.record(&ev), vec![ev.clone()]);
    }
}

#[test]
fn the_users_message_is_the_clean_text_with_the_flags_that_say_who_wrote_it() {
    let ev = Recorder::user("fix it", true, Some("main-1"), 7);
    let CcpEvent::UserMessage { content, is_meta, author_session_id, timestamp, .. } = ev else { panic!("{ev:?}") };
    assert_eq!(content, vec![ContentBlock::Text { text: "fix it".into() }]);
    assert!(is_meta);
    assert_eq!(author_session_id.as_deref(), Some("main-1"));
    assert_eq!(timestamp, 7);
}
