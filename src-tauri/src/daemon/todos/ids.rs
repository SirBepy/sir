//! Id reservation: `<id>-.reserved`, so two chats filing at the same moment can
//! never both take max+1. The marker is created with a no-overwrite publish; a
//! loser rescans (the winner's marker now counts) and tries the next number.
//! Same marker name, content and stale rule as the older reserve script.

use super::proc_id::{parse_recorded, Env, Owner};
use super::{age_secs, publish_new, FileStore, STALE_AFTER_SECS};
use crate::project_dashboard::todo_ids::{parse_stem, TodoKey};
use std::path::Path;

const MAX_ATTEMPTS: usize = 20;
/// A marker with no recorded start time cannot be told from a recycled pid, so
/// only age prunes it, and a longer age than a two-signal marker needs.
const LEGACY_MARKER_STALE_SECS: u64 = 24 * 60 * 60;

fn marker_name(key: &TodoKey) -> String {
    format!("{}-.reserved", key.canonical())
}

fn key_of_marker(name: &str) -> Option<TodoKey> {
    parse_stem(name.strip_suffix(".reserved")?).map(|p| p.key)
}

/// Deletes the markers a dead or long-gone session left behind.
fn prune_stale(dir: &Path, env: &Env) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    for e in rd.flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        if key_of_marker(&name).is_none() {
            continue;
        }
        let rec = parse_recorded(&std::fs::read_to_string(e.path()).unwrap_or_default());
        let age = e.metadata().and_then(|m| m.modified()).map(|t| age_secs(t, env.now)).unwrap_or(0);
        let stale = if rec.start_ticks.is_some() {
            age > STALE_AFTER_SECS && !rec.pid.is_some_and(|p| (env.alive)(p, rec.start_ticks))
        } else {
            age > LEGACY_MARKER_STALE_SECS
        };
        if stale {
            let _ = std::fs::remove_file(e.path());
        }
    }
}

/// The highest number `label` has anywhere in the backlog, `done/` or a marker.
/// Other labels never raise it: each device counts on its own.
fn max_number(store: &FileStore, label: &str) -> u64 {
    let mut max = 0;
    for dir in [store.dir().to_path_buf(), store.done_dir()] {
        let Ok(rd) = std::fs::read_dir(&dir) else { continue };
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().into_owned();
            let key = if name.ends_with(".md") {
                crate::project_dashboard::todo_ids::parse_file_name(&name).map(|p| p.key)
            } else {
                key_of_marker(&name)
            };
            if let Some(k) = key.filter(|k| k.label == label) {
                max = max.max(k.number);
            }
        }
    }
    max
}

/// Reserves the next free id for `label` and returns it. The caller writes the
/// todo file and then calls [`drop_marker`]; an abandoned marker prunes itself
/// once stale.
pub fn reserve(store: &FileStore, label: &str, owner: &Owner, env: &Env) -> Result<TodoKey, String> {
    if parse_stem(&format!("{label}-1")).is_none() {
        return Err(format!("'{label}' is not a device label (pc, mac, or this machine's own)"));
    }
    for _ in 0..MAX_ATTEMPTS {
        prune_stale(store.dir(), env);
        let key = TodoKey { label: label.to_string(), number: max_number(store, label) + 1 };
        match publish_new(store.dir(), &marker_name(&key), &owner.file_text("reserved")) {
            Ok(true) => {
                // A filer that finished between our scan and our publish has
                // already deleted its marker, so the id may now name a real file.
                if super::guard::id_collision(store, &key, true).is_some() {
                    drop_marker(store, &key);
                    continue;
                }
                return Ok(key);
            }
            Ok(false) => continue,
            Err(e) => return Err(format!("could not reserve a todo id under {}: {e}", store.dir().display())),
        }
    }
    Err(format!("could not reserve a todo id under {} after {MAX_ATTEMPTS} attempts", store.dir().display()))
}

/// Removes the marker for `key`, after the real file is written or the filing
/// was refused.
pub fn drop_marker(store: &FileStore, key: &TodoKey) {
    let _ = std::fs::remove_file(store.dir().join(marker_name(key)));
}
