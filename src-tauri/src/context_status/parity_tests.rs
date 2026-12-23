//! K6a pin: the context readers now fold `ChatLog` lines (CCP events); these tests run the raw-line
//! readers they replaced, kept here verbatim as oracles, over the same transcripts and demand the
//! same `ContextStatus`, the same epoch and the same flag after every appended line.
//!
//! Known, accepted differences (not in any fixture): a boundary whose metadata states a post figure
//! of exactly 0 is ignored (CCP cannot tell 0 from absent, as the pump's compaction manager already
//! reads it), a boundary's post figure joins the running maximum on the cursor path as it always did
//! on the full read, and a line that is not UTF-8 is skipped.

use super::tail::{ContextCursor, TailPos, TailReader};
use super::{compact_boundary_tokens, score_context, score_parts, usage_from_line, ContextStatus};
use std::io::Write;
use std::path::Path;

/// The full read as it was: a `read_line` loop with a substring prefilter.
fn old_full(path: &Path) -> Option<ContextStatus> {
    use std::io::BufRead;
    let mut reader = std::io::BufReader::new(std::fs::File::open(path).ok()?);
    let mut occupancies: Vec<u64> = Vec::new();
    let mut model: Option<String> = None;
    let mut line = String::new();
    loop {
        line.clear();
        match reader.read_line(&mut line) {
            Ok(0) | Err(_) => break,
            Ok(_) => {}
        }
        if line.contains("compact_boundary") {
            if let Some((_, post)) =
                serde_json::from_str::<serde_json::Value>(line.trim()).ok().as_ref().and_then(compact_boundary_tokens)
            {
                occupancies.push(post);
                continue;
            }
        }
        if !line.contains("input_tokens") {
            continue;
        }
        let Ok(v) = serde_json::from_str::<serde_json::Value>(line.trim()) else { continue };
        let Some((occ, line_model)) = usage_from_line(&v) else { continue };
        occupancies.push(occ);
        if let Some(m) = line_model {
            model = Some(m);
        }
    }
    score_context(&occupancies, model.as_deref().unwrap_or(""))
}

/// The per-turn cursor as it was, over `TailReader` and raw lines.
#[derive(Default)]
struct OldCursor {
    pos: TailPos,
    last: Option<u64>,
    max: u64,
    model: Option<String>,
    flagged: bool,
    epoch: u64,
    last_nonzero: u64,
}

fn old_is_compaction_line(line: &str) -> bool {
    (line.contains("compact_boundary") || line.contains("isCompactSummary"))
        && serde_json::from_str::<serde_json::Value>(line.trim()).is_ok_and(|v| {
            v.get("subtype").and_then(|s| s.as_str()) == Some("compact_boundary")
                || v.get("isCompactSummary").and_then(|b| b.as_bool()) == Some(true)
        })
}

impl OldCursor {
    fn advance(&mut self, path: &Path, flag_of: impl Fn(&str) -> bool) {
        let Some(mut reader) = TailReader::open(path, &self.pos) else { return };
        if reader.reset {
            let epoch = self.epoch + 1;
            *self = Self::default();
            self.epoch = epoch;
        }
        let mut line = String::new();
        while reader.next_line(&mut line).is_some() {
            if !self.flagged && flag_of(&line) {
                self.flagged = true;
            }
            if old_is_compaction_line(&line) {
                self.epoch += 1;
            }
            if line.contains("compact_boundary") {
                if let Some((_, post)) =
                    serde_json::from_str::<serde_json::Value>(line.trim()).ok().as_ref().and_then(compact_boundary_tokens)
                {
                    self.last = Some(post);
                    if post > 0 {
                        self.last_nonzero = post;
                    }
                    continue;
                }
            }
            if !line.contains("input_tokens") {
                continue;
            }
            let Ok(v) = serde_json::from_str::<serde_json::Value>(line.trim()) else { continue };
            let Some((occ, model)) = usage_from_line(&v) else { continue };
            if occ > 0 {
                if self.last_nonzero >= 20_000 && occ < self.last_nonzero / 2 {
                    self.epoch += 1;
                }
                self.last_nonzero = occ;
            }
            self.last = Some(occ);
            self.max = self.max.max(occ);
            if model.is_some() {
                self.model = model;
            }
        }
        self.pos = reader.finish(None);
    }

    fn status(&self) -> Option<ContextStatus> {
        Some(score_parts(self.last?, self.max, self.model.as_deref().unwrap_or("")))
    }
}

fn asst(extra: &str, usage: &str) -> String {
    format!(r#"{{"type":"assistant"{extra},"message":{{"model":"claude-opus-4-8","content":[{{"type":"text","text":"ok"}}],"usage":{usage}}}}}"#)
}

fn usage(input: u64, cache_read: u64, cache_creation: u64) -> String {
    format!(r#"{{"input_tokens":{input},"cache_read_input_tokens":{cache_read},"cache_creation_input_tokens":{cache_creation}}}"#)
}

/// A transcript that makes each reader branch fire, in the order a real chat writes them.
fn fixture_lines() -> Vec<String> {
    let tool_row = r#"{"type":"assistant","message":{"model":"claude-opus-4-8","content":[{"type":"tool_use","id":"toolu_1","name":"Bash","input":{"command":"ls"}}],"usage":{"input_tokens":3,"cache_read_input_tokens":60000,"cache_creation_input_tokens":900}}}"#;
    vec![
        r#"{"type":"user","message":{"role":"user","content":"hello"}}"#.into(),
        // no model on the early row: the model comes from a later one
        r#"{"type":"assistant","message":{"content":[{"type":"text","text":"hi"}],"usage":{"input_tokens":5000}}}"#.into(),
        asst("", &usage(10, 40_000, 5_000)),
        String::new(),
        "this is not json".into(),
        tool_row.into(),
        // content-less assistant row
        r#"{"type":"assistant","message":{"model":"claude-sonnet-4-5","usage":{"input_tokens":70000}}}"#.into(),
        // usage only at the top level
        r#"{"type":"assistant","usage":{"input_tokens":71000,"cache_read_input_tokens":10}}"#.into(),
        // a subagent's row, a zero synthetic error row and a usage: null row
        asst(r#","parent_tool_use_id":"toolu_9""#, &usage(1, 2, 3)),
        r#"{"type":"assistant","message":{"model":"<synthetic>","content":[{"type":"text","text":"API Error"}],"usage":{"input_tokens":0,"output_tokens":0}}}"#.into(),
        r#"{"type":"assistant","message":{"model":"claude-opus-4-8","content":[{"type":"text","text":"x"}],"usage":null}}"#.into(),
        asst("", &usage(1, 250_000, 0)),
        asst("", &usage(2, 255_000, 0)),
        // a chat that merely talks about compaction
        r#"{"type":"assistant","message":{"model":"claude-opus-4-8","content":[{"type":"text","text":"the compact_boundary line and isCompactSummary"}],"usage":{"input_tokens":256000}}}"#.into(),
        r#"{"type":"user","message":{"content":"mentions compact_boundary in prose"}}"#.into(),
        // a compaction as the transcript writes it: boundary, then the summary message
        r#"{"type":"system","subtype":"compact_boundary","parentUuid":null,"content":"Conversation compacted","compactMetadata":{"trigger":"manual","preTokens":256000,"postTokens":9860,"durationMs":21335}}"#.into(),
        r#"{"type":"user","isCompactSummary":true,"message":{"role":"user","content":"This session is being continued from a previous conversation"}}"#.into(),
        asst("", &usage(4, 45_000, 0)),
        // a boundary with metadata but no post figure, and the stream-json casing
        r#"{"type":"system","subtype":"compact_boundary","compactMetadata":{"preTokens":900000}}"#.into(),
        r#"{"type":"system","subtype":"compact_boundary","compact_metadata":{"trigger":"auto","pre_tokens":120000,"post_tokens":30000}}"#.into(),
        asst("", &usage(6, 14_000, 0)),
        // a collapse with no marker, then a rise
        asst("", &usage(1, 400_000, 0)),
        asst("", &usage(1, 41_000, 0)),
        asst("", &usage(1, 52_000, 0)),
        r#"{"type":"system","subtype":"status","status":"compacting"}"#.into(),
        r#"{"type":"user","message":{"content":"<command-name>/auto-respawn</command-name>"}}"#.into(),
    ]
}

fn compact_spike() -> Vec<String> {
    include_str!("../../../tests/fixtures/compact-spike/transcript.jsonl").lines().map(str::to_string).collect()
}

fn scrubbed() -> Vec<String> {
    include_str!("../../tests/fixtures/chat_core/transcript.jsonl")
        .lines()
        // The one line the readers differ on, pinned by its own test below.
        .filter(|l| !l.contains(r#""type":"result""#))
        .map(str::to_string)
        .collect()
}

/// The old readers scored any line with `usage.input_tokens`, so a `result` line (whose usage is a
/// turn's sum, never a context size) became the occupancy. The CLI writes none into a transcript;
/// the decoder ignores it as the live compaction reader always did.
#[test]
fn a_result_line_in_a_transcript_is_not_a_context_row() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("s.jsonl");
    let result = r#"{"type":"result","subtype":"success","usage":{"input_tokens":1,"output_tokens":1}}"#;
    std::fs::write(&path, [asst("", &usage(1, 9_000, 0)).as_str(), result].join("\n") + "\n").unwrap();
    assert_eq!(old_full(&path).unwrap().occupancy, 1, "the old read let it replace the real row");
    assert_eq!(super::compute_context_status(&path).unwrap().occupancy, 9_001);
}

fn flag(line: &str) -> bool {
    line.contains("auto-respawn")
}

/// After every appended line the new cursor and the new full read agree with the old ones, and the
/// cursor persisted through its serde form between appends still does.
fn assert_parity(name: &str, lines: &[String]) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("s.jsonl");
    std::fs::write(&path, "").unwrap();
    let mut new = ContextCursor::default();
    let mut old = OldCursor::default();
    for (i, l) in lines.iter().enumerate() {
        let mut f = std::fs::OpenOptions::new().append(true).open(&path).unwrap();
        writeln!(f, "{l}").unwrap();
        drop(f);
        assert!(new.advance(&path, flag), "{name} #{i}");
        old.advance(&path, flag);
        let ctx = format!("{name} after line {i}: {l}");
        assert_eq!(new.status(), old.status(), "cursor status, {ctx}");
        assert_eq!(new.epoch(), old.epoch, "epoch, {ctx}");
        assert_eq!(new.flagged(), old.flagged, "flag, {ctx}");
        // The saved resume point (offset and head fingerprint) is what the old `TailReader` left.
        assert_eq!(serde_json::to_value(&new).unwrap()["pos"], serde_json::to_value(&old.pos).unwrap(), "saved position, {ctx}");
        assert_eq!(super::compute_context_status(&path), old_full(&path), "full read, {ctx}");
        // A daemon restart: the cursor comes back from its saved form and carries on.
        new = serde_json::from_str(&serde_json::to_string(&new).unwrap()).unwrap();
    }
}

#[test]
fn the_fixture_transcript_gives_the_old_status_epoch_and_flag_after_every_line() {
    assert_parity("fixture", &fixture_lines());
}

#[test]
fn the_real_compaction_spike_transcript_gives_the_old_status_and_epoch() {
    assert_parity("compact-spike", &compact_spike());
}

#[test]
fn the_scrubbed_chat_transcript_gives_the_old_status() {
    assert_parity("scrubbed", &scrubbed());
}

#[test]
fn the_fixture_ends_on_numbers_that_prove_it_reached_every_branch() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("s.jsonl");
    std::fs::write(&path, fixture_lines().join("\n") + "\n").unwrap();
    let mut c = ContextCursor::default();
    assert!(c.advance(&path, flag));
    assert!(c.flagged());
    let s = c.status().unwrap();
    assert_eq!((s.occupancy, s.confidence.as_str(), s.window), (52_001, "proven", 1_000_000));
    // two boundaries and a summary line, the no-post boundary included, plus the 400K -> 41K collapse
    // and the 256K -> 45K one: the epoch only has to move, but it must move for each.
    assert!(c.epoch() >= 6, "epoch {}", c.epoch());
}

#[test]
fn a_chunk_written_in_two_parts_is_read_whole_and_once() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("s.jsonl");
    let row = asst("", &usage(1, 99_000, 0));
    std::fs::write(&path, "").unwrap();
    let mut raw = std::fs::OpenOptions::new().append(true).open(&path).unwrap();
    let mut new = ContextCursor::default();
    let mut old = OldCursor::default();
    write!(raw, "{}", &row[..row.len() - 7]).unwrap();
    new.advance(&path, flag);
    old.advance(&path, flag);
    assert_eq!(new.status(), None);
    assert_eq!(new.status(), old.status());
    // the whole value without its newline is taken, as it always was
    write!(raw, "{}", &row[row.len() - 7..]).unwrap();
    new.advance(&path, flag);
    old.advance(&path, flag);
    assert_eq!(new.status(), old.status());
    assert_eq!(new.status().unwrap().occupancy, 99_001);
    writeln!(raw).unwrap();
    new.advance(&path, flag);
    assert_eq!(new.status().unwrap().occupancy, 99_001, "the newline that follows adds nothing");
}
