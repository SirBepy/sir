//! The daily cap on voice subs: a counter per local day, kept on disk so a restart cannot hand
//! out a second allowance. Counts subs started, not notes, because each sub is a billed run.

use std::path::PathBuf;

use serde::{Deserialize, Serialize};

use super::DAILY_CAP;

#[derive(Default, Serialize, Deserialize)]
struct Counter {
    #[serde(default)]
    day: String,
    #[serde(default)]
    count: u32,
}

fn file() -> PathBuf {
    super::root().join("inbox-cap.json")
}

pub fn today() -> String {
    chrono::Local::now().format("%Y-%m-%d").to_string()
}

fn read() -> Counter {
    std::fs::read_to_string(file()).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()
}

/// What this process has counted, so a count that cannot be written to disk still holds until
/// the next restart instead of letting every retry start another billed run.
static MEMORY: std::sync::Mutex<Option<(String, u32)>> = std::sync::Mutex::new(None);

fn in_memory(day: &str) -> u32 {
    match MEMORY.lock().unwrap_or_else(|p| p.into_inner()).as_ref() {
        Some((d, n)) if d == day => *n,
        _ => 0,
    }
}

/// Subs already started on `day`: the larger of the file's count and this process's own.
pub fn used(day: &str) -> u32 {
    let c = read();
    let on_disk = if c.day == day { c.count } else { 0 };
    on_disk.max(in_memory(day))
}

pub fn has_room(day: &str) -> bool {
    used(day) < DAILY_CAP
}

/// Counts one started sub against `day`.
pub fn bump(day: &str) {
    let c = Counter { day: day.to_string(), count: used(day) + 1 };
    *MEMORY.lock().unwrap_or_else(|p| p.into_inner()) = Some((c.day.clone(), c.count));
    let path = file();
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    if let Ok(text) = serde_json::to_string(&c) {
        if let Err(e) = crate::daemon::voice_upload::store::write_file_atomic(&path, text.as_bytes()) {
            log::warn!("voice inbox: cannot save the daily count: {e}");
        }
    }
}
