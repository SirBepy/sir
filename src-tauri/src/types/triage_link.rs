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
}

impl Default for TriageLinkSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            kill_switch: false,
            rodge_url: DEFAULT_RODGE_URL.to_string(),
            max_dives_per_hour: DEFAULT_MAX_DIVES_PER_HOUR,
            max_dives_per_day: DEFAULT_MAX_DIVES_PER_DAY,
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
    fn the_kill_switch_beats_enabled_and_the_caps_stop_at_the_hard_ceiling() {
        let s = TriageLinkSettings { enabled: true, kill_switch: true, ..Default::default() };
        assert!(!s.active());
        let s = TriageLinkSettings { max_dives_per_hour: 9999, max_dives_per_day: 9999, ..Default::default() };
        assert_eq!((s.hour_cap(), s.day_cap()), (HARD_MAX_DIVES_PER_HOUR, HARD_MAX_DIVES_PER_DAY));
    }
}
