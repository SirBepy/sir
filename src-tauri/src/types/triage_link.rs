//! `Settings.triage_link`: whether this PC's daemon asks rodge for its triage
//! events and applies a rule to them. Everything is off until Joe turns it on,
//! and nothing here starts a chat. See docs/architecture/triage-link.md.

use serde::{Deserialize, Serialize};

/// The address rodge's own MCP server has on this PC.
pub const DEFAULT_RODGE_URL: &str = "http://localhost:5190/mcp";
/// Defaults for the dive caps below.
pub const DEFAULT_MAX_DIVES_PER_HOUR: u32 = 2;
pub const DEFAULT_MAX_DIVES_PER_DAY: u32 = 6;
/// What the daemon enforces whatever the setting says: a typo or a hostile edit of
/// `settings.json` cannot raise the caps past these.
pub const HARD_MAX_DIVES_PER_HOUR: u32 = 10;
pub const HARD_MAX_DIVES_PER_DAY: u32 = 40;
/// One dive reads a conversation and some past mail and writes one draft: a
/// couple of dozen rodge calls. The hard ceilings hold whatever the setting says.
pub const DEFAULT_MAX_DIVE_CALLS: u32 = 30;
pub const HARD_MAX_DIVE_CALLS: u32 = 60;
pub const DEFAULT_MAX_DIVE_SECS: u32 = 600;
pub const HARD_MAX_DIVE_SECS: u32 = 1800;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq, ts_rs::TS)]
#[serde(default)]
#[ts(export_to = "../../src/types/ipc.generated.ts")]
pub struct TriageLinkSettings {
    /// Off by default. While off the daemon makes no call to rodge at all.
    pub enabled: bool,
    /// Stops the link at once and wins over `enabled`. Read every poll and again
    /// between pages, so flipping it needs no restart.
    pub kill_switch: bool,
    /// rodge's MCP endpoint. Only a loopback address is ever called (the sign-in
    /// token is sent there), and only when Joe signed in to exactly this URL.
    pub rodge_url: String,
    /// At most this many proposed dives in any hour (and see `HARD_MAX_*`).
    pub max_dives_per_hour: u32,
    /// At most this many proposed dives in any 24 hours.
    pub max_dives_per_day: u32,
    /// Off by default. While off a proposal is still made a brief in rodge, but no
    /// worker is ever started. Each dive costs roughly 10 to 25 calls of the
    /// weekly cap, so this is its own switch, apart from `enabled`.
    pub dives_enabled: bool,
    /// Most rodge tool calls one dive may make (see `HARD_MAX_DIVE_CALLS`).
    pub max_dive_calls: u32,
    /// Longest one dive may run, in seconds (see `HARD_MAX_DIVE_SECS`).
    pub max_dive_secs: u32,
}

impl Default for TriageLinkSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            kill_switch: false,
            rodge_url: DEFAULT_RODGE_URL.to_string(),
            max_dives_per_hour: DEFAULT_MAX_DIVES_PER_HOUR,
            max_dives_per_day: DEFAULT_MAX_DIVES_PER_DAY,
            dives_enabled: false,
            max_dive_calls: DEFAULT_MAX_DIVE_CALLS,
            max_dive_secs: DEFAULT_MAX_DIVE_SECS,
        }
    }
}

impl TriageLinkSettings {
    /// Whether the poller may call rodge at all.
    pub fn active(&self) -> bool {
        self.enabled && !self.kill_switch
    }

    pub fn hour_cap(&self) -> u32 {
        self.max_dives_per_hour.min(HARD_MAX_DIVES_PER_HOUR)
    }

    pub fn day_cap(&self) -> u32 {
        self.max_dives_per_day.min(HARD_MAX_DIVES_PER_DAY)
    }

    /// Whether the dive runner may start a worker at all: the link is active and
    /// Joe turned dives on.
    pub fn dives_active(&self) -> bool {
        self.active() && self.dives_enabled
    }

    pub fn dive_call_cap(&self) -> u32 {
        self.max_dive_calls.min(HARD_MAX_DIVE_CALLS)
    }

    pub fn dive_secs_cap(&self) -> u32 {
        self.max_dive_secs.clamp(30, HARD_MAX_DIVE_SECS)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn it_is_off_by_default_and_a_partial_object_keeps_the_rest_off() {
        assert!(!TriageLinkSettings::default().active());
        let s: TriageLinkSettings = serde_json::from_str(r#"{"enabled":true}"#).unwrap();
        assert!(s.enabled && !s.kill_switch);
        assert_eq!(s.rodge_url, DEFAULT_RODGE_URL);
        assert_eq!((s.max_dives_per_hour, s.max_dives_per_day), (DEFAULT_MAX_DIVES_PER_HOUR, DEFAULT_MAX_DIVES_PER_DAY));
    }

    #[test]
    fn a_stored_object_from_before_the_dive_fields_reads_with_dives_off_and_default_caps() {
        // The shape settings.json held before dives existed: no dives_enabled, no per-dive caps.
        let old = r#"{"enabled":true,"kill_switch":false,"rodge_url":"http://localhost:5190/mcp","max_dives_per_hour":3,"max_dives_per_day":7}"#;
        let s: TriageLinkSettings = serde_json::from_str(old).unwrap();
        assert!(s.enabled && !s.dives_enabled && !s.dives_active());
        assert_eq!((s.max_dives_per_hour, s.max_dives_per_day), (3, 7));
        assert_eq!((s.max_dive_calls, s.max_dive_secs), (DEFAULT_MAX_DIVE_CALLS, DEFAULT_MAX_DIVE_SECS));
        // And inside the whole Settings object, which must not fail to load for it.
        let all: crate::types::Settings = serde_json::from_str(&format!(r#"{{"triage_link":{old}}}"#)).unwrap();
        assert_eq!(all.triage_link, s);
    }

    #[test]
    fn dives_are_off_by_default_need_the_link_on_and_have_hard_ceilings() {
        let s = TriageLinkSettings { enabled: true, ..Default::default() };
        assert!(s.active() && !s.dives_active());
        let on = TriageLinkSettings { enabled: true, dives_enabled: true, ..Default::default() };
        assert!(on.dives_active());
        assert!(!TriageLinkSettings { kill_switch: true, ..on.clone() }.dives_active());
        let wild = TriageLinkSettings { max_dive_calls: 9999, max_dive_secs: 999_999, ..Default::default() };
        assert_eq!((wild.dive_call_cap(), wild.dive_secs_cap()), (HARD_MAX_DIVE_CALLS, HARD_MAX_DIVE_SECS));
        assert_eq!(TriageLinkSettings { max_dive_secs: 0, ..Default::default() }.dive_secs_cap(), 30);
    }

    #[test]
    fn the_kill_switch_beats_enabled_and_the_caps_stop_at_the_hard_ceiling() {
        let s = TriageLinkSettings { enabled: true, kill_switch: true, ..Default::default() };
        assert!(!s.active());
        let s = TriageLinkSettings { max_dives_per_hour: 9999, max_dives_per_day: 9999, ..Default::default() };
        assert_eq!((s.hour_cap(), s.day_cap()), (HARD_MAX_DIVES_PER_HOUR, HARD_MAX_DIVES_PER_DAY));
    }
}
