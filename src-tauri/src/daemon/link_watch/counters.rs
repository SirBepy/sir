//! Per-minute counters of the requests the phone makes on the remote server (design
//! section 3.2 of `.for_bepy/phone-disconnects/diagnosis.md`). Pure: the caller passes
//! wall-clock milliseconds for the window and an `Instant` for in-flight ages, so tests
//! drive it without a server. Nothing here touches the disk: the watch takes one
//! `req_minute` record out per minute that saw requests ([`ReqCounters::roll`]).

use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::time::Instant;

/// One window of counters, written as one `req_minute` record.
pub const WINDOW_MS: u64 = 60_000;
/// A request that waited this long is also one `[remote-req]` line in `daemon.log`.
pub const SLOW_MS: u32 = 1_000;
/// Waits kept per method per window for its percentiles; past it the count, the maximum
/// and the bytes still add up. A phone makes a few hundred requests a minute at most.
const WAITS_MAX: usize = 1_024;
/// Methods per window; the rest fold into `other`. Labels come from the route table and
/// the RPC allowlist, so this is only a bound against a label nobody planned.
const KEYS_MAX: usize = 128;
/// Incident ids linked to one window.
const INCIDENTS_MAX: usize = 16;

/// How one request ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Outcome {
    /// The handler answered with this status.
    Status(u16),
    /// The request was dropped before the handler answered (the client or the tunnel
    /// gave up, so hyper cancelled it).
    Dropped,
}

/// One finished request.
#[derive(Clone, Debug)]
pub struct Done {
    /// `phone`, or `anon` for a request no token was checked for (static files, the
    /// pairing route, a refused token).
    pub kind: &'static str,
    /// The RPC name for `/api/rpc`, else the route pattern or a static-file class.
    pub method: String,
    pub outcome: Outcome,
    /// Server time from the request's arrival to the handler's answer (its head).
    /// Includes reading the request body, which the handler does: a big upload over a
    /// slow uplink is part link time (see `up_bytes`).
    pub ms: u32,
    /// The request's `Content-Length`, when it has one.
    pub up_bytes: Option<u64>,
    /// Body bytes sent, when the body's size is known up front.
    pub bytes: Option<u64>,
    pub gzip: bool,
}

#[derive(Default)]
struct MethodStats {
    n: u32,
    ok: u32,
    err4: u32,
    err5: u32,
    dropped: u32,
    slow: u32,
    gzip: u32,
    up_bytes: u64,
    bytes: u64,
    max_ms: u32,
    waits: Vec<u32>,
}

#[derive(Default)]
pub struct ReqCounters {
    /// Start of the window being counted; set by the first `roll`.
    from: Option<u64>,
    methods: BTreeMap<(&'static str, String), MethodStats>,
    incidents: BTreeSet<String>,
    in_flight: HashMap<u64, Instant>,
    /// The most requests in flight at once during the window.
    peak_in_flight: u32,
}

impl ReqCounters {
    /// A request reached the server (any request: in-flight load is the daemon's, so a
    /// peer machine's requests count here even though `finish` leaves them out).
    pub fn start(&mut self, id: u64, at: Instant) {
        self.in_flight.insert(id, at);
        self.peak_in_flight = self.peak_in_flight.max(self.in_flight.len() as u32);
    }

    /// The request `id` ended; `done` is `None` for a request the counters leave out.
    pub fn finish(&mut self, id: u64, done: Option<&Done>) {
        self.in_flight.remove(&id);
        let Some(d) = done else { return };
        let key = (d.kind, d.method.clone());
        let key = if self.methods.contains_key(&key) || self.methods.len() < KEYS_MAX { key } else { (d.kind, "other".to_string()) };
        let m = self.methods.entry(key).or_default();
        m.n += 1;
        match d.outcome {
            Outcome::Status(s) if s >= 500 => m.err5 += 1,
            Outcome::Status(s) if s >= 400 => m.err4 += 1,
            Outcome::Status(_) => m.ok += 1,
            Outcome::Dropped => m.dropped += 1,
        }
        if d.ms >= SLOW_MS {
            m.slow += 1;
        }
        if d.gzip {
            m.gzip += 1;
        }
        m.up_bytes += d.up_bytes.unwrap_or(0);
        m.bytes += d.bytes.unwrap_or(0);
        m.max_ms = m.max_ms.max(d.ms);
        if m.waits.len() < WAITS_MAX {
            m.waits.push(d.ms);
        }
    }

    /// Requests in flight now, and how long the oldest of them has waited.
    pub fn in_flight(&self, now: Instant) -> (u32, Option<u64>) {
        let oldest = self.in_flight.values().map(|t| now.saturating_duration_since(*t).as_millis() as u64).max();
        (self.in_flight.len() as u32, oldest)
    }

    /// Links the window to incidents open while it runs.
    pub fn note_incidents(&mut self, ids: &[String]) {
        for id in ids {
            if self.incidents.len() < INCIDENTS_MAX {
                self.incidents.insert(id.clone());
            }
        }
    }

    /// Milliseconds until the window is due, `None` before the first `roll`. An empty
    /// window is due too, so a request that lands late in it is still written on time.
    pub fn due_in(&self, now: u64) -> Option<u64> {
        self.from.map(|f| (f + WINDOW_MS).saturating_sub(now))
    }

    /// Ends the window once it ran `WINDOW_MS` (or at once with `force`, the daemon's
    /// exit) and returns its record; a window that saw no request returns nothing and
    /// simply starts again.
    pub fn roll(&mut self, now: u64, force: bool) -> Option<Value> {
        let Some(from) = self.from else {
            self.from = Some(now);
            return None;
        };
        if !force && now < from + WINDOW_MS {
            return None;
        }
        self.from = Some(now);
        let peak = std::mem::replace(&mut self.peak_in_flight, self.in_flight.len() as u32);
        let incidents: Vec<String> = std::mem::take(&mut self.incidents).into_iter().collect();
        let methods = std::mem::take(&mut self.methods);
        if methods.is_empty() {
            return None;
        }
        let rows: Vec<Value> = methods
            .into_iter()
            .map(|((kind, method), mut m)| {
                m.waits.sort_unstable();
                json!({
                    "kind": kind,
                    "method": method,
                    "n": m.n,
                    "ok": m.ok,
                    "err4": m.err4,
                    "err5": m.err5,
                    "dropped": m.dropped,
                    "slow": m.slow,
                    "p50_ms": percentile(&m.waits, 50),
                    "p95_ms": percentile(&m.waits, 95),
                    "max_ms": m.max_ms,
                    "up_bytes": m.up_bytes,
                    "bytes": m.bytes,
                    "gzip": m.gzip,
                })
            })
            .collect();
        Some(json!({
            "t": "req_minute",
            "at": now,
            "from": from,
            "incidents": incidents,
            "peak_in_flight": peak,
            "methods": rows,
        }))
    }
}

/// Nearest-rank percentile of sorted waits.
fn percentile(sorted: &[u32], p: usize) -> Option<u32> {
    if sorted.is_empty() {
        return None;
    }
    let rank = (sorted.len() * p).div_ceil(100).max(1);
    Some(sorted[rank - 1])
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    const T0: u64 = 1_766_710_000_000;

    fn done(method: &str, outcome: Outcome, ms: u32) -> Done {
        Done { kind: "phone", method: method.into(), outcome, ms, up_bytes: Some(10), bytes: Some(100), gzip: false }
    }

    fn run(c: &mut ReqCounters, id: u64, d: &Done) {
        c.start(id, Instant::now());
        c.finish(id, Some(d));
    }

    #[test]
    fn a_minute_of_requests_is_one_record_with_counts_percentiles_and_bytes() {
        let mut c = ReqCounters::default();
        assert!(c.roll(T0, false).is_none(), "the first roll only starts the window");
        for (i, ms) in (1..=20).enumerate() {
            run(&mut c, i as u64, &done("list_instances", Outcome::Status(200), ms * 10));
        }
        run(&mut c, 100, &Done { gzip: true, bytes: Some(5_000), ..done("load_history_page", Outcome::Status(200), 1_500) });
        run(&mut c, 101, &done("load_history_page", Outcome::Status(500), 30));
        run(&mut c, 102, &done("load_history_page", Outcome::Dropped, 35_000));
        run(&mut c, 103, &done("/api/sessions/:id/send", Outcome::Status(404), 3));
        assert!(c.roll(T0 + WINDOW_MS - 1, false).is_none(), "not due before a minute");
        let rec = c.roll(T0 + WINDOW_MS, false).expect("a minute with requests is written");
        assert_eq!(rec["t"], "req_minute");
        assert_eq!(rec["from"], T0);
        let rows = rec["methods"].as_array().unwrap();
        let row = |m: &str| rows.iter().find(|r| r["method"] == m).unwrap().clone();
        let li = row("list_instances");
        assert_eq!(li["n"], 20);
        assert_eq!(li["ok"], 20);
        assert_eq!(li["p50_ms"], 100);
        assert_eq!(li["p95_ms"], 190);
        assert_eq!(li["max_ms"], 200);
        assert_eq!(li["bytes"], 2_000);
        assert_eq!(li["up_bytes"], 200);
        let h = row("load_history_page");
        assert_eq!((h["n"].clone(), h["ok"].clone(), h["err5"].clone(), h["dropped"].clone()), (3.into(), 1.into(), 1.into(), 1.into()));
        assert_eq!(h["slow"], 2, "1.5 s and the dropped 35 s wait are both slow");
        assert_eq!(h["gzip"], 1);
        assert_eq!(h["max_ms"], 35_000);
        assert_eq!(row("/api/sessions/:id/send")["err4"], 1);
        assert!(c.roll(T0 + 2 * WINDOW_MS, false).is_none(), "the counters start over after a record");
    }

    #[test]
    fn a_minute_with_no_request_writes_nothing_and_the_next_is_due_a_minute_later() {
        let mut c = ReqCounters::default();
        assert_eq!(c.due_in(T0), None, "nothing is due before the first roll");
        c.roll(T0, false);
        assert_eq!(c.due_in(T0 + 10), Some(WINDOW_MS - 10));
        c.start(1, Instant::now());
        c.finish(1, None);
        assert!(c.roll(T0 + WINDOW_MS, false).is_none(), "a request the counters leave out writes no minute");
        run(&mut c, 2, &done("x", Outcome::Status(200), 5));
        assert_eq!(c.due_in(T0 + WINDOW_MS + 10_000), Some(WINDOW_MS - 10_000));
    }

    #[test]
    fn requests_in_flight_report_their_count_and_the_oldest_wait() {
        let mut c = ReqCounters::default();
        let t = Instant::now();
        assert_eq!(c.in_flight(t), (0, None));
        c.start(1, t);
        c.start(2, t + Duration::from_millis(4_000));
        c.start(3, t + Duration::from_millis(5_000));
        assert_eq!(c.in_flight(t + Duration::from_millis(7_000)), (3, Some(7_000)));
        c.finish(1, None);
        assert_eq!(c.in_flight(t + Duration::from_millis(7_000)), (2, Some(3_000)));
        c.roll(T0, false);
        c.finish(2, Some(&done("x", Outcome::Status(200), 1)));
        let rec = c.roll(T0 + WINDOW_MS, false).unwrap();
        assert_eq!(rec["peak_in_flight"], 3);
    }

    #[test]
    fn a_window_names_the_incidents_open_while_it_ran_and_exit_forces_it_out() {
        let mut c = ReqCounters::default();
        c.roll(T0, false);
        c.note_incidents(&["1766710000-1".into()]);
        c.note_incidents(&["1766710000-1".into(), "1766710030-2".into()]);
        run(&mut c, 1, &done("x", Outcome::Status(200), 1));
        let rec = c.roll(T0 + 5_000, true).expect("the exit writes the partial minute");
        assert_eq!(rec["incidents"], json!(["1766710000-1", "1766710030-2"]));
        run(&mut c, 2, &done("x", Outcome::Status(200), 1));
        let next = c.roll(T0 + 5_000 + WINDOW_MS, false).unwrap();
        assert_eq!(next["incidents"], json!([]), "a window links only its own incidents");
    }

    #[test]
    fn labels_past_the_key_bound_fold_into_other() {
        let mut c = ReqCounters::default();
        c.roll(T0, false);
        for i in 0..(KEYS_MAX as u64 + 5) {
            run(&mut c, i, &done(&format!("m{i}"), Outcome::Status(200), 1));
        }
        let rec = c.roll(T0 + WINDOW_MS, false).unwrap();
        let rows = rec["methods"].as_array().unwrap();
        assert_eq!(rows.len(), KEYS_MAX + 1);
        assert_eq!(rows.iter().find(|r| r["method"] == "other").unwrap()["n"], 5);
    }
}
