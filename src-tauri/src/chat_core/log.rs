//! `ChatLog`: the one reader of a chat's recorded history (round K5 of
//! `docs/design/acp-core/plan.md`).
//!
//! A Claude chat's source is the CLI's transcript, one JSON object per line. `ChatLog` walks that
//! file line by line, forward from an offset or backward from one, and hands each source line to
//! its caller as a [`LogLine`]: the byte offset the line starts at, the raw text and the CCP
//! events [`ClaudeDecoder`] reads from it (History mode). Callers project those to `ChatEvent`s
//! with [`project_all`] first and only then cut them down (`truncate_tool_result` for a page, the
//! digest's keep filter), so a cut never sees a half-built event.
//!
//! A line is never an error: a blank line yields nothing, and a line that is not UTF-8 or not JSON
//! decodes to no events (the old page and digest readers did the same; `replay`, `stats` and
//! `tail_new_events` used to stop or fail on the former, which one transcript reader no longer
//! does). A read failure is the only `Err`.
//!
//! A native driver's journal (`journal.rs`) is read through the same iterators: `ChatLog::journal`
//! swaps the Claude decoder for the journal envelope's, one event per line.
//!
//! The byte offsets are the history cursor: `HistoryPage.oldest_seq`, a tool result's `full_seq`
//! and the digest's resume point are all a line's start offset in the file.

use super::drivers::claude::decode::ClaudeDecoder;
use super::event::CcpEvent;
use super::journal_fmt;
use super::project::project_all;
use crate::types::chat::ChatEvent;
use crate::types::project::Instance;
use std::fs::File;
use std::io::{self, BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

/// One source line of a transcript.
#[derive(Debug, Clone, PartialEq)]
pub struct LogLine {
    /// Byte offset of the line's first byte in the file.
    pub offset: u64,
    /// The line without its `\n` or `\r\n`.
    pub raw: String,
    /// What the line says, in CCP; one line can carry several events.
    pub events: Vec<CcpEvent>,
}

impl LogLine {
    /// The line's events as the outward wire, before any cut.
    pub fn chat_events(&self) -> Vec<ChatEvent> {
        project_all(&self.events)
    }
}

/// A last line that has no `\n` yet.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Partial {
    /// Leave it unread: a write still in progress (a live tail).
    Skip,
    /// Read it as a line (a whole-file read).
    Take,
    /// Read it only when it is already a whole JSON value: a half-written line never is (an object
    /// stays unclosed until its last byte), so a live tail neither loses a finished last line that
    /// has no `\n` yet nor reads a partial one.
    TakeIfJson,
}

/// Which format the file is in, and so which decoder reads its lines.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Format {
    /// The Claude CLI's transcript.
    Claude,
    /// A native driver's journal (`journal_fmt`): one CCP event per line.
    Journal,
}

/// Reads one source line as CCP, per the file's format.
enum LineDecoder {
    Claude(ClaudeDecoder),
    Journal,
}

impl LineDecoder {
    fn new(format: Format) -> Self {
        match format {
            Format::Claude => Self::Claude(ClaudeDecoder::new_history()),
            Format::Journal => Self::Journal,
        }
    }

    /// A journal line that does not parse (a torn tail) says nothing, like a non-JSON transcript line.
    fn decode_line(&mut self, raw: &str) -> Vec<CcpEvent> {
        match self {
            Self::Claude(d) => d.decode_line(raw),
            Self::Journal => journal_fmt::decode(raw).map(|l| vec![l.event]).unwrap_or_default(),
        }
    }
}

pub struct ChatLog {
    path: PathBuf,
    format: Format,
}

impl ChatLog {
    /// The log of the chat `inst` is, found the way a reopen finds it: the row's own
    /// `transcript_path` when it is set and on disk, else the CLI's `<session_id>.jsonl` under its
    /// working directory's project folder, else a scan of every project folder.
    ///
    /// A native driver's chat has a journal (`journal_fmt::journal_path`, written by `journal`), and
    /// that is its source; a Claude chat never has one, so the journal is looked for first and its
    /// absence means the CLI transcript.
    pub fn open(inst: &Instance) -> Result<Self, String> {
        if let Some(p) = crate::settings::paths::data_dir()
            .ok()
            .and_then(|d| journal_fmt::journal_path(&d, &inst.session_id))
            .filter(|p| p.is_file())
        {
            return Ok(Self::journal(p));
        }
        if let Some(p) = inst.transcript_path.as_ref().filter(|p| p.exists()) {
            return Ok(Self::at(p));
        }
        let cwd = inst.cwd.to_string_lossy();
        let path = crate::chat::history::locate_transcript(&inst.session_id, Some(&cwd))?;
        Ok(Self::at(path))
    }

    /// A log at a path the caller already resolved: a journal when the path is one
    /// (`journal_fmt::is_journal_path`), else a Claude transcript. A native chat's row carries its
    /// journal path as its transcript path, so every reader that is handed a path reads it right.
    pub fn at(path: impl Into<PathBuf>) -> Self {
        let path = path.into();
        let format = if journal_fmt::is_journal_path(&path) { Format::Journal } else { Format::Claude };
        Self { path, format }
    }

    /// A native driver's journal at a path the caller already resolved. Its lines are
    /// `journal_fmt::JournalLine` envelopes, so `events` is the one event each carries and a torn
    /// line carries none.
    pub fn journal(path: impl Into<PathBuf>) -> Self {
        Self { path: path.into(), format: Format::Journal }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    fn open_file(&self) -> Result<File, String> {
        File::open(&self.path).map_err(|e| format!("open {}: {}", self.path.display(), e))
    }

    /// The file's length in bytes.
    pub fn len(&self) -> Result<u64, String> {
        Ok(self.open_file()?.metadata().map_err(|e| e.to_string())?.len())
    }

    /// The lines from byte `offset` on, oldest first. Blank lines are skipped.
    pub fn lines_from(&self, offset: u64, partial: Partial) -> Result<ForwardLines, String> {
        let mut f = self.open_file()?;
        f.seek(SeekFrom::Start(offset)).map_err(|e| e.to_string())?;
        Ok(ForwardLines { reader: BufReader::new(f), next: offset, partial, buf: Vec::new(), decoder: LineDecoder::new(self.format) })
    }

    /// The lines that start before byte `upper` (the whole file when `None`), newest first. A last
    /// line with no `\n` counts as a line. Blank lines are skipped.
    pub fn lines_before(&self, upper: Option<u64>) -> Result<BackwardLines, String> {
        let f = self.open_file()?;
        let file_len = f.metadata().map_err(|e| e.to_string())?.len();
        let upper = upper.unwrap_or(file_len).min(file_len);
        Ok(BackwardLines { f, buf: Vec::new(), window_start: upper, finished: upper == 0, decoder: LineDecoder::new(self.format) })
    }

    /// The one line that starts at byte `offset`, even with no `\n` yet; `Err` when `offset` is at
    /// or past the end of the file.
    pub fn line_at(&self, offset: u64) -> Result<LogLine, String> {
        let mut f = self.open_file()?;
        let file_len = f.metadata().map_err(|e| e.to_string())?.len();
        if offset >= file_len {
            return Err(format!("seq {offset} past end of file"));
        }
        f.seek(SeekFrom::Start(offset)).map_err(|e| e.to_string())?;
        let mut bytes = Vec::new();
        BufReader::new(f).read_until(b'\n', &mut bytes).map_err(|e| e.to_string())?;
        let mut decoder = LineDecoder::new(self.format);
        Ok(make_line(&mut decoder, offset, &bytes).unwrap_or(LogLine { offset, raw: String::new(), events: Vec::new() }))
    }
}

/// The CCP events one source line says, as the history reader decodes it. A live tail that reads
/// its own file (`daemon::jsonl_tail`) uses this per line; `ChatLog` uses it for every line it
/// yields.
pub fn decode_line(line: &str) -> Vec<CcpEvent> {
    ClaudeDecoder::new_history().decode_line(line)
}

/// Strip the line terminator and decode. `None` for a blank line or one that is not UTF-8.
fn make_line(decoder: &mut LineDecoder, offset: u64, bytes: &[u8]) -> Option<LogLine> {
    let mut end = bytes.len();
    if bytes[..end].last() == Some(&b'\n') {
        end -= 1;
    }
    if bytes[..end].last() == Some(&b'\r') {
        end -= 1;
    }
    let raw = std::str::from_utf8(&bytes[..end]).ok()?;
    if raw.trim().is_empty() {
        return None;
    }
    Some(LogLine { offset, raw: raw.to_string(), events: decoder.decode_line(raw) })
}

pub struct ForwardLines {
    reader: BufReader<File>,
    /// The offset just past the last terminated line read (blank ones included).
    next: u64,
    partial: Partial,
    buf: Vec<u8>,
    decoder: LineDecoder,
}

impl ForwardLines {
    /// Where the next read resumes: past every line terminated by a `\n` so far, and past an
    /// unterminated last line only if it was taken.
    pub fn consumed(&self) -> u64 {
        self.next
    }
}

impl Iterator for ForwardLines {
    type Item = io::Result<LogLine>;

    fn next(&mut self) -> Option<Self::Item> {
        loop {
            self.buf.clear();
            let n = match self.reader.read_until(b'\n', &mut self.buf) {
                Ok(0) => return None,
                Ok(n) => n,
                Err(e) => return Some(Err(e)),
            };
            let terminated = self.buf.last() == Some(&b'\n');
            if !terminated {
                match self.partial {
                    Partial::Skip => return None,
                    Partial::TakeIfJson if serde_json::from_slice::<serde::de::IgnoredAny>(&self.buf).is_err() => return None,
                    Partial::Take | Partial::TakeIfJson => {}
                }
            }
            let offset = self.next;
            self.next += n as u64;
            if let Some(line) = make_line(&mut self.decoder, offset, &self.buf) {
                return Some(Ok(line));
            }
        }
    }
}

/// How many bytes one backward refill reads: `chunk` at least, and as many as already sit in the
/// buffer. Every refill copies the whole buffer, so a fixed step makes one multi-MB line (a tool
/// result carrying screenshots) cost O(len^2) - a 7MB line was ~400MB of copying and a 4s chat
/// open. Doubling keeps it amortized O(len).
pub(crate) fn next_read_size(chunk: usize, buffered: usize, window_start: u64) -> usize {
    std::cmp::min(chunk.max(buffered) as u64, window_start) as usize
}

const CHUNK: usize = 64 * 1024;

pub struct BackwardLines {
    f: File,
    /// The bytes from `window_start` up to where the next line ends.
    buf: Vec<u8>,
    window_start: u64,
    finished: bool,
    decoder: LineDecoder,
}

impl Iterator for BackwardLines {
    type Item = io::Result<LogLine>;

    fn next(&mut self) -> Option<Self::Item> {
        loop {
            if self.finished {
                return None;
            }
            if self.window_start > 0 && !self.buf.contains(&b'\n') {
                let read_size = next_read_size(CHUNK, self.buf.len(), self.window_start);
                let read_start = self.window_start - read_size as u64;
                let mut chunk = vec![0u8; read_size];
                if let Err(e) = self.f.seek(SeekFrom::Start(read_start)).and_then(|_| self.f.read_exact(&mut chunk)) {
                    self.finished = true;
                    return Some(Err(e));
                }
                chunk.extend_from_slice(&self.buf);
                self.buf = chunk;
                self.window_start = read_start;
            }
            let newline = self.buf.iter().rposition(|&b| b == b'\n');
            let start = match newline {
                Some(pos) => pos + 1,
                // No newline and nothing further back: what is left is the file's first line.
                None if self.window_start == 0 => 0,
                None => continue,
            };
            let offset = self.window_start + start as u64;
            let line = make_line(&mut self.decoder, offset, &self.buf[start..]);
            match newline {
                Some(pos) => self.buf.truncate(pos),
                None => {
                    self.buf.clear();
                    self.finished = true;
                }
            }
            if let Some(line) = line {
                return Some(Ok(line));
            }
        }
    }
}

#[cfg(test)]
#[path = "log_tests.rs"]
mod tests;
