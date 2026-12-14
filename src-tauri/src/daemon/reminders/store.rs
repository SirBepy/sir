//! `<data>/reminders.json`: the reminders of every chat in one file.

use super::book::Book;
use anyhow::{Context, Result};
use std::path::{Path, PathBuf};

pub(super) fn file() -> Result<PathBuf> {
    Ok(crate::settings::paths::data_dir()?.join("reminders.json"))
}

/// A file that does not parse is moved aside as `.bad` and read as empty, so a bad write never silently
/// loses the reminders and is never overwritten before someone can look at it.
/// Only a missing file is empty. Any other read error (a sharing violation from a scanner, say) is an `Err`, so a
/// read-modify-write never saves a near-empty book over the real file; a `.bad` that cannot be written is an `Err` too.
fn try_load(path: &Path) -> Result<Book> {
    let bytes = match std::fs::read(path) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Book::default()),
        Err(e) => return Err(e).with_context(|| format!("read {}", path.display())),
    };
    match serde_json::from_slice::<Book>(&bytes) {
        Ok(b) => Ok(b),
        Err(e) => {
            // A second bad file never replaces the first one.
            let mut aside = path.with_extension("json.bad");
            if aside.exists() {
                aside = path.with_extension(format!("json.bad.{}", super::timer::now_ms()));
            }
            log::warn!("reminders {} unreadable, kept as {}: {e}", path.display(), aside.display());
            std::fs::rename(path, &aside).with_context(|| format!("keep {} aside", path.display()))?;
            Ok(Book::default())
        }
    }
}

pub(super) fn load_from(path: &Path) -> Book {
    try_load(path).unwrap_or_else(|e| {
        log::warn!("reminders: {e:#}");
        Book::default()
    })
}

pub(super) fn save_to(path: &Path, book: &Book) -> Result<()> {
    let json = serde_json::to_string_pretty(book).context("serialize reminders")?;
    crate::util::write_json_atomic(path, &json).with_context(|| format!("write {}", path.display()))
}

/// Serializes every read-modify-write: the timer's tick, a chat's `remind_me` and Joe's Done can land together.
static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// Applies `f` to the stored book and saves it when `f` says it changed something, returning what `f` returned.
/// The file is only written on a change: the timer ticks every 30 s and most ticks fire nothing.
pub(super) fn update_at<T>(path: &Path, f: impl FnOnce(&mut Book) -> (T, bool)) -> Result<T> {
    let _guard = LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let mut book = try_load(path)?;
    let (out, changed) = f(&mut book);
    if changed {
        save_to(path, &book)?;
    }
    Ok(out)
}

pub(super) fn update<T>(f: impl FnOnce(&mut Book) -> (T, bool)) -> Result<T> {
    update_at(&file()?, f)
}

pub(super) fn read() -> Book {
    let _guard = LOCK.lock().unwrap_or_else(|p| p.into_inner());
    file().map(|p| load_from(&p)).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::daemon::reminders::ReminderState;

    #[test]
    fn a_bad_file_is_kept_aside_and_a_missing_one_is_empty_and_a_good_one_round_trips() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("reminders.json");
        assert_eq!(load_from(&path), Book::default());

        std::fs::write(&path, "{not json").unwrap();
        assert_eq!(load_from(&path), Book::default());
        assert!(!path.exists(), "moved aside, so the next write cannot overwrite it");
        assert_eq!(std::fs::read_to_string(dir.path().join("reminders.json.bad")).unwrap(), "{not json");

        update_at(&path, |b| (b.add("r1".into(), "c", "Water the plants", "", 5_000, 1_000).unwrap(), true)).unwrap();
        let back = load_from(&path);
        assert_eq!((back.reminders.len(), back.reminders[0].state), (1, ReminderState::Pending));
    }

    #[test]
    fn a_second_bad_file_keeps_the_first_and_an_unreadable_one_is_never_saved_over() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("reminders.json");
        std::fs::write(&path, "first").unwrap();
        assert_eq!(load_from(&path), Book::default());
        std::fs::write(&path, "second").unwrap();
        assert_eq!(load_from(&path), Book::default());
        assert_eq!(std::fs::read_to_string(dir.path().join("reminders.json.bad")).unwrap(), "first");
        let kept = std::fs::read_dir(dir.path()).unwrap().filter(|e| e.as_ref().unwrap().file_name().to_string_lossy().starts_with("reminders.json.bad.")).count();
        assert_eq!(kept, 1, "the second bad file sits beside the first");

        // A path that cannot be read as a file (a directory) is an error, not an empty book: nothing is saved over it.
        let dir_path = dir.path().join("as-dir.json");
        std::fs::create_dir(&dir_path).unwrap();
        assert!(update_at(&dir_path, |b| (b.add("r1".into(), "c", "x", "", 5_000, 1_000).unwrap(), true)).is_err());
        assert!(dir_path.is_dir());
    }

    #[test]
    fn an_update_that_changed_nothing_writes_no_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("reminders.json");
        update_at(&path, |b| (b.fire_due(10), false)).unwrap();
        assert!(!path.exists(), "a quiet tick leaves the disk alone");
    }
}
