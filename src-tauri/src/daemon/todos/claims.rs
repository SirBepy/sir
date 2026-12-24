//! Claims: `.claims/<id>.claim`, the mutex every executor takes before running a
//! todo. Same file name and content as the older claim script writes, and the
//! same stale rule: the file's mtime is older than four hours AND the owning
//! process is gone (a recorded start time must match, so a recycled pid does
//! not keep a dead session's claim alive).

use super::proc_id::{parse_recorded, Env, Owner};
use super::{age_secs, publish_new, FileStore, STALE_AFTER_SECS};
use crate::project_dashboard::todo_ids::{find_todo_file, parse_claim_name, parse_file_name, TodoKey};
use std::path::{Path, PathBuf};

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ClaimKind {
    Claimed,
    /// Claimed after clearing a dead session's leftover.
    Reclaimed,
    /// A live claim holds it.
    Conflict,
    Error,
}

#[derive(Clone, Debug, serde::Serialize)]
pub struct ClaimResult {
    /// The canonical id when it resolved, else the text asked for.
    pub id: String,
    pub kind: ClaimKind,
    pub message: String,
}

/// One claim file read from disk.
struct Held {
    path: PathBuf,
    session: Option<String>,
    pid: Option<u32>,
    stale: bool,
    age_hours: f64,
}

fn read_held(path: &Path, env: &Env) -> Held {
    let text = std::fs::read_to_string(path).unwrap_or_default();
    let rec = parse_recorded(&text);
    let age = std::fs::metadata(path).and_then(|m| m.modified()).map(|t| age_secs(t, env.now)).unwrap_or(0);
    let owner_alive = rec.pid.is_some_and(|p| (env.alive)(p, rec.start_ticks));
    Held {
        path: path.to_path_buf(),
        session: rec.session,
        pid: rec.pid,
        stale: age > STALE_AFTER_SECS && !owner_alive,
        age_hours: age as f64 / 3600.0,
    }
}

/// Every claim file that names `key`, whatever its spelling (`pc-1407.claim`,
/// `pc-1407-slug.claim`, legacy `1407.claim`).
fn claims_of(store: &FileStore, key: &TodoKey) -> Vec<PathBuf> {
    let Ok(rd) = std::fs::read_dir(store.claims_dir()) else { return Vec::new() };
    let mut out: Vec<PathBuf> = rd
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            (parse_claim_name(&name)?.key == *key).then(|| e.path())
        })
        .collect();
    out.sort();
    out
}

fn key_of_file(path: &Path) -> Option<TodoKey> {
    parse_file_name(&path.file_name()?.to_string_lossy()).map(|p| p.key)
}

/// Claims every id in `ids`, each on its own: one bad or already-held id never
/// stops the rest. `device` is this machine's label, for a bare number.
pub fn claim(store: &FileStore, ids: &[String], owner: &Owner, device: &str, env: &Env) -> Vec<ClaimResult> {
    ids.iter().map(|raw| claim_one(store, raw.trim(), owner, device, env)).collect()
}

fn claim_one(store: &FileStore, raw: &str, owner: &Owner, device: &str, env: &Env) -> ClaimResult {
    let err = |id: &str, message: String| ClaimResult { id: id.to_string(), kind: ClaimKind::Error, message };
    let path = match find_todo_file(store.dir(), raw, device) {
        Ok(p) => p,
        Err(e) => return err(raw, e),
    };
    let Some(key) = key_of_file(&path) else { return err(raw, format!("{} is not a todo file", path.display())) };
    let id = key.canonical();
    let name = format!("{id}.claim");

    // A claim a live session holds under an older spelling guards the same todo.
    let mut cleared_stale = false;
    for old in claims_of(store, &key) {
        if old.file_name().is_some_and(|n| n.to_string_lossy() == name) {
            continue;
        }
        let held = read_held(&old, env);
        if !held.stale {
            return ClaimResult {
                id,
                kind: ClaimKind::Conflict,
                message: format!("already claimed under the older name {} (pid {}, age {:.2}h), not stale", file_label(&old), pid_text(held.pid), held.age_hours),
            };
        }
        let _ = std::fs::remove_file(&old);
        cleared_stale = true;
    }

    let text = owner.file_text("started");
    for attempt in 0..2 {
        match publish_new(&store.claims_dir(), &name, &text) {
            Ok(true) => {
                let kind = if cleared_stale { ClaimKind::Reclaimed } else { ClaimKind::Claimed };
                return ClaimResult { id, kind, message: format!("claimed {}", file_label(&path)) };
            }
            Ok(false) => {}
            Err(e) => return err(&id, format!("could not write the claim: {e}")),
        }
        // The file exists: a live holder wins, a dead one is cleared once.
        let held = read_held(&store.claims_dir().join(&name), env);
        // A retry of this chat's own claim is not a conflict with itself.
        if held.session.as_deref() == Some(owner.session.as_str()) {
            if held.pid == Some(owner.pid) {
                return ClaimResult { id, kind: ClaimKind::Claimed, message: format!("already yours: {}", file_label(&path)) };
            }
            // Same chat, new claude process (resume): rewrite the file so it names the live
            // pid and a fresh time, or it would turn stale while this chat still holds it.
            let _ = std::fs::remove_file(&held.path);
            continue;
        }
        if !held.stale || attempt == 1 {
            return ClaimResult {
                id,
                kind: ClaimKind::Conflict,
                message: format!("already claimed (pid {}, age {:.2}h), not stale", pid_text(held.pid), held.age_hours),
            };
        }
        // Re-read just before the delete: a peer that cleared the same stale file first
        // has published a live claim under this name, which must not be removed.
        let again = read_held(&held.path, env);
        if !again.stale || again.session != held.session {
            continue;
        }
        let _ = std::fs::remove_file(&held.path);
        cleared_stale = true;
    }
    err(&id, "could not claim after clearing a stale claim".into())
}

fn file_label(p: &Path) -> String {
    p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
}

fn pid_text(pid: Option<u32>) -> String {
    pid.map_or_else(|| "unknown".to_string(), |p| p.to_string())
}

#[derive(Clone, Debug, serde::Serialize)]
pub struct ReleaseResult {
    pub id: String,
    pub released: bool,
    pub message: String,
}

/// Deletes the claims on `ids` that `owner`'s session wrote. A peer's claim is
/// never touched, and an id with no claim is a no-op, so a caller may pass every
/// id it ever claimed.
pub fn release(store: &FileStore, ids: &[String], owner: &Owner, device: &str, env: &Env) -> Vec<ReleaseResult> {
    ids.iter()
        .map(|raw| {
            let raw = raw.trim();
            let key = match find_todo_file(store.dir(), raw, device).ok().as_deref().and_then(key_of_file) {
                Some(k) => k,
                // A todo already in done/ has no backlog file; still release by id.
                None => match crate::project_dashboard::todo_ids::parse_wanted(raw) {
                    Some(crate::project_dashboard::todo_ids::Wanted::Key(k)) => k,
                    _ => return ReleaseResult { id: raw.to_string(), released: false, message: format!("'{raw}' is not a todo id") },
                },
            };
            let id = key.canonical();
            let found = claims_of(store, &key);
            if found.is_empty() {
                return ReleaseResult { id, released: false, message: "no claim, nothing to release".into() };
            }
            let mut released = false;
            let mut foreign = Vec::new();
            for claim in found {
                let held = read_held(&claim, env);
                if held.session.as_deref() == Some(owner.session.as_str()) {
                    released |= std::fs::remove_file(&claim).is_ok();
                } else {
                    foreign.push(held.session.unwrap_or_else(|| "unknown".into()));
                }
            }
            let message = match (released, foreign.is_empty()) {
                (true, _) => "released".to_string(),
                (false, false) => format!("belongs to another session ({}), left in place", foreign.join(", ")),
                (false, true) => "could not delete the claim file".to_string(),
            };
            ReleaseResult { id, released, message }
        })
        .collect()
}

/// Deletes every claim on `key` that is `owner`'s or stale; a live peer's stays.
pub(crate) fn clear_for_completion(store: &FileStore, key: &TodoKey, owner: &Owner, env: &Env) -> Result<(), String> {
    for claim in claims_of(store, key) {
        let held = read_held(&claim, env);
        if held.stale || held.session.as_deref() == Some(owner.session.as_str()) {
            let _ = std::fs::remove_file(&claim);
        } else {
            return Err(format!(
                "{} is claimed by another session ({}); only that session can complete it",
                key.canonical(),
                held.session.as_deref().unwrap_or("unknown")
            ));
        }
    }
    Ok(())
}
