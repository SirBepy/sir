use super::{score_parts, ContextStatus};
use crate::chat_core::event::CcpEvent;
use crate::chat_core::log::{ChatLog, LogLine, Partial};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

/// How much of the file's start is fingerprinted. A transcript is
/// append-only, so its first bytes never change; if they do, the file was
/// replaced (a rewrite that grew past the old offset passes the length
/// check but not this one) and the offset means nothing.
const HEAD_BYTES: u64 = 256;

/// Where a reader stopped: a byte offset on a line boundary plus the
/// fingerprint of the file's head at that time.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct TailPos {
    pub offset: u64,
    head_len: u64,
    head_hash: u64,
}

/// FNV-1a, written out rather than `DefaultHasher` because the value is
/// persisted and std documents that hasher's output as unstable across
/// releases; a changed hash would read as a replaced file.
fn fnv1a(bytes: &[u8]) -> u64 {
    bytes.iter().fold(0xcbf2_9ce4_8422_2325u64, |h, b| (h ^ u64::from(*b)).wrapping_mul(0x0100_0000_01b3))
}

fn head_hash(file: &mut std::fs::File, head_len: u64) -> Option<u64> {
    file.seek(SeekFrom::Start(0)).ok()?;
    let mut buf = vec![0u8; head_len as usize];
    file.read_exact(&mut buf).ok()?;
    Some(fnv1a(&buf))
}

/// Streams the complete lines after `from`. A trailing line with no newline
/// is taken only if it is already valid JSON (a half-written line never is,
/// since an object is unclosed until its last byte), so what a full read
/// would see is never skipped for good and a partial line is never half-read.
pub struct TailReader {
    reader: BufReader<std::fs::File>,
    pos: TailPos,
    bytes: Vec<u8>,
    /// True when `from` did not fit this file (shrunk or replaced) and
    /// reading restarted at byte 0: the caller must drop its running state.
    pub reset: bool,
}

/// `from` if it still fits `file`, else the start of the file and `true` (shrunk or replaced).
fn check_pos(file: &mut std::fs::File, from: &TailPos) -> Option<(TailPos, bool)> {
    let len = file.metadata().ok()?.len();
    if from.offset > 0 {
        let same = from.offset <= len
            && from.head_len <= len
            && head_hash(file, from.head_len) == Some(from.head_hash);
        if !same {
            return Some((TailPos::default(), true));
        }
    }
    Some((from.clone(), false))
}

/// The position that resumes at `offset`: `base` with the head fingerprint refreshed when the
/// offset is far enough in to cover more of the head than it did.
fn pos_at(file: &mut std::fs::File, base: TailPos, offset: u64) -> TailPos {
    let want = offset.min(HEAD_BYTES);
    let mut pos = TailPos { offset, ..base };
    if pos.head_len != want {
        match head_hash(file, want) {
            Some(h) => {
                pos.head_len = want;
                pos.head_hash = h;
            }
            // Unreadable head: restart from 0 next time, never trust a
            // position that cannot be checked.
            None => pos = TailPos::default(),
        }
    }
    pos
}

impl TailReader {
    pub fn open(path: &Path, from: &TailPos) -> Option<Self> {
        let mut file = std::fs::File::open(path).ok()?;
        let (pos, reset) = check_pos(&mut file, from)?;
        file.seek(SeekFrom::Start(pos.offset)).ok()?;
        Some(Self { reader: BufReader::new(file), pos, bytes: Vec::new(), reset })
    }

    /// The next line into `buf` (newline kept), with its start and end
    /// offsets; None at the end of what is complete.
    pub fn next_line(&mut self, buf: &mut String) -> Option<(u64, u64)> {
        self.bytes.clear();
        let n = self.reader.read_until(b'\n', &mut self.bytes).ok()?;
        if n == 0 {
            return None;
        }
        let complete = self.bytes.last() == Some(&b'\n');
        if !complete && serde_json::from_slice::<serde::de::IgnoredAny>(&self.bytes).is_err() {
            return None;
        }
        let start = self.pos.offset;
        self.pos.offset += n as u64;
        buf.clear();
        buf.push_str(&String::from_utf8_lossy(&self.bytes));
        Some((start, self.pos.offset))
    }

    /// The position to resume from. `offset` overrides where that is (a
    /// caller that must re-read its last lines passes an earlier boundary).
    pub fn finish(self, offset: Option<u64>) -> TailPos {
        let offset = offset.unwrap_or(self.pos.offset).min(self.pos.offset);
        pos_at(&mut self.reader.into_inner(), self.pos, offset)
    }
}

/// The running state of a transcript's usage lines, advanced by the tail only.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct ContextCursor {
    pos: TailPos,
    /// Occupancy of the LAST usage line, the maximum over every usage line
    /// so far (drives the 1M-window inference) and the last model seen.
    last: Option<u64>,
    max: u64,
    model: Option<String>,
    /// Sticky: true once the caller's line test matched any line.
    #[serde(default)]
    flagged: bool,
    /// Counts every time the chat's context was rewritten under the same
    /// session id: a compaction marker, occupancy at least halving between
    /// two usage rows, or the file shrinking or being replaced (a CLI that
    /// rotates its transcript on `/compact`). It only
    /// ever grows, so a caller can tell "something I sent earlier may no
    /// longer be in the model's context" by this number changing.
    #[serde(default)]
    epoch: u64,
    /// The last usage row that was not zero: the collapse test compares
    /// against it, so a zero row (a synthetic error entry) between a peak
    /// and a compaction does not hide the collapse.
    #[serde(default)]
    last_nonzero: u64,
}

/// Occupancy below which a halving is too small to read as a compaction.
const SHRINK_FLOOR: u64 = 20_000;

/// The summary message a compaction writes (`isCompactSummary`). The CCP decoder drops that user
/// line, so this one marker is read off the raw text: a Claude-only field.
fn is_compact_summary(raw: &str) -> bool {
    raw.contains("isCompactSummary")
        && serde_json::from_str::<serde_json::Value>(raw.trim())
            .is_ok_and(|v| v.get("isCompactSummary").and_then(|b| b.as_bool()) == Some(true))
}

impl ContextCursor {
    /// Folds in the lines appended since the last call. `flag_of` is the
    /// caller's per-line test (on the line's raw text, for a Claude-only field
    /// CCP has no event for) whose first hit is remembered. False when the file
    /// cannot be opened (the state is left alone).
    pub fn advance(&mut self, path: &Path, mut flag_of: impl FnMut(&str) -> bool) -> bool {
        let Ok(mut file) = std::fs::File::open(path) else { return false };
        let Some((pos, reset)) = check_pos(&mut file, &self.pos) else { return false };
        let Ok(mut lines) = ChatLog::at(path).lines_from(pos.offset, Partial::TakeIfJson) else { return false };
        if reset {
            let epoch = self.epoch + 1;
            *self = Self::default();
            self.epoch = epoch;
        }
        while let Some(Ok(line)) = lines.next() {
            self.fold(&line, &mut flag_of);
        }
        self.pos = pos_at(&mut file, pos, lines.consumed());
        true
    }

    /// The state after every line of the file, read whole (a last line with no `\n` included).
    /// Each raw line is also handed to `visit`. None when the file cannot be opened.
    pub(crate) fn read_whole(path: &Path, mut visit: impl FnMut(&str)) -> Option<Self> {
        let lines = ChatLog::at(path).lines_from(0, Partial::Take).ok()?;
        let mut cursor = Self::default();
        for line in lines {
            let Ok(line) = line else { break };
            visit(&line.raw);
            cursor.fold(&line, &mut |_| false);
        }
        Some(cursor)
    }

    /// One transcript line into the running state. The usage rows and the compaction boundary
    /// come off the line's CCP events; `flag_of` and the compact-summary marker read the raw text.
    fn fold(&mut self, line: &LogLine, flag_of: &mut impl FnMut(&str) -> bool) {
        if !self.flagged && flag_of(&line.raw) {
            self.flagged = true;
        }
        // One compaction writes a boundary line and a summary line
        // (docs/research/compact-spike.md section 3), so the epoch moves by two; a
        // count that only has to CHANGE when a compaction happens does not mind.
        let boundary = line.events.iter().find_map(|e| match e {
            CcpEvent::Compacted { post_tokens, .. } => Some(*post_tokens),
            _ => None,
        });
        if boundary.is_some() || is_compact_summary(&line.raw) {
            self.epoch += 1;
        }
        // The boundary's own count stands until the next assistant line,
        // which is where the usage of the stale pre-compaction row ends.
        // It also becomes the row the collapse test compares against, so
        // the first real row after it is not read as a second compaction.
        // A boundary with no post-compaction figure has nothing to stand for.
        if let Some(post) = boundary.filter(|p| *p > 0) {
            self.last = Some(post);
            self.last_nonzero = post;
            self.max = self.max.max(post);
            return;
        }
        for event in &line.events {
            let CcpEvent::UsageUpdate { used: occ, model, .. } = event else { continue };
            let occ = *occ;
            // A compaction needs no marker to be noticed: the context
            // collapses between two consecutive usage rows, which normal
            // growth never does. It is seen on the first row written AFTER
            // the compaction, so after a manual `/compact` the epoch moves
            // one prompt late unless the marker test above fires. A zero
            // row (a synthetic error entry) is not a collapse. A false hit
            // costs one extra rider resend.
            if occ > 0 {
                if self.last_nonzero >= SHRINK_FLOOR && occ < self.last_nonzero / 2 {
                    self.epoch += 1;
                }
                self.last_nonzero = occ;
            }
            self.last = Some(occ);
            self.max = self.max.max(occ);
            if model.is_some() {
                self.model = model.clone();
            }
        }
    }

    pub fn status(&self) -> Option<ContextStatus> {
        Some(score_parts(self.last?, self.max, self.model.as_deref().unwrap_or("")))
    }

    /// [`Self::status`] under the chat's own window (see [`super::WindowHint`]).
    pub fn status_with(&self, hint: super::WindowHint) -> Option<ContextStatus> {
        self.status().map(|s| s.with_hint(hint))
    }

    pub fn flagged(&self) -> bool {
        self.flagged
    }

    pub fn epoch(&self) -> u64 {
        self.epoch
    }
}

struct Slot<T> {
    loaded: bool,
    value: T,
}

/// Per-session cursors held in memory and mirrored to one small file each
/// under `dir`, so a restarted daemon resumes instead of re-reading (and,
/// for the skill parser, re-emitting) a whole transcript. Each session has
/// its own lock, so one chat's first full read does not stall another's turn.
pub struct CursorStore<T> {
    kind: &'static str,
    slots: Mutex<HashMap<String, Arc<Mutex<Slot<T>>>>>,
}

impl<T: Serialize + DeserializeOwned + Default + Clone + PartialEq> CursorStore<T> {
    pub fn new(kind: &'static str) -> Self {
        Self { kind, slots: Mutex::new(HashMap::new()) }
    }

    fn file(&self, dir: &Path, key: &str) -> PathBuf {
        let safe: String =
            key.chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' }).collect();
        dir.join(format!("{safe}.{}.json", self.kind))
    }

    /// Runs `f` on the session's cursor (loaded from `dir` the first time
    /// this process sees it) and saves it back when it changed. `dir: None`
    /// keeps it in memory only.
    pub fn with<R>(&self, dir: Option<&Path>, key: &str, f: impl FnOnce(&mut T) -> R) -> R {
        let slot = {
            let mut slots = self.slots.lock().unwrap_or_else(|e| e.into_inner());
            slots.entry(key.to_string()).or_insert_with(|| Arc::new(Mutex::new(Slot { loaded: false, value: T::default() }))).clone()
        };
        let mut slot = slot.lock().unwrap_or_else(|e| e.into_inner());
        if !slot.loaded {
            slot.loaded = true;
            if let Some(dir) = dir {
                if let Some(v) = std::fs::read_to_string(self.file(dir, key)).ok().and_then(|s| serde_json::from_str(&s).ok()) {
                    slot.value = v;
                }
            }
        }
        let before = slot.value.clone();
        let out = f(&mut slot.value);
        if let Some(dir) = dir {
            if slot.value != before {
                let path = self.file(dir, key);
                let tmp = path.with_extension("json.tmp");
                let saved = std::fs::create_dir_all(dir)
                    .and_then(|_| std::fs::write(&tmp, serde_json::to_vec(&slot.value).unwrap_or_default()))
                    .and_then(|_| std::fs::rename(&tmp, &path));
                if let Err(e) = saved {
                    log::warn!("transcript cursor {key}: save failed: {e}");
                }
            }
        }
        out
    }

    /// Forgets every in-memory cursor, as a daemon restart does.
    #[cfg(test)]
    pub fn forget_memory(&self) {
        self.slots.lock().unwrap_or_else(|e| e.into_inner()).clear();
    }
}

/// Where the cursors are saved, per daemon instance like the other state
/// files. None under test without `CC_DATA_DIR`, so a test never writes to
/// the real data folder.
pub fn cursor_dir() -> Option<PathBuf> {
    #[cfg(test)]
    if !crate::daemon::names_own_data_dir(std::env::var("CC_DATA_DIR").ok().as_deref()) {
        return None;
    }
    crate::settings::paths::data_dir()
        .ok()
        .map(|d| d.join(format!("transcript-cursors{}", crate::daemon::instance::instance_suffix())))
}

/// What a transcript lookup for one chat found.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Lookup {
    Found,
    /// The lookup ran cleanly and the transcript is not there.
    Gone,
    /// The lookup could not tell (the transcript tree was unreadable).
    Unknown,
}

/// Deletes the cursor files of chats whose transcript no longer exists, one
/// small `<id>.<kind>.json` per chat that would otherwise stay forever. A
/// cursor is the only record of how much of a transcript was already counted
/// (a dropped skills cursor would count old skill uses twice) and of a chat's
/// opt-in flag, so a file goes only on a clean `Gone`: a `Found` or an
/// `Unknown` lookup keeps it. Only files this module wrote are touched: the
/// name is `<id>.<kind>.json` with an id made of letters, digits and `-`
/// (`CursorStore::file` turns anything else into `_`, which could stand for
/// a different id, so such a stem is never looked up). Returns how many
/// files were deleted.
pub fn prune_gone(dir: &Path, kinds: &[&str], lookup: impl Fn(&str) -> Lookup) -> usize {
    let Ok(entries) = std::fs::read_dir(dir) else { return 0 };
    let mut deleted = 0;
    for entry in entries.flatten() {
        let path = entry.path();
        if !entry.file_type().map(|t| t.is_file()).unwrap_or(false) {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else { continue };
        let Some(stem) = name.strip_suffix(".json") else { continue };
        let Some((id, kind)) = stem.rsplit_once('.') else { continue };
        if !kinds.contains(&kind) || id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
            continue;
        }
        if lookup(id) == Lookup::Gone && std::fs::remove_file(&path).is_ok() {
            deleted += 1;
        }
    }
    deleted
}
