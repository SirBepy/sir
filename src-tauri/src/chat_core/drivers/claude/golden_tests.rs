//! The golden pin of round K1: `project(decode(line))` equals what the parser raises today, byte
//! for byte once serialized. Two modes, as the plan says: live against `ParserContext::feed`,
//! history against `parse_line`. If one of these goes red, the decoder or the parser changed
//! behavior: the Claude chat path is the thing being pinned, so fix the decoder, never the corpus.

use super::{ClaudeDecoder, Mode};
use crate::chat::parser::{parse_line, ParserContext};
use crate::chat_core::event::CcpEvent;
use crate::chat_core::ext::ErrorKind;
use crate::chat_core::project::project_all;
use crate::harness::shim::out_stream as shim;
use crate::types::chat::ChatEvent;
use serde_json::{json, Value};

const LIVE_TEXT: &str = include_str!("../../../../tests/fixtures/chat_core/live-text-turn.jsonl");
const LIVE_TOOL: &str = include_str!("../../../../tests/fixtures/chat_core/live-tool-and-error-turns.jsonl");
const TRANSCRIPT: &str = include_str!("../../../../tests/fixtures/chat_core/transcript.jsonl");
const COMPACT_STDOUT: &str = include_str!("../../../../../tests/fixtures/compact-spike/stdout.jsonl");
const COMPACT_TRANSCRIPT: &str = include_str!("../../../../../tests/fixtures/compact-spike/transcript.jsonl");

/// The shapes `e2e/fixtures/fake-claude/fake.cjs` writes: its init line, a tool_use and its
/// tool_result, a text reply and the result line.
const FAKE_CLAUDE: &str = r#"{"type":"system","subtype":"init","cwd":"C:\\proj","session_id":"SESSION-ID","tools":[],"mcp_servers":[],"model":"claude-haiku-4-5-20251001","permissionMode":"default","uuid":"u0"}
{"type":"assistant","message":{"id":"msg_1","type":"message","role":"assistant","model":"claude-haiku-4-5-20251001","content":[{"type":"tool_use","id":"toolu_abc","name":"mcp__cc_conductor__send_message","input":{"text":"hi"}}],"stop_reason":"tool_use","usage":{"input_tokens":1,"output_tokens":1}},"session_id":"SESSION-ID","uuid":"u1","parent_tool_use_id":null}
{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_abc","content":"{\"message\":1,\"ok\":true}"}]},"session_id":"SESSION-ID","uuid":"u2","parent_tool_use_id":null}
{"type":"assistant","message":{"id":"msg_2","type":"message","role":"assistant","model":"claude-haiku-4-5-20251001","content":[{"type":"text","text":"fake reply"}],"stop_reason":"end_turn","usage":{"input_tokens":1,"output_tokens":1}},"session_id":"SESSION-ID","uuid":"u3","parent_tool_use_id":null}
{"type":"result","subtype":"success","is_error":false,"result":"fake reply","session_id":"SESSION-ID","duration_ms":5,"duration_api_ms":5,"num_turns":1,"total_cost_usd":0,"usage":{"input_tokens":1,"output_tokens":1},"uuid":"u4"}
"#;

/// What the Google shim's `out_stream` writes for a turn that talks, calls a tool, hits a limit,
/// fails, and answers an interrupt. Built with the shim's own functions so a shape change there
/// moves this corpus with it.
fn shim_lines() -> String {
    let t = shim::TurnTokens { input: 12, output: 3, cache_read: 40, cache_write: 2 };
    let lines: Vec<Value> = vec![
        shim::init_line("SESSION-ID", "C:/proj", "gemini-4-hydrogen"),
        shim::note_line("SESSION-ID", "permission_note", "denied"),
        shim::commands_line("SESSION-ID", &[json!({"name": "/boost", "description": "Go", "input": {"hint": "h"}}), json!({"name": "goal"})]),
        shim::message_start(),
        shim::text_block_start(0),
        shim::text_delta(0, "Hel"),
        shim::text_delta(0, "lo"),
        shim::block_stop(0),
        shim::message_stop(),
        shim::assistant_line("SESSION-ID", &shim::assistant_message("gemini-4-hydrogen", "Hello", t), "a1"),
        shim::assistant_line("SESSION-ID", &shim::tool_use_message("gemini-4-hydrogen", "toolu_1", "Bash", &json!({"command": "ls", "description": "list"}), t), "a2"),
        shim::user_line("SESSION-ID", &shim::tool_result_message("toolu_1", "a.txt", false), "r1"),
        shim::user_line("SESSION-ID", &shim::tool_result_message("toolu_2", "boom", true), "r2"),
        shim::interrupt_ack("interrupt-4c2f"),
        shim::rate_limit_event("five_hour", 1_781_274_600),
        shim::result_line("SESSION-ID", "Hello\n<cc-status:done>", false, t, 900),
        shim::message_start(),
        shim::result_line("SESSION-ID", "API Error: Can't reach the API server - check your internet or DNS", true, t, 10),
        shim::result_line("SESSION-ID", crate::harness::shim::AUTH_REQUIRED_TEXT, true, shim::TurnTokens::default(), 0),
    ];
    lines.iter().map(|l| format!("{l}\n")).collect()
}

fn normalize(text: &str) -> String {
    text.replace("\r\n", "\n")
}

fn corpus() -> Vec<(&'static str, String)> {
    vec![
        ("live-text-turn", normalize(LIVE_TEXT)),
        ("live-tool-and-error-turns", normalize(LIVE_TOOL)),
        ("transcript", normalize(TRANSCRIPT)),
        ("compact-spike stdout", normalize(COMPACT_STDOUT)),
        ("compact-spike transcript", normalize(COMPACT_TRANSCRIPT)),
        ("fake-claude", FAKE_CLAUDE.to_string()),
        ("shim out_stream", shim_lines()),
    ]
}

fn lines(text: &str) -> Vec<&str> {
    text.lines().filter(|l| !l.trim().is_empty()).collect()
}

fn ser(events: &[ChatEvent]) -> String {
    serde_json::to_string(events).expect("ChatEvent serializes")
}

/// Every line of every corpus file, live: the decoder and the live parser, both holding state
/// across lines, raise the same ChatEvents after each line.
#[test]
fn live_projection_equals_the_live_parser_line_by_line() {
    for (name, text) in corpus() {
        let mut ctx = ParserContext::new_live();
        let mut dec = ClaudeDecoder::new_live();
        for (i, line) in lines(&text).into_iter().enumerate() {
            let expected = ctx.feed(format!("{line}\n").as_bytes());
            let got = project_all(&dec.decode_chunk(format!("{line}\n").as_bytes()));
            assert_eq!(ser(&got), ser(&expected), "{name} line {}: {line}", i + 1);
        }
    }
}

/// Every line, history: `parse_line` is stateless, so the decoder must not carry anything across.
#[test]
fn history_projection_equals_parse_line_per_line() {
    for (name, text) in corpus() {
        let mut dec = ClaudeDecoder::new_history();
        for (i, line) in lines(&text).into_iter().enumerate() {
            let expected = parse_line(line);
            let got = project_all(&dec.decode_line(line));
            assert_eq!(ser(&got), ser(&expected), "{name} line {}: {line}", i + 1);
        }
    }
}

/// Bytes cut at arbitrary points, CRLF line ends and blank lines: the buffering is the parser's.
#[test]
fn chunked_and_crlf_input_decodes_like_the_parser_feed() {
    for (name, text) in corpus() {
        let crlf = text.replace('\n', "\r\n") + "\r\n\r\n";
        for size in [1usize, 3, 17, 4096] {
            let mut ctx = ParserContext::new_live();
            let mut dec = ClaudeDecoder::new_live();
            let (mut expected, mut got) = (Vec::new(), Vec::new());
            for chunk in crlf.as_bytes().chunks(size) {
                expected.extend(ctx.feed(chunk));
                got.extend(project_all(&dec.decode_chunk(chunk)));
            }
            assert_eq!(ser(&got), ser(&expected), "{name}, chunks of {size}");
        }
    }
}

/// The corpus must reach every kind of event, or the pin above proves less than it says.
#[test]
fn the_corpus_reaches_every_chat_event_shape_in_both_modes() {
    let mut live_types = std::collections::BTreeSet::new();
    let mut history_types = std::collections::BTreeSet::new();
    let mut notifications = std::collections::BTreeSet::new();
    for (_, text) in corpus() {
        let mut ctx = ParserContext::new_live();
        for line in lines(&text) {
            for ev in ctx.feed(format!("{line}\n").as_bytes()) {
                let v = serde_json::to_value(&ev).unwrap();
                live_types.insert(v["type"].as_str().unwrap().to_string());
                if let ChatEvent::Notification { kind, .. } = ev {
                    notifications.insert(kind);
                }
            }
            for ev in parse_line(line) {
                let v = serde_json::to_value(&ev).unwrap();
                history_types.insert(v["type"].as_str().unwrap().to_string());
                if let ChatEvent::Notification { kind, .. } = ev {
                    notifications.insert(kind);
                }
            }
        }
    }
    for want in ["session_started", "user_message", "assistant_message", "assistant_delta", "tool_use", "tool_result", "notification", "turn_usage", "compacted"] {
        assert!(live_types.contains(want), "live corpus never raises {want}: {live_types:?}");
    }
    for want in ["session_started", "user_message", "assistant_message", "tool_use", "tool_result", "notification", "turn_usage", "compacted"] {
        assert!(history_types.contains(want), "history corpus never raises {want}: {history_types:?}");
    }
    for want in ["rate_limit", "api_retry", "available_commands"] {
        assert!(notifications.contains(want), "corpus never raises the {want} notification: {notifications:?}");
    }
}

fn decode_live(text: &str) -> Vec<(String, Vec<CcpEvent>)> {
    let mut dec = ClaudeDecoder::new_live();
    lines(text).into_iter().map(|l| (l.to_string(), dec.decode_line(l))).collect()
}

/// `take_stream_event_seen` fires on every stream_event line; the decoder says it once per turn,
/// at the first one after a result. The pump only acts on a turn that is not yet live, so the
/// decoder's one event is the same signal with the repeats left out.
#[test]
fn turn_started_fires_at_the_first_stream_event_of_each_turn() {
    for (name, text) in corpus() {
        let mut ctx = ParserContext::new_live();
        let mut dec = ClaudeDecoder::new_live();
        let mut open = false;
        for (i, line) in lines(&text).into_iter().enumerate() {
            ctx.feed(format!("{line}\n").as_bytes());
            let seen = ctx.take_stream_event_seen();
            let started = dec.decode_line(line).iter().any(|e| matches!(e, CcpEvent::TurnStarted));
            assert_eq!(started, seen && !open, "{name} line {}: {line}", i + 1);
            if seen {
                open = true;
            }
            if serde_json::from_str::<Value>(line).ok().and_then(|v| v["type"].as_str().map(String::from)).as_deref() == Some("result") {
                open = false;
            }
        }
    }
    assert!(
        corpus().iter().any(|(_, t)| decode_live(t).iter().flat_map(|(_, e)| e).any(|e| matches!(e, CcpEvent::TurnStarted))),
        "the corpus must contain a turn start"
    );
    // A history replay never streams, so it never starts a turn.
    for (name, text) in corpus() {
        let mut dec = ClaudeDecoder::new(Mode::History);
        for line in lines(&text) {
            assert!(!dec.decode_line(line).iter().any(|e| matches!(e, CcpEvent::TurnStarted)), "{name}: {line}");
        }
    }
}

/// The compaction manager reads each raw line through `context_status::stream_line_context`.
/// Its figures must be on the CCP events.
#[test]
fn context_figures_match_stream_line_context() {
    use crate::context_status::{stream_line_context, StreamContext};
    let mut saw_usage = false;
    let mut saw_compacted = false;
    for (name, text) in corpus() {
        let mut dec = ClaudeDecoder::new_live();
        for line in lines(&text) {
            let events = dec.decode_line(line);
            let used: Vec<u64> = events
                .iter()
                .filter_map(|e| if let CcpEvent::UsageUpdate { used, .. } = e { Some(*used) } else { None })
                .collect();
            match stream_line_context(line.as_bytes()) {
                Some(StreamContext::Usage(n)) => {
                    saw_usage = true;
                    assert_eq!(used, vec![n], "{name}: {line}");
                }
                Some(StreamContext::Compacted { pre, post }) => {
                    saw_compacted = true;
                    assert!(used.is_empty(), "{name}: {line}");
                    assert!(
                        events.iter().any(|e| matches!(e, CcpEvent::Compacted { pre_tokens, post_tokens, .. } if *pre_tokens == pre && *post_tokens == post)),
                        "{name}: {line}"
                    );
                }
                None => assert!(used.is_empty(), "{name}: {line}"),
            }
        }
    }
    assert!(saw_usage && saw_compacted, "the corpus must reach both figures");
}

/// What the pump reads off a raw `result` line today, each against its CCP field.
#[test]
fn turn_end_carries_what_the_pump_reads_off_the_result_line() {
    use crate::daemon::net_retry::classify::transient_from_result_line;
    let mut ends = 0;
    for (name, text) in corpus() {
        let mut dec = ClaudeDecoder::new_live();
        for line in lines(&text) {
            for ev in dec.decode_line(line) {
                let CcpEvent::TurnEnd(end) = ev else { continue };
                ends += 1;
                let v: Value = serde_json::from_str(line).unwrap();
                assert_eq!(end.is_error, v["is_error"].as_bool().unwrap_or(false), "{name}: {line}");
                assert_eq!(end.result_text, v["result"].as_str().unwrap_or(""), "{name}: {line}");
                // net_retry's transient test.
                let transient = transient_from_result_line(line.as_bytes());
                assert_eq!(end.error_kind == Some(ErrorKind::Transient), transient.is_some(), "{name}: {line}");
                if let Some(text) = transient {
                    assert_eq!(text, crate::daemon::net_retry::classify::clip(end.result_text.trim()), "{name}");
                }
                // The pump reads the end, not the line (K2): the same answer, text included.
                assert_eq!(crate::daemon::net_retry::classify::transient_from_turn_end(&end), transient_from_result_line(line.as_bytes()), "{name}: {line}");
                // The expired-login card's test.
                assert_eq!(end.error_kind == Some(ErrorKind::Auth), crate::harness::shim::is_login_expired_result(line), "{name}: {line}");
                assert_eq!(crate::harness::shim::is_login_expired_end(&end), crate::harness::shim::is_login_expired_result(line), "{name}: {line}");
                // `settle` and the sign-in card ask for the proof of success, not the lack of an error.
                assert_eq!(end.ok_stated, v["is_error"].as_bool() == Some(false), "{name}: {line}");
                // A good result carries no error kind.
                assert_eq!(end.error_kind.is_none(), !end.is_error, "{name}: {line}");
                assert!(!end.interrupted, "only the driver that sent an interrupt knows it");
            }
        }
    }
    assert!(ends >= 8, "the corpus has {ends} turn ends");
}

/// The pump's `interrupt_ack` on the same raw lines.
#[test]
fn interrupt_ack_matches_the_pump_reader() {
    use crate::daemon::pump::turn_boundary::interrupt_ack;
    let mut acks = 0;
    for (name, text) in corpus() {
        let mut dec = ClaudeDecoder::new_live();
        for line in lines(&text) {
            let expected = interrupt_ack(line.as_bytes());
            let got: Vec<(String, bool)> = dec
                .decode_line(line)
                .into_iter()
                .filter_map(|e| if let CcpEvent::InterruptAck { request_id, ok } = e { Some((request_id, ok)) } else { None })
                .collect();
            assert_eq!(got, expected.clone().into_iter().collect::<Vec<_>>(), "{name}: {line}");
            acks += usize::from(expected.is_some());
        }
    }
    assert!(acks >= 3, "the corpus has {acks} acks");
}

/// The rate-limit account block parses `resetsAt` out of the notification body; the CCP event
/// carries the same number so K2 does not parse text.
#[test]
fn rate_limit_event_carries_resets_at() {
    let line = r#"{"type":"rate_limit_event","rate_limit_info":{"status":"rejected","resetsAt":1781274600}}"#;
    let events = ClaudeDecoder::new_live().decode_line(line);
    assert_eq!(events.len(), 1);
    match &events[0] {
        CcpEvent::RateLimit { resets_at, info } => {
            assert_eq!(*resets_at, Some(1_781_274_600));
            assert_eq!(info["status"], "rejected");
        }
        other => panic!("expected RateLimit, got {other:?}"),
    }
}

/// A tool call keeps the raw input verbatim and the app's name in `_meta.conductor.tool_name`.
#[test]
fn a_tool_call_keeps_its_input_and_name() {
    let line = r#"{"type":"assistant","timestamp":3,"message":{"role":"assistant","content":[{"type":"tool_use","id":"toolu_1","name":"Bash","input":{"command":"ls","timeout":5}}]},"parent_tool_use_id":"toolu_task"}"#;
    let events = ClaudeDecoder::new_history().decode_line(line);
    let call = events
        .iter()
        .find_map(|e| if let CcpEvent::ToolCall(c) = e { Some(c) } else { None })
        .expect("a tool call");
    assert_eq!(call.raw_input, json!({"command": "ls", "timeout": 5}));
    assert_eq!(call.meta.conductor.tool_name, "Bash");
    assert_eq!(call.meta.conductor.parent_tool_use_id.as_deref(), Some("toolu_task"));
    assert_eq!(call.kind, crate::chat_core::event::ToolKind::Execute);
    let wire = serde_json::to_value(CcpEvent::ToolCall(call.clone())).unwrap();
    assert_eq!(wire["sessionUpdate"], "tool_call");
    assert_eq!(wire["toolCallId"], "toolu_1");
    assert_eq!(wire["_meta"]["conductor"]["toolName"], "Bash");
    assert_eq!(wire["rawInput"]["command"], "ls");
}

/// The result of a turn: the closing text becomes a message, the bill one usage event.
#[test]
fn a_result_line_decodes_to_one_turn_end_with_the_whole_bill() {
    let line = r#"{"type":"result","subtype":"success","is_error":false,"timestamp":17,"duration_ms":1234,"result":"done\n<cc-autopilot:off> <cc-status:done>","stop_reason":"end_turn","total_cost_usd":0.0123,"usage":{"input_tokens":10,"output_tokens":4,"cache_read_input_tokens":300,"cache_creation_input_tokens":20}}"#;
    let events = ClaudeDecoder::new_live().decode_line(line);
    assert_eq!(events.len(), 1, "{events:?}");
    let CcpEvent::TurnEnd(end) = &events[0] else { panic!("expected TurnEnd: {events:?}") };
    assert_eq!((end.usage.input, end.usage.output, end.usage.cache_creation, end.usage.cache_read), (10, 4, 20, 300));
    assert_eq!(end.cost_usd, 0.0123);
    assert_eq!(end.duration_ms, 1234);
    assert_eq!(end.awaiting.as_deref(), Some("done"));
    assert_eq!(end.autopilot_changed, Some(false));
    assert_eq!(end.timestamp, 17);
    assert_eq!(end.stop_reason, crate::chat_core::ext::StopReason::EndTurn);
}
