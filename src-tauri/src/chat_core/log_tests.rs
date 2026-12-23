//! `ChatLog` pins: offsets, order, the partial last line, blank and bad lines, multi-event lines
//! and the doubling refill. The history readers' whole output is pinned by
//! `chat/history_golden_tests.rs`.

use super::*;
use crate::chat_core::event::CcpEvent;
use crate::daemon::session::new_session_map;
use crate::daemon::settings_cache::SettingsCache;
use crate::daemon::state::DaemonState;
use crate::types::Settings;
use std::io::Write;

fn user(text: &str) -> String {
    format!(r#"{{"type":"user","message":{{"role":"user","content":{text:?}}},"timestamp":1}}"#)
}

fn write(dir: &Path, name: &str, body: &[u8]) -> PathBuf {
    let p = dir.join(name);
    std::fs::write(&p, body).unwrap();
    p
}

/// Offsets of each line start in `body`.
fn starts(body: &str) -> Vec<u64> {
    let mut v = vec![0];
    for (i, b) in body.bytes().enumerate() {
        if b == b'\n' && i + 1 < body.len() {
            v.push(i as u64 + 1);
        }
    }
    v
}

#[test]
fn forward_lines_carry_their_start_offset_and_skip_blank_and_bad_lines() {
    let dir = tempfile::tempdir().unwrap();
    let body = format!("{}\n\n   \n{}\r\nnot json\n{}\n", user("a"), user("b"), user("c"));
    let log = ChatLog::at(write(dir.path(), "t.jsonl", body.as_bytes()));
    let mut lines = log.lines_from(0, Partial::Skip).unwrap();
    let got: Vec<(u64, String)> = lines.by_ref().map(|l| l.unwrap()).filter(|l| !l.events.is_empty()).map(|l| (l.offset, l.raw)).collect();
    let at = starts(&body);
    assert_eq!(got, vec![(at[0], user("a")), (at[3], user("b")), (at[5], user("c"))]);
    assert_eq!(lines.consumed(), body.len() as u64, "every terminated line, blank ones too, is consumed");
}

#[test]
fn forward_lines_start_mid_file_and_leave_a_partial_last_line_unless_taken() {
    let dir = tempfile::tempdir().unwrap();
    let first = format!("{}\n", user("a"));
    let body = format!("{first}{}\n{}", user("b"), user("tail"));
    let log = ChatLog::at(write(dir.path(), "t.jsonl", body.as_bytes()));

    let mut skip = log.lines_from(first.len() as u64, Partial::Skip).unwrap();
    let got: Vec<String> = skip.by_ref().map(|l| l.unwrap().raw).collect();
    assert_eq!(got, vec![user("b")]);
    assert_eq!(skip.consumed(), (first.len() + user("b").len() + 1) as u64, "a partial line is not consumed");

    let mut take = log.lines_from(first.len() as u64, Partial::Take).unwrap();
    assert_eq!(take.by_ref().count(), 2);
    assert_eq!(take.consumed(), body.len() as u64);
}

#[test]
fn take_if_json_reads_a_finished_last_line_with_no_newline_and_leaves_a_half_written_one() {
    let dir = tempfile::tempdir().unwrap();
    let first = format!("{}\n", user("a"));
    let whole = format!("{first}{}", user("b"));
    let log = ChatLog::at(write(dir.path(), "whole.jsonl", whole.as_bytes()));
    let mut lines = log.lines_from(0, Partial::TakeIfJson).unwrap();
    let got: Vec<String> = lines.by_ref().map(|l| l.unwrap().raw).collect();
    assert_eq!(got, vec![user("a"), user("b")]);
    assert_eq!(lines.consumed(), whole.len() as u64);

    let half = format!("{first}{}", &user("b")[..20]);
    let log = ChatLog::at(write(dir.path(), "half.jsonl", half.as_bytes()));
    let mut lines = log.lines_from(0, Partial::TakeIfJson).unwrap();
    assert_eq!(lines.by_ref().count(), 1);
    assert_eq!(lines.consumed(), first.len() as u64, "the half line stays for the next read");
}

#[test]
fn a_line_that_is_not_utf8_yields_nothing_and_does_not_stop_the_read() {
    let dir = tempfile::tempdir().unwrap();
    let mut body = user("a").into_bytes();
    body.push(b'\n');
    body.extend_from_slice(&[0xff, 0xfe, b'\n']);
    body.extend_from_slice(user("b").as_bytes());
    body.push(b'\n');
    let log = ChatLog::at(write(dir.path(), "t.jsonl", &body));
    let got: Vec<String> = log.lines_from(0, Partial::Skip).unwrap().map(|l| l.unwrap().raw).collect();
    assert_eq!(got, vec![user("a"), user("b")]);
    let back: Vec<String> = log.lines_before(None).unwrap().map(|l| l.unwrap().raw).collect();
    assert_eq!(back, vec![user("b"), user("a")]);
}

#[test]
fn a_tail_goes_past_a_non_utf8_line_and_resumes_after_it() {
    let dir = tempfile::tempdir().unwrap();
    let mut body = user("a").into_bytes();
    body.extend_from_slice(b"\n\xff\xfe\n");
    let p = write(dir.path(), "t.jsonl", &body);
    let (events, offset) = crate::chat::history::tail_new_events(&p, 0);
    assert_eq!(events.len(), 1);
    assert_eq!(offset, body.len() as u64, "the bad line is consumed, not retried forever");
    std::fs::OpenOptions::new().append(true).open(&p).unwrap().write_all(format!("{}\n", user("b")).as_bytes()).unwrap();
    let (more, _) = crate::chat::history::tail_new_events(&p, offset);
    assert_eq!(more.len(), 1);
}

#[test]
fn an_offset_at_or_past_the_end_reads_nothing_and_consumes_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let body = format!("{}\n", user("a"));
    let log = ChatLog::at(write(dir.path(), "t.jsonl", body.as_bytes()));
    let mut at_end = log.lines_from(body.len() as u64, Partial::Skip).unwrap();
    assert_eq!(at_end.by_ref().count(), 0);
    assert_eq!(at_end.consumed(), body.len() as u64);
    let mut past = log.lines_from(body.len() as u64 + 50, Partial::Skip).unwrap();
    assert_eq!(past.by_ref().count(), 0);
    assert_eq!(past.consumed(), body.len() as u64 + 50);
}

#[test]
fn backward_lines_from_a_mid_line_offset_start_with_that_partial_line() {
    let dir = tempfile::tempdir().unwrap();
    let body = format!("{}\n{}\n", user("a"), user("b"));
    let log = ChatLog::at(write(dir.path(), "t.jsonl", body.as_bytes()));
    let at = starts(&body);
    let got: Vec<u64> = log.lines_before(Some(at[1] + 5)).unwrap().map(|l| l.unwrap().offset).collect();
    assert_eq!(got, vec![at[1], at[0]]);
}

#[test]
fn backward_lines_are_newest_first_with_the_same_offsets_as_forward() {
    let dir = tempfile::tempdir().unwrap();
    let body = format!("{}\n{}\r\n\n{}\n{}", user("a"), user("b"), user("c"), user("no newline"));
    let log = ChatLog::at(write(dir.path(), "t.jsonl", body.as_bytes()));
    let fwd: Vec<(u64, String)> = log.lines_from(0, Partial::Take).unwrap().map(|l| l.unwrap()).map(|l| (l.offset, l.raw)).collect();
    let mut back: Vec<(u64, String)> = log.lines_before(None).unwrap().map(|l| l.unwrap()).map(|l| (l.offset, l.raw)).collect();
    back.reverse();
    assert_eq!(back, fwd);
    assert_eq!(fwd.len(), 4);
}

#[test]
fn backward_lines_stop_before_the_given_offset() {
    let dir = tempfile::tempdir().unwrap();
    let body = format!("{}\n{}\n{}\n", user("a"), user("b"), user("c"));
    let log = ChatLog::at(write(dir.path(), "t.jsonl", body.as_bytes()));
    let at = starts(&body);
    let got: Vec<u64> = log.lines_before(Some(at[2])).unwrap().map(|l| l.unwrap().offset).collect();
    assert_eq!(got, vec![at[1], at[0]]);
    assert_eq!(log.lines_before(Some(0)).unwrap().count(), 0);
    assert_eq!(log.lines_before(Some(u64::MAX)).unwrap().count(), 3, "an offset past the end reads the whole file");
}

#[test]
fn backward_lines_cross_a_chunk_boundary_and_a_line_longer_than_a_chunk() {
    let dir = tempfile::tempdir().unwrap();
    let big = user(&"x".repeat(200 * 1024));
    let body = format!("{}\n{big}\n{}\n", user("first"), user("last"));
    let log = ChatLog::at(write(dir.path(), "t.jsonl", body.as_bytes()));
    let at = starts(&body);
    let got: Vec<(u64, usize)> = log.lines_before(None).unwrap().map(|l| l.unwrap()).map(|l| (l.offset, l.raw.len())).collect();
    assert_eq!(got, vec![(at[2], user("last").len()), (at[1], big.len()), (at[0], user("first").len())]);
}

#[test]
fn read_size_grows_with_a_long_partial_line() {
    const CHUNK: usize = 64 * 1024;
    // Walk the refills one 8MB line takes; a fixed 64KB step needs 128.
    let line = 8 * 1024 * 1024usize;
    let (mut buffered, mut refills) = (0usize, 0);
    while buffered < line {
        buffered += next_read_size(CHUNK, buffered, u64::MAX);
        refills += 1;
    }
    assert!(refills <= 10, "took {refills} refills");
    // Never reads past the file start.
    assert_eq!(next_read_size(CHUNK, 1 << 20, 100), 100);
}

#[test]
fn a_line_can_raise_several_events_and_projects_them_in_order() {
    let dir = tempfile::tempdir().unwrap();
    let line = r#"{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"hi"},{"type":"tool_use","id":"t1","name":"Bash","input":{}}]},"timestamp":1}"#;
    let log = ChatLog::at(write(dir.path(), "t.jsonl", format!("{line}\n").as_bytes()));
    let l = log.lines_from(0, Partial::Skip).unwrap().next().unwrap().unwrap();
    assert!(l.events.len() >= 2, "text and tool call: {:?}", l.events);
    assert!(matches!(l.events[0], CcpEvent::AgentMessage { .. }));
    assert!(matches!(l.events[1], CcpEvent::ToolCall(_)));
    assert_eq!(l.chat_events(), crate::chat::parser::parse_line(line));
}

#[test]
fn line_at_reads_one_line_and_refuses_an_offset_past_the_end() {
    let dir = tempfile::tempdir().unwrap();
    let body = format!("{}\n{}", user("a"), user("b"));
    let log = ChatLog::at(write(dir.path(), "t.jsonl", body.as_bytes()));
    let at = starts(&body);
    assert_eq!(log.line_at(at[1]).unwrap().raw, user("b"), "a line with no newline yet is still a line");
    assert_eq!(log.line_at(at[0]).unwrap().raw, user("a"));
    assert!(log.line_at(body.len() as u64).unwrap_err().contains("past end of file"));
}

#[test]
fn open_prefers_the_rows_own_transcript_path() {
    let dir = tempfile::tempdir().unwrap();
    let p = write(dir.path(), "own.jsonl", format!("{}\n", user("a")).as_bytes());
    let st = DaemonState::new(new_session_map(), SettingsCache::new(Settings::default()));
    st.registry.upsert_interactive("c", Path::new("C:/work/a"), "p", "2026-12-15T00:00:00Z");
    let mut inst = st.registry.get("c").unwrap();
    inst.transcript_path = Some(p.clone());
    let log = ChatLog::open(&inst).unwrap();
    assert_eq!(log.path(), p);
    assert_eq!(log.lines_before(None).unwrap().count(), 1);
}

#[test]
fn open_errors_when_no_transcript_is_found() {
    let st = DaemonState::new(new_session_map(), SettingsCache::new(Settings::default()));
    st.registry.upsert_interactive("no-such-session-k5", Path::new("C:/work/none"), "p", "2026-12-15T00:00:00Z");
    let inst = st.registry.get("no-such-session-k5").unwrap();
    assert!(ChatLog::open(&inst).is_err());
}
