//! K6b pins for the facts scan: the `ChatLog` fold must read a transcript the way the raw-line pass
//! it replaced did (kept here as `oracle_scan`), and a `_conductor/review_run` must count as a
//! reviewer call.

use super::git::test_repo::{fixture_transcript, landed_edit, BACKGROUND_REVIEWER_FIXTURE, REFUSED_EDIT_FIXTURE};
use super::*;
use crate::chat_core::event::CcpEvent;
use crate::chat_core::ext::ReviewRun;
use crate::chat_core::log::decode_line;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::PathBuf;

fn block_text(content: &Value) -> String {
    match content {
        Value::String(s) => s.clone(),
        Value::Array(items) => items.iter().filter_map(|b| b["text"].as_str()).collect::<Vec<_>>().join("\n"),
        _ => String::new(),
    }
}

/// The raw-line pass `scan_transcript` ran before K6b, unchanged except that a line's position is its
/// byte offset (what `ChatLog` hands out) instead of its number.
fn oracle_scan(path: &Path) -> Option<Scan> {
    let raw = std::fs::read_to_string(path).ok()?;
    let mut scan = Scan {
        last_edit: None,
        landed: Vec::new(),
        tests: Vec::new(),
        results: Default::default(),
        uses: Default::default(),
        use_names: Default::default(),
        shell_used: false,
        pushes: Vec::new(),
        agent_uses: Vec::new(),
        runs: Default::default(),
        handbacks: Default::default(),
        told: Vec::new(),
    };
    let mut edits: Vec<(usize, Option<String>, LandedEdit)> = Vec::new();
    let mut offset = 0usize;
    for whole in raw.split_inclusive('\n') {
        let idx = offset;
        offset += whole.len();
        let line = whole.trim_end_matches(['\n', '\r']);
        let has_handback = line.contains("agent-message from=");
        if !has_handback && !line.contains("tool_use") && !line.contains("tool_result") {
            continue;
        }
        let Ok(v) = serde_json::from_str::<Value>(line) else { continue };
        if matches!(v["type"].as_str(), Some("api-request-blob" | "api-request")) {
            continue;
        }
        if has_handback {
            let mut found = Vec::new();
            handback_reports(&v, &mut found, 0);
            for (agent, report) in found {
                scan.handbacks.entry(agent).or_insert((idx, report));
            }
        }
        if let (Some(agent), Some(report)) = (v["toolUseResult"]["agentId"].as_str(), v["toolUseResult"]["handbackReport"]["text"].as_str()) {
            if !report.trim().is_empty() {
                scan.handbacks.entry(agent.to_string()).or_insert((idx, report.trim().to_string()));
            }
        }
        let Some(blocks) = v["message"]["content"].as_array() else { continue };
        for (block, b) in blocks.iter().enumerate() {
            match b["type"].as_str() {
                Some("tool_use") => {
                    let name = b["name"].as_str().unwrap_or("");
                    if let (Some(what), Some(id)) = (ToldWhat::of(name, &b["input"]), b["id"].as_str()) {
                        let time = v["timestamp"].as_str().and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok()).map(|t| t.to_utc());
                        scan.told.push(Told { at: (idx, block), id: id.to_string(), time, what });
                    }
                    if let Some(id) = b["id"].as_str() {
                        scan.uses.insert(id.to_string(), idx);
                        scan.use_names.insert(id.to_string(), name.to_string());
                        if SUBAGENT_TOOLS.contains(&name) {
                            scan.agent_uses.push((idx, id.to_string()));
                        }
                    }
                    if git::EDIT_TOOLS.contains(&name) {
                        edits.push((idx, b["id"].as_str().map(str::to_string), LandedEdit::of(idx, name, &b["input"])));
                    }
                    if matches!(name, "Bash" | "PowerShell") {
                        scan.shell_used = true;
                        if let (Some(cmd), Some(id)) = (b["input"]["command"].as_str(), b["id"].as_str()) {
                            if looks_like_test(cmd) {
                                scan.tests.push((idx, cmd.to_string(), id.to_string()));
                            }
                            if looks_like_push(cmd) {
                                scan.pushes.push(id.to_string());
                            }
                        }
                    }
                }
                Some("tool_result") => {
                    if let Some(id) = b["tool_use_id"].as_str() {
                        let is_error = git::result_failed(b);
                        scan.results.insert(id.to_string(), (idx, is_error, block_text(&b["content"])));
                    }
                }
                _ => {}
            }
        }
    }
    let landed: Vec<LandedEdit> = edits
        .into_iter()
        .filter(|(_, id, _)| !id.as_deref().and_then(|id| scan.results.get(id)).is_some_and(|(_, failed, _)| *failed))
        .map(|(_, _, e)| e)
        .collect();
    scan.last_edit = landed.iter().map(|e| e.at).max();
    scan.landed = landed;
    Some(scan)
}

/// Everything a scan decides, in a comparable shape. A `Told`'s block index is left out: the old pass
/// counted content blocks, the new one events, and only the order within a line matters.
fn summary(s: &Scan) -> Value {
    let sorted = |m: &std::collections::HashMap<String, usize>| m.iter().map(|(k, v)| (k.clone(), *v)).collect::<BTreeMap<_, _>>();
    json!({
        "last_edit": s.last_edit,
        "landed": s.landed.iter().map(|e| json!([e.at, e.path, e.lines])).collect::<Vec<_>>(),
        "tests": s.tests,
        "results": s.results.iter().map(|(k, v)| (k.clone(), v.clone())).collect::<BTreeMap<_, _>>(),
        "uses": sorted(&s.uses),
        "use_names": s.use_names.iter().map(|(k, v)| (k.clone(), v.clone())).collect::<BTreeMap<_, _>>(),
        "shell_used": s.shell_used,
        "pushes": s.pushes,
        "agent_uses": s.agent_uses,
        "handbacks": s.handbacks.iter().map(|(k, v)| (k.clone(), v.clone())).collect::<BTreeMap<_, _>>(),
        "told": s.told.iter().map(|t| json!([
            t.at.0, t.id, t.time.map(|d| d.to_rfc3339()),
            match &t.what { ToldWhat::Page(p) => format!("page:{p}"), ToldWhat::Card => "card".into(), ToldWhat::Answer => "answer".into() },
        ])).collect::<Vec<_>>(),
        "test_fact": serde_json::to_value(s.test_fact()).unwrap(),
        "reviewer": serde_json::to_value(s.reviewer_fact(None)).unwrap(),
        "ran_push": s.ran_push(),
    })
}

fn assert_parity(path: &Path, what: &str) {
    let old = oracle_scan(path).expect("oracle reads it");
    let new = scan_transcript(path).expect("scan reads it");
    assert_eq!(summary(&new), summary(&old), "{what}");
}

fn write(dir: &Path, name: &str, lines: &[Value]) -> PathBuf {
    let path = dir.join(name);
    std::fs::write(&path, lines.iter().map(Value::to_string).collect::<Vec<_>>().join("\n")).unwrap();
    path
}

fn tool_use(id: &str, name: &str, input: Value, ts: Option<&str>) -> Value {
    let mut v = json!({"type": "assistant", "message": {"content": [{"type": "tool_use", "id": id, "name": name, "input": input}]}});
    if let Some(ts) = ts {
        v["timestamp"] = json!(ts);
    }
    v
}

fn result(id: &str, content: Value, is_error: Option<bool>) -> Value {
    let mut b = json!({"type": "tool_result", "tool_use_id": id, "content": content});
    if let Some(e) = is_error {
        b["is_error"] = json!(e);
    }
    json!({"type": "user", "message": {"content": [b]}})
}

#[test]
fn the_recorded_reviewer_fixtures_scan_the_same_through_chatlog() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("index.html");
    for (name, raw, takes) in [("refused", REFUSED_EDIT_FIXTURE, [2usize, 5, 8, 99]), ("background", BACKGROUND_REVIEWER_FIXTURE, [1, 2, 3, 99])] {
        for take in takes {
            for drop_handbacks in [false, true] {
                let prefix = landed_edit("e0", &file);
                let tp = fixture_transcript(dir.path(), raw, &file, take, &prefix, drop_handbacks);
                assert_parity(&tp, &format!("{name} fixture, {take} lines, drop_handbacks {drop_handbacks}"));
            }
        }
    }
}

/// Attachments: a queue entry and a `queued_command` attachment both carry a hand-back, the second
/// with a different frame, and neither decodes to a CCP event, so the raw read is what finds them.
#[test]
fn a_handback_in_a_queue_entry_or_an_attachment_is_still_found() {
    let dir = tempfile::tempdir().unwrap();
    let report = |agent: &str, words: &str| {
        format!("<agent-message from=\"{agent}\">\n[Subagent hand-back] frame\nThe report follows:\n  {words}\n</agent-message>")
    };
    let tp = write(
        dir.path(),
        "t.jsonl",
        &[
            tool_use("e1", "Edit", json!({"file_path": "C:/r/a.rs"}), None),
            result("e1", json!("The file was updated."), None),
            tool_use("rev", "Agent", json!({}), None),
            result(
                "rev",
                json!([{"type": "text", "text": "Async agent launched successfully.\nagentId: bg1 (internal ID)"}]),
                None,
            ),
            json!({"type": "queue-operation", "operation": "enqueue", "content": report("bg1", "None found. The loop ends.")}),
            json!({"type": "attachment", "attachment": {"type": "queued_command", "prompt": report("bg2", "second report")}}),
            // The report riding on the result line itself.
            json!({"type": "user", "toolUseResult": {"agentId": "bg3", "handbackReport": {"text": " third report "}},
                   "message": {"content": [{"type": "tool_result", "tool_use_id": "zz", "content": "x"}]}}),
            // A request log line replays entries and must move nothing.
            json!({"type": "api-request-blob", "content": report("bg9", "replayed")}),
        ],
    );
    assert_parity(&tp, "attachments and hand-backs");
    let scan = scan_transcript(&tp).unwrap();
    assert_eq!(scan.handbacks.get("bg1").map(|h| h.1.as_str()), Some("None found. The loop ends."));
    assert_eq!(scan.handbacks.get("bg2").map(|h| h.1.as_str()), Some("second report"));
    assert_eq!(scan.handbacks.get("bg3").map(|h| h.1.as_str()), Some("third report"));
    assert!(!scan.handbacks.contains_key("bg9"), "a request log line is skipped");
    assert_eq!(scan.reviewer_fact(None).text.as_deref(), Some("None found. The loop ends."), "the launched-agent text is the hand-back, not the launch note");
}

#[test]
fn a_mixed_transcript_scans_the_same_through_chatlog() {
    let dir = tempfile::tempdir().unwrap();
    let tp = write(
        dir.path(),
        "t.jsonl",
        &[
            json!({"type": "system", "subtype": "init", "session_id": "s", "model": "m", "cwd": "C:/r"}),
            json!({"type": "user", "message": {"content": "do the thing"}}),
            tool_use("e1", "Edit", json!({"file_path": "C:/r/a.rs", "old_string": "a\nb", "new_string": "c"}), Some("2026-12-23T10:00:00.123Z")),
            result("e1", json!([{"type": "text", "text": "ok"}, {"type": "text", "text": "done"}]), None),
            tool_use("e2", "Write", json!({"file_path": "C:/r/b.rs", "content": "x"}), None),
            // A hook refusal without the error flag still fails the call.
            result("e2", json!("PreToolUse:Write hook error: this sub is read-only"), None),
            tool_use("e3", "MultiEdit", json!({"file_path": "C:/r/a.rs", "edits": [{"old_string": "a", "new_string": "b"}]}), None),
            result("e3", json!("ok"), Some(false)),
            tool_use("t1", "Bash", json!({"command": "cd src-tauri && cargo test --lib x"}), None),
            result("t1", json!("running 4 tests\ntest result: ok. 4 passed; 0 failed"), None),
            tool_use("t2", "PowerShell", json!({"command": "pnpm vitest run"}), None),
            result("t2", json!("1 failed"), Some(true)),
            tool_use("p1", "Bash", json!({"command": "git push origin HEAD"}), None),
            result("p1", json!("done"), Some(false)),
            tool_use("a1", "mcp__cc_conductor__show_preview", json!({"slug": "page-one"}), Some("2026-12-23T10:01:00Z")),
            result("a1", json!("ok"), None),
            tool_use("a2", "mcp__cc_conductor__shared_mockup", json!({"action": "part"}), None),
            result("a2", json!("ok"), None),
            tool_use("a3", "mcp__cc_conductor__ask_user_question", json!({}), Some("2026-12-23T10:02:00Z")),
            result("a3", json!("answered"), None),
            tool_use("a4", "mcp__cc_conductor__send_message", json!({"kind": "answer"}), None),
            result("a4", json!("ok"), None),
            tool_use("rev", "Task", json!({}), None),
            result("rev", json!("Found 1 problem: it loops."), None),
            // Two calls in one assistant message keep their order.
            json!({"type": "assistant", "message": {"content": [
                {"type": "text", "text": "reviewing"},
                {"type": "tool_use", "id": "m1", "name": "mcp__cc_conductor__show_preview", "input": {"slug": "p2"}},
                {"type": "tool_use", "id": "m2", "name": "mcp__cc_conductor__ask_user_question", "input": {}}
            ]}}),
            // A subagent's own call keeps its place in the transcript too.
            json!({"type": "assistant", "parent_tool_use_id": "rev", "message": {"content": [
                {"type": "tool_use", "id": "sub1", "name": "Edit", "input": {"file_path": "C:/r/c.rs", "old_string": "q", "new_string": "w"}}]}}),
            result("sub1", json!("ok"), None),
            // A line with no usable JSON and a blank line.
            json!("not an object"),
        ],
    );
    assert_parity(&tp, "mixed transcript");
    // A truncated last line and CRLF endings read the same.
    let crlf = dir.path().join("crlf.jsonl");
    let text = std::fs::read_to_string(&tp).unwrap().replace('\n', "\r\n") + "\r\n\r\n{\"type\":\"assistant\",\"message\":{\"content\":[{\"type\":\"tool_use\",\"id\":\"half\"";
    std::fs::write(&crlf, text).unwrap();
    assert_parity(&crlf, "CRLF and a half-written last line");
}

#[test]
fn an_unreadable_or_missing_transcript_is_none() {
    let dir = tempfile::tempdir().unwrap();
    assert!(scan_transcript(&dir.path().join("missing.jsonl")).is_none());
}

fn line(offset: u64, raw: Value) -> LogLine {
    let raw = raw.to_string();
    LogLine { offset, events: decode_line(&raw), raw }
}

fn run_line(offset: u64, reviewer: Option<&str>, state: &str, summary: Option<&str>) -> LogLine {
    LogLine {
        offset,
        raw: String::new(),
        events: vec![CcpEvent::ReviewRun(ReviewRun {
            reviewer: reviewer.map(str::to_string),
            state: state.into(),
            summary: summary.map(str::to_string),
            timestamp: 1,
        })],
    }
}

fn edit_line(offset: u64) -> LogLine {
    line(offset, tool_use("e1", "Edit", json!({"file_path": "C:/r/src-tauri/src/daemon/x.rs", "old_string": "a", "new_string": "b"}), None))
}

fn edit_result(offset: u64) -> LogLine {
    line(offset, result("e1", json!("ok"), None))
}

#[test]
fn a_finished_review_run_after_the_edit_is_a_review() {
    let scan = scan_lines(vec![edit_line(0), edit_result(100), run_line(200, Some("run-1"), "finished", Some("No problems found."))]);
    assert_eq!(scan.check_reviewer(None), Ok(Some("No problems found.".to_string())));
    assert_eq!(scan.check_reviewer(Some("run-1")), Ok(Some("No problems found.".to_string())), "the sub may name the run's id");
    let fact = scan.reviewer_fact(None);
    assert_eq!((fact.state.as_str(), fact.text.as_deref()), ("ran", Some("No problems found.")));
}

#[test]
fn a_review_run_that_has_not_finished_or_failed_is_not_a_review() {
    for (state, summary) in [("started", None), ("failed", Some("the reviewer timed out"))] {
        let scan = scan_lines(vec![edit_line(0), edit_result(100), run_line(200, Some("run-1"), state, summary)]);
        assert_eq!(scan.check_reviewer(None), Err(ReviewGap::NoResult), "{state}");
    }
    // Started, then finished: the latest state of the id decides.
    let scan = scan_lines(vec![
        edit_line(0),
        edit_result(100),
        run_line(200, Some("run-1"), "started", None),
        run_line(300, Some("run-1"), "finished", Some("ok")),
    ]);
    assert_eq!(scan.check_reviewer(None), Ok(Some("ok".to_string())));
    assert_eq!(scan.agent_uses.len(), 1, "one run, however many events");
}

#[test]
fn a_review_run_before_a_material_edit_does_not_stand() {
    let scan = scan_lines(vec![
        edit_line(0),
        edit_result(100),
        run_line(200, Some("run-1"), "finished", Some("fine")),
        line(300, tool_use("e2", "Write", json!({"file_path": "C:/r/other.rs", "content": "x"}), None)),
        line(400, result("e2", json!("ok"), None)),
    ]);
    assert_eq!(scan.check_reviewer(None), Err(ReviewGap::BeforeLastEdit));
}

#[test]
fn a_review_run_whose_id_equals_a_tool_calls_id_does_not_overwrite_its_result() {
    // `e1` is the edit's tool id; a run that reuses it is filed apart, so the edit stays an edit
    // and the run still reads as a review of its own.
    let scan = scan_lines(vec![edit_line(0), edit_result(100), run_line(200, Some("e1"), "finished", Some("fine"))]);
    assert_eq!(scan.use_names.get("e1").map(String::as_str), Some("Edit"));
    assert_eq!(scan.check_reviewer(None), Ok(Some("fine".to_string())));
}

#[test]
fn a_review_run_with_no_id_and_a_summaryless_finish_still_counts() {
    let scan = scan_lines(vec![edit_line(0), edit_result(100), run_line(200, None, "finished", None)]);
    assert_eq!(scan.check_reviewer(None), Ok(None), "it ran; its words are unknown");
    assert_eq!(scan.reviewer_fact(None).state, "ran");
    // A Read call named as the reviewer is still no reviewer beside it.
    let scan = scan_lines(vec![
        edit_line(0),
        edit_result(100),
        line(150, tool_use("r", "Read", json!({}), None)),
        line(160, result("r", json!("x"), None)),
    ]);
    assert_eq!(scan.check_reviewer(Some("r")), Err(ReviewGap::NotASubagent("Read".into())));
}
