//! Who holds a claim or an id marker, and whether that process is still the one
//! that wrote it. The file format is the older PowerShell scripts' (`session:`,
//! `pid:`, `procStartTicks:`, `started:` lines) so each side can read the
//! other's files.

use std::time::SystemTime;

/// Seconds between 0001-01-01 and 1970-01-01, to turn a Unix time into the
/// .NET `DateTime` ticks the scripts record as `procStartTicks`.
const DOTNET_EPOCH_OFFSET_SECS: i64 = 62_135_596_800;
const TICKS_PER_SEC: i64 = 10_000_000;
/// `procStartTicks` of two reads of one process differ by sub-second rounding.
const START_TOLERANCE_SECS: i64 = 2;

/// The process a claim or marker is written for.
#[derive(Clone, Debug)]
pub struct Owner {
    pub session: String,
    pub pid: u32,
    /// Start time of `pid` in .NET ticks (local time), when known.
    pub start_ticks: Option<i64>,
    /// The main chat a sub works for. A finish run's main chat claims the todos and hands
    /// them to its subs, so its claim counts as the sub's own when the sub completes one.
    /// Never written into a file.
    pub on_behalf_of: Option<String>,
}

impl Owner {
    /// An owner whose start time is read from the live process `pid`. Pid 0 is a chat with no
    /// process of its own, so it records no start time.
    pub fn of_process(session: &str, pid: u32) -> Owner {
        let start_ticks = if pid == 0 { None } else { crate::util::process::pid_start_unix_secs(pid).map(|s| ticks_of(s as i64)) };
        Owner { session: session.to_string(), pid, start_ticks, on_behalf_of: None }
    }

    /// Whether a claim written by `session` is this owner's to complete: its own, or its main chat's.
    pub(crate) fn completes_for(&self, session: Option<&str>) -> bool {
        session.is_some_and(|s| s == self.session || self.on_behalf_of.as_deref() == Some(s))
    }

    /// The text of a claim or marker file.
    pub(crate) fn file_text(&self, label: &str) -> String {
        let mut text = format!("session: {}\r\npid: {}\r\n", self.session, self.pid);
        if let Some(t) = self.start_ticks {
            text.push_str(&format!("procStartTicks: {t}\r\n"));
        }
        text.push_str(&format!("{label}: {}\r\n", chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true)));
        text
    }
}

/// What the owner lines of a claim or marker file say.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct Recorded {
    pub session: Option<String>,
    pub pid: Option<u32>,
    pub start_ticks: Option<i64>,
}

pub(crate) fn parse_recorded(text: &str) -> Recorded {
    let mut r = Recorded::default();
    for line in text.lines() {
        let Some((k, v)) = line.split_once(':') else { continue };
        let v = v.trim();
        match k.trim() {
            "session" => r.session = v.split_whitespace().next().map(str::to_string),
            "pid" => r.pid = v.parse().ok(),
            "procStartTicks" => r.start_ticks = v.parse().ok(),
            _ => {}
        }
    }
    r
}

/// Whether two recorded start times name the same process start. Two missing ones match (a pid-0
/// in-process chat records none); one missing and one present does not, so a pid that was reused
/// by a new process is never taken for the old one.
pub(crate) fn same_start(a: Option<i64>, b: Option<i64>) -> bool {
    match (a, b) {
        (Some(x), Some(y)) => (x - y).abs() <= START_TOLERANCE_SECS * TICKS_PER_SEC,
        (None, None) => true,
        _ => false,
    }
}

/// .NET ticks of the local wall-clock time of a Unix time.
fn ticks_of(unix_secs: i64) -> i64 {
    use chrono::{Local, TimeZone};
    let offset = Local.timestamp_opt(unix_secs, 0).single().map(|t| i64::from(t.offset().local_minus_utc())).unwrap_or(0);
    (unix_secs + offset + DOTNET_EPOCH_OFFSET_SECS) * TICKS_PER_SEC
}

/// The clock and the process table, injected so a test can pin both.
pub struct Env<'a> {
    pub now: SystemTime,
    /// Whether `(pid, start ticks)` still names the process that wrote a file.
    pub alive: &'a dyn Fn(u32, Option<i64>) -> bool,
    /// Whether a chat session is running right now. A claim stores the pid that wrote it, and a
    /// chat resumed on a new claude process keeps its session id but not the pid, so a claim
    /// older than the stale age is still live while its session runs.
    pub session_live: &'a dyn Fn(&str) -> bool,
}

fn no_session(_: &str) -> bool {
    false
}

impl Env<'static> {
    pub fn real() -> Env<'static> {
        Env { now: SystemTime::now(), alive: &real_alive, session_live: &no_session }
    }
}

impl<'a> Env<'a> {
    /// The real clock and process table, with the daemon's running chats as the session check.
    pub fn real_with_sessions(session_live: &'a dyn Fn(&str) -> bool) -> Env<'a> {
        Env { now: SystemTime::now(), alive: &real_alive, session_live }
    }
}

/// A pid alone is not proof: a recycled pid belongs to an unrelated process, so
/// when the file recorded a start time it must match; a file without one falls
/// back to "some process has this pid".
/// Pid 0 is never a writer's process: an in-process chat stamps it, and on Windows it names the
/// System Idle Process, which would keep such a claim held forever.
fn real_alive(pid: u32, start_ticks: Option<i64>) -> bool {
    if pid == 0 {
        return false;
    }
    let Some(start) = crate::util::process::pid_start_unix_secs(pid) else { return false };
    match start_ticks {
        Some(t) => (ticks_of(start as i64) - t).abs() <= START_TOLERANCE_SECS * TICKS_PER_SEC,
        None => true,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_written_file_reads_back_with_its_three_owner_lines() {
        let o = Owner { session: "s-1".into(), pid: 42, start_ticks: Some(7), on_behalf_of: Some("main".into()) };
        let r = parse_recorded(&o.file_text("started"));
        assert_eq!(r, Recorded { session: Some("s-1".into()), pid: Some(42), start_ticks: Some(7) });
    }

    #[test]
    fn a_powershell_written_file_parses() {
        let r = parse_recorded("session: abc\r\npid: 99\r\nprocStartTicks: 638000000000000000\r\nstarted: 2026-12-24T01:00:00.0000000Z\r\n");
        assert_eq!(r.pid, Some(99));
        assert_eq!(r.start_ticks, Some(638_000_000_000_000_000));
        assert_eq!(r.session.as_deref(), Some("abc"));
    }

    #[test]
    fn this_process_is_alive_by_its_own_start_time() {
        let me = Owner::of_process("t", std::process::id());
        assert!(me.start_ticks.is_some());
        assert!(real_alive(me.pid, me.start_ticks));
    }

    #[test]
    fn a_recorded_start_time_that_does_not_match_means_a_recycled_pid() {
        let me = Owner::of_process("t", std::process::id());
        assert!(!real_alive(me.pid, me.start_ticks.map(|t| t - 3600 * TICKS_PER_SEC)));
    }

    #[test]
    fn pid_zero_is_never_alive_and_records_no_start_time() {
        let o = Owner::of_process("in-process", 0);
        assert_eq!(o.start_ticks, None);
        assert!(!real_alive(0, None));
    }
}
