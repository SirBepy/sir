//! The long grace and its memory cap (pc-1867, docs/architecture/bridge-v2-design.md
//! section 3.4): a phone that is away for half an hour resumes the same session, and what
//! the PC keeps for phones that are away stays bounded.

mod common;

use common::{bytes, Rig};
use link_session::carrier::mem::Dir;
use link_session::client::{ClientConfig, ClientEvent, ClientState};
use link_session::server::ServerConfig;
use link_session::wire::{RefuseReason, ResetReason};
use link_session::{DETACHED_GRACE_S, DETACHED_RING_BUDGET};

const MINUTE: u64 = 60_000;

/// Why the grace is 30 minutes: the 2026-12-12 soak lost 289 resumes to an app hidden
/// longer than 120 s. A phone back after 25 minutes resumes the SAME session and the bytes
/// it had not read arrive once.
#[test]
fn a_session_detached_for_25_minutes_resumes_with_its_streams() {
    let mut rig = Rig::new();
    let h = rig.connect();
    let (sid, phone) = rig.open();
    phone.push_input(b"GET /x");
    rig.settle();
    let pc = rig.pc_sock(sid);
    let session = rig.session();
    h.set_deaf(Dir::PcToPhone, true);
    pc.push_input(&bytes(7, 600));
    rig.advance(100);
    h.tear();
    rig.settle();

    rig.advance(25 * MINUTE);
    assert_eq!(rig.server.session_count(), 1, "kept for 25 minutes");
    assert!(!pc.is_closed(), "its TCP socket is still open");

    rig.client.drain_events();
    rig.connect();
    let events = rig.client.drain_events();
    assert!(events.contains(&ClientEvent::Attached { resumed: true }), "{events:?}");
    assert_eq!(rig.session(), session, "the same session");
    assert_eq!(rig.client.stream_ids(), vec![sid]);
    rig.advance(300);
    assert_eq!(phone.output(), bytes(7, 600), "the reply arrived once, whole");
}

/// The other end of the bound: past 30 minutes the session is gone, and the phone's
/// resume is a refused one that ends in a fresh session (the quiet fresh start).
#[test]
fn the_session_is_gone_after_the_grace_and_the_resume_is_refused() {
    assert_eq!(DETACHED_GRACE_S, 30 * 60, "the grace is half an hour");
    let mut rig = Rig::new();
    let h = rig.connect();
    let (sid, phone) = rig.open();
    phone.push_input(b"x");
    rig.settle();
    h.tear();
    rig.settle();

    rig.advance(30 * MINUTE - 1_000);
    assert_eq!(rig.server.session_count(), 1);
    rig.advance(1_000);
    assert_eq!(rig.server.session_count(), 0);

    rig.client.drain_events();
    rig.dial();
    rig.settle();
    let events = rig.client.drain_events();
    assert!(events.contains(&ClientEvent::Refused(RefuseReason::Unknown)), "{events:?}");
    assert!(events.contains(&ClientEvent::StreamReset { sid, reason: ResetReason::Refused }));
    assert_eq!(rig.client.state(), ClientState::Idle);
}

/// Without a cap on detached sessions, a 30 minute grace would let phones that never
/// come back keep every ring they filled. With two sessions of 40 KiB each and a 64 KiB
/// budget the one detached longest goes, the newer one stays resumable.
#[test]
fn detached_sessions_beyond_the_ring_budget_drop_the_oldest() {
    let server = ServerConfig {
        detached_ring_budget: 64 * 1024,
        ..ServerConfig::default()
    };
    let mut rig = Rig::with(ClientConfig::new("pixel"), server);
    let (mut older, older_session, _) = common::Raw::fresh_session(&mut rig);
    older.attach(1, true, 0, b"x");
    rig.server.poll(rig.now);
    let older_sock = rig.pc_sock(1);
    older_sock.push_input(&bytes(1, 40 * 1024));
    rig.server.poll(rig.now);
    rig.advance(10);
    older.handle.tear();
    rig.server.poll(rig.now);
    rig.advance(1_000);

    let (mut newer, newer_session, _) = common::Raw::fresh_session(&mut rig);
    newer.attach(2, true, 0, b"x");
    rig.server.poll(rig.now);
    let newer_sock = rig.pc_sock(2);
    newer_sock.push_input(&bytes(2, 40 * 1024));
    rig.server.poll(rig.now);
    rig.advance(10);
    assert_eq!(rig.server.session_count(), 2, "both attached: the budget is for detached sessions only");
    newer.handle.tear();
    rig.server.poll(rig.now);
    rig.advance(10);

    assert!(rig.server.session_ids().contains(&newer_session), "the newer detach is kept");
    assert!(!rig.server.session_ids().contains(&older_session), "the older detach was dropped for the budget");
    assert!(older_sock.is_closed(), "its TCP socket closed with it");
    assert!(!newer_sock.is_closed());
}

/// The default budget is what the design states (docs: 32 MiB across detached sessions).
#[test]
fn the_default_detached_budget_is_32_mib() {
    assert_eq!(DETACHED_RING_BUDGET, 32 * 1024 * 1024);
    assert_eq!(ServerConfig::default().detached_ring_budget, DETACHED_RING_BUDGET);
}
