//! Which agy conversation belongs to which Conductor session. The Conductor id
//! is the transcript's file name and survives a restart; agy invents its own
//! `sessionId` at `session/new`, so the pair lives in
//! `<CLAUDE_CONFIG_DIR>/acp-sessions/<session>.json`.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct SessionRecord {
    pub agy_session_id: String,
    /// Fingerprint of the system prompt append agy already holds for this
    /// conversation (S1-0 check 3: an append given at `session/new` lives with
    /// the conversation, one given at resume adds for that process only).
    pub prompt_hash: String,
    /// True while a turn is running: a record still open at the next start
    /// means the process was killed mid-turn, and agy lost the partial answer
    /// (S1-0 check 6).
    pub turn_open: bool,
}

pub fn path_for(config_dir: &Path, session_id: &str) -> PathBuf {
    config_dir.join("acp-sessions").join(format!("{session_id}.json"))
}

pub fn load(config_dir: &Path, session_id: &str) -> Option<SessionRecord> {
    let text = std::fs::read_to_string(path_for(config_dir, session_id)).ok()?;
    serde_json::from_str(&text).ok()
}

pub fn save(config_dir: &Path, session_id: &str, record: &SessionRecord) -> std::io::Result<()> {
    let path = path_for(config_dir, session_id);
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    // Written beside the target and renamed over it so a kill mid-write never
    // leaves a half file that reads as "no conversation".
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::to_vec(record).map_err(std::io::Error::other)?)?;
    std::fs::rename(&tmp, &path)
}

/// FNV-1a over the text: stable across builds, unlike `DefaultHasher`, so a
/// record written by one app version still matches after an update.
pub fn fingerprint(text: &str) -> String {
    let mut h: u64 = 0xcbf29ce484222325;
    for b in text.bytes() {
        h ^= u64::from(b);
        h = h.wrapping_mul(0x100000001b3);
    }
    format!("{h:016x}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_record_round_trips_and_a_missing_one_is_none() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(load(dir.path(), "s1"), None);
        let rec = SessionRecord { agy_session_id: "agy-1".into(), prompt_hash: "h".into(), turn_open: true };
        save(dir.path(), "s1", &rec).unwrap();
        assert_eq!(load(dir.path(), "s1"), Some(rec));
    }

    #[test]
    fn an_older_record_without_the_newer_fields_still_loads() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("acp-sessions")).unwrap();
        std::fs::write(path_for(dir.path(), "s1"), r#"{"agy_session_id":"agy-1"}"#).unwrap();
        let rec = load(dir.path(), "s1").unwrap();
        assert_eq!(rec.agy_session_id, "agy-1");
        assert!(!rec.turn_open);
    }

    #[test]
    fn the_fingerprint_is_stable_and_tells_texts_apart() {
        assert_eq!(fingerprint("abc"), fingerprint("abc"));
        assert_ne!(fingerprint("abc"), fingerprint("abd"));
        // Pinned: a changed algorithm would re-append the rules to every chat once.
        assert_eq!(fingerprint(""), "cbf29ce484222325");
    }
}
