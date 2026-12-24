//! The history golden pin of round K5: every reader of a Claude transcript (`read_page`,
//! `read_page_capped`, `read_single_event`, `tail_new_events`, `replay`, `stats`) answers
//! byte for byte what it answered before they all went through `ChatLog`. The expected JSON was
//! captured from the line-by-line `parse_line` readers on the code before K5 and is never
//! regenerated to make a failure pass: a diff here means a reader's output changed.
//!
//! The transcript holds what the pin must cover: lines that raise several events (an assistant
//! line with text, a tool call and usage; a user line with two tool results), a large text result
//! and a large image result (truncation fields), a wide-script result, a blank line, a line that
//! is not JSON, a CRLF line, the scrubbed real transcript, and a last line with no newline yet.

use crate::chat::history::{read_single_event, replay, stats, tail_new_events};
use crate::chat::history_page::{read_page, read_page_capped};
use crate::types::chat::{ChatEvent, HistoryPage};
use serde_json::{json, Value};
use std::path::Path;

const GOLDEN: &str = include_str!("../../tests/fixtures/chat_core/history-page.golden.json");
const SCRUBBED: &str = include_str!("../../tests/fixtures/chat_core/transcript.jsonl");

fn transcript() -> Vec<u8> {
    let big_text = "x".repeat(6000);
    let big_image = "A".repeat(40 * 1024);
    let wide = "漢".repeat(3000);
    let mut out = String::new();
    fn line(out: &mut String, s: String) {
        out.push_str(&s);
        out.push('\n');
    }
    line(&mut out, json!({"type":"user","message":{"role":"user","content":"first"},"timestamp":1}).to_string());
    line(
        &mut out,
        json!({"type":"assistant","message":{"role":"assistant","model":"claude-opus-4-7","usage":{"input_tokens":3,"output_tokens":4,"cache_read_input_tokens":5,"cache_creation_input_tokens":6},"content":[
            {"type":"text","text":"checking"},
            {"type":"tool_use","id":"t_big","name":"Bash","input":{"command":"ls"}},
            {"type":"tool_use","id":"t_small","name":"Read","input":{"file_path":"a"}}
        ]},"timestamp":2})
        .to_string(),
    );
    line(
        &mut out,
        json!({"type":"user","message":{"role":"user","content":[
            {"type":"tool_result","tool_use_id":"t_big","content":big_text},
            {"type":"tool_result","tool_use_id":"t_small","content":"ok","is_error":true}
        ]},"timestamp":3})
        .to_string(),
    );
    out.push('\n');
    out.push_str("   \n");
    out.push_str("this is not json at all\n");
    line(
        &mut out,
        json!({"type":"assistant","message":{"role":"assistant","content":[
            {"type":"tool_use","id":"t_img","name":"mcp__x__screenshot","input":{}}
        ]},"timestamp":4})
        .to_string(),
    );
    line(
        &mut out,
        json!({"type":"user","message":{"role":"user","content":[
            {"type":"tool_result","tool_use_id":"t_img","content":[{"type":"image","source":{"type":"base64","media_type":"image/png","data":big_image}}]}
        ]},"timestamp":5})
        .to_string(),
    );
    // A CRLF-terminated line: only the page readers must drop the `\r`.
    out.push_str(&json!({"type":"assistant","message":{"role":"assistant","content":"crlf reply"},"timestamp":6}).to_string());
    out.push_str("\r\n");
    line(
        &mut out,
        json!({"type":"assistant","message":{"role":"assistant","content":[
            {"type":"tool_use","id":"t_wide","name":"Bash","input":{}}
        ]},"timestamp":7})
        .to_string(),
    );
    line(
        &mut out,
        json!({"type":"user","message":{"role":"user","content":[
            {"type":"tool_result","tool_use_id":"t_wide","content":wide}
        ]},"timestamp":8})
        .to_string(),
    );
    out.push_str(SCRUBBED);
    if !out.ends_with('\n') {
        out.push('\n');
    }
    // No newline yet: a write still in progress. `tail_new_events` must leave it.
    out.push_str(&json!({"type":"assistant","message":{"role":"assistant","content":"partial tail"},"timestamp":9}).to_string());
    out.into_bytes()
}

/// A string over 200 chars becomes its char count and an FNV-1a hash, so the stored golden stays
/// small while a changed character still changes it.
fn squash(v: &mut Value) {
    match v {
        Value::String(s) if s.chars().count() > 200 => {
            let hash = s.bytes().fold(0xcbf29ce484222325u64, |h, b| (h ^ b as u64).wrapping_mul(0x100000001b3));
            *s = format!("<{} chars, fnv {hash:016x}>", s.chars().count());
        }
        Value::Array(a) => a.iter_mut().for_each(squash),
        Value::Object(o) => o.values_mut().for_each(squash),
        _ => {}
    }
}

fn page_json(p: &HistoryPage) -> Value {
    serde_json::to_value(p).unwrap()
}

/// Every page of a walk from the end of the file to its start, `limit` replies at a time.
fn walk(path: &Path, limit: u32, preview: Option<usize>) -> Vec<Value> {
    let mut pages = Vec::new();
    let mut before = None;
    loop {
        let page = match preview {
            Some(n) => read_page_capped(path, before, limit, n).unwrap(),
            None => read_page(path, before, limit).unwrap(),
        };
        let more = page.has_more;
        let oldest = page.oldest_seq;
        pages.push(page_json(&page));
        if !more {
            return pages;
        }
        before = Some(oldest);
    }
}

fn observed() -> Value {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("t.jsonl");
    std::fs::write(&path, transcript()).unwrap();

    let whole = read_page(&path, None, 1000).unwrap();
    // Every tagged tool result loads whole again from its own offset.
    let details: Vec<Value> = whole
        .events
        .iter()
        .filter_map(|e| match e {
            ChatEvent::ToolResult { tool_use_id, full_seq: Some(seq), .. } => {
                Some(serde_json::to_value(read_single_event(&path, *seq, tool_use_id).unwrap()).unwrap())
            }
            _ => None,
        })
        .collect();

    let (tail_all, tail_all_off) = tail_new_events(&path, 0);
    // Offset 1 is mid-line, as a poller resuming from a stale offset would land.
    let (tail_from_1, tail_from_1_off) = tail_new_events(&path, 1);
    let second_line = std::fs::read(&path).unwrap().iter().position(|b| *b == b'\n').unwrap() as u64 + 1;
    let (tail_from_second, tail_from_second_off) = tail_new_events(&path, second_line);

    json!({
        "page_default": walk(&path, 2, None),
        "page_one": walk(&path, 1, None),
        "page_capped": walk(&path, 3, Some(50)),
        "page_whole": page_json(&whole),
        "details": details,
        "tail_all": {"events": tail_all, "offset": tail_all_off},
        "tail_from_1": {"events": tail_from_1, "offset": tail_from_1_off},
        "tail_from_second": {"events": tail_from_second, "offset": tail_from_second_off},
        "replay": replay(&path).unwrap(),
        "stats": stats(&path).unwrap(),
    })
}

#[test]
fn history_readers_answer_byte_for_byte_what_they_did_before_chatlog() {
    let mut seen = observed();
    squash(&mut seen);
    let got = serde_json::to_string_pretty(&seen).unwrap();
    if std::env::var("CC_WRITE_HISTORY_GOLDEN").is_ok() {
        std::fs::write(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/chat_core/history-page.golden.json"), &got).unwrap();
        return;
    }
    // A Windows checkout with core.autocrlf turns the fixture's line endings into CRLF; the reader output always uses LF.
    assert_eq!(got.trim(), GOLDEN.replace("\r\n", "\n").trim(), "a history reader's output changed");
}
