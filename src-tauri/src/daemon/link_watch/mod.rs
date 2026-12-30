//! The phone-vanished tracker (design: `.for_bepy/phone-disconnects/diagnosis.md` 3.1).
//!
//! When a phone's `/1` session goes silent or loses its connection, an incident opens and
//! the PC samples its own network (gateway round trip and loss, home relay and its
//! connect time, adapter bytes per second; once per incident the gateway, the adapters'
//! link speed and any running backup tool, read when the first incident opens) every 5 s, every 30 s after two minutes, for
//! up to ten minutes. When the phone is back the incident closes, and once the phone's
//! own journal lines for the gap have arrived it gets a verdict (`pc_network`,
//! `pc_relay`, `phone_network`, `phone_hidden`, `pc_off`, `unknown`). Records go to
//! `<data_dir>/phone-link/pc-watch.jsonl` (see [`store`]), one line per close to
//! `daemon.log` as `[link-watch] ...`, and the daemon's start and exit leave `pc_on` and
//! `pc_off` marks. Nothing is sampled while no incident is open: the watch then only
//! wakes every 30 s to notice a PC that slept.
//!
//! Hooks: `link_session::registry` reports its sessions every 250 ms
//! ([`observe_sessions`]), `iroh_tunnel` hands over the bound endpoint ([`set_endpoint`])
//! and each `/1` close reason ([`connection_closed`]), `report_link_journal` passes the
//! phone's lines ([`phone_lines`]), and `boot` calls [`stop`] on exit.
//!
//! The remote server times every request through [`time_request`] (see [`requests`]);
//! the watch writes those counters as one `req_minute` record per minute that saw
//! requests, naming the incidents open meanwhile, to `pc-requests.jsonl` beside the
//! incidents' file, and each `sample` carries the requests in flight and the oldest
//! one's wait.

mod counters;
mod incident;
mod probes;
mod requests;
mod store;

#[cfg(test)]
mod tests;

pub use incident::SessionView;
pub use requests::{tag_device, tag_method, time_request, timer as request_timer, ReqTimer};

use incident::Tracker;
use probes::{Clock, Probes};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::time::Duration;
use store::Store;

pub(crate) struct Watch {
    tracker: Mutex<Tracker>,
    probes: Arc<dyn Probes>,
    clock: Arc<dyn Clock>,
    store: Store,
    /// `req_minute` records, kept apart from the incidents (see [`store`]).
    req_store: Store,
    reqs: Arc<ReqTimer>,
    wake: tokio::sync::Notify,
    write_lock: Mutex<()>,
    stopped: AtomicBool,
}

impl Watch {
    fn new(store: Store, probes: Arc<dyn Probes>, clock: Arc<dyn Clock>, reqs: Arc<ReqTimer>) -> Self {
        Self {
            tracker: Mutex::new(Tracker::default()),
            probes,
            clock,
            req_store: store.requests(),
            store,
            reqs,
            wake: tokio::sync::Notify::new(),
            write_lock: Mutex::new(()),
            stopped: AtomicBool::new(false),
        }
    }

    fn lock(&self) -> MutexGuard<'_, Tracker> {
        self.tracker.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The `pc_on` mark: how long since the last record, and whether the daemon left
    /// through its normal exit (a `pc_off` last) or was cut off (power loss, a kill).
    fn mark_start(&self) {
        let now = self.clock.now_ms();
        let last = self.store.last_record();
        let last_at = last.as_ref().and_then(|r| r.get("at")).and_then(|v| v.as_u64());
        let clean = last.as_ref().is_some_and(|r| r.get("t").and_then(|v| v.as_str()) == Some("pc_off"));
        let rec = serde_json::json!({
            "t": "pc_on",
            "at": now,
            "clean": clean,
            "last_at": last_at,
            "after_ms": last_at.map(|t| now.saturating_sub(t)),
        });
        self.write(&[rec]);
    }

    /// One pass: notice a sleep, read the context and a sample when due, close what
    /// timed out, write what came out. Returns how long to sleep before the next pass.
    async fn step(&self) -> Duration {
        let now = self.clock.now_ms();
        let (want_ctx, want_sample) = {
            let mut t = self.lock();
            t.begin_step(now);
            t.expire(now);
            (t.wants_context(now), t.sample_due(now))
        };
        if want_ctx {
            let ctx = self.probes.context().await;
            self.lock().set_context(self.clock.now_ms(), ctx);
        }
        if want_sample {
            let gateway = self.lock().gateway();
            let mut s = self.probes.sample(gateway).await;
            let (n, oldest) = self.reqs.in_flight();
            s.req_in_flight = Some(n);
            s.req_oldest_ms = oldest;
            self.lock().add_sample(self.clock.now_ms(), &s);
        }
        let now = self.clock.now_ms();
        let (wait, minute) = {
            let mut t = self.lock();
            t.expire(now);
            self.reqs.note_incidents(&t.open_ids());
            let minute = self.reqs.roll(now, false);
            (t.next_wake(now, self.reqs.due_in(now)), minute)
        };
        self.flush(false, minute);
        Duration::from_millis(wait)
    }

    /// Drains and writes under `write_lock`, so two flushes never interleave and none
    /// lands after the `pc_off` mark: once stopped, only `stop`'s own flush writes
    /// incident records. `minute` is the request counters' record, for their own file:
    /// written even after the stop, since a pass that rolled it before `stop` ran holds
    /// the only copy (so that file's lines can be out of time order; each has its own
    /// `from` and `at`).
    fn flush(&self, last: bool, minute: Option<serde_json::Value>) {
        let _w = self.write_lock.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(rec) = minute {
            Self::write_to(&self.req_store, &[rec]);
        }
        if self.stopped() && !last {
            return;
        }
        let (records, lines) = self.lock().drain();
        for l in lines {
            log::info!("{l}");
        }
        self.write(&records);
    }

    fn stopped(&self) -> bool {
        self.stopped.load(Ordering::SeqCst)
    }

    fn write(&self, records: &[serde_json::Value]) {
        Self::write_to(&self.store, records);
    }

    fn write_to(store: &Store, records: &[serde_json::Value]) {
        if let Err(e) = store.append(records) {
            log::warn!("link watch: could not write {}: {e}", store.path().display());
        }
    }

    fn observe(&self, views: &[SessionView]) {
        // The tunnel closing after `stop` detaches every session: not a vanish.
        if self.stopped() {
            return;
        }
        let changed = self.lock().observe(self.clock.now_ms(), views);
        if changed {
            self.wake.notify_one();
        }
    }

    fn stop(&self, reason: &str) {
        self.stopped.store(true, Ordering::SeqCst);
        let now = self.clock.now_ms();
        // The partial minute is written too.
        let minute = self.reqs.roll(now, true);
        self.lock().shutdown(now, reason);
        self.flush(true, minute);
        self.wake.notify_one();
    }
}

static WATCH: OnceLock<Arc<Watch>> = OnceLock::new();
static RELAY_TASK: Mutex<Option<tokio::task::JoinHandle<()>>> = Mutex::new(None);

/// Starts the watch (once per process) and writes the `pc_on` mark. Needs a tokio runtime.
pub fn start(data_dir: &Path) {
    let reqs = requests::timer();
    let watch = Arc::new(Watch::new(
        Store::new(data_dir),
        Arc::new(probes::RealProbes::default()),
        Arc::new(probes::SystemClock),
        reqs.clone(),
    ));
    if WATCH.set(watch.clone()).is_err() {
        return;
    }
    reqs.enable();
    watch.mark_start();
    tokio::spawn(async move {
        while !watch.stopped() {
            let wait = watch.step().await;
            tokio::select! {
                _ = tokio::time::sleep(wait) => {}
                _ = watch.wake.notified() => {}
            }
        }
    });
}

/// The session driver's view of its sessions. A no-op until [`start`] ran.
pub fn observe_sessions(views: &[SessionView]) {
    if let Some(w) = WATCH.get() {
        w.observe(views);
    }
}

/// A `/1` connection closed, with QUIC's reason (`timed out`, a peer close ...).
pub fn connection_closed(reason: &str) {
    if let Some(w) = WATCH.get() {
        w.lock().connection_closed(w.clock.now_ms(), reason);
    }
}

/// The lines `report_link_journal` accepted from `device`, without the daemon's prefix.
pub fn phone_lines<'a>(device: &str, lines: impl IntoIterator<Item = &'a str>) {
    if let Some(w) = WATCH.get() {
        let mut t = w.lock();
        for l in lines {
            t.phone_line(device, l);
        }
    }
}

/// The tunnel bound (`Some`) or closed (`None`) its endpoint. Follows the endpoint's
/// home relay with iroh's own watcher, which wakes only when the relay state changes.
pub fn set_endpoint(ep: Option<iroh::Endpoint>) {
    probes::set_endpoint(ep.clone());
    let mut task = RELAY_TASK.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(t) = task.take() {
        t.abort();
    }
    let (Some(ep), Some(w)) = (ep, WATCH.get().cloned()) else { return };
    *task = Some(tokio::spawn(async move {
        use iroh::Watcher as _;
        let mut status = ep.home_relay_status();
        let mut value = status.get();
        let mut had_home = false;
        loop {
            let connected: Vec<bool> = value.iter().map(|s| s.is_connected()).collect();
            if let Some(connected) = relay_connected(&mut had_home, &connected) {
                w.lock().relay_status(w.clock.now_ms(), connected);
            }
            value = match status.updated().await {
                Ok(v) => v,
                Err(_) => return,
            };
        }
    }));
}

/// What an update of iroh's `home_relay_status` says about the relay, `None` for nothing
/// yet. A relay connection that drops keeps its entry (iroh 1.0.3 `relay/actor.rs`
/// `set_status` with `Disconnected`), but a net report that finds no reachable relay
/// clears the home relay (`on_network_change`: `my_relay.clear()`), which reads as an
/// empty list. That empty list is a lost relay once a home relay was known; before the
/// first pick it is just startup.
fn relay_connected(had_home: &mut bool, entries: &[bool]) -> Option<bool> {
    if entries.is_empty() {
        return had_home.then_some(false);
    }
    *had_home = true;
    Some(entries.iter().any(|c| *c))
}

/// The daemon's normal exit: open incidents end as `pc_off` and the `pc_off` mark is
/// written, synchronously, before the tunnel closes.
pub fn stop(reason: &str) {
    if let Some(w) = WATCH.get() {
        w.stop(reason);
    }
}
