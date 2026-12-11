//! The link's durable memory: how far it has read, which mail ids it already
//! acted on, when it last proposed a dive, and the proposals themselves. One
//! small file, written whole and atomically, so a crash leaves the old or the
//! new copy and never half of one.
//!
//! A file that exists but cannot be read is moved aside as `.bad`, never read
//! as empty, and the link then starts reading from now: starting from the
//! beginning would hand every old mail to the rule again.

use crate::types::TriageLinkSettings;
use serde::{Deserialize, Serialize};
use std::collections::{HashSet, VecDeque};
use std::path::{Path, PathBuf};

/// Mail ids remembered as handled. A page is at most a few hundred ids and the
/// cursor only moves forward, so this is far more than the overlap needs.
pub const MAX_HANDLED: usize = 5000;
pub const MAX_PROPOSALS: usize = 200;
/// Each call starts this far before the cursor. Rodge times a mail by when its
/// filing finished, and two filings can finish out of order, so the newest time
/// seen is not a promise that everything older has been seen; `handled` makes the
/// repeats harmless.
pub const OVERLAP_SECS: i64 = 300;
/// How far back the link looks after being off or down. An urgent mail older
/// than this is not worth a dive nobody asked for hours ago.
pub const MAX_LOOKBACK_SECS: i64 = 6 * 3600;
const DAY_SECS: i64 = 24 * 3600;
const HOUR_SECS: i64 = 3600;

/// One proposed dive. Ids and a rule name only: nothing a sender wrote.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq, Eq)]
#[serde(default)]
pub struct Proposal {
    pub message_id: String,
    pub conversation_id: String,
    /// RFC 3339, as rodge filed it.
    pub filed_at: String,
    pub rule: String,
    /// Unix seconds, the daemon's own clock.
    pub proposed_at: i64,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct TriageState {
    /// RFC 3339 of the newest mail seen: the next call's `since`.
    #[serde(default)]
    pub cursor: Option<String>,
    /// Unix seconds this state was first made: nothing filed before it is ever
    /// read, so turning the link on does not hand it the inbox's recent past.
    #[serde(default)]
    pub started: i64,
    /// Mail ids already decided on, oldest first.
    #[serde(default)]
    pub handled: VecDeque<String>,
    /// Unix seconds of each proposed dive, for the caps.
    #[serde(default)]
    pub dive_times: Vec<i64>,
    #[serde(default)]
    pub proposals: VecDeque<Proposal>,
    #[serde(skip)]
    index: HashSet<String>,
}

fn bad_path(path: &Path) -> PathBuf {
    path.with_extension("json.bad")
}

impl TriageState {
    fn fresh(now: i64) -> Self {
        Self { started: now, ..Self::default() }
    }

    fn reindex(&mut self) {
        self.index = self.handled.iter().cloned().collect();
    }

    /// The saved state, or one that starts reading at `now`.
    pub fn load(path: &Path, now: i64) -> Self {
        let text = match std::fs::read_to_string(path) {
            Ok(t) => t,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Self::fresh(now),
            Err(e) => {
                // Moved aside like a bad parse: a fresh state saved over it would wipe the caps and handled ids.
                log::error!("triage link: state file unreadable ({e}); kept as .bad, starting from now");
                let _ = std::fs::rename(path, bad_path(path));
                return Self::fresh(now);
            }
        };
        match serde_json::from_str::<Self>(&text) {
            Ok(mut s) => {
                s.reindex();
                s
            }
            Err(e) => {
                log::error!("triage link: state file is not valid ({e}); kept as .bad, starting from now");
                let _ = std::fs::rename(path, bad_path(path));
                Self::fresh(now)
            }
        }
    }

    pub fn save(&self, path: &Path) -> Result<(), String> {
        let body = serde_json::to_string(self).map_err(|e| e.to_string())?;
        crate::util::write_json_atomic(path, &body).map_err(|e| e.to_string())
    }

    /// The `since` for the next call: the cursor less the overlap, but never
    /// before the state's start nor further back than the lookback allows.
    pub fn since(&self, now: i64) -> String {
        let from_cursor = self.cursor_secs().map_or(0, |c| c - OVERLAP_SECS);
        let at = from_cursor.max(self.started).max(now - MAX_LOOKBACK_SECS);
        chrono::DateTime::from_timestamp(at, 0).map(|t| t.to_rfc3339_opts(chrono::SecondsFormat::Millis, true)).unwrap_or_default()
    }

    pub fn cursor_secs(&self) -> Option<i64> {
        self.cursor.as_deref().and_then(|c| chrono::DateTime::parse_from_rfc3339(c).ok()).map(|t| t.timestamp())
    }

    pub fn advance_to(&mut self, at: chrono::DateTime<chrono::Utc>) {
        if self.cursor_secs().is_none_or(|c| at.timestamp() > c) {
            self.cursor = Some(at.to_rfc3339());
        }
    }

    pub fn is_handled(&self, id: &str) -> bool {
        self.index.contains(id)
    }

    /// Records that `id` was decided on. False when it already was.
    pub fn mark_handled(&mut self, id: &str) -> bool {
        if !self.index.insert(id.to_string()) {
            return false;
        }
        self.handled.push_back(id.to_string());
        while self.handled.len() > MAX_HANDLED {
            if let Some(old) = self.handled.pop_front() {
                self.index.remove(&old);
            }
        }
        true
    }

    /// Why a dive may not be proposed at `now`, or `None` when it may. A dive
    /// stamped in the future counts as recent, so a clock set back never frees room.
    pub fn cap_reached(&self, now: i64, settings: &TriageLinkSettings) -> Option<&'static str> {
        let within = |secs: i64| self.dive_times.iter().filter(|t| now - **t < secs).count() as u32;
        if within(HOUR_SECS) >= settings.hour_cap() {
            Some("hourly cap reached")
        } else if within(DAY_SECS) >= settings.day_cap() {
            Some("daily cap reached")
        } else {
            None
        }
    }

    pub fn record_dive(&mut self, p: Proposal) {
        self.dive_times.push(p.proposed_at);
        self.dive_times.retain(|t| p.proposed_at - *t < DAY_SECS);
        self.proposals.push_back(p);
        while self.proposals.len() > MAX_PROPOSALS {
            self.proposals.pop_front();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: i64 = 1_800_000_000;

    fn p(id: &str, at: i64) -> Proposal {
        Proposal { message_id: id.into(), conversation_id: "c".into(), filed_at: "2026-12-11T10:00:00Z".into(), rule: "r".into(), proposed_at: at }
    }

    #[test]
    fn a_missing_file_starts_at_now_and_a_saved_one_comes_back_whole() {
        let d = tempfile::tempdir().unwrap();
        let path = d.path().join("triage-link.json");
        let mut s = TriageState::load(&path, NOW);
        assert_eq!((s.cursor_secs(), s.started), (None, NOW));
        assert!(s.mark_handled("m1"));
        s.advance_to(chrono::DateTime::from_timestamp(NOW + 10, 0).unwrap());
        s.record_dive(p("m1", NOW));
        s.save(&path).unwrap();
        let back = TriageState::load(&path, NOW + 999);
        assert!(back.is_handled("m1") && !back.is_handled("m2"));
        assert_eq!(back.proposals.len(), 1);
        assert_eq!((back.cursor_secs(), back.started), (Some(NOW + 10), NOW));
    }

    #[test]
    fn an_unreadable_file_is_kept_as_bad_and_the_link_restarts_from_now_not_from_the_beginning() {
        let d = tempfile::tempdir().unwrap();
        let path = d.path().join("triage-link.json");
        std::fs::write(&path, "{ not json").unwrap();
        let s = TriageState::load(&path, NOW);
        assert_eq!((s.cursor_secs(), s.started), (None, NOW));
        assert!(s.handled.is_empty());
        assert!(!path.exists());
        assert_eq!(std::fs::read_to_string(bad_path(&path)).unwrap(), "{ not json");
    }

    #[test]
    fn a_file_that_cannot_be_read_is_kept_not_overwritten() {
        let d = tempfile::tempdir().unwrap();
        let path = d.path().join("triage-link.json");
        // A directory where the file should be: reading it fails with something other than "not found".
        std::fs::create_dir(&path).unwrap();
        let s = TriageState::load(&path, NOW);
        assert_eq!(s.started, NOW);
        assert!(bad_path(&path).exists());
    }

    #[test]
    fn an_old_file_missing_newer_fields_still_loads() {
        let d = tempfile::tempdir().unwrap();
        let path = d.path().join("triage-link.json");
        std::fs::write(&path, r#"{"handled":["a"]}"#).unwrap();
        let s = TriageState::load(&path, NOW);
        assert!(s.is_handled("a") && s.cursor.is_none() && s.dive_times.is_empty());
    }

    #[test]
    fn since_starts_at_the_state_start_overlaps_the_cursor_and_stops_at_the_lookback() {
        let secs = |s: &TriageState, now: i64| chrono::DateTime::parse_from_rfc3339(&s.since(now)).unwrap().timestamp();
        let mut s = TriageState::fresh(NOW);
        // Nothing read yet: never before the start, so the inbox's past is not replayed.
        assert_eq!(secs(&s, NOW + 60), NOW);
        s.cursor = chrono::DateTime::from_timestamp(NOW + 1000, 0).map(|t| t.to_rfc3339());
        assert_eq!(secs(&s, NOW + 2000), NOW + 1000 - OVERLAP_SECS);
        // Off for a day: the lookback, not the stale cursor, sets the limit.
        s.started = NOW - 40 * 3600;
        s.cursor = chrono::DateTime::from_timestamp(NOW - 30 * 3600, 0).map(|t| t.to_rfc3339());
        assert_eq!(secs(&s, NOW), NOW - MAX_LOOKBACK_SECS);
    }

    #[test]
    fn the_cursor_only_moves_forward() {
        let mut s = TriageState::fresh(NOW);
        s.advance_to(chrono::DateTime::from_timestamp(NOW + 500, 0).unwrap());
        s.advance_to(chrono::DateTime::from_timestamp(NOW + 100, 0).unwrap());
        assert_eq!(s.cursor_secs(), Some(NOW + 500));
    }

    #[test]
    fn an_id_is_marked_once_and_the_oldest_leave_when_the_list_is_full() {
        let mut s = TriageState::fresh(NOW);
        assert!(s.mark_handled("a") && !s.mark_handled("a"));
        for i in 0..MAX_HANDLED {
            s.mark_handled(&format!("id{i}"));
        }
        assert_eq!(s.handled.len(), MAX_HANDLED);
        assert!(!s.is_handled("a") && s.is_handled(&format!("id{}", MAX_HANDLED - 1)));
    }

    #[test]
    fn the_hour_and_day_caps_count_recent_dives_and_a_future_stamp_counts_as_recent() {
        let settings = TriageLinkSettings { max_dives_per_hour: 2, max_dives_per_day: 3, ..Default::default() };
        let mut s = TriageState::fresh(NOW);
        assert_eq!(s.cap_reached(NOW, &settings), None);
        s.record_dive(p("a", NOW - 2 * HOUR_SECS));
        s.record_dive(p("b", NOW - 1800));
        assert_eq!(s.cap_reached(NOW, &settings), None);
        s.record_dive(p("c", NOW - 60));
        assert_eq!(s.cap_reached(NOW, &settings), Some("hourly cap reached"));
        // An hour later the hour is clear but three dives still sit in the day.
        assert_eq!(s.cap_reached(NOW + HOUR_SECS + 1801, &settings), Some("daily cap reached"));
        assert_eq!(s.cap_reached(NOW + DAY_SECS, &settings), None);
        // The clock moved back: every stamp is now in the future and still counts.
        assert_eq!(s.cap_reached(NOW - 10 * HOUR_SECS, &settings), Some("hourly cap reached"));
    }

    #[test]
    fn a_zero_cap_allows_nothing() {
        let settings = TriageLinkSettings { max_dives_per_hour: 0, ..Default::default() };
        assert!(TriageState::fresh(NOW).cap_reached(NOW, &settings).is_some());
    }
}
