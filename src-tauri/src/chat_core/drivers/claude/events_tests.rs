//! The Claude driver's read half: framing, the trust menu, a read dropped mid-line, end of stream.

use super::events::ClaudeEvents;
use crate::chat_core::drivers::DriverEvents;
use crate::chat_core::event::CcpEvent;
use std::time::Duration;
use tokio::io::{duplex, AsyncWriteExt};

const STREAM: &str = r#"{"type":"stream_event","event":{"type":"message_start","message":{}}}"#;
const RESULT: &str = r#"{"type":"result","subtype":"success","is_error":false,"result":"done","timestamp":1}"#;

#[tokio::test]
async fn each_read_is_one_source_line_decoded() {
    let (mut tx, rx) = duplex(4096);
    let mut events = ClaudeEvents::new("ev-lines", rx);
    tx.write_all(format!("{STREAM}\n{RESULT}\n").as_bytes()).await.unwrap();

    let first = events.next_event().await.unwrap().expect("a line");
    assert!(first.events.iter().any(|e| matches!(e, CcpEvent::TurnStarted)), "{:?}", first.events);
    assert_eq!(first.line, format!("{STREAM}\n").as_bytes(), "the source line rides along for the idle log");
    assert!(!first.trust_prompt);

    let second = events.next_event().await.unwrap().expect("a second line");
    assert!(second.events.iter().any(|e| matches!(e, CcpEvent::TurnEnd(_))), "{:?}", second.events);
}

#[tokio::test]
async fn a_line_that_says_nothing_is_still_a_read() {
    let (mut tx, rx) = duplex(4096);
    let mut events = ClaudeEvents::new("ev-quiet", rx);
    tx.write_all(b"{\"type\":\"system\",\"subtype\":\"trailing_idle_frame\"}\n").await.unwrap();
    let got = events.next_event().await.unwrap().expect("the pump must see the child is alive");
    assert!(got.events.is_empty());
}

#[tokio::test]
async fn the_trust_menu_is_flagged_and_a_json_line_never_is() {
    let (mut tx, rx) = duplex(4096);
    let mut events = ClaudeEvents::new("ev-trust", rx);
    tx.write_all(b" > 1. Yes, I trust this folder\nEnter to confirm \xC2\xB7 Esc to cancel\n").await.unwrap();
    tx.write_all(b"{\"type\":\"result\",\"result\":\"Enter to confirm\"}\n").await.unwrap();

    assert!(!events.next_event().await.unwrap().unwrap().trust_prompt, "a menu line without the prompt text");
    let menu = events.next_event().await.unwrap().unwrap();
    assert!(menu.trust_prompt);
    assert!(menu.events.is_empty());
    assert!(!events.next_event().await.unwrap().unwrap().trust_prompt, "JSON that quotes the text is not the menu");
}

/// The pump selects the read against its delta flush timer, so a read dropped with half a line
/// buffered must hand that half back on the next call.
#[tokio::test]
async fn a_read_dropped_mid_line_loses_nothing() {
    let (mut tx, rx) = duplex(4096);
    let mut events = ClaudeEvents::new("ev-cancel", rx);
    let (head, tail) = RESULT.split_at(30);
    tx.write_all(head.as_bytes()).await.unwrap();

    let dropped = tokio::time::timeout(Duration::from_millis(50), events.next_event()).await;
    assert!(dropped.is_err(), "no newline yet, so the read is still waiting");

    tx.write_all(format!("{tail}\n").as_bytes()).await.unwrap();
    let got = events.next_event().await.unwrap().expect("the whole line");
    assert_eq!(got.line, format!("{RESULT}\n").as_bytes());
    assert!(got.events.iter().any(|e| matches!(e, CcpEvent::TurnEnd(_))));
}

#[tokio::test]
async fn the_end_of_the_stream_is_none() {
    let (mut tx, rx) = duplex(4096);
    let mut events = ClaudeEvents::new("ev-eof", rx);
    tx.write_all(format!("{RESULT}\n").as_bytes()).await.unwrap();
    drop(tx);
    assert!(events.next_event().await.unwrap().is_some());
    assert!(events.next_event().await.unwrap().is_none());
}
