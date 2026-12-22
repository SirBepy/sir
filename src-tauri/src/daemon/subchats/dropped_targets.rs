//! Queued subs whose target the main chat itself dropped (`subchat drop`).
//!
//! A queued sub waits behind the sub named in `after`. When the main chat drops that
//! target, the wait reads as "ended blocked" and every waiter used to raise a
//! "Start it anyway, or drop it?" card for Joe, so one re-plan of 16 queued jobs drew
//! about 16 cards for a decision Joe never made (Joe 2026-12-17: "I don't get bothered
//! with these kinds of questions all the time"). The main chat made the drop, so the
//! main chat is told: [`check`] keeps the card down for such a waiter and announces the
//! orphans once, in one line naming all of them ([`announce`]). They stay queued and
//! start nothing until the main chat drops or re-creates them.
//!
//! A target that ended blocked on its own (a sub's own blocked finish, Joe's "End it")
//! is not recorded here, so its waiters keep asking Joe as before.
//!
//! The marks live in `<data_dir>/subchats/dropped-targets[suffix].json`, keyed by the
//! waiter's id, so a restart does not turn a quiet orphan into a card. Every field has
//! a `serde(default)` and an unreadable file is kept as `.bad` (see `jsonfile`).

use super::held::{self, AfterState, Held};
use crate::daemon::state::DaemonState;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

/// How long a mark waits before its waiter is announced. The main chat that dropped a
/// target usually drops its waiters in the same turn; the announcement is for the ones
/// it left behind, so it must not name waiters that are about to go.
const ANNOUNCE_AFTER_SECS: i64 = 30;

/// The most waiters one line names.
const NAMED_CAP: usize = 8;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
struct Mark {
    /// The targets the main chat dropped, one id each.
    #[serde(default)]
    targets: Vec<String>,
    /// Unix seconds of the first drop.
    #[serde(default)]
    since: i64,
    /// The main chat was told about this waiter.
    #[serde(default)]
    announced: bool,
}

type Store = BTreeMap<String, Mark>;

static FILE_LOCK: Mutex<()> = Mutex::new(());

fn file_path() -> Option<PathBuf> {
    let suffix = crate::daemon::instance::instance_suffix();
    crate::settings::paths::data_dir().ok().map(|d| d.join("subchats").join(format!("dropped-targets{suffix}.json")))
}

fn read_unlocked() -> Store {
    file_path().map(|p| super::jsonfile::read_or_keep::<Store>(&p)).unwrap_or_default()
}

fn write_unlocked(store: &Store) {
    let Some(path) = file_path() else { return };
    if let Err(e) = super::jsonfile::write_json(&path, store) {
        log::warn!("subchats: could not store the dropped-target marks: {e}");
    }
}

/// Every queued sub, local or on a paired machine, that waits for `target_id`.
fn waiters_of(target_id: &str) -> Vec<String> {
    let mut ids: Vec<String> = held::all().into_iter().filter(|h| h.target_ids().contains(&target_id)).map(|h| h.sub_id).collect();
    ids.extend(super::remote::after::waiting().into_iter().filter(|r| r.wait().target_ids().contains(&target_id)).map(|r| r.sub_id));
    ids
}

/// How many queued subs wait behind `sub_id`, directly or through another queued sub,
/// for the "Start it anyway, or drop it?" card: what dropping or stalling it leaves behind.
pub(crate) fn count_behind(sub_id: &str) -> usize {
    let mut seen: Vec<String> = Vec::new();
    let mut frontier = vec![sub_id.to_string()];
    while let Some(next) = frontier.pop() {
        for w in waiters_of(&next) {
            if w != sub_id && !seen.contains(&w) {
                seen.push(w.clone());
                frontier.push(w);
            }
        }
    }
    seen.len()
}

/// The main chat is dropping `target_id`: records it on every queued sub waiting behind
/// it. Called BEFORE the drop, while those waits still exist. Returns how many waiters.
pub(crate) fn note_drop(target_id: &str) -> usize {
    note_drop_at(target_id, chrono::Utc::now().timestamp())
}

fn note_drop_at(target_id: &str, now: i64) -> usize {
    let waiters = waiters_of(target_id);
    if waiters.is_empty() {
        return 0;
    }
    let _g = FILE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut store = read_unlocked();
    for w in &waiters {
        let mark = store.entry(w.clone()).or_default();
        if !mark.targets.iter().any(|t| t == target_id) {
            mark.targets.push(target_id.to_string());
        }
        // A new drop after an announcement is news again and gets its own grace.
        if mark.since == 0 || mark.announced {
            mark.since = now;
        }
        mark.announced = false;
    }
    write_unlocked(&store);
    waiters.len()
}

/// Takes `target_id` back out of every mark: its drop was refused after it was noted.
pub(crate) fn unmark_target(target_id: &str) {
    let _g = FILE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut store = read_unlocked();
    for mark in store.values_mut() {
        mark.targets.retain(|t| t != target_id);
    }
    store.retain(|_, m| !m.targets.is_empty());
    write_unlocked(&store);
}

/// Forgets the marks of every waiter that is no longer queued (dropped, started or gone).
pub(crate) fn prune() {
    let queued: Vec<String> = held::all().into_iter().map(|h| h.sub_id).chain(super::remote::after::waiting().into_iter().map(|r| r.sub_id)).collect();
    let _g = FILE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut store = read_unlocked();
    let before = store.len();
    store.retain(|id, _| queued.contains(id));
    if store.len() != before {
        write_unlocked(&store);
    }
}

/// What a blocked wait should do.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Check {
    /// Something other than a drop by the main chat blocks it: ask Joe as before.
    AskJoe,
    /// Every blocked target was dropped by the main chat: no card, nothing to say yet.
    Quiet,
    /// As [`Check::Quiet`], and this waiter is due to be named in the one line to the main chat.
    Announce,
}

/// Judges the blocked wait of `entry`. The wait is quiet only when EVERY target that
/// reads as blocked is one the main chat dropped; one that blocked on its own keeps the card.
pub(crate) fn check(state: &DaemonState, entry: &Held) -> Check {
    check_at(state, entry, chrono::Utc::now().timestamp())
}

fn check_at(state: &DaemonState, entry: &Held, now: i64) -> Check {
    let _g = FILE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut store = read_unlocked();
    let Some(mark) = store.get_mut(&entry.sub_id) else { return Check::AskJoe };
    let mut blocked_any = false;
    for id in entry.target_ids() {
        if entry.cleared.iter().any(|c| c == id) && held::target_ended(state, id) {
            continue;
        }
        if matches!(held::after_state(state, id), AfterState::Blocked(_)) {
            if !mark.targets.iter().any(|t| t == id) {
                return Check::AskJoe;
            }
            blocked_any = true;
        }
    }
    if !blocked_any {
        return Check::AskJoe;
    }
    if mark.announced || now - mark.since < ANNOUNCE_AFTER_SECS {
        return Check::Quiet;
    }
    // Not marked announced here: [`announce`] does that once the line is queued, so a
    // pass that cannot deliver it leaves the waiter due and it is named on the next pass.
    Check::Announce
}

/// Records that the main chat was told about `sub_ids`.
fn mark_announced(sub_ids: &[&str]) {
    let _g = FILE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut store = read_unlocked();
    for id in sub_ids {
        if let Some(mark) = store.get_mut(*id) {
            mark.announced = true;
        }
    }
    write_unlocked(&store);
}

/// One waiter the main chat is to be told about.
pub(crate) struct Orphan {
    pub main_id: String,
    pub sub_id: String,
    pub name: String,
}

/// The line itself. Fixed words plus sub ids and plain-character names: it is `is_meta`
/// text, so nothing a sub wrote may enter it.
pub(crate) fn notice(orphans: &[&Orphan]) -> String {
    let named: Vec<String> = orphans
        .iter()
        .take(NAMED_CAP)
        .map(|o| {
            let (short, shown) = super::wake::short_and_shown(&o.name, &o.sub_id);
            format!("\"{shown}\" (id {short})")
        })
        .collect();
    let more = orphans.len().saturating_sub(NAMED_CAP);
    let tail = if more > 0 { format!(" and {more} more") } else { String::new() };
    format!(
        "You dropped a sub that queued subs were waiting for. They stay queued and start nothing, and Joe was not asked: {}{tail}. Drop each with the subchat tool (action drop), or spawn the job again without the dropped one.",
        named.join(", ")
    )
}

/// Tells each main chat, in one line per chat, which of its queued subs were left behind.
pub(crate) fn announce(state: &Arc<DaemonState>, orphans: Vec<Orphan>) {
    let mut mains: Vec<&str> = orphans.iter().map(|o| o.main_id.as_str()).collect();
    mains.sort_unstable();
    mains.dedup();
    for main in mains {
        let mine: Vec<&Orphan> = orphans.iter().filter(|o| o.main_id == main).collect();
        super::wake::wake_main_chat(state, main, notice(&mine));
        let ids: Vec<&str> = mine.iter().map(|o| o.sub_id.as_str()).collect();
        mark_announced(&ids);
    }
}

#[cfg(test)]
mod tests;
