//! The registry's plain data types: this machine, a paired peer, and the file
//! both are stored in. Re-exported from `registry`, which keeps the lock, the
//! disk I/O and the view type that needs the registry's own accessors.

use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct SelfMachine {
    pub machine_id: String,
    pub label: String,
    #[serde(default)]
    pub os: String,
    /// Phosphor class like `ph-desktop`; `None` means the UI picks one itself.
    #[serde(default)]
    pub icon: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct PeerMachine {
    pub machine_id: String,
    pub label: String,
    #[serde(default)]
    pub os: String,
    #[serde(default)]
    pub iroh_id: Option<String>,
    /// e.g. `http://127.0.0.1:27291`; used instead of iroh when present.
    #[serde(default)]
    pub direct_url: Option<String>,
    /// Bearer we present to THEM.
    pub token: String,
    /// Our `DeviceRegistry` entry that THEY present to us; revoked on unpair.
    #[serde(default)]
    pub reverse_device_id: Option<String>,
    #[serde(default)]
    pub added_at: u64,
    /// The peer's own chosen icon, cached from its health/profile pushes.
    #[serde(default)]
    pub icon: Option<String>,
}

/// Accepts `ph-<name>` (Phosphor class, lowercase/digits/dashes, name 1..=40
/// chars) or nothing. The value ends up in a CSS class on every device, so
/// anything else is refused rather than sanitised.
pub fn normalize_icon(icon: Option<&str>) -> Result<Option<String>, String> {
    let Some(raw) = icon.map(str::trim).filter(|v| !v.is_empty()) else {
        return Ok(None);
    };
    let ok = raw.strip_prefix("ph-").is_some_and(|name| {
        (1..=40).contains(&name.len()) && name.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    });
    if ok {
        Ok(Some(raw.to_string()))
    } else {
        Err("icon must look like ph-desktop".to_string())
    }
}

/// Pure mirror of `peer_client::reach_url`'s branch order (direct wins,
/// iroh is the fallback), kept here rather than in `peer_client` so this view
/// type doesn't need to depend on the async, `DaemonState`-threading module.
pub fn reach_kind(peer: &PeerMachine) -> &'static str {
    if peer.direct_url.is_some() {
        "direct"
    } else if peer.iroh_id.is_some() {
        "iroh"
    } else {
        "none"
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct MachinesFile {
    #[serde(rename = "self", default)]
    pub self_: Option<SelfMachine>,
    #[serde(default)]
    pub peers: Vec<PeerMachine>,
    /// Peers whose "can drive this PC's chats" switch is off: they still see
    /// every chat, but may only drive the ones they started here
    /// (`machines::peer_scope`). Kept apart from `PeerMachine` so absence
    /// means the default (on), and a re-pair keeps the owner's choice.
    #[serde(default)]
    pub view_only_peers: Vec<String>,
    /// Peers whose "Sync settings" switch is on (todo pc-1455): personal settings
    /// flow both ways with them (`machines::settings_sync`). Default off, so
    /// absence means off; kept apart from `PeerMachine` like `view_only_peers`, so
    /// a re-pair keeps the owner's choice.
    #[serde(default)]
    pub sync_settings_peers: Vec<String>,
    /// Owner-set names for peers, keyed by machine id, overriding the label
    /// each peer gives itself. Kept apart from `PeerMachine` for the same
    /// reason as `view_only_peers`: a re-pair rewrites the peer entry with
    /// the peer's own label, and must not lose the owner's name for it.
    #[serde(default)]
    pub peer_nicknames: std::collections::BTreeMap<String, String>,
    /// When (unix seconds) a damaged registry file was set aside and this one
    /// started empty in its place. Persisted, so a restart still knows the peer
    /// list may be missing pairings (`MachineRegistry::loaded_clean`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub damaged_at: Option<u64>,
}
