//! The incident state machine: when a phone's `/1` session vanished, what the PC's
//! network looked like while it was gone, and the verdict once it is back. Pure: the
//! caller passes the time (wall-clock milliseconds) and the probe results, and drains
//! the records to write, so tests drive it with a fake clock and fake samples.

use serde_json::{json, Value};
use std::collections::{HashMap, HashSet, VecDeque};
use std::net::IpAddr;

/// The phone pings on its control stream every 10 s (`link_session::engine::PING_EVERY_MS`),
/// so an attached session silent for two and a half pings has lost its phone well before
/// QUIC's 30 s idle timeout or the session's 120 s dead-peer rule notice it.
pub const QUIET_OPEN_MS: u64 = 25_000;
/// Sample period for the first two minutes of an incident, then the slower one.
pub const FAST_EVERY_MS: u64 = 5_000;
pub const FAST_FOR_MS: u64 = 120_000;
pub const SLOW_EVERY_MS: u64 = 30_000;
/// An incident still open after this long is closed as "not back" and sampling stops.
pub const MAX_OPEN_MS: u64 = 600_000;
/// The phone uploads its journal only once the link is back (every 6 s at most), so the
/// verdict waits this long after the return for the lines that say what the phone did.
pub const PHONE_WAIT_MS: u64 = 90_000;
/// With nothing open the watch only wakes this often, to notice a PC that slept.
pub const IDLE_TICK_MS: u64 = 30_000;
/// A wake this much later than planned means the PC slept or the process froze.
pub const SLEEP_GAP_MS: u64 = 20_000;
/// The gateway, adapters and backup check are read when an incident opens with none open
/// before it, then again only once per this long while incidents stay open: never per
/// sample. A context read mid-outage may know no gateway, so it is read again after
/// `SLOW_EVERY_MS` until it knows one.
const CONTEXT_FRESH_MS: u64 = 600_000;
/// The longest one pass of the watch can take: its probes' timeouts added up (two child
/// processes at 10 s, the gateway's three ports and a ping, the relay's lookup and
/// connect), with room to spare. A planned wake is not a missed one while a pass runs.
const STEP_BUDGET_MS: u64 = 60_000;
/// Gateways that ever answered a probe; a router that answers nothing at all (no open
/// port, no ICMP) has no loss to count. Bounded: a PC sees a handful of gateways.
const ANSWERED_GW_MAX: usize = 16;
/// A `/1` connection close this recent is the reason of the incident that opens next.
const CLOSE_REASON_MS: u64 = 5_000;
/// Phone journal events kept, by age and by count.
const PHONE_KEEP_MS: u64 = 30 * 60_000;
const PHONE_MAX: usize = 2_000;
/// Sleep marks are kept this long, so an incident that opens after a wake still sees one.
const SLEEP_KEEP_MS: u64 = 30 * 60_000;
/// A sleep that ended this soon before an incident opened is its cause.
const SLEEP_BEFORE_MS: u64 = 120_000;
/// Bounds how many sessions are tracked at once; a handful of phones are ever paired.
const MAX_OPEN: usize = 8;
/// Thresholds of design section 3.1: a LAN hop should answer in under 2 ms.
const GW_SLOW_MS: u32 = 200;
const GW_LOSS_PCT: f64 = 5.0;

/// What the session driver sees of one session, read every 250 ms.
#[derive(Clone, Debug)]
pub struct SessionView {
    pub id: String,
    pub attached: bool,
    /// Milliseconds since the attached connection last sent a control byte.
    pub quiet_ms: Option<u64>,
    pub streams: usize,
    /// The phone that opened the session, as its `Hello` named it; `None` for a phone
    /// that names none (an older APK), which can be any phone.
    pub device: Option<String>,
}

/// One probe round. `None` fields were not measured (no gateway known, no endpoint).
#[derive(Clone, Debug, Default)]
pub struct Sample {
    /// Round-trip time to the default gateway; `None` with `gw_probed` is a lost probe.
    pub gw_ms: Option<u32>,
    pub gw_probed: bool,
    pub relay: Option<String>,
    pub relay_connected: Option<bool>,
    /// TCP connect time to the home relay's port 443.
    pub relay_ms: Option<u32>,
    pub rx_bps: Option<u64>,
    pub tx_bps: Option<u64>,
    /// Not a probe: the remote server's requests in flight and the oldest one's wait,
    /// filled in by the watch from its request timer.
    pub req_in_flight: Option<u32>,
    pub req_oldest_ms: Option<u64>,
}

#[derive(Clone, Debug)]
pub struct Adapter {
    pub name: String,
    pub up: bool,
    pub mbps: Option<u64>,
}

/// What is read once per incident: cheap enough once, too heavy per sample.
#[derive(Clone, Debug, Default)]
pub struct Context {
    pub gateway: Option<IpAddr>,
    pub adapters: Vec<Adapter>,
    /// Names of running backup or sync programs (rclone, restic, ...).
    pub backup: Vec<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Verdict {
    PcNetwork,
    PcRelay,
    PhoneNetwork,
    PhoneHidden,
    PcOff,
    Unknown,
}

impl Verdict {
    pub fn as_str(self) -> &'static str {
        match self {
            Verdict::PcNetwork => "pc_network",
            Verdict::PcRelay => "pc_relay",
            Verdict::PhoneNetwork => "phone_network",
            Verdict::PhoneHidden => "phone_hidden",
            Verdict::PcOff => "pc_off",
            Verdict::Unknown => "unknown",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Cause {
    /// The session lost its connection while it held streams.
    Detached,
    /// The session stayed attached but its phone went silent.
    Quiet,
}

/// How an incident ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Ended {
    /// The same session is attached again (a resume, or the silence ended).
    Resumed,
    /// A new session attached: the phone started fresh.
    Fresh,
    /// Not back within `MAX_OPEN_MS`.
    GaveUp,
    /// The daemon exited with the incident open.
    Exit,
}

impl Ended {
    fn back(self) -> bool {
        matches!(self, Ended::Resumed | Ended::Fresh)
    }
}

struct Incident {
    id: String,
    session: String,
    /// The vanished session's phone (`SessionView::device`).
    device: Option<String>,
    cause: Cause,
    opened: u64,
    close_reason: Option<String>,
    detached_at: Option<u64>,
    /// How long the PC's home relay had been down when the incident opened.
    relay_down_before_ms: Option<u64>,
    samples: u32,
    gw_rtts: Vec<u32>,
    gw_probes: u32,
    relay_probes: u32,
    relay_down: u32,
    /// Samples whose TCP connect to the home relay failed while the endpoint was not
    /// connected to it either.
    relay_unreachable: u32,
    relays: Vec<String>,
    max_rx_bps: u64,
    max_tx_bps: u64,
    ctx: Option<Context>,
    ended: Option<(u64, Ended)>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum PhoneKind {
    Hidden,
    Visible,
    Slept,
    Offline,
    NetChange,
}

struct PhoneEvent {
    t: u64,
    dev: String,
    kind: PhoneKind,
}

#[derive(Default)]
pub struct Tracker {
    open: Vec<Incident>,
    /// Closed, waiting `PHONE_WAIT_MS` for the phone's own lines before the verdict.
    pending: Vec<Incident>,
    /// Attached or not, as last observed, per session id.
    seen: HashMap<String, bool>,
    /// Sessions whose phone came back on a new session: their own silence or detach
    /// that follows (until the dead-peer rule drops them) is the same vanish, not a new one.
    superseded: HashSet<String>,
    last_close: Option<(u64, String)>,
    sleeps: VecDeque<(u64, u64)>,
    phone: VecDeque<PhoneEvent>,
    relay_down_since: Option<u64>,
    ctx: Option<(u64, Context)>,
    answered_gw: HashSet<IpAddr>,
    next_sample: Option<u64>,
    expected_wake: Option<u64>,
    last_tick: Option<u64>,
    seq: u64,
    out: Vec<Value>,
    lines: Vec<String>,
}

impl Tracker {
    /// The session driver's view, every 250 ms while it holds a connection or session.
    /// Returns true when an incident opened or closed, so the watch wakes up.
    pub fn observe(&mut self, now: u64, views: &[SessionView]) -> bool {
        self.clock_tick(now);
        let mut changed = false;
        for v in views {
            let prev = self.seen.insert(v.id.clone(), v.attached);
            let open_ix = self.open.iter().position(|i| i.session == v.id);
            if v.attached {
                let quiet = v.quiet_ms.unwrap_or(0) >= QUIET_OPEN_MS;
                if !quiet {
                    // It speaks again (a resume of the same session): a live session.
                    self.superseded.remove(&v.id);
                }
                match (open_ix, quiet) {
                    (Some(ix), false) => {
                        self.close(ix, now, Ended::Resumed);
                        changed = true;
                    }
                    (None, true) if !self.superseded.contains(&v.id) => {
                        changed |= self.open_incident(now, v, Cause::Quiet)
                    }
                    _ => {}
                }
                if prev.is_none() {
                    // A session never seen before is a fresh start: it ends the oldest
                    // incident whose own session is not attached, or went silent while
                    // still attached (its phone came back before the dead-peer rule ran).
                    // Only that phone's own: a second paired phone starting is not the
                    // first one back. A phone that names no device can be either.
                    let seen = &self.seen;
                    let gone = self.open.iter().position(|i| {
                        i.session != v.id
                            && (i.cause == Cause::Quiet || !seen.get(&i.session).copied().unwrap_or(false))
                            && i.device.as_deref().zip(v.device.as_deref()).is_none_or(|(a, b)| a == b)
                    });
                    if let Some(ix) = gone {
                        self.superseded.insert(self.open[ix].session.clone());
                        self.close(ix, now, Ended::Fresh);
                        changed = true;
                    }
                }
            } else if prev == Some(true) {
                match open_ix {
                    Some(ix) => {
                        self.open[ix].detached_at.get_or_insert(now);
                    }
                    // A session with no streams detaching is the phone's own idle close.
                    None if v.streams > 0 && !self.superseded.contains(&v.id) => {
                        changed |= self.open_incident(now, v, Cause::Detached)
                    }
                    None => {}
                }
            }
        }
        self.seen.retain(|id, _| views.iter().any(|v| &v.id == id));
        self.superseded.retain(|id| views.iter().any(|v| &v.id == id));
        changed
    }

    /// A `/1` connection closed; its reason belongs to the incident it opens.
    pub fn connection_closed(&mut self, now: u64, reason: &str) {
        for i in self.open.iter_mut() {
            if i.close_reason.is_none() && now.saturating_sub(i.opened) <= CLOSE_REASON_MS {
                i.close_reason = Some(reason.to_string());
                return;
            }
        }
        self.last_close = Some((now, reason.to_string()));
    }

    /// The PC's home relay connected or disconnected (iroh's watcher, event driven).
    pub fn relay_status(&mut self, now: u64, connected: bool) {
        if connected {
            self.relay_down_since = None;
        } else {
            self.relay_down_since.get_or_insert(now);
        }
    }

    /// One line of the phone's journal, as `report_link_journal` received it:
    /// `<iso time> <src> <kind> [detail]`. Lines that say nothing about where the phone
    /// went are dropped.
    pub fn phone_line(&mut self, dev: &str, line: &str) {
        let Some((t, kind)) = parse_phone_line(line) else { return };
        if self.phone.len() >= PHONE_MAX {
            self.phone.pop_front();
        }
        self.phone.push_back(PhoneEvent { t, dev: dev.to_string(), kind });
    }

    /// Notes a wake much later than planned as a sleep of the PC (or a frozen process).
    pub fn clock_tick(&mut self, now: u64) {
        if let (Some(expected), Some(last)) = (self.expected_wake, self.last_tick) {
            if now > expected + SLEEP_GAP_MS {
                self.sleeps.push_back((last, now));
                self.out.push(json!({"t": "pc_sleep", "at": now, "from": last, "gap_ms": now - last}));
                self.lines.push(format!("[link-watch] pc slept or froze for {}s", (now - last) / 1000));
                // Until the next planned wake, so the same gap is not counted twice.
                self.expected_wake = None;
            }
        }
        self.last_tick = Some(now);
    }

    /// The start of one pass of the watch: notes a missed wake, then moves the planned
    /// wake past the pass's own probes, so a slow pass is not read as a PC that slept.
    pub fn begin_step(&mut self, now: u64) {
        self.clock_tick(now);
        self.expected_wake = Some(now + STEP_BUDGET_MS);
    }

    pub fn wants_context(&self, now: u64) -> bool {
        !self.open.is_empty()
            && self.ctx.as_ref().is_none_or(|(at, c)| {
                let age = now.saturating_sub(*at);
                age >= CONTEXT_FRESH_MS || (c.gateway.is_none() && age >= SLOW_EVERY_MS)
            })
    }

    pub fn set_context(&mut self, now: u64, ctx: Context) {
        self.out.push(json!({
            "t": "context",
            "at": now,
            "gateway": ctx.gateway.map(|g| g.to_string()),
            "adapters": ctx.adapters.iter().map(|a| json!({"name": a.name, "up": a.up, "mbps": a.mbps})).collect::<Vec<_>>(),
            "backup": ctx.backup,
        }));
        self.ctx = Some((now, ctx));
    }

    pub fn gateway(&self) -> Option<IpAddr> {
        self.ctx.as_ref().and_then(|(_, c)| c.gateway)
    }

    pub fn sample_due(&self, now: u64) -> bool {
        self.next_sample.is_some_and(|at| now >= at)
    }

    pub fn add_sample(&mut self, now: u64, s: &Sample) {
        if self.open.is_empty() {
            return;
        }
        self.out.push(json!({
            "t": "sample",
            "at": now,
            "ids": self.open.iter().map(|i| i.id.clone()).collect::<Vec<_>>(),
            "gw_ms": s.gw_ms,
            "gw_lost": s.gw_probed && s.gw_ms.is_none(),
            "relay": s.relay,
            "relay_connected": s.relay_connected,
            "relay_ms": s.relay_ms,
            "rx_bps": s.rx_bps,
            "tx_bps": s.tx_bps,
            "req_in_flight": s.req_in_flight,
            "req_oldest_ms": s.req_oldest_ms,
        }));
        if let (Some(_), Some(gw)) = (s.gw_ms, self.gateway()) {
            if self.answered_gw.len() < ANSWERED_GW_MAX {
                self.answered_gw.insert(gw);
            }
        }
        let ctx = self.ctx.as_ref().map(|(_, c)| c.clone());
        for i in self.open.iter_mut() {
            i.samples += 1;
            if s.gw_probed {
                i.gw_probes += 1;
                if let Some(ms) = s.gw_ms {
                    i.gw_rtts.push(ms);
                }
            }
            if let Some(connected) = s.relay_connected {
                i.relay_probes += 1;
                if !connected {
                    i.relay_down += 1;
                }
            }
            if let Some(r) = &s.relay {
                // A failed connect while iroh holds the relay is the probe's own miss.
                if s.relay_ms.is_none() && s.relay_connected != Some(true) {
                    i.relay_unreachable += 1;
                }
                if !i.relays.contains(r) {
                    i.relays.push(r.clone());
                }
            }
            i.max_rx_bps = i.max_rx_bps.max(s.rx_bps.unwrap_or(0));
            i.max_tx_bps = i.max_tx_bps.max(s.tx_bps.unwrap_or(0));
            // A context first read without a gateway is replaced once a re-read finds one.
            if i.ctx.as_ref().is_none_or(|c| c.gateway.is_none()) {
                i.ctx = ctx.clone();
            }
        }
        let newest = self.open.iter().map(|i| i.opened).max().unwrap_or(now);
        let every = if now.saturating_sub(newest) < FAST_FOR_MS { FAST_EVERY_MS } else { SLOW_EVERY_MS };
        self.next_sample = Some(now + every);
    }

    /// Gives up on incidents open too long and writes the verdicts whose phone wait is over.
    pub fn expire(&mut self, now: u64) {
        while let Some(ix) = self.open.iter().position(|i| now.saturating_sub(i.opened) >= MAX_OPEN_MS) {
            self.close(ix, now, Ended::GaveUp);
        }
        let mut ix = 0;
        while ix < self.pending.len() {
            let (at, ended) = self.pending[ix].ended.expect("pending incidents are closed");
            // A phone that is not back has no lines to wait for.
            if !ended.back() || now >= at + PHONE_WAIT_MS {
                let inc = self.pending.remove(ix);
                self.finalize(inc);
            } else {
                ix += 1;
            }
        }
        if self.open.is_empty() {
            self.next_sample = None;
        }
        let horizon = now.saturating_sub(PHONE_KEEP_MS);
        while self.phone.front().is_some_and(|e| e.t < horizon) {
            self.phone.pop_front();
        }
        let horizon = now.saturating_sub(SLEEP_KEEP_MS);
        while self.sleeps.front().is_some_and(|(_, to)| *to < horizon) {
            self.sleeps.pop_front();
        }
    }

    /// Milliseconds until the watch has something to do, or until `extra` (milliseconds
    /// from now: the request counters' minute) when that comes first; also the planned
    /// wake the next `clock_tick` compares against, so an early wake still sees a sleep.
    pub fn next_wake(&mut self, now: u64, extra: Option<u64>) -> u64 {
        let mut at = now + extra.map_or(IDLE_TICK_MS, |e| e.min(IDLE_TICK_MS));
        if let Some(s) = self.next_sample {
            at = at.min(s);
        }
        for i in &self.open {
            at = at.min(i.opened + MAX_OPEN_MS);
        }
        for i in &self.pending {
            if let Some((t, _)) = i.ended {
                at = at.min(t + PHONE_WAIT_MS);
            }
        }
        let at = at.max(now);
        self.expected_wake = Some(at);
        at - now
    }

    /// The daemon is exiting: every open incident ends as `pc_off`, every waiting
    /// verdict is written now, and the `pc_off` mark goes last.
    pub fn shutdown(&mut self, now: u64, reason: &str) {
        while !self.open.is_empty() {
            self.close(0, now, Ended::Exit);
        }
        for inc in std::mem::take(&mut self.pending) {
            self.finalize(inc);
        }
        self.out.push(json!({"t": "pc_off", "at": now, "reason": reason}));
    }

    /// Ids of the incidents open now.
    pub fn open_ids(&self) -> Vec<String> {
        self.open.iter().map(|i| i.id.clone()).collect()
    }

    /// Records to append to the store, and lines for `daemon.log`.
    pub fn drain(&mut self) -> (Vec<Value>, Vec<String>) {
        (std::mem::take(&mut self.out), std::mem::take(&mut self.lines))
    }

    fn open_incident(&mut self, now: u64, view: &SessionView, cause: Cause) -> bool {
        let session = view.id.as_str();
        if self.open.len() >= MAX_OPEN {
            return false;
        }
        self.seq += 1;
        let id = format!("{}-{}", now / 1000, self.seq);
        let close_reason = self.last_close.take().filter(|(t, _)| now.saturating_sub(*t) <= CLOSE_REASON_MS).map(|(_, r)| r);
        let relay_down_before_ms = self.relay_down_since.map(|t| now.saturating_sub(t));
        if self.open.is_empty() {
            // The last context belongs to an earlier outage (its gateway or adapters may
            // have been down then): this one reads its own.
            self.ctx = None;
        }
        self.out.push(json!({
            "t": "incident_open",
            "at": now,
            "id": id,
            "session": short(session),
            "cause": match cause { Cause::Detached => "detached", Cause::Quiet => "quiet" },
            "close_reason": close_reason,
            "relay_down_before_ms": relay_down_before_ms,
        }));
        self.open.push(Incident {
            id,
            session: session.to_string(),
            device: view.device.clone(),
            cause,
            opened: now,
            close_reason,
            detached_at: (cause == Cause::Detached).then_some(now),
            relay_down_before_ms,
            samples: 0,
            gw_rtts: Vec::new(),
            gw_probes: 0,
            relay_probes: 0,
            relay_down: 0,
            relay_unreachable: 0,
            relays: Vec::new(),
            max_rx_bps: 0,
            max_tx_bps: 0,
            ctx: None,
            ended: None,
        });
        // The first sample is taken at once: the opening seconds say the most.
        self.next_sample = Some(now);
        true
    }

    fn close(&mut self, ix: usize, now: u64, ended: Ended) {
        let mut inc = self.open.remove(ix);
        inc.ended = Some((now, ended));
        self.pending.push(inc);
    }

    fn finalize(&mut self, inc: Incident) {
        let (end, ended) = inc.ended.expect("finalized incidents are closed");
        let (verdict, why) = self.verdict(&inc, end, ended);
        let gw_p50 = median(&inc.gw_rtts);
        let loss = loss_pct(&inc);
        let dev = self.phone_in(&inc, inc.opened.saturating_sub(SLEEP_BEFORE_MS), end + PHONE_WAIT_MS).next().map(|e| e.dev.clone());
        let phone: Vec<&str> = self.phone_in(&inc, inc.opened.saturating_sub(SLEEP_BEFORE_MS), end + PHONE_WAIT_MS).map(|e| phone_kind_str(e.kind)).collect();
        let relay_connected = inc.relay_probes > 0 && inc.relay_down == 0;
        let backup = inc.ctx.as_ref().map(|c| c.backup.clone()).unwrap_or_default();
        self.out.push(json!({
            "t": "incident_close",
            "at": end,
            "id": inc.id,
            "session": short(&inc.session),
            "dev": dev,
            "cause": match inc.cause { Cause::Detached => "detached", Cause::Quiet => "quiet" },
            "opened_at": inc.opened,
            "detached_at": inc.detached_at,
            "gone_ms": end.saturating_sub(inc.opened),
            "back": ended.back(),
            "resumed": match ended { Ended::Resumed => Some(true), Ended::Fresh => Some(false), _ => None },
            "ended": match ended { Ended::Resumed => "resumed", Ended::Fresh => "fresh", Ended::GaveUp => "gave_up", Ended::Exit => "exit" },
            "close_reason": inc.close_reason,
            "verdict": verdict.as_str(),
            "why": why,
            "samples": inc.samples,
            "gw_rtt_p50_ms": gw_p50,
            "gw_rtt_max_ms": inc.gw_rtts.iter().max(),
            "gw_loss_pct": loss,
            "relay_down_samples": inc.relay_down,
            "relay_samples": inc.relay_probes,
            "relay_down_before_ms": inc.relay_down_before_ms,
            "relays": inc.relays,
            "max_rx_bps": inc.max_rx_bps,
            "max_tx_bps": inc.max_tx_bps,
            "backup": backup,
            "phone": phone,
        }));
        let back = match ended {
            Ended::Resumed => format!("back {} ({}s) resumed", hms(end), end.saturating_sub(inc.opened) / 1000),
            Ended::Fresh => format!("back {} ({}s) fresh", hms(end), end.saturating_sub(inc.opened) / 1000),
            Ended::GaveUp => format!("not back after {}s", end.saturating_sub(inc.opened) / 1000),
            Ended::Exit => format!("daemon exit after {}s", end.saturating_sub(inc.opened) / 1000),
        };
        self.lines.push(format!(
            "[link-watch] session={} dev={} gone {} {back} verdict={} gw_rtt_p50={} relay={} connected={relay_connected}",
            short(&inc.session),
            dev.as_deref().map(|d| d.chars().take(8).collect::<String>()).unwrap_or_else(|| "-".into()),
            hms(inc.opened),
            verdict.as_str(),
            gw_p50.map(|m| format!("{m}ms")).unwrap_or_else(|| "-".into()),
            inc.relays.first().map(|r| r.as_str()).unwrap_or("-"),
        ));
    }

    /// Order matters: a PC that was off or asleep explains everything; a phone app that
    /// was hidden (Android freezes it) explains the vanish whatever the network did; then
    /// the PC's own network, its relay, the phone's network, and nothing.
    fn verdict(&self, inc: &Incident, end: u64, ended: Ended) -> (Verdict, String) {
        let start = inc.opened;
        if ended == Ended::Exit {
            return (Verdict::PcOff, "daemon exited".into());
        }
        if let Some((from, to)) = self.sleeps.iter().find(|(from, to)| *to + SLEEP_BEFORE_MS >= start && *from <= end) {
            return (Verdict::PcOff, format!("pc slept or froze {}s", to.saturating_sub(*from) / 1000));
        }
        let last_visibility = self
            .phone
            .iter()
            .rev()
            .filter(|e| self.is_phone(inc, e))
            .find(|e| e.t <= start + CLOSE_REASON_MS && matches!(e.kind, PhoneKind::Hidden | PhoneKind::Visible));
        if last_visibility.is_some_and(|e| e.kind == PhoneKind::Hidden) {
            return (Verdict::PhoneHidden, "page hidden".into());
        }
        if self.phone_in(inc, start, end + SLOW_EVERY_MS * 2).any(|e| e.kind == PhoneKind::Slept) {
            return (Verdict::PhoneHidden, "phone slept".into());
        }
        let p50 = median(&inc.gw_rtts);
        // Lost gateway probes count when that gateway answered before, or when the relay
        // was out of reach too (the PC's way out was down, not just a mute router). A relay
        // iroh stayed connected to is not out of reach, whatever its connect probe said.
        let answers = inc.ctx.as_ref().and_then(|c| c.gateway).is_some_and(|g| self.answered_gw.contains(&g));
        let cut_off = inc.samples > 0 && inc.relay_unreachable * 2 >= inc.samples;
        let loss = loss_pct(inc).filter(|_| answers || cut_off);
        if p50.is_some_and(|m| m > GW_SLOW_MS) || loss.is_some_and(|l| l > GW_LOSS_PCT) {
            return (
                Verdict::PcNetwork,
                format!("gw_rtt_p50={}ms loss={:.0}%", p50.unwrap_or(0), loss.unwrap_or(0.0)),
            );
        }
        if inc.ctx.as_ref().is_some_and(|c| !c.adapters.is_empty() && !c.adapters.iter().any(|a| a.up)) {
            return (Verdict::PcNetwork, "no network adapter up".into());
        }
        if inc.relay_probes > 0 && inc.relay_down * 2 >= inc.relay_probes {
            return (Verdict::PcRelay, format!("relay down in {} of {} samples", inc.relay_down, inc.relay_probes));
        }
        if let Some(ms) = inc.relay_down_before_ms {
            return (Verdict::PcRelay, format!("relay down {}s before", ms / 1000));
        }
        if self.phone_in(inc, start.saturating_sub(30_000), end).any(|e| matches!(e.kind, PhoneKind::Offline | PhoneKind::NetChange)) {
            return (Verdict::PhoneNetwork, "phone network changed".into());
        }
        (Verdict::Unknown, if inc.samples == 0 { "no samples".into() } else { "pc network fine".into() })
    }

    /// The journal lines of the incident's own phone inside the window: a second paired
    /// phone's `page hidden` says nothing about why this one vanished.
    fn phone_in<'a>(&'a self, inc: &'a Incident, from: u64, to: u64) -> impl Iterator<Item = &'a PhoneEvent> {
        self.phone.iter().filter(move |e| e.t >= from && e.t <= to && self.is_phone(inc, e))
    }

    /// Whether a journal line came from this incident's phone. The session's device is the
    /// install id the phone named in its `Hello`; a journal line is keyed by the paired-device
    /// id its token belongs to (`methods/link_journal.rs`). Where the two are the same id the
    /// lines are told apart per phone. Where no line ever carried the incident's device they are
    /// different ids (or the phone names none), so every phone's lines count rather than none.
    fn is_phone(&self, inc: &Incident, e: &PhoneEvent) -> bool {
        match inc.device.as_deref() {
            Some(d) if self.phone.iter().any(|p| p.dev == d) => d == e.dev,
            _ => true,
        }
    }
}

fn median(v: &[u32]) -> Option<u32> {
    if v.is_empty() {
        return None;
    }
    let mut s = v.to_vec();
    s.sort_unstable();
    Some(s[s.len() / 2])
}

fn loss_pct(inc: &Incident) -> Option<f64> {
    (inc.gw_probes > 0).then(|| (inc.gw_probes - inc.gw_rtts.len() as u32) as f64 * 100.0 / inc.gw_probes as f64)
}

/// The file and the log carry an 8-character prefix: enough to tell sessions apart.
fn short(session: &str) -> String {
    session.chars().take(8).collect()
}

fn hms(ms: u64) -> String {
    chrono::DateTime::from_timestamp_millis(ms as i64).map(|d| d.format("%H:%M:%S").to_string()).unwrap_or_default()
}

fn phone_kind_str(k: PhoneKind) -> &'static str {
    match k {
        PhoneKind::Hidden => "hidden",
        PhoneKind::Visible => "visible",
        PhoneKind::Slept => "slept",
        PhoneKind::Offline => "offline",
        PhoneKind::NetChange => "net",
    }
}

/// `2026-12-26T01:06:31.123Z page hidden`, the page's `formatLine`. `net down|changed`
/// is the phone lifecycle line round R3 adds.
fn parse_phone_line(line: &str) -> Option<(u64, PhoneKind)> {
    let mut parts = line.split_whitespace();
    let t = chrono::DateTime::parse_from_rfc3339(parts.next()?).ok()?.timestamp_millis();
    let _src = parts.next()?;
    let kind = match parts.next()? {
        "hidden" => PhoneKind::Hidden,
        "visible" => PhoneKind::Visible,
        "slept" => PhoneKind::Slept,
        "offline" => PhoneKind::Offline,
        "net" if matches!(parts.next(), Some("down" | "changed")) => PhoneKind::NetChange,
        _ => return None,
    };
    Some((u64::try_from(t).ok()?, kind))
}
