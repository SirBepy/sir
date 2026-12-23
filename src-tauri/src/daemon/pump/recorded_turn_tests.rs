//! A recorded Claude turn run through the real pump (round K2 of `docs/design/acp-core/plan.md`).
//! The pump reads CCP events now; this pins that the `ChatEvent` sequence it broadcasts and the
//! registry state it leaves are the ones the raw-line pump produced. The expected sequence in
//! `tests/fixtures/chat_core/pump-recorded-turn.events.json` was captured from the pump before it
//! moved off raw lines.
//!
//! The probe child is `cmd /C type`, as in the other process-backed pump tests, so it is Windows only.

#![cfg(windows)]

use crate::daemon::broadcast;
use crate::daemon::pump::run_stdout_pump;
use crate::daemon::session::{new_session_map, Session};
use crate::daemon::settings_cache::SettingsCache;
use crate::daemon::state::DaemonState;
use crate::types::Settings;
use serde_json::{json, Value};

/// One live turn the way `claude -p --output-format stream-json` writes it: the init line, a
/// streamed text block, a finished assistant line carrying a tool call and the context figure, the
/// tool's result, a compaction boundary, a refused-but-allowed rate-limit heartbeat, a second text
/// block, and the `result` line that closes the turn with a status marker.
const TURN: &[&str] = &[
    r#"{"type":"system","subtype":"init","session_id":"rec-turn","model":"claude-opus-4-5","cwd":"C:/x","timestamp":1}"#,
    r#"{"type":"stream_event","event":{"type":"message_start","message":{}},"timestamp":2}"#,
    r#"{"type":"stream_event","event":{"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}},"timestamp":2}"#,
    r#"{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Looking "}},"timestamp":3}"#,
    r#"{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"at it."}},"timestamp":3}"#,
    r#"{"type":"stream_event","event":{"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"toolu_1","name":"Bash","input":{}}},"timestamp":4}"#,
    r#"{"type":"stream_event","event":{"type":"message_stop"},"timestamp":4}"#,
    r#"{"type":"assistant","timestamp":5,"message":{"role":"assistant","model":"claude-opus-4-5","stop_reason":"tool_use","usage":{"input_tokens":5,"output_tokens":3,"cache_read_input_tokens":100,"cache_creation_input_tokens":20},"content":[{"type":"text","text":"Looking at it."},{"type":"tool_use","id":"toolu_1","name":"Bash","input":{"command":"ls"}}]},"parent_tool_use_id":null}"#,
    r#"{"type":"user","timestamp":6,"message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_1","content":"a.rs"}]}}"#,
    r#"{"type":"system","subtype":"compact_boundary","timestamp":7,"compact_metadata":{"trigger":"auto","pre_tokens":9000,"post_tokens":900}}"#,
    r#"{"type":"rate_limit_event","rate_limit_info":{"status":"allowed","resetsAt":4102444800}}"#,
    r#"{"type":"stream_event","event":{"type":"message_start","message":{}},"timestamp":8}"#,
    r#"{"type":"stream_event","event":{"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}},"timestamp":8}"#,
    r#"{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"All done."}},"timestamp":9}"#,
    r#"{"type":"stream_event","event":{"type":"message_stop"},"timestamp":9}"#,
    r#"{"type":"result","subtype":"success","is_error":false,"result":"All done. <cc-status:done>","total_cost_usd":0.25,"duration_ms":1200,"usage":{"input_tokens":7,"output_tokens":9,"cache_read_input_tokens":100,"cache_creation_input_tokens":20},"timestamp":10}"#,
];

/// Adjacent text deltas of one block become one, and `seq` goes: the pump coalesces deltas on a
/// 100 ms timer, so how a burst splits depends on timing, not on what the pump decided.
fn normalised(events: Vec<Value>) -> Vec<Value> {
    let mut out: Vec<Value> = Vec::new();
    for mut ev in events {
        if ev["type"] == "assistant_delta" {
            ev.as_object_mut().unwrap().remove("seq");
            if let Some(last) = out.last_mut() {
                if last["type"] == "assistant_delta" && last["block"] == ev["block"] {
                    let joined = format!("{}{}", last["text"].as_str().unwrap(), ev["text"].as_str().unwrap());
                    last["text"] = json!(joined);
                    continue;
                }
            }
        }
        out.push(ev);
    }
    out
}

#[tokio::test]
async fn a_recorded_turn_broadcasts_the_same_events_and_leaves_the_same_registry_state() {
    let _guard = crate::util::env_lock();
    let dir = tempfile::tempdir().unwrap();
    std::env::set_var("CC_DATA_DIR", dir.path());

    let sid = "rec-turn";
    let state = DaemonState::new(new_session_map(), SettingsCache::new(Settings::default()));
    let settings = std::sync::Mutex::new(Settings::default());
    state.registry.record_interactive_session(sid, std::path::Path::new("/tmp/x"), &settings, "2026-12-23T00:00:00Z");
    state.registry.set_account(sid, "acct");
    state.registry.set_busy(sid, true);

    let line_file = dir.path().join("recorded-turn.jsonl");
    std::fs::write(&line_file, format!("{}\n", TURN.join("\n"))).unwrap();
    let mut child = tokio::process::Command::new("cmd")
        .args(["/C", "type"])
        .arg(&line_file)
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .expect("spawn probe child");
    let stdin = child.stdin.take().expect("piped stdin");
    let stdout = child.stdout.take().expect("piped stdout");
    let pid = child.id().expect("pid");
    let session = Session::new(sid.into(), std::env::temp_dir(), "m".into(), "high".into(), pid, stdin, None, None, "acct".into());
    session.expected_exit.store(true, std::sync::atomic::Ordering::SeqCst);
    let mut rx = broadcast::subscribe(&session);

    let pump = tokio::spawn(run_stdout_pump(child, stdout, session, state.sessions.clone(), state.clone(), false));
    let _ = tokio::time::timeout(std::time::Duration::from_secs(20), pump).await;

    let mut seen = Vec::new();
    while let Ok(ev) = rx.try_recv() {
        seen.push(serde_json::to_value(&ev).unwrap());
    }
    let inst = state.registry.get(sid).unwrap();
    std::env::remove_var("CC_DATA_DIR");

    let expected: Vec<Value> =
        serde_json::from_str(include_str!("../../../tests/fixtures/chat_core/pump-recorded-turn.events.json")).unwrap();
    let actual = normalised(seen);
    assert_eq!(
        serde_json::to_string_pretty(&actual).unwrap(),
        serde_json::to_string_pretty(&expected).unwrap(),
        "the broadcast ChatEvent sequence of the recorded turn changed"
    );
    assert!(!inst.busy, "the turn's result line clears busy");
    assert_eq!(inst.awaiting.as_deref(), Some("done"), "the marker in the result text is the turn's status");
    // The assistant line's context (5 + 100 + 20) first, then the boundary's post-compaction figure.
    assert_eq!(crate::daemon::subchats::compaction::occupancy(sid), Some(900), "the compaction manager saw the context");
}
