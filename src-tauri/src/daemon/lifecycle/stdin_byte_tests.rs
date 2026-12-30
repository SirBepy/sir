//! The bytes the daemon writes to a Claude child's stdin, pinned through the real senders.
//!
//! K4 (`docs/design/acp-core/plan.md`) moved the three writers behind `ClaudeDriver`; these
//! tests reach them only through `send_message`, `send_bare_command` and `cancel_turn`, so
//! they held on the code before the move and must hold after it. A probe child copies its
//! stdin to a file, so what is compared is what a real pipe carried, not a rebuilt value.

#![cfg(windows)]

use super::*;
use crate::daemon::session::{new_session_map, Session};
use std::sync::Arc;
use crate::daemon::subchats::TempDataDir;

/// A session whose child writes every byte of its stdin to `out`.
async fn capture_session(map: &crate::daemon::session::SessionMap, id: &str, out: &std::path::Path) -> (Arc<Session>, tokio::process::Child) {
    let mut child = tokio::process::Command::new("powershell")
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "$i=[Console]::OpenStandardInput();$o=[IO.File]::Create($env:CC_CAPTURE);$i.CopyTo($o);$o.Close()",
        ])
        .env("CC_CAPTURE", out)
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .expect("spawn capture child");
    let stdin = child.stdin.take().expect("piped stdin");
    let pid = child.id().expect("pid");
    let session = Session::new(id.into(), std::env::temp_dir(), "m".into(), "high".into(), pid, stdin, None, None, "acct".into());
    map.insert(id.to_string(), session.clone());
    (session, child)
}

/// Closes the child's stdin, waits for it to finish copying and returns what it got. A
/// tokio `ChildStdin` is only closed by dropping it (its `shutdown` leaves the pipe open
/// on Windows), so the session goes: out of the map, then out of scope.
async fn captured(map: &crate::daemon::session::SessionMap, session: Arc<Session>, mut child: tokio::process::Child, out: &std::path::Path) -> Vec<u8> {
    let id = session.session_id.clone();
    drop(session);
    map.remove(&id);
    tokio::time::timeout(std::time::Duration::from_secs(30), child.wait()).await.expect("capture child exits").unwrap();
    std::fs::read(out).expect("capture file")
}

/// A model or effort pick on a running chat reaches its child as control requests, one line per
/// half that changed, and the chat then reads as running the new pair (no stale respawn).
#[tokio::test]
async fn a_live_switch_writes_only_what_changed_and_records_the_new_pair() {
    let _data = TempDataDir::new();
    let dir = tempfile::tempdir().unwrap();
    let out = dir.path().join("stdin.bin");
    let map = new_session_map();
    let (session, child) = capture_session(&map, "switch-s", &out).await;
    assert_eq!(session.launch_pair(), ("m".to_string(), "high".to_string()));

    assert!(switch_in_place(&session, "opus", "high").await, "model only");
    assert_eq!(session.launch_pair(), ("opus".to_string(), "high".to_string()));
    assert!(!switch_in_place(&session, "opus", "max").await, "max is no effortLevel: left to the respawn");
    assert_eq!(session.launch_pair(), ("opus".to_string(), "high".to_string()), "a refused switch records nothing");
    assert!(switch_in_place(&session, "sonnet", "low").await, "both halves");
    assert!(switch_in_place(&session, "sonnet", "low").await, "nothing to change");
    assert_eq!((session.model(), session.effort()), ("sonnet".to_string(), "low".to_string()));

    let bytes = captured(&map, session, child, &out).await;
    let text = String::from_utf8(bytes).expect("utf-8 on the wire");
    let lines: Vec<&str> = text.split_inclusive('\n').collect();
    assert_eq!(lines.len(), 3, "one line per changed half: {text:?}");
    let value = |l: &str| serde_json::from_str::<serde_json::Value>(l).unwrap();
    assert_eq!(value(lines[0])["request"], serde_json::json!({"subtype": "set_model", "model": "opus"}));
    assert_eq!(value(lines[1])["request"], serde_json::json!({"subtype": "set_model", "model": "sonnet"}));
    assert_eq!(
        value(lines[2])["request"],
        serde_json::json!({"subtype": "apply_flag_settings", "settings": {"effortLevel": "low"}})
    );
    assert!(lines.iter().all(|l| value(l)["type"] == "control_request"));
}

#[tokio::test]
async fn the_three_stdin_lines_have_these_exact_bytes() {
    let _data = TempDataDir::new();
    let dir = tempfile::tempdir().unwrap();
    let out = dir.path().join("stdin.bin");
    let map = new_session_map();
    let (session, child) = capture_session(&map, "bytes-s", &out).await;
    // "Use subchats" is off and untold for this id, so no message below carries its note.

    send_message(&session, "hello", false).await.unwrap();
    send_message(&session, "Sub finished.", true).await.unwrap();
    send_message_with_author(&session, "relay", "jarvis-1").await.unwrap();
    send_bare_command(&session, "/compact keep \"this\"").await.unwrap();
    cancel_turn(&map, "bytes-s").await.unwrap();

    let bytes = captured(&map, session, child, &out).await;
    let text = String::from_utf8(bytes).expect("utf-8 on the wire");
    let lines: Vec<&str> = text.split_inclusive('\n').collect();
    assert_eq!(lines.len(), 5, "one line per write: {text:?}");

    let meta = crate::types::chat::DAEMON_META_SENTINEL;
    let author_open = crate::types::chat::DAEMON_AUTHOR_SENTINEL_PREFIX;
    let author_close = crate::types::chat::DAEMON_AUTHOR_SENTINEL_SUFFIX;
    assert_eq!(lines[0], "{\"message\":{\"content\":\"hello\",\"role\":\"user\"},\"type\":\"user\"}\n", "a typed message");
    assert_eq!(
        lines[1],
        format!("{{\"message\":{{\"content\":\"{meta}Sub finished.\",\"role\":\"user\"}},\"type\":\"user\"}}\n"),
        "a daemon note leads with the meta sentinel"
    );
    assert_eq!(
        lines[2],
        format!("{{\"message\":{{\"content\":\"{author_open}jarvis-1{author_close}relay\",\"role\":\"user\"}},\"type\":\"user\"}}\n"),
        "a relay carries its author after the sentinel prefix"
    );
    assert_eq!(
        lines[3],
        "{\"message\":{\"content\":\"/compact keep \\\"this\\\"\",\"role\":\"user\"},\"type\":\"user\"}\n",
        "a bare command is the whole content: no sentinel, mention block or note"
    );
    let (head, tail) = ("{\"request\":{\"spare_background_tasks\":true,\"subtype\":\"interrupt\"},\"request_id\":\"interrupt-", "\",\"type\":\"control_request\"}\n");
    let id = lines[4].strip_prefix(head).and_then(|r| r.strip_suffix(tail)).unwrap_or_else(|| panic!("interrupt line: {:?}", lines[4]));
    assert_eq!(uuid::Uuid::parse_str(id).map(|u| u.to_string()).as_deref(), Ok(id), "the id is a hyphenated uuid");
}
