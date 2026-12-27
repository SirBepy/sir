//! `<data_dir>/phone-link/pc-watch.jsonl`: one JSON object per line, rotated at 5 MB
//! with one old file (`pc-watch.jsonl.1`) kept. The request counters' `req_minute`
//! records go to `pc-requests.jsonl` beside it, rotated the same way: one a minute
//! fills 5 MB in about a day of phone use, which would push the incidents out.

use serde_json::Value;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

const ROTATE_AT: u64 = 5 * 1024 * 1024;
/// How much of the file's end is read to find its last record.
const TAIL_BYTES: u64 = 64 * 1024;

pub struct Store {
    path: PathBuf,
    rotate_at: u64,
}

impl Store {
    pub fn new(data_dir: &Path) -> Self {
        Self::with_cap(data_dir, ROTATE_AT)
    }

    pub fn with_cap(data_dir: &Path, rotate_at: u64) -> Self {
        Self { path: data_dir.join("phone-link").join("pc-watch.jsonl"), rotate_at }
    }

    /// The request counters' file, in the same folder with the same cap.
    pub fn requests(&self) -> Self {
        Self { path: self.path.with_file_name("pc-requests.jsonl"), rotate_at: self.rotate_at }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn append(&self, records: &[Value]) -> std::io::Result<()> {
        if records.is_empty() {
            return Ok(());
        }
        if let Some(dir) = self.path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        if std::fs::metadata(&self.path).is_ok_and(|m| m.len() >= self.rotate_at) {
            let old = self.path.with_extension("jsonl.1");
            let _ = std::fs::remove_file(&old);
            // A rotate that fails (the old file held open elsewhere) keeps appending to
            // the live file: the records were already drained, so failing would lose them.
            if let Err(e) = std::fs::rename(&self.path, &old) {
                log::debug!("link watch: could not rotate {}: {e}", self.path.display());
            }
        }
        let mut text = String::new();
        for r in records {
            text.push_str(&r.to_string());
            text.push('\n');
        }
        let mut f = std::fs::OpenOptions::new().create(true).append(true).open(&self.path)?;
        f.write_all(text.as_bytes())
    }

    /// The newest record in the file (the rotated one when the live file is empty).
    pub fn last_record(&self) -> Option<Value> {
        last_in(&self.path).or_else(|| last_in(&self.path.with_extension("jsonl.1")))
    }
}

fn last_in(path: &Path) -> Option<Value> {
    let mut f = std::fs::File::open(path).ok()?;
    let len = f.metadata().ok()?.len();
    f.seek(SeekFrom::Start(len.saturating_sub(TAIL_BYTES))).ok()?;
    let mut buf = Vec::new();
    f.read_to_end(&mut buf).ok()?;
    let text = String::from_utf8_lossy(&buf);
    text.lines().rev().find_map(|l| serde_json::from_str::<Value>(l).ok())
}
