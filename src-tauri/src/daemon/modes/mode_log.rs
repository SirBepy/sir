//! The mode log: what a mode did while Joe was not looking (docs/design/jarvis-dashboard/plan.md
//! section 4). One row per thing the daemon did or held in Sleep: a final stamp it took, a card it
//! held, a stamp it could not deliver, a mode that started or ended, an Undo. The morning summary
//! reads it, and so does the popup's "what did Sleep do" line.
//!
//! A row is written BEFORE the daemon acts on it (a stamp row exists before the card is answered), so
//! a crash between the two leaves a row that says what was about to happen and never an answer with
//! no record. The file is `mode-log<suffix>.json` beside `modes<suffix>.json`; an unreadable file is
//! set aside as `.bad` (never read as empty and overwritten) and a write that cannot read the file
//! refuses, so one damaged byte never erases the record of what Sleep answered.

use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::Mutex;

/// How many rows are kept. Older ones go first; a night is a few dozen rows.
const MAX_ROWS: usize = 400;

/// One log row. Every field is `#[serde(default)]` so a row written by a newer build (more fields) or an
/// older one (fewer) still reads.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub struct LogRow {
    #[serde(default)]
    pub id: String,
    /// RFC 3339.
    #[serde(default)]
    pub at: String,
    /// The mode the row belongs to (`sleep`).
    #[serde(default)]
    pub mode: String,
    /// The `set_at` of the mode it happened under, so one night's rows group together.
    #[serde(default)]
    pub run: String,
    /// `stamp_taken`, `held`, `stamp_failed`, `mode_started`, `mode_ended`, `undone`.
    #[serde(default)]
    pub kind: String,
    /// The attention item (`<chat id>/<topic>`), when the row is about one.
    #[serde(default)]
    pub item_id: String,
    /// The main chat whose window shows the card.
    #[serde(default)]
    pub chat_id: String,
    /// The sub that asked.
    #[serde(default)]
    pub sub_id: String,
    #[serde(default)]
    pub project_id: String,
    /// The prompt (card) id.
    #[serde(default)]
    pub prompt_id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub question: String,
    /// What was answered (the option label), for a taken stamp.
    #[serde(default)]
    pub answer: String,
    /// Why it was held or failed, in plain words.
    #[serde(default)]
    pub reason: String,
    /// Joe pressed Undo on it.
    #[serde(default)]
    pub undone: bool,
    /// The morning summary already listed it.
    #[serde(default)]
    pub summarised: bool,
}

pub const STAMP_TAKEN: &str = "stamp_taken";
pub const HELD: &str = "held";
pub const STAMP_FAILED: &str = "stamp_failed";
pub const MODE_STARTED: &str = "mode_started";
pub const MODE_ENDED: &str = "mode_ended";
pub const UNDONE: &str = "undone";

/// One writer at a time: a read-modify-write under it never loses a row a concurrent tick added.
static LOG_LOCK: Mutex<()> = Mutex::new(());

pub fn path_for(suffix: &str) -> Option<PathBuf> {
    crate::settings::paths::data_dir().ok().map(|d| d.join(format!("mode-log{suffix}.json")))
}

fn path() -> Option<PathBuf> {
    path_for(&crate::daemon::instance::instance_suffix())
}

/// The rows, oldest first. `Err` is a file that exists and cannot be read right now: a writer stops on
/// it, a reader may show nothing for that one look.
fn read(path: &std::path::Path) -> Result<Vec<LogRow>, String> {
    let raw = match crate::daemon::subchats::jsonfile::read_text_guarded(path) {
        Ok(Some(raw)) => raw,
        Ok(None) => return Ok(Vec::new()),
        Err(e) => return Err(e.to_string()),
    };
    let text = raw.trim_start_matches('\u{feff}');
    if text.trim().is_empty() {
        return Ok(Vec::new());
    }
    match serde_json::from_str::<Vec<LogRow>>(text) {
        Ok(rows) => Ok(rows),
        Err(e) => {
            // The damaged text is kept aside before anything can overwrite it.
            crate::daemon::subchats::jsonfile::keep_bad_copy(path, &raw, &e.to_string()).map_err(|e| e.to_string())?;
            Ok(Vec::new())
        }
    }
}

fn write(path: &std::path::Path, rows: &[LogRow]) -> Result<(), String> {
    let start = rows.len().saturating_sub(MAX_ROWS);
    let json = serde_json::to_string_pretty(&rows[start..]).map_err(|e| e.to_string())?;
    crate::util::write_json_atomic(path, &json).map(|_| ()).map_err(|e| e.to_string())
}

/// Every row, oldest first. An unreadable file reads as empty for this look.
pub fn all() -> Vec<LogRow> {
    path().and_then(|p| read(&p).ok()).unwrap_or_default()
}

/// Adds a row (its `id` and `at` are filled when empty). `Err` means it was not stored, so the caller must
/// not act on what the row says it is about to do.
pub fn append(row: LogRow) -> Result<LogRow, String> {
    let path = path().ok_or("no data folder")?;
    append_at(&path, row)
}

pub fn append_at(path: &std::path::Path, mut row: LogRow) -> Result<LogRow, String> {
    let _held = LOG_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    if row.id.is_empty() {
        row.id = uuid::Uuid::new_v4().to_string();
    }
    if row.at.is_empty() {
        row.at = chrono::Utc::now().to_rfc3339();
    }
    let mut rows = read(path)?;
    rows.push(row.clone());
    write(path, &rows)?;
    Ok(row)
}

/// Edits the row `id` in place. `Ok(false)` when there is no such row.
pub fn update(id: &str, edit: impl FnOnce(&mut LogRow)) -> Result<bool, String> {
    let path = path().ok_or("no data folder")?;
    update_at(&path, id, edit)
}

pub fn update_at(path: &std::path::Path, id: &str, edit: impl FnOnce(&mut LogRow)) -> Result<bool, String> {
    let _held = LOG_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut rows = read(path)?;
    let Some(row) = rows.iter_mut().find(|r| r.id == id) else { return Ok(false) };
    edit(row);
    write(path, &rows)?;
    Ok(true)
}

/// Marks every listed row as read by the morning summary.
pub fn mark_summarised(ids: &[String]) -> Result<(), String> {
    let path = path().ok_or("no data folder")?;
    let _held = LOG_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut rows = read(&path)?;
    for r in rows.iter_mut().filter(|r| ids.contains(&r.id)) {
        r.summarised = true;
    }
    write(&path, &rows)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(kind: &str, item: &str) -> LogRow {
        LogRow { kind: kind.into(), item_id: item.into(), mode: "sleep".into(), ..Default::default() }
    }

    #[test]
    fn rows_are_stored_in_order_with_an_id_and_a_time() {
        let tmp = tempfile::tempdir().unwrap();
        let p = tmp.path().join("mode-log.json");
        let a = append_at(&p, row(HELD, "c/a")).unwrap();
        append_at(&p, row(STAMP_TAKEN, "c/b")).unwrap();
        let rows = read(&p).unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].id, a.id);
        assert!(!rows[0].id.is_empty() && !rows[0].at.is_empty());
        assert_eq!(rows[1].kind, STAMP_TAKEN);
    }

    #[test]
    fn a_damaged_file_is_kept_aside_and_never_silently_replaced() {
        let tmp = tempfile::tempdir().unwrap();
        let p = tmp.path().join("mode-log.json");
        std::fs::write(&p, "{ torn").unwrap();
        assert_eq!(read(&p).unwrap(), Vec::new());
        assert_eq!(std::fs::read_to_string(tmp.path().join("mode-log.json.bad")).unwrap(), "{ torn");
        // The next write works on a clean file and the copy stays.
        append_at(&p, row(HELD, "c/a")).unwrap();
        assert_eq!(read(&p).unwrap().len(), 1);
        assert!(tmp.path().join("mode-log.json.bad").exists());
    }

    #[test]
    fn a_row_from_an_older_build_with_fewer_fields_still_reads() {
        let tmp = tempfile::tempdir().unwrap();
        let p = tmp.path().join("mode-log.json");
        std::fs::write(&p, r#"[{"id":"x","kind":"held"},{"kind":"stamp_taken","extra_from_the_future":1}]"#).unwrap();
        let rows = read(&p).unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].id, "x");
        assert!(!rows[1].undone);
    }

    #[test]
    fn update_edits_one_row_and_reports_a_missing_one() {
        let tmp = tempfile::tempdir().unwrap();
        let p = tmp.path().join("mode-log.json");
        let a = append_at(&p, row(STAMP_TAKEN, "c/a")).unwrap();
        assert!(update_at(&p, &a.id, |r| r.undone = true).unwrap());
        assert!(read(&p).unwrap()[0].undone);
        assert!(!update_at(&p, "nope", |r| r.undone = true).unwrap());
    }

    #[test]
    fn the_log_keeps_only_the_newest_rows() {
        let tmp = tempfile::tempdir().unwrap();
        let p = tmp.path().join("mode-log.json");
        let rows: Vec<LogRow> = (0..MAX_ROWS + 5).map(|i| LogRow { id: format!("r{i}"), ..Default::default() }).collect();
        write(&p, &rows).unwrap();
        let back = read(&p).unwrap();
        assert_eq!(back.len(), MAX_ROWS);
        assert_eq!(back[0].id, "r5");
    }
}
