//! The Claude driver's writes: exact bytes, the stamp's life around a write, the interrupt flag.
//! `daemon::lifecycle::stdin_byte_tests` pins the same lines through the real senders.

use super::driver::*;
use crate::chat_core::drivers::{Driver, Prompt};
use crate::daemon::provenance;
use std::io;
use std::pin::Pin;
use std::sync::Mutex as StdMutex;
use std::task::{Context, Poll};
use tokio::io::AsyncWrite;
use tokio::sync::Mutex;

/// Refuses every write, as a pipe to a dead child does.
struct DeadPipe;

impl AsyncWrite for DeadPipe {
    fn poll_write(self: Pin<&mut Self>, _: &mut Context<'_>, _: &[u8]) -> Poll<io::Result<usize>> {
        Poll::Ready(Err(io::Error::new(io::ErrorKind::BrokenPipe, "child gone")))
    }
    fn poll_flush(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<io::Result<()>> {
        Poll::Ready(Ok(()))
    }
    fn poll_shutdown(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<io::Result<()>> {
        Poll::Ready(Ok(()))
    }
}

#[derive(Default)]
struct Notes {
    log: StdMutex<Vec<String>>,
}

impl InterruptNotes for Notes {
    fn note(&self, request_id: &str) -> u64 {
        self.log.lock().unwrap().push(format!("note {request_id}"));
        7
    }
    fn withdraw(&self, token: u64) {
        self.log.lock().unwrap().push(format!("withdraw {token}"));
    }
}

fn prompt<'a>(clean: &'a str, wire: &'a str) -> Prompt<'a> {
    Prompt { clean, wire, is_meta: false, author: None }
}

#[test]
fn the_line_builders_write_these_exact_bytes() {
    assert_eq!(user_line("hi"), b"{\"message\":{\"content\":\"hi\",\"role\":\"user\"},\"type\":\"user\"}\n");
    assert_eq!(user_line("a \"q\"\nb"), b"{\"message\":{\"content\":\"a \\\"q\\\"\\nb\",\"role\":\"user\"},\"type\":\"user\"}\n");
    assert_eq!(bare_line("/compact x"), b"{\"message\":{\"content\":\"/compact x\",\"role\":\"user\"},\"type\":\"user\"}\n");
    assert_eq!(
        interrupt_line("interrupt-1"),
        b"{\"request\":{\"spare_background_tasks\":true,\"subtype\":\"interrupt\"},\"request_id\":\"interrupt-1\",\"type\":\"control_request\"}\n",
        "a Stop ends the turn and spares what runs in the background"
    );
    assert_eq!(TRUST_ANSWER, b"1\n");
}

#[test]
fn the_live_switch_lines_write_these_exact_bytes() {
    assert_eq!(
        set_model_line("set-model-1", "opus"),
        b"{\"request\":{\"model\":\"opus\",\"subtype\":\"set_model\"},\"request_id\":\"set-model-1\",\"type\":\"control_request\"}\n"
    );
    assert_eq!(
        set_effort_line("set-effort-1", "low"),
        b"{\"request\":{\"settings\":{\"effortLevel\":\"low\"},\"subtype\":\"apply_flag_settings\"},\"request_id\":\"set-effort-1\",\"type\":\"control_request\"}\n"
    );
}

#[test]
fn only_the_efforts_the_cli_takes_as_a_level_switch_in_place() {
    for ok in ["low", "medium", "high", "xhigh"] {
        assert!(live_effort_accepted(ok), "{ok}");
    }
    assert!(!live_effort_accepted("max"), "max is a launch flag only: it needs a respawn");
    assert!(!live_effort_accepted(""));
}

#[tokio::test]
async fn a_live_switch_writes_its_line_without_noting_an_interrupt() {
    let pipe = Mutex::new(Vec::<u8>::new());
    let notes = Notes::default();
    let d = ClaudeDriver::new("drv-switch", &pipe, &notes);
    d.set_model("sonnet").await.unwrap();
    d.set_effort("medium").await.unwrap();

    let written = String::from_utf8(pipe.lock().await.clone()).unwrap();
    let lines: Vec<&str> = written.split_inclusive('\n').collect();
    assert_eq!(lines.len(), 2, "{written:?}");
    assert!(lines[0].contains("\"subtype\":\"set_model\"") && lines[0].contains("\"model\":\"sonnet\"") && lines[0].contains("\"request_id\":\"set-model-"));
    assert!(lines[1].contains("\"effortLevel\":\"medium\"") && lines[1].contains("\"request_id\":\"set-effort-"));
    assert!(notes.log.lock().unwrap().is_empty(), "a switch is no interrupt: nothing waits for its ack");
}

#[tokio::test]
async fn a_live_switch_to_a_dead_child_is_an_error() {
    let dead = Mutex::new(DeadPipe);
    let notes = Notes::default();
    ClaudeDriver::new("drv-switch", &dead, &notes).set_model("opus").await.unwrap_err();
}

#[tokio::test]
async fn each_write_reaches_the_pipe_as_its_line_in_call_order() {
    let pipe = Mutex::new(Vec::<u8>::new());
    let notes = Notes::default();
    let d = ClaudeDriver::new("drv-order", &pipe, &notes);
    d.send_prompt(prompt("one", "wire one")).await.unwrap();
    d.send_bare("/compact two").await.unwrap();
    d.accept_trust_prompt().await.unwrap();
    d.interrupt().await.unwrap();

    let written = String::from_utf8(pipe.lock().await.clone()).unwrap();
    let mut lines = written.split_inclusive('\n');
    assert_eq!(lines.next().unwrap().as_bytes(), user_line("wire one"), "the wire text is written, not the clean text");
    assert_eq!(lines.next().unwrap().as_bytes(), bare_line("/compact two"));
    assert_eq!(lines.next().unwrap().as_bytes(), TRUST_ANSWER);
    let interrupt = lines.next().unwrap();
    assert!(interrupt.contains("\"subtype\":\"interrupt\"") && interrupt.contains("\"request_id\":\"interrupt-"));
    assert_eq!(lines.next(), None);
}

/// A write that fails never reached the CLI, so no hook will ask about its entry: the
/// entry goes, and Joe's announcement is back for whoever sends the words again.
#[tokio::test]
async fn a_failed_prompt_write_rolls_the_stamp_back_and_a_retry_finds_the_announcement() {
    let chat = "drv-rollback";
    provenance::announce(chat, "ship the footer", "ship the footer");
    let notes = Notes::default();

    let dead = Mutex::new(DeadPipe);
    let err = ClaudeDriver::new(chat, &dead, &notes).send_prompt(prompt("ship the footer", "ship the footer")).await.unwrap_err();
    assert_eq!(err.kind(), io::ErrorKind::BrokenPipe);
    assert_eq!(provenance::lookup(chat, "ship the footer").source, "unknown", "the dead entry is gone");

    let live = Mutex::new(Vec::<u8>::new());
    ClaudeDriver::new(chat, &live, &notes).send_prompt(prompt("ship the footer", "ship the footer")).await.unwrap();
    let v = provenance::lookup(chat, "ship the footer");
    assert_eq!((v.source, v.typed.as_str()), ("typed", "ship the footer"), "the announcement was put back, then taken by the retry");
}

#[tokio::test]
async fn a_failed_bare_write_leaves_no_ledger_entry_and_a_good_one_does() {
    let chat = "drv-bare-rollback";
    let notes = Notes::default();
    let dead = Mutex::new(DeadPipe);
    ClaudeDriver::new(chat, &dead, &notes).send_bare("/compact keep").await.unwrap_err();
    assert_eq!(provenance::lookup(chat, "/compact keep").source, "unknown");

    let live = Mutex::new(Vec::<u8>::new());
    ClaudeDriver::new(chat, &live, &notes).send_bare("/compact keep").await.unwrap();
    assert_eq!(provenance::lookup(chat, "/compact keep").source, "daemon", "a daemon command is program text, never Joe's");
}

/// The stamp is taken under the stdin lock: while another writer holds it, nothing is stamped.
#[tokio::test]
async fn the_stamp_waits_for_the_stdin_lock() {
    let chat = "drv-lock";
    let pipe = std::sync::Arc::new(Mutex::new(Vec::<u8>::new()));
    let notes = std::sync::Arc::new(Notes::default());
    provenance::announce(chat, "go", "go");
    let held = pipe.lock().await;
    let sender = {
        let (pipe, notes) = (pipe.clone(), notes.clone());
        tokio::spawn(async move { ClaudeDriver::new(chat, &pipe, &*notes).send_prompt(prompt("go", "go")).await })
    };
    tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    assert!(!sender.is_finished(), "the write is blocked on the lock");
    assert_eq!(provenance::lookup(chat, "go").source, "unknown", "nothing is stamped before the lock is held");
    drop(held);
    sender.await.unwrap().unwrap();
    assert_eq!(provenance::lookup(chat, "go").source, "typed");
}

/// The pump reads the CLI's answer concurrently, so the flag must exist before this call
/// even gets the stdin lock.
#[tokio::test]
async fn an_interrupt_is_flagged_before_it_takes_the_stdin_lock() {
    let pipe = std::sync::Arc::new(Mutex::new(Vec::<u8>::new()));
    let notes = std::sync::Arc::new(Notes::default());
    let held = pipe.lock().await;
    let sender = {
        let (pipe, notes) = (pipe.clone(), notes.clone());
        tokio::spawn(async move { ClaudeDriver::new("drv-int-lock", &pipe, &*notes).interrupt().await })
    };
    tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    assert!(!sender.is_finished(), "the write is blocked on the lock");
    assert_eq!(notes.log.lock().unwrap().len(), 1, "flagged while still waiting for the lock");
    drop(held);
    sender.await.unwrap().unwrap();
}

#[tokio::test]
async fn an_interrupt_is_flagged_before_its_write_and_withdrawn_when_the_write_fails() {
    let notes = Notes::default();
    let live = Mutex::new(Vec::<u8>::new());
    ClaudeDriver::new("drv-int", &live, &notes).interrupt().await.unwrap();
    {
        let log = notes.log.lock().unwrap();
        assert_eq!(log.len(), 1, "a good write keeps its flag: {log:?}");
        let id = log[0].strip_prefix("note ").unwrap();
        assert!(String::from_utf8(live.lock().await.clone()).unwrap().contains(id), "the flagged id is the written one");
    }

    let notes = Notes::default();
    let dead = Mutex::new(DeadPipe);
    ClaudeDriver::new("drv-int", &dead, &notes).interrupt().await.unwrap_err();
    let log = notes.log.lock().unwrap();
    assert_eq!(log.len(), 2, "{log:?}");
    assert!(log[0].starts_with("note interrupt-") && log[1] == "withdraw 7", "{log:?}");
}
