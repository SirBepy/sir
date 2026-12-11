//! The "Use subchats" mode and the hand-off pass a main chat owes: the
//! accessors over `ChatConfig`'s `subchats_*` and `hand_off_until_ms` fields.
//! A child of `chat_config` so it shares the store's lock and file helpers
//! without widening them; re-exported there at the same paths.

use super::{
    config_path, get, list_subchats_on_at, load_map, set_subchats_on_at, set_subchats_told_at, write_atomic, ChatConfig, WRITE_LOCK,
};

/// Set (or clear) a chat's "Use subchats" flag. Preserves everything else on
/// the entry. Best-effort, never panics.
pub fn set_subchats_on(session_id: &str, value: bool) {
    let Some(path) = config_path() else { return };
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    set_subchats_on_at(&path, session_id, value);
}

/// Long enough to write a handoff, short enough that the pass is not still there next week.
const HAND_OFF_WINDOW_MS: i64 = 60 * 60 * 1000;

impl ChatConfig {
    pub fn owes_hand_off_at(&self, now_ms: i64) -> bool {
        now_ms < self.hand_off_until_ms
    }
}

/// Whether `session_id` still holds the one hand-off `respawn`.
pub fn hand_off_owed(session_id: &str) -> bool {
    get(session_id).is_some_and(|c| c.owes_hand_off_at(chrono::Utc::now().timestamp_millis()))
}

/// Grant (or clear) the one hand-off `respawn` a main chat owes.
pub fn set_hand_off_owed(session_id: &str, value: bool) {
    let until = if value { chrono::Utc::now().timestamp_millis() + HAND_OFF_WINDOW_MS } else { 0 };
    set_hand_off_until(session_id, until);
}

/// Restarts the window of a pass still on the books, one that ran out included: it writes a new
/// `hand_off_until_ms` wherever that is not zero. Read and write share one lock, so a mode-off
/// cannot land between.
pub fn renew_hand_off(session_id: &str) {
    let Some(path) = config_path() else { return };
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut map = load_map(&path);
    if let Some(entry) = map.get_mut(session_id).filter(|e| e.hand_off_until_ms != 0) {
        entry.hand_off_until_ms = chrono::Utc::now().timestamp_millis() + HAND_OFF_WINDOW_MS;
        write_atomic(&path, &map);
    }
}

/// [`set_hand_off_owed`] with the end of the window given, so a test can let one run out.
pub(crate) fn set_hand_off_until(session_id: &str, until_ms: i64) {
    let Some(path) = config_path() else { return };
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    if session_id.is_empty() {
        return;
    }
    let mut map = load_map(&path);
    map.entry(session_id.to_string()).or_default().hand_off_until_ms = until_ms;
    write_atomic(&path, &map);
}

/// Record what the chat's model was last told about the subchats mode.
pub fn set_subchats_told(session_id: &str, value: bool) {
    let Some(path) = config_path() else { return };
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    set_subchats_told_at(&path, session_id, value);
}

/// Session ids that currently have the subchats mode on. The frontend menu
/// toggle seeds its in-memory set from this on launch.
pub fn list_subchats_on() -> Vec<String> {
    let Some(path) = config_path() else { return Vec::new() };
    list_subchats_on_at(&path)
}
