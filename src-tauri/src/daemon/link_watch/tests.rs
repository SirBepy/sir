use super::counters::{Done, Outcome};
use super::incident::{Adapter, Context, Sample, SessionView, Tracker, FAST_EVERY_MS, FAST_FOR_MS, IDLE_TICK_MS, MAX_OPEN_MS, PHONE_WAIT_MS, SLOW_EVERY_MS};
use super::probes::{self, BoxFut, Clock, Probes};
use super::store::Store;
use super::{ReqTimer, Watch};
use serde_json::Value;
use std::net::IpAddr;
use std::path::Path;
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

const T0: u64 = 1_766_710_000_000;

struct FakeClock(AtomicU64);

impl Clock for FakeClock {
    fn now_ms(&self) -> u64 {
        self.0.load(Ordering::SeqCst)
    }
}

impl FakeClock {
    fn set(&self, t: u64) {
        self.0.store(t, Ordering::SeqCst);
    }
}

struct FakeProbes {
    sample: Mutex<Sample>,
    ctx: Mutex<Context>,
    samples: AtomicU32,
    contexts: AtomicU32,
}

fn gw_context() -> Context {
    Context { gateway: Some("192.168.178.1".parse::<IpAddr>().unwrap()), ..Context::default() }
}

impl Probes for FakeProbes {
    fn context(&self) -> BoxFut<'_, Context> {
        self.contexts.fetch_add(1, Ordering::SeqCst);
        let c = self.ctx.lock().unwrap().clone();
        Box::pin(async move { c })
    }

    fn sample(&self, gateway: Option<IpAddr>) -> BoxFut<'_, Sample> {
        assert!(gateway.is_some(), "the context's gateway is handed to every sample");
        self.samples.fetch_add(1, Ordering::SeqCst);
        let s = self.sample.lock().unwrap().clone();
        Box::pin(async move { s })
    }
}

fn sample(gw_ms: Option<u32>, relay_connected: bool) -> Sample {
    Sample {
        gw_ms,
        gw_probed: true,
        relay: Some("euc1-1.relay.n0.iroh.link".into()),
        relay_connected: Some(relay_connected),
        relay_ms: Some(40),
        rx_bps: Some(1000),
        tx_bps: Some(2000),
        ..Sample::default()
    }
}

struct Rig {
    watch: Watch,
    clock: Arc<FakeClock>,
    probes: Arc<FakeProbes>,
    reqs: Arc<ReqTimer>,
}

fn rig(dir: &Path, s: Sample) -> Rig {
    let clock = Arc::new(FakeClock(AtomicU64::new(T0)));
    let probes = Arc::new(FakeProbes {
        sample: Mutex::new(s),
        ctx: Mutex::new(gw_context()),
        samples: AtomicU32::new(0),
        contexts: AtomicU32::new(0),
    });
    let reqs = Arc::new(ReqTimer::new(true));
    let watch = Watch::new(Store::new(dir), probes.clone(), clock.clone(), reqs.clone());
    Rig { watch, clock, probes, reqs }
}

impl Rig {
    fn at(&self, t: u64) {
        self.clock.set(T0 + t);
    }

    fn observe(&self, t: u64, views: &[SessionView]) {
        self.at(t);
        self.watch.observe(views);
    }

    /// Runs the watch's passes the way its loop would, waking when each pass asks to,
    /// up to `until` ms after T0.
    async fn run_until(&self, until: u64) {
        loop {
            let wait = self.watch.step().await.as_millis() as u64;
            let next = self.clock.now_ms() + wait;
            if next > T0 + until {
                self.at(until);
                self.watch.step().await;
                return;
            }
            self.clock.set(next);
        }
    }
}

/// A session of a phone that names no device (an older APK).
fn view(id: &str, attached: bool, quiet_ms: Option<u64>, streams: usize) -> SessionView {
    SessionView { id: id.into(), attached, quiet_ms, streams, device: None }
}

fn phone_view(id: &str, attached: bool, streams: usize, device: &str) -> SessionView {
    SessionView { device: Some(device.into()), ..view(id, attached, attached.then_some(0), streams) }
}

fn read_jsonl(path: &Path) -> Vec<Value> {
    let text = std::fs::read_to_string(path).unwrap_or_default();
    text.lines().map(|l| serde_json::from_str(l).expect("every line is JSON")).collect()
}

fn records(dir: &Path) -> Vec<Value> {
    read_jsonl(&dir.join("phone-link").join("pc-watch.jsonl"))
}

fn request_records(dir: &Path) -> Vec<Value> {
    read_jsonl(&dir.join("phone-link").join("pc-requests.jsonl"))
}

fn of<'a>(recs: &'a [Value], t: &str) -> Vec<&'a Value> {
    recs.iter().filter(|r| r["t"] == t).collect()
}

fn iso(t: u64) -> String {
    chrono::DateTime::from_timestamp_millis((T0 + t) as i64).unwrap().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

/// A session that held streams loses its connection, the gateway answers in 640 ms, and
/// the phone resumes 30 s later: sampled every 5 s, closed as resumed, `pc_network`.
#[tokio::test]
async fn a_dropped_session_with_a_slow_gateway_closes_as_pc_network() {
    let dir = tempfile::tempdir().unwrap();
    let r = rig(dir.path(), sample(Some(640), true));
    r.observe(0, &[view("sessA1234567", true, Some(100), 3)]);
    r.at(900);
    r.watch.lock().connection_closed(T0 + 900, "timed out");
    r.observe(1_000, &[view("sessA1234567", false, None, 3)]);
    r.run_until(31_000).await;
    r.observe(31_000, &[view("sessA1234567", true, Some(50), 3)]);
    r.run_until(31_000 + PHONE_WAIT_MS + 1_000).await;

    let recs = records(dir.path());
    let open = of(&recs, "incident_open");
    assert_eq!(open.len(), 1);
    assert_eq!(open[0]["cause"], "detached");
    assert_eq!(open[0]["close_reason"], "timed out");
    assert_eq!(open[0]["session"], "sessA123", "only a prefix of the session id is written");
    let samples = of(&recs, "sample");
    let times: Vec<u64> = samples.iter().map(|s| s["at"].as_u64().unwrap() - T0).collect();
    assert_eq!(times, vec![1_000, 6_000, 11_000, 16_000, 21_000, 26_000, 31_000], "a sample at once, then every 5 s");
    assert!(samples.iter().all(|s| s["gw_ms"] == 640));
    let close = of(&recs, "incident_close");
    assert_eq!(close.len(), 1);
    assert_eq!(close[0]["verdict"], "pc_network");
    assert_eq!(close[0]["back"], true);
    assert_eq!(close[0]["resumed"], true);
    assert_eq!(close[0]["gone_ms"], 30_000);
    assert_eq!(close[0]["gw_rtt_p50_ms"], 640);
    assert_eq!(r.probes.contexts.load(Ordering::SeqCst), 1, "the gateway is looked up once per incident");
}

/// Requests the phone made during an incident: each sample carries the request still in
/// flight and its wait, one `req_minute` record a minute after the watch's first pass
/// names the open incident, and the exit writes the partial minute. The minutes go to
/// their own file: a day of them would rotate the incidents out of theirs.
#[tokio::test]
async fn request_counters_reach_their_own_file_once_a_minute_linked_to_the_open_incident() {
    let dir = tempfile::tempdir().unwrap();
    let r = rig(dir.path(), sample(Some(2), true));
    let done = |ms| Done { kind: "phone", method: "list_instances".into(), outcome: Outcome::Status(200), ms, up_bytes: None, bytes: Some(900), gzip: true };
    r.observe(0, &[view("s1", true, Some(0), 2)]);
    r.observe(1_000, &[view("s1", false, None, 2)]);
    let started = std::time::Instant::now().checked_sub(std::time::Duration::from_secs(3)).unwrap();
    r.reqs.lock().start(1, started);
    r.reqs.lock().start(2, started);
    r.reqs.lock().finish(2, Some(&done(40)));
    r.run_until(59_000).await;
    assert!(request_records(dir.path()).is_empty(), "nothing is written per request or before the minute");
    r.run_until(65_000).await;

    let recs = records(dir.path());
    let id = of(&recs, "incident_open")[0]["id"].clone();
    let samples = of(&recs, "sample");
    assert!(samples.iter().all(|s| s["req_in_flight"] == 1), "the unanswered request is in flight in every sample");
    assert!(samples[0]["req_oldest_ms"].as_u64().unwrap() >= 3_000);
    assert!(of(&recs, "req_minute").is_empty(), "no minute in the incidents' file");
    let reqs = request_records(dir.path());
    let minutes = of(&reqs, "req_minute");
    assert_eq!(minutes.len(), 1);
    assert_eq!(minutes[0]["from"], T0 + 1_000);
    assert_eq!(minutes[0]["at"], T0 + 61_000);
    assert_eq!(minutes[0]["incidents"], serde_json::json!([id]));
    assert_eq!(minutes[0]["methods"][0]["method"], "list_instances");
    assert_eq!(minutes[0]["methods"][0]["p50_ms"], 40);

    r.reqs.lock().finish(1, Some(&done(70_000)));
    r.at(70_000);
    r.watch.stop("shutdown");
    let recs = records(dir.path());
    let tail: Vec<&str> = recs.iter().rev().take(2).map(|r| r["t"].as_str().unwrap()).collect();
    assert_eq!(tail, vec!["pc_off", "incident_close"]);
    let reqs = request_records(dir.path());
    assert_eq!(of(&reqs, "req_minute").len(), 2, "the exit writes the partial minute");
    assert_eq!(of(&reqs, "req_minute")[1]["methods"][0]["slow"], 1);
}

/// A pass that rolled its minute just before the exit stopped the watch still writes
/// it: nothing else holds that minute, and its own file has no `pc_off` mark to land after.
#[tokio::test]
async fn a_minute_rolled_before_the_stop_is_still_written() {
    let dir = tempfile::tempdir().unwrap();
    let r = rig(dir.path(), sample(Some(2), true));
    r.watch.stop("shutdown");
    r.watch.flush(false, Some(serde_json::json!({"t": "req_minute", "n": 1})));
    assert_eq!(of(&request_records(dir.path()), "req_minute").len(), 1);
    assert_eq!(of(&records(dir.path()), "req_minute").len(), 0);
}

/// The request counters' file rotates on its own: a full one never pushes an incident
/// out, and the incidents' file never rotates for it.
#[test]
fn the_request_file_rotates_apart_from_the_incidents() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::with_cap(dir.path(), 200);
    let reqs = store.requests();
    store.append(&[serde_json::json!({"t": "incident_open", "id": "1"})]).unwrap();
    for n in 0..20 {
        reqs.append(&[serde_json::json!({"t": "req_minute", "n": n, "pad": "0123456789012345678901234567890123456789"})]).unwrap();
    }
    assert_eq!(records(dir.path()).len(), 1, "the incident is still in its file");
    assert!(!store.path().with_extension("jsonl.1").exists());
    assert!(reqs.path().with_extension("jsonl.1").exists());
    assert_eq!(reqs.last_record().unwrap()["n"], 19);
}

/// The gateway is fine but the PC's home relay is down in every sample.
#[tokio::test]
async fn a_relay_that_stays_down_is_pc_relay() {
    let dir = tempfile::tempdir().unwrap();
    let r = rig(dir.path(), sample(Some(2), false));
    r.observe(0, &[view("s1", true, Some(0), 1)]);
    r.observe(1_000, &[view("s1", false, None, 1)]);
    r.run_until(20_000).await;
    r.observe(20_000, &[view("s1", true, Some(0), 1)]);
    r.run_until(20_000 + PHONE_WAIT_MS).await;
    let recs = records(dir.path());
    assert_eq!(of(&recs, "incident_close")[0]["verdict"], "pc_relay");
}

/// A relay lost before the phone vanished counts even when it is back by the first sample.
#[tokio::test]
async fn a_relay_lost_just_before_the_vanish_is_pc_relay() {
    let dir = tempfile::tempdir().unwrap();
    let r = rig(dir.path(), sample(Some(2), true));
    r.observe(0, &[view("s1", true, Some(0), 1)]);
    r.watch.lock().relay_status(T0 + 500, false);
    r.observe(8_000, &[view("s1", false, None, 1)]);
    r.watch.lock().relay_status(T0 + 9_000, true);
    r.run_until(15_000).await;
    r.observe(15_000, &[view("s1", true, Some(0), 1)]);
    r.run_until(15_000 + PHONE_WAIT_MS).await;
    let recs = records(dir.path());
    assert_eq!(of(&recs, "incident_open")[0]["relay_down_before_ms"], 7_500);
    assert_eq!(of(&recs, "incident_close")[0]["verdict"], "pc_relay");
}

/// The page said `hidden` just before the vanish. Its lines arrive only after the
/// return, so the verdict waits for them.
#[tokio::test]
async fn a_hidden_page_is_phone_hidden_once_its_lines_arrive() {
    let dir = tempfile::tempdir().unwrap();
    let r = rig(dir.path(), sample(Some(2), true));
    r.observe(0, &[view("s1", true, Some(0), 2)]);
    r.observe(1_000, &[view("s1", false, None, 2)]);
    r.run_until(40_000).await;
    r.observe(40_000, &[view("s1", true, Some(0), 2)]);
    r.run_until(45_000).await;
    assert!(of(&records(dir.path()), "incident_close").is_empty(), "no verdict before the phone's lines had their time");
    let lines = [format!("{} page hidden", iso(500)), format!("{} page visible", iso(39_000)), "garbage".to_string()];
    r.watch.lock().phone_line("5119c3c70f364a12", &lines[0]);
    r.watch.lock().phone_line("5119c3c70f364a12", &lines[1]);
    r.watch.lock().phone_line("5119c3c70f364a12", &lines[2]);
    r.run_until(40_000 + PHONE_WAIT_MS + 1_000).await;
    let recs = records(dir.path());
    let close = of(&recs, "incident_close");
    assert_eq!(close[0]["verdict"], "phone_hidden");
    assert_eq!(close[0]["dev"], "5119c3c70f364a12");
}

/// Two paired phones: B's `page hidden` must not explain A's vanish, and A's own
/// close record names A, not whichever phone's line came first.
#[tokio::test]
async fn another_phones_hidden_line_does_not_make_this_phones_vanish_phone_hidden() {
    let dir = tempfile::tempdir().unwrap();
    let r = rig(dir.path(), sample(Some(2), true));
    r.observe(0, &[phone_view("a", true, 2, "phone-a")]);
    r.observe(1_000, &[phone_view("a", false, 2, "phone-a")]);
    r.run_until(10_000).await;
    r.observe(10_000, &[phone_view("a", true, 2, "phone-a")]);
    r.watch.lock().phone_line("phone-a", &format!("{} page visible", iso(300)));
    r.watch.lock().phone_line("phone-b", &format!("{} page hidden", iso(500)));
    r.run_until(10_000 + PHONE_WAIT_MS).await;
    let recs = records(dir.path());
    let close = of(&recs, "incident_close");
    assert_eq!(close[0]["verdict"], "unknown");
    assert_eq!(close[0]["dev"], "phone-a");
    assert_eq!(close[0]["phone"], serde_json::json!(["visible"]));
}

/// The session's device is the install id from `Hello`, the journal's is the paired-device id:
/// when no journal line ever carried the incident's device the two are different ids, and the
/// phone's lines must still count (never silently dropped).
#[tokio::test]
async fn journal_lines_under_another_id_still_count_when_none_matches_the_sessions_device() {
    let dir = tempfile::tempdir().unwrap();
    let r = rig(dir.path(), sample(Some(2), true));
    r.observe(0, &[phone_view("a", true, 2, "install-a")]);
    r.observe(1_000, &[phone_view("a", false, 2, "install-a")]);
    r.run_until(10_000).await;
    r.observe(10_000, &[phone_view("a", true, 2, "install-a")]);
    r.watch.lock().phone_line("registry-7", &format!("{} page hidden", iso(500)));
    r.run_until(10_000 + PHONE_WAIT_MS).await;
    let recs = records(dir.path());
    let close = of(&recs, "incident_close");
    assert_eq!(close[0]["verdict"], "phone_hidden");
    assert_eq!(close[0]["dev"], "registry-7");
}

/// The same line from the vanished phone itself still counts.
#[tokio::test]
async fn the_vanished_phones_own_hidden_line_is_phone_hidden_beside_another_phones_visible_one() {
    let dir = tempfile::tempdir().unwrap();
    let r = rig(dir.path(), sample(Some(2), true));
    r.observe(0, &[phone_view("a", true, 2, "phone-a")]);
    r.observe(1_000, &[phone_view("a", false, 2, "phone-a")]);
    r.run_until(10_000).await;
    r.observe(10_000, &[phone_view("a", true, 2, "phone-a")]);
    r.watch.lock().phone_line("phone-a", &format!("{} page hidden", iso(500)));
    r.watch.lock().phone_line("phone-b", &format!("{} page visible", iso(800)));
    r.run_until(10_000 + PHONE_WAIT_MS).await;
    let recs = records(dir.path());
    let close = of(&recs, "incident_close");
    assert_eq!(close[0]["verdict"], "phone_hidden");
    assert_eq!(close[0]["dev"], "phone-a");
}

/// iroh 1.0.3 keeps a dropped relay's entry (disconnected) but clears the home relay
/// when no relay is reachable at all: an empty list after a known home relay is down.
#[test]
fn an_emptied_home_relay_list_after_a_known_one_reads_as_down() {
    let mut had_home = false;
    assert_eq!(super::relay_connected(&mut had_home, &[]), None, "startup, nothing picked yet");
    assert_eq!(super::relay_connected(&mut had_home, &[false]), Some(false), "connecting or dropped keeps its entry");
    assert_eq!(super::relay_connected(&mut had_home, &[true]), Some(true));
    assert_eq!(super::relay_connected(&mut had_home, &[]), Some(false), "net report found no relay");
}

#[tokio::test]
async fn a_phone_that_went_offline_is_phone_network() {
    let dir = tempfile::tempdir().unwrap();
    let r = rig(dir.path(), sample(Some(2), true));
    r.observe(0, &[view("s1", true, Some(0), 2)]);
    r.observe(1_000, &[view("s1", false, None, 2)]);
    r.run_until(10_000).await;
    r.observe(10_000, &[view("s1", true, Some(0), 2)]);
    r.watch.lock().phone_line("dev", &format!("{} page offline", iso(2_000)));
    r.run_until(10_000 + PHONE_WAIT_MS).await;
    assert_eq!(of(&records(dir.path()), "incident_close")[0]["verdict"], "phone_network");
}

#[tokio::test]
async fn a_fine_pc_and_a_silent_phone_is_unknown() {
    let dir = tempfile::tempdir().unwrap();
    let r = rig(dir.path(), sample(Some(2), true));
    r.observe(0, &[view("s1", true, Some(0), 2)]);
    r.observe(1_000, &[view("s1", false, None, 2)]);
    r.run_until(10_000).await;
    r.observe(10_000, &[view("s1", true, Some(0), 2)]);
    r.run_until(10_000 + PHONE_WAIT_MS).await;
    assert_eq!(of(&records(dir.path()), "incident_close")[0]["verdict"], "unknown");
}

/// One lost gateway probe in four is 25% loss: `pc_network` even with fast answers.
#[tokio::test]
async fn gateway_loss_over_five_percent_is_pc_network() {
    let dir = tempfile::tempdir().unwrap();
    let r = rig(dir.path(), sample(Some(2), true));
    r.observe(0, &[view("s1", true, Some(0), 2)]);
    r.observe(1_000, &[view("s1", false, None, 2)]);
    r.run_until(6_000).await;
    *r.probes.sample.lock().unwrap() = sample(None, true);
    r.run_until(11_000).await;
    *r.probes.sample.lock().unwrap() = sample(Some(2), true);
    r.run_until(16_000).await;
    r.observe(16_000, &[view("s1", true, Some(0), 2)]);
    r.run_until(16_000 + PHONE_WAIT_MS).await;
    let recs = records(dir.path());
    let close = of(&recs, "incident_close");
    assert_eq!(close[0]["verdict"], "pc_network");
    assert_eq!(close[0]["gw_loss_pct"], 25.0);
}

/// A phone that never returns: 5 s samples for two minutes, 30 s after, closed as not
/// back at ten minutes, and nothing sampled after that.
#[tokio::test]
async fn a_phone_that_never_returns_is_given_up_after_ten_minutes() {
    let dir = tempfile::tempdir().unwrap();
    let r = rig(dir.path(), sample(Some(2), true));
    r.observe(0, &[view("s1", true, Some(0), 2)]);
    r.observe(1_000, &[view("s1", false, None, 2)]);
    r.run_until(1_000 + MAX_OPEN_MS + 5 * 60_000).await;
    let recs = records(dir.path());
    let times: Vec<u64> = of(&recs, "sample").iter().map(|s| s["at"].as_u64().unwrap() - T0 - 1_000).collect();
    let (fast, slow): (Vec<u64>, Vec<u64>) = times.iter().partition(|t| **t < FAST_FOR_MS);
    assert!(fast.windows(2).all(|w| w[1] - w[0] == FAST_EVERY_MS), "{fast:?}");
    assert!(slow.windows(2).all(|w| w[1] - w[0] == SLOW_EVERY_MS), "{slow:?}");
    assert_eq!(fast.len() as u64, FAST_FOR_MS / FAST_EVERY_MS);
    assert!(*times.last().unwrap() < MAX_OPEN_MS, "no sample once the incident is given up");
    let close = of(&recs, "incident_close");
    assert_eq!(close.len(), 1);
    assert_eq!(close[0]["back"], false);
    assert_eq!(close[0]["ended"], "gave_up");
    assert_eq!(close[0]["gone_ms"], MAX_OPEN_MS);
    assert_eq!(close[0]["at"].as_u64().unwrap() - T0, 1_000 + MAX_OPEN_MS, "written at once: no phone lines to wait for");
}

/// Without an incident the watch takes no sample at all; it only wakes every 30 s.
#[tokio::test]
async fn nothing_is_sampled_while_no_incident_is_open() {
    let dir = tempfile::tempdir().unwrap();
    let r = rig(dir.path(), sample(Some(2), true));
    r.observe(0, &[view("s1", true, Some(0), 2)]);
    assert_eq!(r.watch.step().await.as_millis() as u64, IDLE_TICK_MS);
    r.run_until(10 * 60_000).await;
    assert_eq!(r.probes.samples.load(Ordering::SeqCst), 0);
    assert_eq!(r.probes.contexts.load(Ordering::SeqCst), 0);
    assert!(records(dir.path()).is_empty());
}

/// A wake 60 s later than planned is a PC that slept: the incident it caused is `pc_off`.
#[tokio::test]
async fn a_pc_that_slept_is_pc_off() {
    let dir = tempfile::tempdir().unwrap();
    let r = rig(dir.path(), sample(Some(2), true));
    r.observe(0, &[view("s1", true, Some(0), 2)]);
    let wait = r.watch.step().await.as_millis() as u64;
    r.at(wait + 60_000);
    r.watch.step().await;
    r.observe(wait + 61_000, &[view("s1", false, None, 2)]);
    r.run_until(wait + 70_000).await;
    r.observe(wait + 70_000, &[view("s1", true, Some(0), 2)]);
    r.run_until(wait + 70_000 + PHONE_WAIT_MS).await;
    let recs = records(dir.path());
    assert_eq!(of(&recs, "pc_sleep").len(), 1, "the gap is counted once");
    assert_eq!(of(&recs, "incident_close")[0]["verdict"], "pc_off");
}

/// A silent attached session opens an incident before QUIC notices; it closes as
/// resumed when the phone's pings come back on the same session.
#[tokio::test]
async fn a_silent_attached_session_is_an_incident_until_it_speaks_again() {
    let dir = tempfile::tempdir().unwrap();
    let r = rig(dir.path(), sample(Some(2), true));
    r.observe(0, &[view("s1", true, Some(0), 2)]);
    r.observe(20_000, &[view("s1", true, Some(20_000), 2)]);
    assert!(records(dir.path()).is_empty(), "two missed pings are not an incident yet");
    r.observe(26_000, &[view("s1", true, Some(26_000), 2)]);
    r.run_until(30_000).await;
    r.observe(30_000, &[view("s1", true, Some(200), 2)]);
    r.run_until(30_000 + PHONE_WAIT_MS).await;
    let recs = records(dir.path());
    assert_eq!(of(&recs, "incident_open")[0]["cause"], "quiet");
    let close = of(&recs, "incident_close");
    assert_eq!(close[0]["resumed"], true);
    assert_eq!(close[0]["gone_ms"], 4_000);
}

/// The phone closes an idle session itself (no streams for 30 s): not a vanish.
#[tokio::test]
async fn a_session_without_streams_closing_is_not_an_incident() {
    let dir = tempfile::tempdir().unwrap();
    let r = rig(dir.path(), sample(Some(2), true));
    r.observe(0, &[view("s1", true, Some(0), 0)]);
    r.observe(1_000, &[view("s1", false, None, 0)]);
    r.run_until(60_000).await;
    assert!(records(dir.path()).is_empty());
}

/// A refused resume or an expired grace: the phone comes back on a new session.
#[tokio::test]
async fn a_new_session_ends_the_incident_as_a_fresh_start() {
    let dir = tempfile::tempdir().unwrap();
    let r = rig(dir.path(), sample(Some(2), true));
    r.observe(0, &[view("old", true, Some(0), 2)]);
    r.observe(1_000, &[view("old", false, None, 2)]);
    r.run_until(12_000).await;
    r.observe(12_000, &[view("old", false, None, 2), view("new", true, Some(0), 1)]);
    r.run_until(12_000 + PHONE_WAIT_MS).await;
    let close = records(dir.path()).into_iter().filter(|r| r["t"] == "incident_close").collect::<Vec<_>>();
    assert_eq!(close.len(), 1);
    assert_eq!(close[0]["resumed"], false);
    assert_eq!(close[0]["ended"], "fresh");
}

/// The daemon's exit closes an open incident as `pc_off` and leaves the `pc_off` mark;
/// the next start's `pc_on` says the stop was clean and how long ago it was.
#[tokio::test]
async fn exit_writes_pc_off_and_the_next_start_a_clean_pc_on() {
    let dir = tempfile::tempdir().unwrap();
    let r = rig(dir.path(), sample(Some(2), true));
    r.watch.mark_start();
    r.observe(0, &[view("s1", true, Some(0), 2)]);
    r.observe(1_000, &[view("s1", false, None, 2)]);
    r.run_until(5_000).await;
    r.at(6_000);
    r.watch.stop("ctrl_c");
    let recs = records(dir.path());
    assert_eq!(recs[0]["t"], "pc_on");
    assert_eq!(recs[0]["clean"], false, "a first start has no clean stop behind it");
    let close = of(&recs, "incident_close");
    assert_eq!(close[0]["verdict"], "pc_off");
    assert_eq!(close[0]["ended"], "exit");
    assert_eq!(recs.last().unwrap()["t"], "pc_off");
    assert_eq!(recs.last().unwrap()["reason"], "ctrl_c");

    let next = rig(dir.path(), sample(Some(2), true));
    next.at(3_600_000);
    next.watch.mark_start();
    let on = records(dir.path()).pop().unwrap();
    assert_eq!(on["t"], "pc_on");
    assert_eq!(on["clean"], true);
    assert_eq!(on["after_ms"], 3_600_000 - 6_000);
}

/// Closing the tunnel after `stop` detaches every session; none of that is written after
/// the `pc_off` mark, so the next start still reads a clean stop.
#[tokio::test]
async fn nothing_is_written_after_the_pc_off_mark() {
    let dir = tempfile::tempdir().unwrap();
    let r = rig(dir.path(), sample(Some(2), true));
    r.observe(0, &[view("s1", true, Some(0), 2)]);
    r.at(1_000);
    r.watch.stop("shutdown");
    r.observe(1_200, &[view("s1", false, None, 2)]);
    r.run_until(30_000).await;
    let recs = records(dir.path());
    assert_eq!(recs.len(), 1, "{recs:?}");
    assert_eq!(recs[0]["t"], "pc_off");
    assert_eq!(r.probes.samples.load(Ordering::SeqCst), 0);
}

/// The first outage's context said every adapter was down. A second outage minutes later
/// reads its own, so its verdict is not that stale "no network adapter up".
#[tokio::test]
async fn each_outage_reads_its_own_context() {
    let dir = tempfile::tempdir().unwrap();
    let r = rig(dir.path(), sample(Some(2), true));
    *r.probes.ctx.lock().unwrap() =
        Context { adapters: vec![Adapter { name: "Wi-Fi".into(), up: false, mbps: None }], ..gw_context() };
    r.observe(0, &[view("s1", true, Some(0), 2)]);
    r.observe(1_000, &[view("s1", false, None, 2)]);
    r.run_until(10_000).await;
    r.observe(10_000, &[view("s1", true, Some(0), 2)]);
    r.run_until(200_000).await;
    *r.probes.ctx.lock().unwrap() =
        Context { adapters: vec![Adapter { name: "Wi-Fi".into(), up: true, mbps: Some(300) }], ..gw_context() };
    r.observe(200_000, &[view("s1", false, None, 2)]);
    r.run_until(210_000).await;
    r.observe(210_000, &[view("s1", true, Some(0), 2)]);
    r.run_until(210_000 + PHONE_WAIT_MS).await;
    let recs = records(dir.path());
    let close = of(&recs, "incident_close");
    assert_eq!(close.len(), 2);
    assert_eq!(close[0]["verdict"], "pc_network");
    assert_eq!(close[1]["verdict"], "unknown", "{}", close[1]["why"]);
    assert_eq!(r.probes.contexts.load(Ordering::SeqCst), 2);
}

/// A router that answers no probe at all (no open port, no ping) is not a lossy one.
#[tokio::test]
async fn a_gateway_that_never_answered_counts_no_loss() {
    let dir = tempfile::tempdir().unwrap();
    let r = rig(dir.path(), sample(None, true));
    r.observe(0, &[view("s1", true, Some(0), 2)]);
    r.observe(1_000, &[view("s1", false, None, 2)]);
    r.run_until(20_000).await;
    r.observe(20_000, &[view("s1", true, Some(0), 2)]);
    r.run_until(20_000 + PHONE_WAIT_MS).await;
    let recs = records(dir.path());
    let close = of(&recs, "incident_close");
    assert_eq!(close[0]["gw_loss_pct"], 100.0, "the raw loss is still written");
    assert_eq!(close[0]["verdict"], "unknown");
}

/// A gateway never seen answering, lost in every probe while the relay is out of reach
/// too (no connect, and iroh not connected to it): the PC's own way out was down.
#[tokio::test]
async fn a_dead_gateway_with_the_relay_out_of_reach_is_pc_network() {
    let dir = tempfile::tempdir().unwrap();
    let r = rig(dir.path(), Sample { relay_ms: None, ..sample(None, false) });
    r.observe(0, &[view("s1", true, Some(0), 2)]);
    r.observe(1_000, &[view("s1", false, None, 2)]);
    r.run_until(20_000).await;
    r.observe(20_000, &[view("s1", true, Some(0), 2)]);
    r.run_until(20_000 + PHONE_WAIT_MS).await;
    assert_eq!(of(&records(dir.path()), "incident_close")[0]["verdict"], "pc_network");
}

/// A mute router and a relay connect probe that failed while iroh stayed connected to
/// that relay: the PC's way out worked, so the router's silence is no loss.
#[tokio::test]
async fn a_mute_gateway_and_a_failed_relay_probe_on_a_connected_relay_is_not_pc_network() {
    let dir = tempfile::tempdir().unwrap();
    let r = rig(dir.path(), Sample { relay_ms: None, ..sample(None, true) });
    r.observe(0, &[view("s1", true, Some(0), 2)]);
    r.observe(1_000, &[view("s1", false, None, 2)]);
    r.run_until(20_000).await;
    r.observe(20_000, &[view("s1", true, Some(0), 2)]);
    r.run_until(20_000 + PHONE_WAIT_MS).await;
    let recs = records(dir.path());
    let close = of(&recs, "incident_close");
    assert_eq!(close[0]["verdict"], "unknown", "{}", close[0]["why"]);
}

/// The relay resolves to an address that refuses (an AAAA with no route) before one that
/// accepts: the probe still measures the relay.
#[tokio::test]
async fn a_relay_probe_tries_every_address_it_resolved() {
    let open = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let refused = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap();
    let ms = probes::relay_connect([refused, open.local_addr().unwrap()]).await;
    assert!(ms.is_some(), "the second address accepts");
}

/// Two paired phones: phone B starting a session while phone A's incident is open is not
/// A coming back, so A's incident stays open and ends when A itself resumes.
#[tokio::test]
async fn another_phones_new_session_leaves_the_first_phones_incident_open() {
    let dir = tempfile::tempdir().unwrap();
    let r = rig(dir.path(), sample(Some(2), true));
    r.observe(0, &[phone_view("a", true, 2, "phone-a")]);
    r.observe(1_000, &[phone_view("a", false, 2, "phone-a")]);
    r.run_until(10_000).await;
    r.observe(10_000, &[phone_view("a", false, 2, "phone-a"), phone_view("b", true, 1, "phone-b")]);
    r.run_until(20_000).await;
    assert!(of(&records(dir.path()), "incident_close").is_empty(), "phone B is not phone A back");
    r.observe(20_000, &[phone_view("a", true, 2, "phone-a"), phone_view("b", true, 1, "phone-b")]);
    r.run_until(20_000 + PHONE_WAIT_MS).await;
    let recs = records(dir.path());
    let close = of(&recs, "incident_close");
    assert_eq!(close.len(), 1);
    assert_eq!(close[0]["ended"], "resumed");
    assert_eq!(close[0]["gone_ms"], 19_000);
}

/// The same phone back on a new session still ends its own incident as a fresh start.
#[tokio::test]
async fn the_same_phone_on_a_new_session_ends_its_incident_as_fresh() {
    let dir = tempfile::tempdir().unwrap();
    let r = rig(dir.path(), sample(Some(2), true));
    r.observe(0, &[phone_view("old", true, 2, "phone-a")]);
    r.observe(1_000, &[phone_view("old", false, 2, "phone-a")]);
    r.run_until(12_000).await;
    r.observe(12_000, &[phone_view("old", false, 2, "phone-a"), phone_view("new", true, 1, "phone-a")]);
    r.run_until(12_000 + PHONE_WAIT_MS).await;
    let recs = records(dir.path());
    let close = of(&recs, "incident_close");
    assert_eq!(close.len(), 1);
    assert_eq!(close[0]["ended"], "fresh");
}

/// A pass whose probes take 40 s is not a PC that slept, even when the session driver's
/// 250 ms reports tick the clock while it runs.
#[test]
fn a_slow_pass_is_not_a_sleep() {
    let mut t = Tracker::default();
    let wait = t.next_wake(T0, None);
    t.begin_step(T0 + wait);
    t.clock_tick(T0 + wait + 40_000);
    t.next_wake(T0 + wait + 40_000, None);
    let (recs, _) = t.drain();
    assert!(recs.iter().all(|r| r["t"] != "pc_sleep"), "{recs:?}");
}

/// A pass planned early for the request counters' minute is the wake a sleep is judged
/// against: 25 s late on a 5 s wait is a sleep, though it is inside the idle 30 s.
#[test]
fn a_sleep_after_a_short_wait_for_the_minute_is_still_seen() {
    let mut t = Tracker::default();
    t.begin_step(T0);
    assert_eq!(t.next_wake(T0, Some(5_000)), 5_000);
    t.begin_step(T0 + 5_000 + 25_000);
    let (recs, _) = t.drain();
    assert_eq!(recs.iter().filter(|r| r["t"] == "pc_sleep").count(), 1, "{recs:?}");
}

/// The phone went silent on a still-attached session and came back on a new one before
/// the dead-peer rule detached the old: the new session ends the incident.
#[tokio::test]
async fn a_new_session_ends_a_quiet_incident() {
    let dir = tempfile::tempdir().unwrap();
    let r = rig(dir.path(), sample(Some(2), true));
    r.observe(0, &[view("old", true, Some(0), 2)]);
    r.observe(26_000, &[view("old", true, Some(26_000), 2)]);
    r.run_until(40_000).await;
    r.observe(40_000, &[view("old", true, Some(40_000), 2), view("new", true, Some(0), 1)]);
    r.observe(40_250, &[view("old", true, Some(40_250), 2), view("new", true, Some(0), 1)]);
    r.run_until(60_000).await;
    r.observe(60_000, &[view("old", false, None, 2), view("new", true, Some(0), 1)]);
    r.run_until(60_000 + PHONE_WAIT_MS).await;
    let recs = records(dir.path());
    assert_eq!(of(&recs, "incident_open").len(), 1, "the old session's silence and detach are the same vanish");
    let close = of(&recs, "incident_close").into_iter().cloned().collect::<Vec<_>>();
    assert_eq!(close.len(), 1);
    assert_eq!(close[0]["ended"], "fresh");
    assert_eq!(close[0]["gone_ms"], 14_000);
}

/// A superseded session that speaks again is live: its next vanish is an incident.
#[tokio::test]
async fn a_superseded_session_that_resumes_is_watched_again() {
    let dir = tempfile::tempdir().unwrap();
    let r = rig(dir.path(), sample(Some(2), true));
    r.observe(0, &[view("old", true, Some(0), 2)]);
    r.observe(26_000, &[view("old", true, Some(26_000), 2)]);
    r.observe(30_000, &[view("old", true, Some(30_000), 2), view("new", true, Some(0), 1)]);
    r.observe(31_000, &[view("old", true, Some(100), 2), view("new", true, Some(0), 1)]);
    r.observe(32_000, &[view("old", false, None, 2), view("new", true, Some(0), 1)]);
    r.run_until(40_000).await;
    assert_eq!(of(&records(dir.path()), "incident_open").len(), 2);
}

#[test]
fn a_failed_rotate_keeps_appending() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::with_cap(dir.path(), 50);
    // A non-empty directory where the old file goes: neither removed nor replaced.
    let old = store.path().with_extension("jsonl.1");
    std::fs::create_dir_all(old.join("held")).unwrap();
    for n in 0..5 {
        store.append(&[serde_json::json!({"t": "x", "n": n, "pad": "0123456789012345678901234567890123456789"})]).unwrap();
    }
    assert_eq!(records(dir.path()).len(), 5);
}

#[test]
fn the_store_rotates_at_its_cap_and_keeps_one_old_file() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::with_cap(dir.path(), 200);
    for n in 0..20 {
        store.append(&[serde_json::json!({"t": "x", "n": n, "pad": "0123456789012345678901234567890123456789"})]).unwrap();
    }
    let live = std::fs::metadata(store.path()).unwrap().len();
    assert!(live < 400, "the live file stays near its cap: {live}");
    assert!(store.path().with_extension("jsonl.1").exists());
    let names: Vec<_> = std::fs::read_dir(store.path().parent().unwrap()).unwrap().collect();
    assert_eq!(names.len(), 2, "one old file only");
    assert_eq!(store.last_record().unwrap()["n"], 19);
}

#[test]
fn probe_output_parsers() {
    let route = "IPv4 Route Table\n===\nActive Routes:\nNetwork Destination        Netmask          Gateway       Interface  Metric\n          0.0.0.0          0.0.0.0    10.0.0.1   10.0.0.20     50\n          0.0.0.0          0.0.0.0    192.168.178.1   192.168.178.20     25\n";
    assert_eq!(probes::parse_route_print(route), Some("192.168.178.1".parse().unwrap()));
    assert_eq!(probes::parse_macos_route("   route to: default\n    gateway: 192.168.1.1\n"), Some("192.168.1.1".parse().unwrap()));
    assert_eq!(probes::parse_ip_route("default via 10.1.2.1 dev wlan0 proto dhcp metric 600\n"), Some("10.1.2.1".parse().unwrap()));
    assert_eq!(probes::parse_ping_ms("Reply from 192.168.178.1: bytes=32 time=732ms TTL=64"), Some(732));
    assert_eq!(probes::parse_ping_ms("Odgovor od 192.168.178.1: bajtova=32 vrijeme<1ms TTL=64"), Some(1));
    assert_eq!(probes::parse_ping_ms("64 bytes from 10.0.0.1: icmp_seq=1 ttl=64 time=12.6 ms"), Some(13));
    assert_eq!(probes::parse_ping_ms("Request timed out.\n    Packets: Sent = 1, Received = 0, Lost = 1 (100% loss),"), None);
    let adapters = probes::parse_windows_adapters("Ethernet|Up|100 Mbps\r\nWi-Fi|Disconnected|0 bps\r\n");
    assert_eq!(adapters.len(), 2);
    assert!(adapters[0].up && adapters[0].mbps == Some(100));
    assert!(!adapters[1].up && adapters[1].mbps.is_none());
    assert_eq!(probes::parse_link_speed("2.5 Gbps"), Some(2500));
    assert_eq!(probes::relay_host("https://euc1-1.relay.n0.iroh.link./").as_deref(), Some("euc1-1.relay.n0.iroh.link"));
    assert_eq!(probes::relay_host("https://relay.example:8443/x").as_deref(), Some("relay.example"));
}
