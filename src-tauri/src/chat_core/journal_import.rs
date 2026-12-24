//! A Google chat made on the retired `--acp-shim` keeps its history in a Claude-format transcript
//! (`<config>/projects/<slug>/<session>.jsonl`), and has no journal. The core reads a chat's
//! journal first (`ChatLog::open`, `existing_journal`), so its first turn would start a journal
//! that hides every earlier message. [`import_transcript`] copies that history into the journal
//! once, before the core writes to it: each transcript line is read the way history reads it
//! (`ChatLog`, `ClaudeDecoder` in History mode) and every event it says becomes one journal line,
//! so the history page of the journal shows what the transcript's did.
//!
//! - **The transcript is only read.** It stays on disk as it was; nothing writes to it again.
//! - **All or nothing.** The copy is written to a scratch file beside the journal and published
//!   with a hard link, which never replaces a file: a crash mid-copy leaves no journal (the next
//!   resume copies again), and a journal that appeared meanwhile is kept.
//! - **Once.** A chat whose journal holds anything is never imported again. An EMPTY journal
//!   counts as none: the core's writer creates the file before `agy` opens, so a start that
//!   failed after that (an expired login, a missing `agy`) leaves an empty one behind, and
//!   taking it for history would hide the transcript on every later resume.

use super::journal_fmt::{self, JournalLine};
use super::log::{ChatLog, Partial};
use std::fs::{self, OpenOptions};
use std::io::{self, BufWriter, Write};
use std::path::Path;

/// What [`import_transcript`] did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Imported {
    /// The chat already has a journal: nothing was read or written.
    HadJournal,
    /// There is no transcript to copy: the core starts the journal itself.
    NoTranscript,
    /// The journal now holds the transcript's history, `events` lines of it.
    Copied { events: u64 },
}

/// True when `journal` exists and is not empty.
pub fn has_history(journal: &Path) -> bool {
    fs::metadata(journal).is_ok_and(|m| m.len() > 0)
}

/// Copies the Claude-format `transcript` into a new journal at `journal`, unless `journal` holds
/// history already.
pub fn import_transcript(transcript: &Path, journal: &Path) -> io::Result<Imported> {
    if has_history(journal) {
        return Ok(Imported::HadJournal);
    }
    if !transcript.is_file() {
        return Ok(Imported::NoTranscript);
    }
    match fs::remove_file(journal) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e),
        _ => {}
    }
    let dir = journal.parent().ok_or_else(|| io::Error::other("a journal path has a folder"))?;
    fs::create_dir_all(dir)?;
    // Not `<id>.jsonl`, so no journal reader ever takes the half-written copy for a journal.
    let scratch = dir.join(format!(".import-{}.tmp", uuid::Uuid::new_v4().simple()));
    let events = match write_copy(transcript, &scratch) {
        Ok(n) => n,
        Err(e) => {
            let _ = fs::remove_file(&scratch);
            return Err(e);
        }
    };
    let published = publish(&scratch, journal);
    let _ = fs::remove_file(&scratch);
    match published {
        Ok(()) => Ok(Imported::Copied { events }),
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => Ok(Imported::HadJournal),
        Err(e) => Err(e),
    }
}

fn write_copy(transcript: &Path, scratch: &Path) -> io::Result<u64> {
    let file = OpenOptions::new().write(true).create_new(true).open(scratch)?;
    let mut out = BufWriter::new(file);
    let mut seq = 0u64;
    for line in ChatLog::at(transcript).lines_from(0, Partial::Take).map_err(io::Error::other)? {
        let line = line?;
        let ts = line_ms(&line.raw);
        for event in line.events {
            let mut text = journal_fmt::encode(&JournalLine { seq, ts, event });
            text.push('\n');
            out.write_all(text.as_bytes())?;
            seq += 1;
        }
    }
    out.flush()?;
    out.into_inner().map_err(|e| e.into_error())?.sync_all()?;
    Ok(seq)
}

/// Puts the finished copy at `journal` in one step, never over a journal with history. A hard
/// link never replaces a file; a folder that cannot hold one gets a rename, which is one step
/// too, checked first because a rename would replace.
fn publish(scratch: &Path, journal: &Path) -> io::Result<()> {
    match fs::hard_link(scratch, journal) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => Err(e),
        Err(_) if has_history(journal) => Err(io::ErrorKind::AlreadyExists.into()),
        Err(_) => fs::rename(scratch, journal),
    }
}

/// The line's own `timestamp` (RFC 3339) as Unix milliseconds, 0 when it has none.
fn line_ms(raw: &str) -> i64 {
    serde_json::from_str::<serde_json::Value>(raw)
        .ok()
        .and_then(|v| v.get("timestamp").and_then(|t| t.as_str()).and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok()))
        .map_or(0, |t| t.timestamp_millis())
}

#[cfg(test)]
#[path = "journal_import_tests.rs"]
mod tests;
