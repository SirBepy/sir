//! A small journal of what the tunnel and the app did, readable by the page.
//!
//! The phone's own events never reached the PC, so a "keeps disconnecting"
//! report could only be investigated from the PC's side. The page reads this
//! from the tunnel's journal port (the loopback port + 1) and uploads it; a
//! same-port path would ride a kept-alive connection that is already spliced
//! to the PC. The journal is process-wide
//! (`global`) because the tunnel is rebuilt when the user switches PC and the
//! history must outlive that.
//!
//! On the phone it is also kept on disk (`attach_dir`, called once the Kotlin
//! side names its folder, see `link_life.rs`): every event is appended to
//! `journal-0.log`, rolled to `journal-1.log` at `FILE_ROLL_BYTES`, and a new
//! process loads the newest `CAPACITY` lines back, so what happened before
//! Android froze or killed the app is still there to upload when the link
//! returns. The page uploads only events newer than the newest one the PC
//! already has (`upTunnelT` in `link-journal.ts`), so reloaded lines are not
//! sent twice.
//!
//! Details never carry a token, a full endpoint id or an address.

use std::collections::VecDeque;
use std::fs::{File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex};

const CAPACITY: usize = 200;
/// Long enough for the `score` line (about 350 characters); every other event is far shorter.
const DETAIL_MAX_CHARS: usize = 400;

/// Events of one of these kinds that arrive for the same connection within
/// `FOLD_WINDOW_MS` of the first are one line with `n=`: a dashboard burst wrote
/// ten `stream_slow` lines in 1 ms and pushed everything older out of the ring.
const FOLD_KINDS: [&str; 1] = ["stream_slow"];
const FOLD_WINDOW_MS: u64 = 1_000;

/// The lines that say which network the phone was on (`net=`), once the Kotlin
/// side has said so (`set_net`).
const NET_KINDS: [&str; 4] = ["dial_ok", "dial_fail", "uplink_dead", "score"];

/// Two files of this size at most: about 5,000 lines each.
pub(crate) const FILE_ROLL_BYTES: u64 = 1024 * 1024;
pub(crate) const CURRENT_FILE: &str = "journal-0.log";
pub(crate) const OLD_FILE: &str = "journal-1.log";

struct Event {
    t: u64,
    k: String,
    d: String,
    /// Events folded into this one (1 for a plain event).
    n: u32,
    /// When the first folded event arrived; `t` is the newest one's, so a line
    /// that grew after the page uploaded it is newer than what the PC has.
    burst_start: u64,
}

impl Event {
    fn detail(&self) -> String {
        if self.n > 1 {
            format!("{} n={}", self.d, self.n).chars().take(DETAIL_MAX_CHARS).collect()
        } else {
            self.d.clone()
        }
    }

    fn json_into(&self, out: &mut String) {
        out.push_str(&format!("{{\"t\":{},\"k\":\"", self.t));
        escape_into(out, &self.k);
        out.push_str("\",\"d\":\"");
        escape_into(out, &self.detail());
        out.push_str("\"}");
    }
}

/// Which connection a foldable line is about: the `/1` prefix and the
/// connection's `id=`, or, for a line with no connection, its last word
/// (`dialing`, `no_connection`).
fn fold_key(d: &str) -> (bool, &str) {
    let id = d.split(' ').find_map(|part| part.strip_prefix("id=")).or_else(|| d.split(' ').find(|w| !w.contains('=')));
    (d.starts_with(SESSION_CONN), id.unwrap_or(""))
}

/// The open journal file and its size, so a roll needs no stat per line.
struct Sink {
    dir: PathBuf,
    file: File,
    bytes: u64,
    roll_at: u64,
}

impl Sink {
    fn write(&mut self, e: &Event) -> std::io::Result<()> {
        let mut line = String::new();
        e.json_into(&mut line);
        line.push('\n');
        if self.bytes > 0 && self.bytes + line.len() as u64 > self.roll_at {
            let current = self.dir.join(CURRENT_FILE);
            let old = self.dir.join(OLD_FILE);
            // Windows (the host tests) refuses a rename onto an existing file.
            let _ = std::fs::remove_file(&old);
            std::fs::rename(&current, &old)?;
            self.file = OpenOptions::new().create(true).append(true).open(&current)?;
            self.bytes = 0;
        }
        self.file.write_all(line.as_bytes())?;
        self.bytes += line.len() as u64;
        Ok(())
    }
}

struct Inner {
    events: VecDeque<Event>,
    /// The newest event may still fold, so it is not in the file yet.
    last_open: bool,
    sink: Option<Sink>,
    /// `attach_dir` ran, even if its file failed, so the earlier lines load once.
    attached: bool,
    /// The phone's network as `LinkLifecycle.kt` last reported it.
    net: Option<String>,
}

impl Inner {
    fn folds_into_last(&self, now_ms: u64, kind: &str, detail: &str) -> bool {
        let Some(last) = self.events.back() else { return false };
        self.last_open
            && FOLD_KINDS.contains(&kind)
            && last.k == kind
            && now_ms >= last.burst_start
            && now_ms - last.burst_start < FOLD_WINDOW_MS
            && fold_key(&last.d) == fold_key(detail)
    }

    /// Writes the newest event to the file, if there is one.
    fn write_last(&mut self) {
        let Inner { events, sink, .. } = self;
        let (Some(s), Some(e)) = (sink.as_mut(), events.back()) else { return };
        if let Err(err) = s.write(e) {
            // One warning, then memory only: a full disk must not cost a write per event.
            log::warn!("link journal file write failed, keeping it in memory only: {err}");
            *sink = None;
        }
    }

    fn close_open(&mut self) {
        if self.last_open {
            self.last_open = false;
            self.write_last();
        }
    }
}

/// Which of the tunnel's connections a line is about. `z0` is the plain
/// `conductor/remote/0` connection the page's sockets ride and its lines carry no
/// label; `s1` is the `/1` session connection, and every detail about it starts
/// with `SESSION_CONN` so the two never blur (the scoreboard script keys on it).
pub(crate) const SESSION_CONN: &str = "conn=s1 alpn=1";

pub struct Journal {
    /// A std mutex: held for a push, a file append or a copy only, never across an await.
    inner: Mutex<Inner>,
    roll_at: u64,
}

static GLOBAL: LazyLock<Arc<Journal>> = LazyLock::new(|| Arc::new(Journal::new()));

/// The journal every tunnel of this process writes to.
pub fn global() -> Arc<Journal> {
    GLOBAL.clone()
}

impl Journal {
    pub fn new() -> Self {
        Self::with_roll_at(FILE_ROLL_BYTES)
    }

    /// A journal whose file rolls at `roll_at` bytes; a parameter so a test need not write a megabyte.
    pub(crate) fn with_roll_at(roll_at: u64) -> Self {
        Self { inner: Mutex::new(Inner { events: VecDeque::new(), last_open: false, sink: None, attached: false, net: None }), roll_at }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// Appends an event stamped `now_ms` (wall clock), dropping the oldest past
    /// `CAPACITY`. A `stream_slow` for the connection of the one before it, inside
    /// `FOLD_WINDOW_MS`, folds into it instead.
    pub fn record(&self, now_ms: u64, kind: &str, detail: &str) {
        let mut inner = self.lock();
        let net = match &inner.net {
            Some(net) if NET_KINDS.contains(&kind) => format!(" net={net}"),
            _ => String::new(),
        };
        // The cut takes from the detail, so a long error still ends with its network.
        let mut detail: String = detail.chars().take(DETAIL_MAX_CHARS.saturating_sub(net.len())).collect();
        detail.push_str(&net);
        if inner.folds_into_last(now_ms, kind, &detail) {
            if let Some(last) = inner.events.back_mut() {
                last.t = now_ms;
                last.d = detail;
                last.n += 1;
            }
            return;
        }
        inner.close_open();
        inner.events.push_back(Event { t: now_ms, k: kind.to_string(), d: detail, n: 1, burst_start: now_ms });
        if inner.events.len() > CAPACITY {
            inner.events.pop_front();
        }
        if FOLD_KINDS.contains(&kind) {
            inner.last_open = true;
        } else {
            inner.write_last();
        }
    }

    /// `record` for a line about the `/1` session connection.
    pub fn record_session(&self, now_ms: u64, kind: &str, detail: &str) {
        self.record(now_ms, kind, &format!("{SESSION_CONN} {detail}"));
    }

    /// Writes a folded line whose window has passed. The tunnel's watchdog calls
    /// it every tick, so a burst reaches the file within a few seconds even when
    /// nothing else happens after it.
    pub(crate) fn close_folds(&self, now_ms: u64) {
        let mut inner = self.lock();
        let due = inner.events.back().is_some_and(|last| now_ms.saturating_sub(last.burst_start) >= FOLD_WINDOW_MS);
        if due {
            inner.close_open();
        }
    }

    /// The network later `NET_KINDS` lines name; `None` leaves the field off.
    pub(crate) fn set_net(&self, net: Option<&str>) {
        self.lock().net = net.map(str::to_string);
    }

    /// Starts keeping the journal in `dir`: loads the newest `CAPACITY` lines an
    /// earlier process left there in front of this one's, and writes this
    /// process's events so far. A second call changes nothing.
    pub(crate) fn attach_dir(&self, dir: &Path) -> std::io::Result<()> {
        let mut inner = self.lock();
        if inner.attached {
            return Ok(());
        }
        inner.attached = true;
        std::fs::create_dir_all(dir)?;
        let earlier = read_tail(dir, CAPACITY);
        let mine = std::mem::take(&mut inner.events);
        let mine_len = mine.len();
        let mut merged: VecDeque<Event> = earlier.into();
        merged.extend(mine);
        while merged.len() > CAPACITY {
            merged.pop_front();
        }
        inner.events = merged;
        // The earlier process's lines are in the ring whether or not the file
        // opens; a failed open or write leaves this process in memory only.
        let len = inner.events.len();
        let unwritten = inner.events.range(len - mine_len..len - usize::from(inner.last_open));
        let sink = open_sink(dir, self.roll_at, unwritten)?;
        inner.sink = Some(sink);
        Ok(())
    }

    /// The whole journal as JSON, newest event last. Reading does not clear it.
    pub fn snapshot_json(&self, now_ms: u64) -> String {
        let inner = self.lock();
        let mut out = format!("{{\"v\":1,\"now_ms\":{now_ms},\"events\":[");
        for (i, e) in inner.events.iter().enumerate() {
            if i > 0 {
                out.push(',');
            }
            e.json_into(&mut out);
        }
        out.push_str("]}");
        out
    }
}

/// Opens `dir`'s current file for appending and writes `events` to it.
fn open_sink<'a>(dir: &Path, roll_at: u64, events: impl Iterator<Item = &'a Event>) -> std::io::Result<Sink> {
    let path = dir.join(CURRENT_FILE);
    let mut file = OpenOptions::new().create(true).append(true).open(&path)?;
    let mut bytes = file.metadata()?.len();
    // A kill mid-write leaves a line with no newline; the next one must not join it.
    if bytes > 0 && std::fs::read(&path)?.last() != Some(&b'\n') {
        file.write_all(b"\n")?;
        bytes += 1;
    }
    let mut sink = Sink { dir: dir.to_path_buf(), file, bytes, roll_at };
    for e in events {
        sink.write(e)?;
    }
    Ok(sink)
}

/// The newest `max` events of the two journal files, oldest first. A line that
/// does not parse (a write cut by a kill, even mid-character) is skipped.
fn read_tail(dir: &Path, max: usize) -> Vec<Event> {
    let mut out: VecDeque<Event> = VecDeque::new();
    for name in [OLD_FILE, CURRENT_FILE] {
        let Ok(bytes) = std::fs::read(dir.join(name)) else { continue };
        for line in bytes.split(|b| *b == b'\n') {
            let Ok(v) = serde_json::from_slice::<serde_json::Value>(line) else { continue };
            let (Some(t), Some(k), Some(d)) = (v["t"].as_u64(), v["k"].as_str(), v["d"].as_str()) else { continue };
            out.push_back(Event { t, k: k.to_string(), d: d.to_string(), n: 1, burst_start: t });
            if out.len() > max {
                out.pop_front();
            }
        }
    }
    out.into()
}

fn escape_into(out: &mut String, s: &str) {
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// A fresh, empty folder under the system temp dir, removed on drop.
    pub(crate) struct TempDir(pub(crate) PathBuf);

    impl TempDir {
        pub(crate) fn new(tag: &str) -> Self {
            static N: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
            let n = N.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
            let dir = std::env::temp_dir().join(format!("cc-link-journal-{tag}-{}-{n}-{nanos}", std::process::id()));
            std::fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn file_lines(dir: &Path, name: &str) -> Vec<String> {
        std::fs::read_to_string(dir.join(name)).unwrap_or_default().lines().map(str::to_string).collect()
    }

    #[test]
    fn the_ring_keeps_the_newest_200_and_drops_the_oldest() {
        let j = Journal::new();
        for i in 0..250u64 {
            j.record(i, "k", &format!("n{i}"));
        }
        let json = j.snapshot_json(1000);
        assert_eq!(json.matches("\"k\":\"k\"").count(), 200);
        assert!(!json.contains("\"d\":\"n49\""), "the oldest events are dropped");
        assert!(json.contains("\"d\":\"n50\""));
        assert!(json.find("\"d\":\"n50\"").unwrap() < json.find("\"d\":\"n249\"").unwrap(), "newest last");
        assert!(json.ends_with("\"d\":\"n249\"}]}"), "{json}");
    }

    #[test]
    fn snapshot_json_escapes_quote_backslash_newline_and_control_characters() {
        let j = Journal::new();
        j.record(5, "k", "a\"b\\c\nd\u{1}");
        assert_eq!(
            j.snapshot_json(9),
            "{\"v\":1,\"now_ms\":9,\"events\":[{\"t\":5,\"k\":\"k\",\"d\":\"a\\\"b\\\\c\\nd\\u0001\"}]}"
        );
    }

    #[test]
    fn an_empty_journal_is_valid_and_a_detail_is_cut_to_400_chars() {
        let j = Journal::new();
        assert_eq!(j.snapshot_json(1), "{\"v\":1,\"now_ms\":1,\"events\":[]}");
        j.record(2, "k", &"x".repeat(500));
        assert_eq!(j.snapshot_json(3).matches('x').count(), 400);
    }

    const SLOW_A: &str = "conn=s1 alpn=1 after=5s open=20 rx=14799 sent=3512 acked=2246 lost=16 id=7";

    #[test]
    fn a_burst_of_stream_slow_for_one_connection_in_one_second_is_one_line_with_n() {
        let j = Journal::new();
        j.record(1_000, "dial_ok", "ms=10");
        for i in 0..10u64 {
            j.record(1_000 + i * 50, "stream_slow", &SLOW_A.replace("open=20", &format!("open={}", 20 + i)));
        }
        let json = j.snapshot_json(2_000);
        assert_eq!(json.matches("\"k\":\"stream_slow\"").count(), 1, "{json}");
        // The newest counters and time, and how many lines it stands for.
        assert!(json.contains("\"t\":1450,\"k\":\"stream_slow\""), "{json}");
        assert!(json.contains("open=29 rx=14799"), "{json}");
        assert!(json.ends_with(" id=7 n=10\"}]}"), "{json}");
        assert!(json.contains("\"k\":\"dial_ok\""), "older events stay in the ring");
    }

    #[test]
    fn stream_slow_on_another_connection_or_after_the_window_is_a_line_of_its_own() {
        let j = Journal::new();
        j.record(0, "stream_slow", SLOW_A);
        j.record(10, "stream_slow", &SLOW_A.replace("id=7", "id=8"));
        j.record(20, "stream_slow", &SLOW_A.replace("conn=s1 alpn=1 ", "").replace("id=7", "id=8"));
        j.record(1_020, "stream_slow", &SLOW_A.replace("conn=s1 alpn=1 ", "").replace("id=7", "id=8"));
        assert_eq!(j.snapshot_json(0).matches("\"k\":\"stream_slow\"").count(), 4);
        // Another event in between ends a burst too, and no other kind ever folds.
        let k = Journal::new();
        k.record(0, "stream_slow", SLOW_A);
        k.record(1, "quiet", "secs=8");
        k.record(2, "stream_slow", SLOW_A);
        k.record(3, "quiet", "secs=8");
        let json = k.snapshot_json(0);
        assert_eq!(json.matches("\"k\":\"stream_slow\"").count(), 2, "{json}");
        assert_eq!(json.matches("\"k\":\"quiet\"").count(), 2, "{json}");
        assert!(!json.contains(" n="), "{json}");
    }

    #[test]
    fn the_network_is_named_on_dial_uplink_and_score_lines_once_known() {
        let j = Journal::new();
        j.record(0, "dial_ok", "ms=1");
        j.set_net(Some("wifi"));
        j.record_session(1, "dial_ok", "ms=2");
        j.record(2, "dial_fail", "attempt=1 timed out");
        j.record_session(3, "uplink_dead", "secs=8");
        j.record(4, "score", "win_s=300 alpn=0");
        j.record(5, "quiet", "secs=8");
        j.set_net(Some("cell"));
        j.record(6, "dial_ok", "ms=3");
        let json = j.snapshot_json(0);
        assert!(json.contains("\"d\":\"ms=1\""), "nothing is named before the phone says: {json}");
        assert!(json.contains("\"d\":\"conn=s1 alpn=1 ms=2 net=wifi\""), "{json}");
        assert!(json.contains("\"d\":\"attempt=1 timed out net=wifi\""), "{json}");
        assert!(json.contains("\"d\":\"conn=s1 alpn=1 secs=8 net=wifi\""), "{json}");
        assert!(json.contains("\"d\":\"win_s=300 alpn=0 net=wifi\""), "{json}");
        assert!(json.contains("\"d\":\"secs=8\""), "other kinds name no network: {json}");
        assert!(json.contains("\"d\":\"ms=3 net=cell\""), "{json}");
        // A long error is cut, not its network.
        j.record(7, "dial_fail", &"e".repeat(500));
        assert!(j.snapshot_json(0).ends_with(&format!("\"d\":\"{} net=cell\"}}]}}", "e".repeat(391))), "{}", j.snapshot_json(0));
    }

    #[test]
    fn an_attached_journal_writes_every_line_and_a_new_process_loads_them_back() {
        let dir = TempDir::new("reload");
        let before = Journal::new();
        before.record(1, "bind", "id=abcd ms=5");
        before.attach_dir(&dir.0).unwrap();
        before.record(2, "dial_ok", "ms=10");
        before.record(3, "drop", "no packets for 12s");
        assert_eq!(file_lines(&dir.0, CURRENT_FILE).len(), 3, "the event before the attach is written too");
        // Android killed the process; the next one starts with an empty ring.
        let after = Journal::new();
        after.record(10, "bind", "id=ef01 ms=4");
        after.attach_dir(&dir.0).unwrap();
        let json = after.snapshot_json(0);
        let order: Vec<usize> = ["\"t\":1,", "\"t\":2,", "\"t\":3,", "\"t\":10,"].iter().map(|t| json.find(t).unwrap_or_else(|| panic!("{t} in {json}"))).collect();
        assert!(order.windows(2).all(|w| w[0] < w[1]), "the earlier process's lines come first: {json}");
        assert_eq!(file_lines(&dir.0, CURRENT_FILE).len(), 4);
        // A second attach neither reloads nor rewrites.
        after.attach_dir(&dir.0).unwrap();
        assert_eq!(after.snapshot_json(0).matches("\"k\":\"bind\"").count(), 2);
        assert_eq!(file_lines(&dir.0, CURRENT_FILE).len(), 4);
    }

    #[test]
    fn a_folded_burst_reaches_the_file_once_as_its_folded_line() {
        let dir = TempDir::new("fold");
        let j = Journal::new();
        j.attach_dir(&dir.0).unwrap();
        for i in 0..5u64 {
            j.record(100 + i, "stream_slow", SLOW_A);
        }
        assert!(file_lines(&dir.0, CURRENT_FILE).is_empty(), "an open burst is not written yet");
        j.close_folds(500);
        assert!(file_lines(&dir.0, CURRENT_FILE).is_empty(), "not before its window has passed");
        j.close_folds(1_100);
        let lines = file_lines(&dir.0, CURRENT_FILE);
        assert_eq!(lines.len(), 1, "{lines:?}");
        assert!(lines[0].ends_with(" id=7 n=5\"}"), "{lines:?}");
        // A later event of another kind writes an open burst at once.
        j.record(5_000, "stream_slow", SLOW_A);
        j.record(5_001, "stream_slow", SLOW_A);
        j.record(5_002, "drop", "x");
        let lines = file_lines(&dir.0, CURRENT_FILE);
        assert_eq!(lines.len(), 3, "{lines:?}");
        assert!(lines[1].ends_with(" n=2\"}") && lines[2].contains("\"k\":\"drop\""), "{lines:?}");
        // The folded line, reloaded, keeps its count.
        let next = Journal::new();
        next.attach_dir(&dir.0).unwrap();
        assert!(next.snapshot_json(0).contains("id=7 n=5\""));
    }

    #[test]
    fn the_file_rolls_into_one_old_file_and_both_are_read_back() {
        let dir = TempDir::new("roll");
        let j = Journal::with_roll_at(300);
        j.attach_dir(&dir.0).unwrap();
        for i in 0..20u64 {
            j.record(i, "tick_late", &format!("late_ms={i:04}"));
        }
        let current = file_lines(&dir.0, CURRENT_FILE);
        let old = file_lines(&dir.0, OLD_FILE);
        assert!(!current.is_empty() && !old.is_empty());
        assert!(std::fs::metadata(dir.0.join(CURRENT_FILE)).unwrap().len() <= 300);
        assert!(std::fs::metadata(dir.0.join(OLD_FILE)).unwrap().len() <= 300);
        assert!(current.last().unwrap().contains("late_ms=0019"));
        // Only two files: the oldest lines are gone, the rest load in order.
        assert!(!dir.0.join("journal-2.log").exists());
        let next = Journal::new();
        next.attach_dir(&dir.0).unwrap();
        let json = next.snapshot_json(0);
        assert_eq!(json.matches("\"k\":\"tick_late\"").count(), current.len() + old.len());
        assert!(json.ends_with("late_ms=0019\"}]}"), "{json}");
    }

    #[test]
    fn a_line_cut_by_a_kill_is_skipped_on_reload() {
        let dir = TempDir::new("cut");
        std::fs::write(dir.0.join(CURRENT_FILE), "{\"t\":1,\"k\":\"bind\",\"d\":\"ok\"}\n{\"t\":2,\"k\":\"dro").unwrap();
        let j = Journal::new();
        j.attach_dir(&dir.0).unwrap();
        let json = j.snapshot_json(0);
        assert_eq!(json, "{\"v\":1,\"now_ms\":0,\"events\":[{\"t\":1,\"k\":\"bind\",\"d\":\"ok\"}]}");
        // The next line starts on a line of its own, so it survives the next reload.
        j.record(3, "drop", "x");
        let next = Journal::new();
        next.attach_dir(&dir.0).unwrap();
        assert!(next.snapshot_json(0).contains("{\"t\":3,\"k\":\"drop\",\"d\":\"x\"}"), "{}", next.snapshot_json(0));
    }

    #[test]
    fn a_line_cut_inside_a_character_costs_only_that_line() {
        let dir = TempDir::new("utf8");
        // Line 2 is whole but for a broken character, so only the bad byte can reject it.
        let mut bytes = b"{\"t\":1,\"k\":\"bind\",\"d\":\"ok\"}\n{\"t\":2,\"k\":\"drop\",\"d\":\"caf".to_vec();
        bytes.push(0xC3);
        bytes.extend_from_slice(b"\"}\n{\"t\":3,\"k\":\"dial_ok\",\"d\":\"ms=4\"}\n");
        std::fs::write(dir.0.join(CURRENT_FILE), bytes).unwrap();
        let j = Journal::new();
        j.attach_dir(&dir.0).unwrap();
        let json = j.snapshot_json(0);
        assert!(json.contains("\"t\":1,") && json.contains("\"t\":3,") && !json.contains("\"t\":2,"), "{json}");
    }

    #[test]
    fn a_folder_that_cannot_hold_the_file_still_loads_nothing_twice_and_keeps_the_ring() {
        let dir = TempDir::new("nofile");
        // A folder where the file should be: the open fails.
        std::fs::create_dir_all(dir.0.join(CURRENT_FILE)).unwrap();
        std::fs::write(dir.0.join(OLD_FILE), "{\"t\":0,\"k\":\"bind\",\"d\":\"earlier\"}\n").unwrap();
        let j = Journal::new();
        j.record(1, "bind", "ok");
        assert!(j.attach_dir(&dir.0).is_err());
        assert!(j.attach_dir(&dir.0).is_ok(), "a second call changes nothing");
        j.record(2, "drop", "x");
        let json = j.snapshot_json(0);
        assert_eq!(json.matches("\"d\":\"earlier\"").count(), 1, "the earlier line loads once: {json}");
        assert_eq!(json.matches("\"d\":\"ok\"").count(), 1, "{json}");
        assert!(json.contains("\"k\":\"drop\""), "{json}");
    }
}
