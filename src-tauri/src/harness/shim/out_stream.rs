//! The stdout lines the daemon's pump and `chat::parser` consume, in the exact
//! shapes `claude -p --output-format=stream-json --include-partial-messages`
//! writes (copied from the parser's own tests and `e2e/fixtures/fake-claude/fake.cjs`).
//!
//! The first line of EVERY turn is a `stream_event` `message_start`: the pump
//! marks a turn live and busy only on a `stream_event` (`daemon/pump.rs`), and
//! logs any other line on an idle chat as an idle stdout line.

use std::io::Write;

use serde_json::{json, Value};

/// Token counts of one turn, in Claude's field names.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct TurnTokens {
    pub input: u64,
    pub output: u64,
    pub cache_read: u64,
    pub cache_write: u64,
}

impl TurnTokens {
    pub fn to_json(self) -> Value {
        json!({
            "input_tokens": self.input,
            "output_tokens": self.output,
            "cache_read_input_tokens": self.cache_read,
            "cache_creation_input_tokens": self.cache_write,
        })
    }
}

pub fn init_line(session_id: &str, cwd: &str, model: &str) -> Value {
    json!({
        "type": "system", "subtype": "init", "cwd": cwd, "session_id": session_id,
        "tools": [], "mcp_servers": [], "model": model, "permissionMode": "default",
        "uuid": uuid::Uuid::new_v4().to_string(),
    })
}

/// A `system` line of a subtype the parser drops: a note for the log only.
pub fn note_line(session_id: &str, subtype: &str, text: &str) -> Value {
    json!({"type": "system", "subtype": subtype, "text": text, "session_id": session_id})
}

/// agy's slash commands (`available_commands_update`), cut to what the composer's
/// popup draws. `chat::parser` turns it into the `available_commands` notification.
pub fn commands_line(session_id: &str, commands: &[Value]) -> Value {
    let list: Vec<Value> = commands
        .iter()
        .filter_map(|c| {
            let name = c.get("name")?.as_str()?.trim_start_matches('/');
            if name.is_empty() {
                return None;
            }
            let hint = c.pointer("/input/hint").and_then(Value::as_str);
            Some(json!({
                "name": name,
                "description": c.get("description").and_then(Value::as_str).unwrap_or(""),
                "args": hint,
            }))
        })
        .collect();
    json!({"type": "system", "subtype": "available_commands", "commands": list, "session_id": session_id})
}

fn stream_event(event: Value) -> Value {
    json!({"type": "stream_event", "event": event})
}

pub fn message_start() -> Value {
    stream_event(json!({"type": "message_start", "message": {}}))
}

pub fn text_block_start(index: u64) -> Value {
    stream_event(json!({"type": "content_block_start", "index": index, "content_block": {"type": "text", "text": ""}}))
}

pub fn text_delta(index: u64, text: &str) -> Value {
    stream_event(json!({"type": "content_block_delta", "index": index, "delta": {"type": "text_delta", "text": text}}))
}

pub fn block_stop(index: u64) -> Value {
    stream_event(json!({"type": "content_block_stop", "index": index}))
}

pub fn message_stop() -> Value {
    stream_event(json!({"type": "message_stop"}))
}

/// The full assistant message, the same value the transcript holds.
pub fn assistant_line(session_id: &str, message: &Value, uuid: &str) -> Value {
    json!({"type": "assistant", "message": message, "session_id": session_id, "uuid": uuid, "parent_tool_use_id": null})
}

pub fn assistant_message(model: &str, text: &str, tokens: TurnTokens) -> Value {
    json!({
        "id": format!("msg_{}", uuid::Uuid::new_v4().simple()),
        "type": "message", "role": "assistant", "model": model,
        "content": [{"type": "text", "text": text}],
        "stop_reason": "end_turn",
        "usage": tokens.to_json(),
    })
}

/// An assistant message that is one `tool_use` block; `input` is Claude's input shape.
pub fn tool_use_message(model: &str, id: &str, name: &str, input: &Value, tokens: TurnTokens) -> Value {
    json!({
        "id": format!("msg_{}", uuid::Uuid::new_v4().simple()),
        "type": "message", "role": "assistant", "model": model,
        "content": [{"type": "tool_use", "id": id, "name": name, "input": input}],
        "stop_reason": "tool_use",
        "usage": tokens.to_json(),
    })
}

/// The user message that answers a `tool_use`: one `tool_result` block.
pub fn tool_result_message(tool_use_id: &str, text: &str, is_error: bool) -> Value {
    json!({
        "role": "user",
        "content": [{"type": "tool_result", "tool_use_id": tool_use_id, "content": text, "is_error": is_error}],
    })
}

pub fn user_line(session_id: &str, message: &Value, uuid: &str) -> Value {
    json!({"type": "user", "message": message, "session_id": session_id, "uuid": uuid, "parent_tool_use_id": null})
}

/// The `result` line that ends a turn. `is_error` makes `text` the error text
/// `net_retry/classify.rs` reads.
pub fn result_line(session_id: &str, text: &str, is_error: bool, tokens: TurnTokens, duration_ms: u64) -> Value {
    json!({
        "type": "result", "subtype": "success", "is_error": is_error, "result": text,
        "session_id": session_id, "duration_ms": duration_ms, "duration_api_ms": duration_ms,
        "num_turns": 1, "total_cost_usd": 0, "usage": tokens.to_json(),
        "uuid": uuid::Uuid::new_v4().to_string(),
    })
}

/// The line `claude -p` writes when a turn is refused for a plan limit
/// (`chat/parser` turns a `rejected` one into the `rate_limit` notification the
/// daemon blocks the account on). `resets_at` is Unix seconds.
pub fn rate_limit_event(rate_limit_type: &str, resets_at: i64) -> Value {
    json!({"type": "rate_limit_event", "rate_limit_info": {"status": "rejected", "rateLimitType": rate_limit_type, "resetsAt": resets_at}})
}

/// The answer to a stdin `control_request` interrupt. The pump reads it ahead of
/// the `result` the interrupt causes (`daemon/pump/turn_boundary.rs` `interrupt_ack`),
/// so it must be written first.
pub fn interrupt_ack(request_id: &str) -> Value {
    json!({
        "type": "control_response",
        "response": {"subtype": "success", "request_id": request_id, "response": {"still_queued": []}},
    })
}

/// Writes one JSON object per line and flushes at once: the pump reads line by line.
pub struct Out {
    sink: Box<dyn Write + Send>,
}

impl Out {
    pub fn new(sink: Box<dyn Write + Send>) -> Self {
        Self { sink }
    }

    pub fn stdout() -> Self {
        Self::new(Box::new(std::io::stdout()))
    }

    /// A closed stdout means the daemon is gone; there is nobody left to tell.
    pub fn line(&mut self, v: &Value) {
        let _ = writeln!(self.sink, "{v}");
        let _ = self.sink.flush();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chat::parser::ParserContext;
    use crate::types::chat::ChatEvent;

    fn feed(lines: &[Value]) -> (Vec<ChatEvent>, bool) {
        let mut ctx = ParserContext::new_live();
        let mut events = Vec::new();
        let mut seen = false;
        for l in lines {
            events.extend(ctx.feed(format!("{l}\n").as_bytes()));
            seen |= ctx.take_stream_event_seen();
        }
        (events, seen)
    }

    #[test]
    fn a_text_turn_parses_to_deltas_a_message_and_usage() {
        let tokens = TurnTokens { input: 11, output: 3, cache_read: 5, cache_write: 0 };
        let lines = [
            init_line("s1", "C:/p", "gemini-4-hydrogen"),
            message_start(),
            text_block_start(0),
            text_delta(0, "Hel"),
            text_delta(0, "lo"),
            block_stop(0),
            message_stop(),
            assistant_line("s1", &assistant_message("gemini-4-hydrogen", "Hello", tokens), "u1"),
            result_line("s1", "Hello", false, tokens, 40),
        ];
        let (events, _) = feed(&lines);
        let deltas: Vec<_> = events
            .iter()
            .filter_map(|e| match e {
                ChatEvent::AssistantDelta { text, .. } => Some(text.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(deltas, ["Hel", "lo"]);
        assert!(events.iter().any(|e| matches!(e, ChatEvent::SessionStarted { session_id, .. } if session_id == "s1")));
        assert!(events.iter().any(|e| matches!(e, ChatEvent::AssistantMessage { streaming: false, .. })));
        assert!(events.iter().any(
            |e| matches!(e, ChatEvent::TurnUsage { input_tokens: 11, output_tokens: 3, cache_read_input_tokens: 5, .. })
        ));
    }

    /// The pump goes busy on a `stream_event` only; a turn that opens with a
    /// tool call has no text delta, so `message_start` alone must set it.
    #[test]
    fn message_start_alone_marks_the_turn_live() {
        let (_, seen) = feed(&[message_start()]);
        assert!(seen, "the first line of a turn must be a stream_event");
        let (_, seen) = feed(&[assistant_line("s1", &assistant_message("m", "x", TurnTokens::default()), "u")]);
        assert!(!seen, "an assistant line is not a liveness signal");
    }

    #[test]
    fn an_error_result_carries_its_text_for_net_retry() {
        let line = result_line("s1", "API Error: 503 Service Unavailable", true, TurnTokens::default(), 1);
        let text = crate::daemon::net_retry::classify::transient_from_result_line(format!("{line}").as_bytes());
        assert_eq!(text.as_deref(), Some("API Error: 503 Service Unavailable"));
    }

    #[test]
    fn a_rate_limit_event_parses_to_the_notification_the_daemon_blocks_the_account_on() {
        let (events, _) = feed(&[rate_limit_event("five_hour", 1_800_003_600)]);
        let body = events
            .iter()
            .find_map(|e| match e {
                ChatEvent::Notification { kind, body } if kind == "rate_limit" => Some(body.clone()),
                _ => None,
            })
            .expect("a rate_limit notification");
        let info: Value = serde_json::from_str(&body).unwrap();
        assert_eq!(info["resetsAt"], 1_800_003_600);
        assert_eq!(info["rateLimitType"], "five_hour");
    }

    #[test]
    fn commands_line_keeps_name_description_and_hint_and_drops_nameless_entries() {
        let raw = [
            json!({"name": "/boost", "description": "Go faster", "input": {"hint": "what to speed up"}}),
            json!({"name": "goal"}),
            json!({"description": "no name"}),
        ];
        let line = commands_line("s1", &raw);
        assert_eq!(line["subtype"], "available_commands");
        assert_eq!(
            line["commands"],
            json!([
                {"name": "boost", "description": "Go faster", "args": "what to speed up"},
                {"name": "goal", "description": "", "args": null},
            ])
        );
        let (events, _) = feed(&[line]);
        assert!(events.iter().any(|e| matches!(e, ChatEvent::Notification { kind, .. } if kind == "available_commands")));
    }

    #[test]
    fn out_writes_one_flushed_line_per_value() {
        use std::sync::{Arc, Mutex};
        struct Buf(Arc<Mutex<Vec<u8>>>);
        impl Write for Buf {
            fn write(&mut self, b: &[u8]) -> std::io::Result<usize> {
                self.0.lock().unwrap().extend_from_slice(b);
                Ok(b.len())
            }
            fn flush(&mut self) -> std::io::Result<()> {
                Ok(())
            }
        }
        let shared = Arc::new(Mutex::new(Vec::new()));
        let mut out = Out::new(Box::new(Buf(shared.clone())));
        out.line(&json!({"a": 1}));
        out.line(&json!({"b": 2}));
        assert_eq!(String::from_utf8(shared.lock().unwrap().clone()).unwrap(), "{\"a\":1}\n{\"b\":2}\n");
    }
}
