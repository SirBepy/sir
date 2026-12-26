//! `Client::next_deadline`: the phone's link task sleeps until it instead of polling on a
//! fixed 25 ms tick (`android/src-tauri/src/iroh_tunnel/session.rs`). The chat-list stream
//! is open the whole time the app runs, so a fixed tick woke the phone's CPU about 2,400
//! times a minute (.for_bepy/phone-heat/diagnosis.md). These tests drive the client only
//! at the moments it names and check that nothing it does on a clock is missed.

mod common;

use common::Rig;
use link_session::engine::{ACK_DELAY_MS, PING_EVERY_MS, REATTACH_RETRY_MS};

const MINUTE: u64 = 60_000;

/// Polls at each deadline the client names until `until`; returns how many times it woke.
fn sleep_through(rig: &mut Rig, until: u64) -> u32 {
    let mut wakes = 0;
    while let Some(at) = rig.client.next_deadline() {
        assert!(at > rig.now, "a deadline at or before now ({at} <= {}) would spin the driver", rig.now);
        if at > until {
            break;
        }
        rig.now = at;
        rig.settle();
        wakes += 1;
    }
    rig.now = until;
    rig.settle();
    wakes
}

/// The phone-heat case: one stream open and idle for a minute. The old tick woke the task
/// 2,400 times; the deadline wakes it for the session pings only.
#[test]
fn one_idle_stream_wakes_the_driver_under_30_times_a_minute() {
    let mut rig = Rig::new();
    rig.connect();
    let (sid, phone) = rig.open();
    phone.push_input(b"GET /api/chats/stream HTTP/1.1\r\n\r\n");
    rig.settle();
    let session = rig.session();
    let start = rig.now;
    let old_tick_wakes = MINUTE / 25;

    let wakes = sleep_through(&mut rig, start + MINUTE);

    assert!(wakes < 30, "{wakes} wakes in a minute, the 25 ms tick made {old_tick_wakes}");
    assert_eq!(u64::from(wakes), MINUTE / PING_EVERY_MS, "one wake per ping");
    assert_eq!(rig.client.stream_ids(), vec![sid], "the stream is still open");
    let quiet = rig.server.attached_quiet_ms(&session, rig.now).expect("still attached");
    assert!(quiet <= PING_EVERY_MS, "the pings still reach the PC: quiet {quiet} ms");
}

/// A held-back `Ack` is a deadline of its own: the bytes the PC sent are acknowledged
/// `ACK_DELAY_MS` later, not at the next ping.
#[test]
fn a_held_back_ack_is_the_next_deadline() {
    let mut rig = Rig::new();
    rig.connect();
    let (sid, phone) = rig.open();
    phone.push_input(b"GET /x HTTP/1.1\r\n\r\n");
    rig.settle();
    let pc = rig.pc_sock(sid);
    pc.push_input(b"a short answer, far below the bytes that send an ack at once");
    rig.settle();
    assert!(!phone.output().is_empty(), "the answer reached the page");
    let delivered_at = rig.now;
    assert_eq!(rig.client.next_deadline(), Some(delivered_at + ACK_DELAY_MS));

    rig.now = delivered_at + ACK_DELAY_MS;
    rig.settle();
    // Sent: the pacer holds nothing more, so the next deadline is the ping again.
    let next = rig.client.next_deadline().expect("the ping");
    assert!(next > delivered_at + ACK_DELAY_MS && next <= delivered_at + PING_EVERY_MS, "{next}");
}

/// A stream whose data stream could not be opened is attached again at its deadline.
#[test]
fn a_refused_data_stream_is_retried_at_its_deadline() {
    let mut rig = Rig::new();
    let h = rig.connect();
    h.refuse_opens(true);
    let opened_at = rig.now;
    let (sid, phone) = rig.open();
    assert_eq!(rig.client.next_deadline(), Some(opened_at + REATTACH_RETRY_MS));

    h.refuse_opens(false);
    sleep_through(&mut rig, opened_at + REATTACH_RETRY_MS);
    phone.push_input(b"GET /x HTTP/1.1\r\n\r\n");
    rig.settle();
    assert_eq!(rig.pc_sock(sid).output(), b"GET /x HTTP/1.1\r\n\r\n", "the retry attached the stream");
}

/// Nothing is due on a clock while no connection is attached: the link task's own
/// timers (redial, idle close) are the only ones left.
#[test]
fn a_detached_client_names_no_deadline() {
    let mut rig = Rig::new();
    let h = rig.connect();
    rig.open();
    rig.settle();
    h.tear();
    rig.settle();
    assert_eq!(rig.client.next_deadline(), None);
}
