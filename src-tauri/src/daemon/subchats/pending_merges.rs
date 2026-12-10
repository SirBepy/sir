//! Refused merges that have not landed yet. A finished worktree sub whose commits
//! change a file that is dirty in the main checkout is refused (`worktree::land_with`),
//! and that refusal is nobody's to fix: another chat is mid-edit. So it raises
//! nothing; the sub is kept here as [`Cause::DirtyFiles`] and `merge_followup` lands
//! it from the 60 second tick once none of those files is dirty. Every other refusal
//! is kept here too, as [`Cause::Refused`], until it lands or the main chat drops it:
//! the tick leaves those alone.
//!
//! Kept in `<data_dir>/subchats/pending-merges.json` (`pending-merges-<instance>.json`
//! for a test or dev daemon, like `held.json`), so a restart neither forgets the
//! merge nor lets a sub waiting on it with `after` start on a base that did not
//! land. Read entry by entry: only `sub_id` is required, and anything unreadable
//! is kept aside as `.bad` before the next write (see [`super::jsonfile`]).

use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::Mutex;

/// Why a merge has not landed.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum Cause {
    /// Another chat's uncommitted changes in the same files: the tick lands it.
    #[default]
    DirtyFiles,
    /// Anything else: the sub or the main chat has to act.
    Refused,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct PendingMerge {
    pub sub_id: String,
    #[serde(default)]
    pub cause: Cause,
    /// The files git named: for [`Cause::DirtyFiles`], those dirty in the main
    /// checkout and changed by the sub.
    #[serde(default)]
    pub files: Vec<String>,
    /// When the merge was first refused, RFC 3339.
    #[serde(default)]
    pub since: String,
}

static FILE_LOCK: Mutex<()> = Mutex::new(());

/// Refusals that could not reach the file (it was locked or unreadable, or the write failed),
/// with the file each belongs to. They count as pending until the next call that finds the file
/// readable writes them: a refusal dropped here is a sub's commits nobody retries, and an
/// `after` sub that starts on a base that did not land. Taken only while `FILE_LOCK` is held.
static UNSAVED: Mutex<Vec<(PathBuf, PendingMerge)>> = Mutex::new(Vec::new());

/// Removals that could not reach the file, with the file each belongs to: a sub whose merge
/// landed while the file was unreadable (or the write failed) must not come back when it reads
/// again. Applied by every call that reads the file; a new refusal of the sub cancels its entry.
/// Taken only while `FILE_LOCK` is held.
static REMOVED: Mutex<Vec<(PathBuf, String)>> = Mutex::new(Vec::new());

fn removed_here(path: &PathBuf) -> Vec<String> {
    REMOVED.lock().unwrap_or_else(|e| e.into_inner()).iter().filter(|(p, _)| p == path).map(|(_, s)| s.clone()).collect()
}

fn note_removed(path: &PathBuf, sub_id: &str) {
    let mut held = REMOVED.lock().unwrap_or_else(|e| e.into_inner());
    if !held.iter().any(|(p, s)| p == path && s == sub_id) {
        held.push((path.clone(), sub_id.to_string()));
    }
}

fn cancel_removal(path: &PathBuf, sub_id: &str) {
    REMOVED.lock().unwrap_or_else(|e| e.into_inner()).retain(|(p, s)| !(p == path && s == sub_id));
}

/// Takes the removals still owed out of `all`; true when that changed it.
fn apply_removals(path: &PathBuf, all: &mut Vec<PendingMerge>) -> bool {
    let owed = removed_here(path);
    let before = all.len();
    all.retain(|p| !owed.contains(&p.sub_id));
    all.len() != before
}

fn file_path() -> Option<PathBuf> {
    let suffix = crate::daemon::instance::instance_suffix();
    crate::settings::paths::data_dir().ok().map(|d| d.join("subchats").join(format!("pending-merges{suffix}.json")))
}

/// `Err` when the file is there but could not be read, or its unreadable part could
/// not be kept: a writer then leaves it alone.
fn read_unlocked() -> std::io::Result<Vec<PendingMerge>> {
    let path = file_path().ok_or_else(super::jsonfile::no_data_dir)?;
    super::jsonfile::read_list_guarded(&path)
}

fn write_unlocked(all: &[PendingMerge]) -> bool {
    let Some(path) = file_path() else { return false };
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let written = serde_json::to_string(all).map_err(std::io::Error::other).and_then(|body| crate::util::write_json_atomic(&path, &body));
    if let Err(e) = &written {
        log::warn!("subchats: could not store the pending merges: {e}");
    }
    written.is_ok()
}

fn unsaved_here(path: &PathBuf) -> Vec<PendingMerge> {
    UNSAVED.lock().unwrap_or_else(|e| e.into_inner()).iter().filter(|(p, _)| p == path).map(|(_, m)| m.clone()).collect()
}

fn keep_unsaved(path: PathBuf, m: PendingMerge) {
    let mut held = UNSAVED.lock().unwrap_or_else(|e| e.into_inner());
    held.retain(|(p, old)| !(*p == path && old.sub_id == m.sub_id));
    held.push((path, m));
}

fn forget_unsaved(path: &PathBuf, sub_id: &str) -> bool {
    let mut held = UNSAVED.lock().unwrap_or_else(|e| e.into_inner());
    let before = held.len();
    held.retain(|(p, m)| !(p == path && m.sub_id == sub_id));
    held.len() != before
}

/// Sets `m` into `all`: a second refusal of one sub updates cause and files and keeps the first `since`.
fn upsert(all: &mut Vec<PendingMerge>, m: PendingMerge) {
    match all.iter_mut().find(|p| p.sub_id == m.sub_id) {
        Some(p) => {
            p.cause = m.cause;
            p.files = m.files;
        }
        None => all.push(m),
    }
}

/// Writes the refusals kept in memory into `all` (read just now, so the file is readable) and
/// clears them once the file has them. Returns whether `all` changed.
fn flush_unsaved(path: &PathBuf, all: &mut Vec<PendingMerge>) -> bool {
    let waiting = unsaved_here(path);
    let removed = apply_removals(path, all);
    if waiting.is_empty() && !removed && removed_here(path).is_empty() {
        return false;
    }
    for m in waiting {
        upsert(all, m);
    }
    if !write_unlocked(all) {
        return false;
    }
    UNSAVED.lock().unwrap_or_else(|e| e.into_inner()).retain(|(p, _)| p != path);
    REMOVED.lock().unwrap_or_else(|e| e.into_inner()).retain(|(p, _)| p != path);
    true
}

/// Every pending merge, oldest first. A refusal still waiting for a readable file is in it.
/// A call that finds the file readable is what writes those refusals.
pub fn all() -> Vec<PendingMerge> {
    let _g = FILE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let Some(path) = file_path() else { return Vec::new() };
    match read_unlocked() {
        Ok(mut all) => {
            flush_unsaved(&path, &mut all);
            // A write that failed again leaves them in memory; they still count here.
            apply_removals(&path, &mut all);
            for m in unsaved_here(&path) {
                upsert(&mut all, m);
            }
            all
        }
        Err(_) => {
            let owed = removed_here(&path);
            unsaved_here(&path).into_iter().filter(|m| !owed.contains(&m.sub_id)).collect()
        }
    }
}

pub fn contains(sub_id: &str) -> bool {
    all().iter().any(|p| p.sub_id == sub_id)
}

pub fn get(sub_id: &str) -> Option<PendingMerge> {
    all().into_iter().find(|p| p.sub_id == sub_id)
}

/// Keeps `sub_id`'s merge pending for `cause` on `files`. A second refusal
/// updates both and keeps the first `since`. When the file cannot be read or written
/// right now the refusal is kept in memory and written by the next call that can.
pub fn store(sub_id: &str, cause: Cause, files: Vec<String>) {
    let _g = FILE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let Some(path) = file_path() else { return };
    let m = PendingMerge { sub_id: sub_id.to_string(), cause, files, since: chrono::Utc::now().to_rfc3339() };
    // A new refusal of the sub outranks a removal that was waiting for the file.
    cancel_removal(&path, sub_id);
    let Some(mut all) = read_for_write(sub_id) else {
        // An earlier refusal of this sub that is still in memory keeps its `since`.
        let since = unsaved_here(&path).into_iter().find(|p| p.sub_id == sub_id).map(|p| p.since);
        keep_unsaved(path, PendingMerge { since: since.unwrap_or(m.since.clone()), ..m });
        return;
    };
    apply_removals(&path, &mut all);
    for earlier in unsaved_here(&path) {
        upsert(&mut all, earlier);
    }
    upsert(&mut all, m.clone());
    if write_unlocked(&all) {
        UNSAVED.lock().unwrap_or_else(|e| e.into_inner()).retain(|(p, _)| *p != path);
        REMOVED.lock().unwrap_or_else(|e| e.into_inner()).retain(|(p, _)| *p != path);
    } else {
        // The refused write loses nothing already in the file, so only this one is kept back.
        keep_unsaved(path, m);
    }
}

/// [`read_unlocked`] for a writer, logging why it must not write.
fn read_for_write(sub_id: &str) -> Option<Vec<PendingMerge>> {
    read_unlocked().map_err(|e| log::error!("subchats: pending merges for {sub_id} are kept in memory, their file could not be read: {e}")).ok()
}

/// Drops `sub_id`'s pending merge. Returns whether there was one.
pub fn remove(sub_id: &str) -> bool {
    let _g = FILE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let Some(path) = file_path() else { return false };
    let was_unsaved = forget_unsaved(&path, sub_id);
    let Some(mut all) = read_for_write(sub_id) else {
        // The file may still hold the entry: owe its removal to the next call that can read it.
        note_removed(&path, sub_id);
        return was_unsaved;
    };
    apply_removals(&path, &mut all);
    let before = all.len();
    all.retain(|p| p.sub_id != sub_id);
    if all.len() == before {
        return was_unsaved;
    }
    if !write_unlocked(&all) {
        note_removed(&path, sub_id);
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::daemon::subchats::TempDataDir;

    fn bad_copies() -> usize {
        let dir = file_path().unwrap().parent().unwrap().to_path_buf();
        std::fs::read_dir(dir).map(|d| d.flatten().filter(|e| e.file_name().to_string_lossy().contains(".json.bad")).count()).unwrap_or(0)
    }

    #[test]
    fn a_pending_merge_is_stored_updated_and_removed() {
        let _d = TempDataDir::new();
        store("pm-a", Cause::DirtyFiles, vec!["a.txt".into()]);
        let since = get("pm-a").unwrap().since;
        store("pm-a", Cause::Refused, vec!["b.txt".into()]);
        let again = get("pm-a").unwrap();
        assert_eq!((again.cause, again.files, again.since), (Cause::Refused, vec!["b.txt".to_string()], since), "one entry, first refusal kept");
        assert!(contains("pm-a") && !contains("pm-b"));
        assert!(remove("pm-a") && !remove("pm-a"));
        assert!(all().is_empty());
    }

    #[test]
    fn an_unreadable_entry_costs_only_itself_and_is_kept_aside() {
        let _d = TempDataDir::new();
        let path = file_path().unwrap();
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, r#"[{"sub_id":"pm-ok"},{"files":["x"]},{"sub_id":"pm-full","files":["a"],"since":"t","later_field":1}]"#).unwrap();
        let ids: Vec<String> = all().into_iter().map(|p| p.sub_id).collect();
        assert_eq!(ids, ["pm-ok", "pm-full"], "an entry missing optional fields still loads");
        assert_eq!(get("pm-ok").unwrap().cause, Cause::DirtyFiles, "an entry from before the cause field is a dirty-files wait");
        assert_eq!(bad_copies(), 1);
    }

    #[test]
    fn a_file_that_cannot_be_read_as_text_is_not_lost_to_the_next_write() {
        let _d = TempDataDir::new();
        let path = file_path().unwrap();
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, [0xff, 0xfe, 0x00]).unwrap();
        store("pm-new", Cause::Refused, vec![]);
        assert_eq!(bad_copies(), 1);
        // A directory at the path fails the read like a sharing violation does: a writer stops.
        std::fs::remove_file(&path).unwrap();
        std::fs::create_dir(&path).unwrap();
        assert!(read_for_write("pm-new").is_none() && !remove("pm-new"));
    }

    #[test]
    fn a_refusal_stored_while_the_file_is_unreadable_is_written_once_it_can_be_read() {
        let _d = TempDataDir::new();
        let path = file_path().unwrap();
        std::fs::create_dir_all(&path).unwrap();
        store("pm-late", Cause::DirtyFiles, vec!["a.txt".into()]);
        assert!(contains("pm-late"), "an `after` sub must keep waiting while the file is locked");
        let since = get("pm-late").unwrap().since;
        std::fs::remove_dir(&path).unwrap();
        assert_eq!(all().into_iter().map(|p| p.sub_id).collect::<Vec<_>>(), ["pm-late"]);
        let on_disk: Vec<PendingMerge> = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!((on_disk.len(), on_disk[0].files.clone(), on_disk[0].since.clone()), (1, vec!["a.txt".to_string()], since));
        assert!(remove("pm-late") && !contains("pm-late"));
    }

    #[test]
    fn a_removal_made_while_the_file_is_unreadable_is_not_undone_when_it_reads_again() {
        let _d = TempDataDir::new();
        let path = file_path().unwrap();
        store("pm-landed", Cause::DirtyFiles, vec!["a.txt".into()]);
        store("pm-other", Cause::Refused, vec![]);
        let on_disk = std::fs::read(&path).unwrap();
        std::fs::remove_file(&path).unwrap();
        std::fs::create_dir(&path).unwrap();
        store("pm-landed", Cause::DirtyFiles, vec!["b.txt".into()]);
        remove("pm-landed");
        assert!(!contains("pm-landed"));
        std::fs::remove_dir(&path).unwrap();
        std::fs::write(&path, on_disk).unwrap();
        assert_eq!(all().into_iter().map(|p| p.sub_id).collect::<Vec<_>>(), ["pm-other"], "a merge that landed stays gone");
        let stored: Vec<PendingMerge> = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(stored.len(), 1);
    }

    #[test]
    fn dropping_a_refusal_that_is_only_in_memory_forgets_it() {
        let _d = TempDataDir::new();
        let path = file_path().unwrap();
        std::fs::create_dir_all(&path).unwrap();
        store("pm-gone", Cause::Refused, vec![]);
        assert!(remove("pm-gone") && !contains("pm-gone"));
        std::fs::remove_dir(&path).unwrap();
        assert!(all().is_empty(), "nothing comes back when the file is readable again");
    }

    #[test]
    fn a_file_that_is_not_json_is_kept_aside_before_the_next_write() {
        let _d = TempDataDir::new();
        let path = file_path().unwrap();
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, "{ not json").unwrap();
        assert!(all().is_empty());
        store("pm-new", Cause::Refused, vec![]);
        assert_eq!(bad_copies(), 1);
        assert!(contains("pm-new"));
    }
}
