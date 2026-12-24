//! The journal writer of a native chat driver (round K7 of `docs/design/acp-core/plan.md`).
//!
//! A native driver (no CLI of its own writing a transcript) records every [`CcpEvent`] it reports
//! to `<data_dir>/journal/<session>.jsonl`, in the envelope `journal_fmt` fixes. [`ChatLog`]'s
//! journal branch reads it back, so history, the context chip and the facts scan see a native chat
//! the way they see a Claude one.
//!
//! - **Append-only.** A file is only ever appended to; nothing is rewritten or truncated.
//! - **Flushed at turn end.** Events are held in memory and reach the file when a turn ends (or the
//!   session does), so a reader never sees half a turn from a clean run. A buffer that fills
//!   mid-turn is written out early, and a crash can leave a torn last line.
//! - **A torn last line is tolerated.** `journal_fmt::decode` skips it. A writer that reopens a
//!   file with an unterminated last line first ends that line, so what it appends next never
//!   joins the torn bytes into one unreadable line, and `seq` carries on after the last readable
//!   line.
//! - **A Claude chat writes none.** Its source is the CLI's own JSONL; [`writer_for`] answers `None`
//!   for it, so the two sources of one chat can never disagree.
//!
//! [`ChatLog`]: super::log::ChatLog

use super::event::CcpEvent;
use super::journal_fmt::{self, JournalLine};
use std::collections::BTreeMap;
use std::fs::{self, File, OpenOptions};
use std::io::{self, BufRead, BufReader, BufWriter, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, Weak};

/// Where a chat's history lives, which decides whether it gets a journal.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ChatSource {
    /// A Claude chat: the CLI writes the transcript.
    Claude,
    /// A native driver: it writes the journal.
    Native,
}

/// The journal writer of a chat, or `None` for a Claude chat (the CLI's transcript is its source)
/// and for a session id that cannot make a journal path.
pub fn writer_for(data_dir: &Path, session_id: &str, source: ChatSource) -> io::Result<Option<JournalWriter>> {
    if source == ChatSource::Claude {
        return Ok(None);
    }
    match journal_fmt::journal_path(data_dir, session_id) {
        Some(path) => JournalWriter::open(path).map(Some),
        None => Ok(None),
    }
}

/// The journal of `session_id` in the app's data folder, when the chat has one on disk.
pub fn existing_journal(session_id: &str) -> Option<PathBuf> {
    let dir = crate::settings::paths::data_dir().ok()?;
    journal_fmt::journal_path(&dir, session_id).filter(|p| p.is_file())
}

/// The writers open in this process, one per file. A second writer on the same file would count
/// its own `seq` and would land its lines ahead of the first one's unflushed turn, so everything
/// that appends to a journal in this process goes through [`shared_writer`].
static OPEN: Mutex<BTreeMap<PathBuf, Weak<Mutex<JournalWriter>>>> = Mutex::new(BTreeMap::new());

/// The one writer of the journal at `path`: the live one when a chat holds it, else a new one.
/// A chat keeps its `Arc` for its life; a caller that only appends (the daemon-run review's
/// `review_run`) takes it for one write, and its line lands after what the chat has already
/// recorded, in the order the facts scan reads.
pub fn shared_writer(path: &Path) -> io::Result<Arc<Mutex<JournalWriter>>> {
    let mut open = OPEN.lock().unwrap_or_else(|e| e.into_inner());
    open.retain(|_, w| w.strong_count() > 0);
    if let Some(w) = open.get(path).and_then(Weak::upgrade) {
        return Ok(w);
    }
    let w = Arc::new(Mutex::new(JournalWriter::open(path.to_path_buf())?));
    open.insert(path.to_path_buf(), Arc::downgrade(&w));
    Ok(w)
}

/// Bytes held before a turn end writes them out on its own.
const BUFFER: usize = 64 * 1024;

pub struct JournalWriter {
    path: PathBuf,
    out: BufWriter<File>,
    next_seq: u64,
}

impl JournalWriter {
    /// Opens (creating it and its folder) the journal at `path` for appending.
    pub fn open(path: PathBuf) -> io::Result<Self> {
        if let Some(dir) = path.parent() {
            fs::create_dir_all(dir)?;
        }
        let mut file = OpenOptions::new().read(true).append(true).create(true).open(&path)?;
        let next_seq = resume_point(&mut file)?;
        Ok(Self { path, out: BufWriter::with_capacity(BUFFER, file), next_seq })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    /// The `seq` the next event gets.
    pub fn next_seq(&self) -> u64 {
        self.next_seq
    }

    /// Records one event stamped with the wall clock. A turn end or a session end flushes.
    pub fn append(&mut self, event: CcpEvent) -> io::Result<()> {
        self.append_at(event, now_ms())
    }

    /// Records one event with a given timestamp (Unix milliseconds).
    pub fn append_at(&mut self, event: CcpEvent, ts: i64) -> io::Result<()> {
        let ends_turn = matches!(event, CcpEvent::TurnEnd(_) | CcpEvent::SessionEnded { .. });
        let mut line = journal_fmt::encode(&JournalLine { seq: self.next_seq, ts, event });
        line.push('\n');
        self.out.write_all(line.as_bytes())?;
        self.next_seq += 1;
        if ends_turn {
            self.flush()?;
        }
        Ok(())
    }

    /// Writes everything held to the file.
    pub fn flush(&mut self) -> io::Result<()> {
        self.out.flush()
    }
}

fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

/// The `seq` after the last readable line of an existing journal, ending an unterminated last line
/// first. A fresh file starts at 0.
fn resume_point(file: &mut File) -> io::Result<u64> {
    file.seek(SeekFrom::Start(0))?;
    let mut last: Option<u64> = None;
    for line in BufReader::new(&mut *file).split(b'\n') {
        let bytes = line?;
        if let Some(j) = std::str::from_utf8(&bytes).ok().and_then(journal_fmt::decode) {
            last = Some(j.seq);
        }
    }
    let len = file.metadata()?.len();
    if len > 0 {
        file.seek(SeekFrom::Start(len - 1))?;
        let mut tail = [0u8; 1];
        file.read_exact(&mut tail)?;
        if tail[0] != b'\n' {
            // Append mode writes at the end whatever the seek says.
            file.write_all(b"\n")?;
        }
    }
    Ok(last.map_or(0, |s| s + 1))
}

#[cfg(test)]
#[path = "journal_tests.rs"]
mod tests;
