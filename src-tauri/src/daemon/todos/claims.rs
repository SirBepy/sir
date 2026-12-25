//! Claims: `.claims/<id>.claim`, the mutex every executor takes before running a
//! todo. Same file name and content as the older claim script writes, and the
//! same stale rule: the file's mtime is older than four hours AND the owning
//! process is gone (a recorded start time must match, so a recycled pid does
//! not keep a dead session's claim alive).

use super::proc_id::{parse_recorded, Env, Owner};
use super::{age_secs, publish_new, FileStore, STALE_AFTER_SECS};
use crate::project_dashboard::todo_ids::{find_todo_file, parse_claim_name, parse_file_name, TodoKey, TodoLookupError};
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
    // A resumed chat keeps its session id on a new claude process, so a running session
    // holds its claim whatever pid the file names.
    let owner_alive = rec.pid.is_some_and(|p| (env.alive)(p, rec.start_ticks)) || rec.session.as_deref().is_some_and(|s| (env.session_live)(s));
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
        Err(e) => return err(raw, e.to_string()),
    };
    let Some(key) = key_of_file(&path) else { return err(raw, format!("{} is not a todo file", path.display())) };
    let id = key.canonical();
    let name = format!("{id}.claim");

    // A claim a live session holds under an older spelling guards the same todo.
    let mut cleared_stale = false;
    let mut own_older: Vec<PathBuf> = Vec::new();
    for old in claims_of(store, &key) {
        if old.file_name().is_some_and(|n| n.to_string_lossy() == name) {
            continue;
        }
        let held = read_held(&old, env);
        // This chat's own claim under an older spelling is not a conflict with itself. It stays
        // until the canonical claim is published below, so a later conflict or write error never
        // leaves the chat holding nothing.
        if held.session.as_deref() == Some(owner.session.as_str()) {
            own_older.push(old);
            continue;
        }
        if !held.stale {
            return ClaimResult {
                id,
                kind: ClaimKind::Conflict,
                message: format!("already claimed under the older name {} (pid {}, age {:.2}h), not stale", file_label(&old), pid_text(held.pid), held.age_hours),
            };
        }
        if take_stale(&old, held.session.as_deref(), env) {
            cleared_stale = true;
        } else if old.exists() && !read_held(&old, env).stale {
            // A peer published a live claim under the older name since it was read.
            return ClaimResult { id, kind: ClaimKind::Conflict, message: format!("already claimed under the older name {}, not stale", file_label(&old)) };
        }
    }

    let text = owner.file_text("started");
    for attempt in 0..2 {
        match publish_new(&store.claims_dir(), &name, &text) {
            Ok(true) => {
                for old in &own_older {
                    let _ = std::fs::remove_file(old);
                }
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
                for old in &own_older {
                    let _ = std::fs::remove_file(old);
                }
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
        if take_stale(&held.path, held.session.as_deref(), env) {
            cleared_stale = true;
        }
    }
    err(&id, "could not claim after clearing a stale claim".into())
}

/// Removes the stale claim `path` that `session` wrote. The file is first renamed to a
/// private tombstone, so of two chats clearing the same stale claim only the rename winner
/// proceeds; the loser finds nothing. A claim another chat published under the same name
/// in between is not the one read as stale: it is recognised by its session, put back, and
/// reported as not taken. Returns whether a stale claim was removed.
pub(crate) fn take_stale(path: &Path, session: Option<&str>, env: &Env) -> bool {
    use std::sync::atomic::{AtomicU64, Ordering};
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let Some(name) = path.file_name().map(|n| n.to_string_lossy().into_owned()) else { return false };
    let Some(dir) = path.parent() else { return false };
    // Re-read first: a claim published since the caller's read is live and is never moved, which
    // narrows (it cannot close) the window in which a third chat could publish into the gap below.
    let now = read_held(path, env);
    if !now.stale || now.session.as_deref() != session {
        return false;
    }
    // Not a `.claim` name, so no claim reader sees the tombstone as a claim.
    let tomb = dir.join(format!("{name}.dead-{}-{}", std::process::id(), SEQ.fetch_add(1, Ordering::Relaxed)));
    if std::fs::rename(path, &tomb).is_err() {
        return false;
    }
    let taken = read_held(&tomb, env);
    let was_stale_one = taken.stale && taken.session.as_deref() == session;
    if !was_stale_one {
        // hard_link, not rename: it fails rather than replacing a claim published meanwhile.
        if let Err(e) = std::fs::hard_link(&tomb, path) {
            log::warn!("todo claim {name}: a live claim was moved aside and could not be put back: {e}");
        }
    }
    let _ = std::fs::remove_file(&tomb);
    was_stale_one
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
            let refused = |message: String| ReleaseResult { id: raw.to_string(), released: false, message };
            let found = match find_todo_file(store.dir(), raw, device) {
                Ok(p) => key_of_file(&p),
                // Only a missing todo can be one already in done/ (a text that is not an id is
                // refused just below); an id that matches several todos is said as it is.
                Err(TodoLookupError::NotFound { .. } | TodoLookupError::NotAnId { .. }) => None,
                Err(e @ TodoLookupError::Ambiguous { .. }) => return refused(e.to_string()),
            };
            let key = match found {
                Some(k) => k,
                // A todo already in done/ has no backlog file; still release by id.
                None => match crate::project_dashboard::todo_ids::parse_wanted(raw) {
                    Some(crate::project_dashboard::todo_ids::Wanted::Key(k)) => k,
                    _ => return refused(format!("'{raw}' is not a todo id")),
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

/// Whether `owner` may complete `key`: it holds a claim on it and no live peer does. A
/// completion without a claim could archive a todo a peer is about to claim, so the caller
/// claims first (a dead session's leftover is taken over by that claim).
pub(crate) fn check_completion(store: &FileStore, key: &TodoKey, owner: &Owner, env: &Env) -> Result<(), String> {
    let all: Vec<Held> = claims_of(store, key).iter().map(|c| read_held(c, env)).collect();
    let mine = |h: &Held| owner.completes_for(h.session.as_deref());
    if let Some(held) = all.iter().find(|h| !h.stale && !mine(h)) {
        return Err(format!(
            "{} is claimed by another session ({}); only that session can complete it",
            key.canonical(),
            held.session.as_deref().unwrap_or("unknown")
        ));
    }
    if !all.iter().any(mine) {
        return Err(format!("{} is not claimed by this chat: claim it with claim_todo first, then complete it", key.canonical()));
    }
    Ok(())
}

/// Deletes every claim on `key` that is `owner`'s (or its main chat's) or stale, once its todo
/// is done; a live peer's stays.
pub(crate) fn clear_after_completion(store: &FileStore, key: &TodoKey, owner: &Owner, env: &Env) {
    for claim in claims_of(store, key) {
        let held = read_held(&claim, env);
        if owner.completes_for(held.session.as_deref()) {
            let _ = std::fs::remove_file(&claim);
        } else if held.stale {
            // A stale peer claim goes through the same verified clear a claimer uses, so a live
            // claim published over it since the read is never deleted.
            take_stale(&claim, held.session.as_deref(), env);
        }
    }
}
