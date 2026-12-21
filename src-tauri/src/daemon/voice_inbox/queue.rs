//! The waiting list and its receipts. [`Queue`] is pure (it takes the clock as an argument), so the
//! batch rules are tested without a runtime; the functions below it are the receipt side.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde_json::{json, Value};

use super::{BATCH_MAX, BATCH_WAIT_MS, LONG_NOTE_MS};
use crate::daemon::voice_upload::store::{receipt_of, update_receipt, Received, UploadStore};

/// One transcript waiting to be read.
#[derive(Clone, Debug, PartialEq)]
pub struct Entry {
    pub audio: PathBuf,
    pub note: PathBuf,
    pub duration_ms: u64,
    /// When it was exported, in the clock `Queue::take_due` is given.
    pub at_ms: u64,
}

#[derive(Default)]
pub struct Queue {
    entries: Vec<Entry>,
}

impl Queue {
    pub fn push(&mut self, e: Entry) {
        if !self.entries.iter().any(|x| x.audio == e.audio) {
            self.entries.push(e);
        }
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    #[cfg(test)]
    pub fn contains(&self, audio: &Path) -> bool {
        self.entries.iter().any(|e| e.audio == audio)
    }

    /// A long recording goes alone and at once. Otherwise a batch is due when `BATCH_MAX` are
    /// waiting, or when the newest has waited `BATCH_WAIT_MS` (so a steady trickle of notes keeps
    /// the batch open for up to five, never forever).
    pub fn take_due(&mut self, now_ms: u64) -> Option<Vec<Entry>> {
        if let Some(i) = self.entries.iter().position(|e| e.duration_ms >= LONG_NOTE_MS) {
            return Some(vec![self.entries.remove(i)]);
        }
        let count = if self.entries.len() >= BATCH_MAX {
            BATCH_MAX
        } else {
            let last = self.entries.iter().map(|e| e.at_ms).max()?;
            if now_ms.saturating_sub(last) < BATCH_WAIT_MS {
                return None;
            }
            self.entries.len()
        };
        Some(self.entries.drain(..count).collect())
    }

    /// A batch that could not start goes back to the front, order kept.
    pub fn put_back(&mut self, batch: Vec<Entry>) {
        for e in batch.into_iter().rev() {
            if !self.entries.iter().any(|x| x.audio == e.audio) {
                self.entries.insert(0, e);
            }
        }
    }
}

static QUEUE: Mutex<Queue> = Mutex::new(Queue { entries: Vec::new() });
static WAKE: tokio::sync::Notify = tokio::sync::Notify::const_new();

pub fn lock() -> std::sync::MutexGuard<'static, Queue> {
    QUEUE.lock().unwrap_or_else(|p| p.into_inner())
}

pub async fn woken() {
    WAKE.notified().await;
}

pub fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
}

/// Sets `triage` (and any `extra` receipt fields) on the receipt next to `audio`.
pub fn set_state(audio: &Path, state: &str, extra: Value) {
    let mut patch = json!({ "triage": state });
    if let (Some(p), Some(e)) = (patch.as_object_mut(), extra.as_object()) {
        for (k, v) in e {
            p.insert(k.clone(), v.clone());
        }
    }
    if let Err(e) = update_receipt(audio, &patch) {
        log::warn!("voice inbox: cannot record triage={state} on {}: {e}", audio.display());
    }
}

/// A transcript was just exported. A receipt that already has a `triage` value is left alone: the
/// recording was queued or read before, and a re-export (a retried job) must not read it twice.
pub fn enqueue(r: &Received, note: &Path) {
    let Some(receipt) = receipt_of(&r.audio) else { return };
    if receipt.get("triage").is_some_and(|v| !v.is_null()) {
        return;
    }
    set_state(&r.audio, "queued", json!({ "triage_note": note.to_string_lossy() }));
    lock().push(Entry { audio: r.audio.clone(), note: note.to_path_buf(), duration_ms: r.duration_ms, at_ms: now_ms() });
    WAKE.notify_one();
}

/// Boot: every recording whose receipt says `queued` or `running` goes back on the list. A
/// `running` one belonged to a sub the restart took, so it is read again by a new batch.
pub fn rescan(store: &UploadStore) {
    let found = store.receipts_where(|v| v["transcription"] == "done" && matches!(v["triage"].as_str(), Some("queued" | "running")));
    for r in found {
        let Some(receipt) = receipt_of(&r.audio) else { continue };
        let note = receipt["triage_note"].as_str().or_else(|| receipt["vault_note"].as_str()).map(PathBuf::from);
        let Some(note) = note else { continue };
        set_state(&r.audio, "queued", json!({}));
        lock().push(Entry { audio: r.audio.clone(), note, duration_ms: r.duration_ms, at_ms: now_ms() });
    }
    WAKE.notify_one();
}
