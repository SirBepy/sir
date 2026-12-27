//! The daemon's one session [`Server`] and the task that drives it.
//!
//! Every accepted `/1` connection is handed to [`Host::serve`]; the driver owns the
//! engine, so no lock guards session state and every state machine runs on one task.
//! It sleeps while there is nothing to hold (no connection and no session) and polls
//! on a short tick otherwise, plus whenever a stream task deposits or frees bytes.

use std::sync::Arc;
use std::time::{Duration, Instant};

use ::link_session::carrier::{CloseReason, Entropy};
use ::link_session::server::{Server, ServerConfig};
use ::link_session_iroh::{IrohCarrier, CODE_NO_CONTROL};
use iroh::endpoint::Connection;
use rand::RngCore;
use tokio::sync::{mpsc, Notify};

use super::splice::TcpUpstream;

/// How often the engine runs with no wake: timers (grace, acks, dead peer) need it.
const TICK: Duration = Duration::from_millis(25);
/// Polls per wake before the driver yields to other tasks.
const POLLS_PER_TURN: usize = 64;
/// How often the driver re-reads the kill switch while it holds a connection or session.
const ENABLED_CHECK_MS: u64 = 250;
/// How often the sessions are reported to the phone-vanished tracker.
const OBSERVE_MS: u64 = 250;

/// The Settings kill switch (`phone_link_session`), read live.
type Enabled = Box<dyn Fn() -> bool + Send>;

/// OS randomness for tokens and session ids (design 3.4: the token is a capability).
struct OsEntropy;

impl Entropy for OsEntropy {
    fn fill(&mut self, out: &mut [u8]) {
        rand::rngs::OsRng.fill_bytes(out);
    }
}

type Engine = Server<IrohCarrier, TcpUpstream, OsEntropy>;

pub struct Host {
    tx: mpsc::UnboundedSender<IrohCarrier>,
    wake: Arc<Notify>,
}

impl Host {
    /// Starts the driver. Needs a tokio runtime. `target_port` is the remote server's
    /// loopback port (always 27183 in production; tests pass an ephemeral one). `enabled`
    /// is the kill switch: the accept path refuses a new `/1` connection while it is off,
    /// and the driver ends every connection and session it already holds once it turns off.
    pub fn start(target_port: u16, enabled: impl Fn() -> bool + Send + 'static) -> Arc<Host> {
        Self::start_with(target_port, ServerConfig::default(), enabled)
    }

    pub fn start_with(target_port: u16, cfg: ServerConfig, enabled: impl Fn() -> bool + Send + 'static) -> Arc<Host> {
        let (tx, rx) = mpsc::unbounded_channel();
        let wake = Arc::new(Notify::new());
        let server = Server::new(cfg, TcpUpstream::new(target_port, wake.clone()), OsEntropy);
        tokio::spawn(drive(server, rx, wake.clone(), Box::new(enabled)));
        Arc::new(Host { tx, wake })
    }

    /// Takes an accepted `/1` connection: waits for its control stream (the phone's
    /// `Hello` opens it) and hands it to the engine, which serves nothing until the
    /// `Hello` is accepted. A connection with no control stream is closed.
    pub async fn serve(&self, conn: Connection) {
        match IrohCarrier::accept(conn.clone(), self.wake.clone()).await {
            Ok(carrier) => {
                let _ = self.tx.send(carrier);
                self.wake.notify_one();
            }
            Err(e) => {
                log::debug!("iroh tunnel: /1 connection without a control stream: {e}");
                conn.close(iroh::endpoint::VarInt::from_u32(CODE_NO_CONTROL), b"no control stream");
            }
        }
    }
}

async fn drive(mut server: Engine, mut rx: mpsc::UnboundedReceiver<IrohCarrier>, wake: Arc<Notify>, enabled: Enabled) {
    let t0 = Instant::now();
    let now = || t0.elapsed().as_millis() as u64;
    let mut checked_at = 0;
    let mut observed_at = 0;
    loop {
        let busy = server.connection_count() > 0 || server.session_count() > 0;
        tokio::select! {
            c = rx.recv() => match c {
                Some(c) => {
                    server.add_connection(c, now());
                }
                // The host was dropped: the daemon is shutting down.
                None => break,
            },
            _ = wake.notified() => {}
            _ = tokio::time::sleep(TICK), if busy => {}
        }
        while let Ok(c) = rx.try_recv() {
            server.add_connection(c, now());
        }
        // The accept path reads the switch once per connection; a connection or session
        // already here must not outlive it. Only read while something is held: with
        // nothing held the driver sleeps, and the next accept reads the switch itself.
        if server.connection_count() > 0 || server.session_count() > 0 {
            let t = now();
            if t.saturating_sub(checked_at) >= ENABLED_CHECK_MS {
                checked_at = t;
                if !enabled() {
                    log::info!(
                        "link session: phone_link_session turned off, closing {} connection(s) and {} session(s)",
                        server.connection_count(),
                        server.session_count()
                    );
                    server.shutdown(CloseReason::Disabled, t);
                }
            }
        }
        for _ in 0..POLLS_PER_TURN {
            if !server.poll(now()) {
                break;
            }
        }
        let t = now();
        if t.saturating_sub(observed_at) >= OBSERVE_MS {
            observed_at = t;
            crate::daemon::link_watch::observe_sessions(&session_views(&server, t));
        }
        tokio::task::yield_now().await;
    }
}

/// The device every APK before the per-install id named itself: it says nothing about
/// which phone it is.
const LEGACY_DEVICE: &str = "android";

/// What the phone-vanished tracker (`daemon::link_watch`) needs of each session.
fn session_views(server: &Engine, now: u64) -> Vec<crate::daemon::link_watch::SessionView> {
    server
        .session_ids()
        .into_iter()
        .map(|id| crate::daemon::link_watch::SessionView {
            attached: server.attached_conn(&id).is_some(),
            quiet_ms: server.attached_quiet_ms(&id, now),
            streams: server.stream_ids(&id).len(),
            device: server.session_device(&id).filter(|d| *d != LEGACY_DEVICE).map(str::to_string),
            id,
        })
        .collect()
}
