//! The journal envelope and file path of a native driver's chat.
//!
//! One line per event: `{"seq":N,"ts":MS,"event":{...CcpEvent...}}`, newline-terminated, appended
//! in order. `seq` counts from 0 within the file and `ts` is the writer's wall clock in Unix
//! milliseconds. The writer is K7; this module fixes only the bytes so a reader (K5) and a writer
//! cannot drift. Claude chats write no journal: their source is the CLI's own JSONL.

use super::event::CcpEvent;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct JournalLine {
    pub seq: u64,
    pub ts: i64,
    pub event: CcpEvent,
}

/// The line as written, without its trailing newline.
pub fn encode(line: &JournalLine) -> String {
    serde_json::to_string(line).expect("a CcpEvent always serializes")
}

/// One line read back. A line that does not parse (a torn last line, a blank) is `None`: a
/// journal tolerates a torn tail, so the reader skips what it cannot read.
pub fn decode(line: &str) -> Option<JournalLine> {
    let line = line.trim();
    if line.is_empty() {
        return None;
    }
    serde_json::from_str(line).ok()
}

/// `<data_dir>/journal/<session>.jsonl`, or `None` for a session id that could leave the folder.
/// The path is derived from the id alone, so no stored path can point a reader elsewhere.
pub fn journal_path(data_dir: &Path, session_id: &str) -> Option<PathBuf> {
    let ok = !session_id.is_empty()
        && session_id.len() <= 128
        && session_id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    ok.then(|| data_dir.join("journal").join(format!("{session_id}.jsonl")))
}

/// Whether `path` is where a native chat's journal lives (`<...>/journal/<session>.jsonl`), so a
/// reader handed only a path (the facts scan, the history pages) picks the journal's decoder. A
/// Claude project folder is the encoded working directory (`C--Users-...`, `-Users-...`), never
/// the bare name `journal`.
pub fn is_journal_path(path: &Path) -> bool {
    path.extension().is_some_and(|e| e == "jsonl") && path.parent().and_then(Path::file_name).is_some_and(|n| n == "journal")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::chat::ContentBlock;

    #[test]
    fn a_journal_path_is_told_by_its_folder() {
        assert!(is_journal_path(Path::new("data/journal/abc.jsonl")));
        assert!(!is_journal_path(Path::new("projects/C--proj/abc.jsonl")));
        assert!(!is_journal_path(Path::new("data/journal/abc.json")));
        assert!(!is_journal_path(Path::new("abc.jsonl")));
    }

    fn sample() -> JournalLine {
        JournalLine {
            seq: 7,
            ts: 1_700_000_000_123,
            event: CcpEvent::AgentMessageChunk {
                content: ContentBlock::Text { text: "hi".into() },
                block: 2,
                timestamp: 5,
            },
        }
    }

    #[test]
    fn a_line_round_trips_and_has_the_documented_envelope() {
        let line = sample();
        let text = encode(&line);
        assert_eq!(
            text,
            r#"{"seq":7,"ts":1700000000123,"event":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"hi"},"block":2,"timestamp":5}}"#
        );
        assert!(!text.contains('\n'), "one event is one line");
        assert_eq!(decode(&text), Some(line));
    }

    #[test]
    fn a_torn_or_blank_line_reads_as_none() {
        let text = encode(&sample());
        assert_eq!(decode(&text[..text.len() / 2]), None, "a torn tail is skipped");
        assert_eq!(decode(""), None);
        assert_eq!(decode("  \r\n"), None);
    }

    #[test]
    fn the_path_comes_from_the_session_id_alone() {
        let dir = Path::new("data");
        assert_eq!(
            journal_path(dir, "6f1c-AB_9"),
            Some(dir.join("journal").join("6f1c-AB_9.jsonl"))
        );
        for bad in ["", "..", "a/b", "a\\b", "../x", "a.b", "C:x", &"x".repeat(129)] {
            assert_eq!(journal_path(dir, bad), None, "{bad:?} must not make a path");
        }
    }
}
