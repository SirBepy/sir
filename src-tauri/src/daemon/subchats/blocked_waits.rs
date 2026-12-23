//! Queued subs whose `after` target ended blocked (or no longer exists).
//!
//! Joe got a "Start X anyway, or drop it?" card for each such waiter, a choice the main
//! chat can make itself with `subchat start` and `subchat drop` (Joe 2026-12-23: "i wish
//! i only got these if the main chat thinks i should get them. usually the main chat
//! should handle these... not me..."). So the main chat is woken first, once per waiter,
//! with the facts ([`notice`]); Joe's card is only the fallback, raised when the waiter
//! is still queued [`FALLBACK_SECS`] after that wake. A main chat that wants Joe's
//! opinion asks him itself, so a card never has to be the way it asks.
//!
//! A waiter whose target the main chat dropped itself is [`super::dropped_targets`]'s:
//! that path never reaches here. A waiter with no main chat to tell goes straight to Joe.
//!
//! The wake times live in `<data_dir>/subchats/blocked-waits[suffix].json`, keyed by the
//! waiter's id, so a restart neither wakes the main chat twice nor restarts the 30
//! minutes. Every field has a `serde(default)` and an unreadable file is kept as `.bad`
//! (see `jsonfile`); an entry without a wake time reads as not woken yet.

use super::held;
use crate::daemon::state::DaemonState;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

/// How long the main chat has to start or drop the waiter before Joe is asked.
pub(crate) const FALLBACK_SECS: i64 = 30 * 60;

/// The most waiters one line names.
const NAMED_CAP: usize = 8;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
struct Entry {
    /// Unix seconds the main chat was woken about this waiter; 0 = not yet.
    #[serde(default)]
    woken_at: i64,
    /// The blocked target's name the wake was about. A wait that later blocks on another
    /// target is news to the main chat and gets its own wake and its own 30 minutes; an
    /// empty name (an older entry) matches any target.
    #[serde(default)]
    target: String,
}

type Store = BTreeMap<String, Entry>;

static FILE_LOCK: Mutex<()> = Mutex::new(());

fn file_path() -> Option<PathBuf> {
    let suffix = crate::daemon::instance::instance_suffix();
    crate::settings::paths::data_dir().ok().map(|d| d.join("subchats").join(format!("blocked-waits{suffix}.json")))
}

fn read_unlocked() -> Store {
    file_path().map(|p| super::jsonfile::read_or_keep::<Store>(&p)).unwrap_or_default()
}

fn write_unlocked(store: &Store) {
    let Some(path) = file_path() else { return };
    if let Err(e) = super::jsonfile::write_json(&path, store) {
        log::warn!("subchats: could not store the blocked-wait marks: {e}");
    }
}

/// What a blocked wait should do.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Ask {
    /// The main chat has not been told yet: wake it now ([`announce`]).
    Wake,
    /// The main chat was told and its time is not up: nothing to raise.
    Quiet,
    /// Nobody to tell, or the main chat let [`FALLBACK_SECS`] pass: Joe's card.
    Joe,
}

/// Judges the blocked wait of `sub_id`, blocked on the target named `target`.
/// `has_main_chat` is false when the waiter has no main chat to tell.
pub(crate) fn check(sub_id: &str, target: &str, has_main_chat: bool) -> Ask {
    check_at(sub_id, target, has_main_chat, chrono::Utc::now().timestamp())
}

fn check_at(sub_id: &str, target: &str, has_main_chat: bool, now: i64) -> Ask {
    if !has_main_chat {
        return Ask::Joe;
    }
    let _g = FILE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    match read_unlocked().get(sub_id) {
        Some(e) if e.woken_at > 0 && (e.target.is_empty() || e.target == target) => {
            if now - e.woken_at >= FALLBACK_SECS {
                Ask::Joe
            } else {
                Ask::Quiet
            }
        }
        // [`announce`] records the wake (and skips a put-away main chat, so that waiter is
        // due again on the next pass).
        _ => Ask::Wake,
    }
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

/// Records the wake of each `(waiter id, blocked target name)` at `now`.
#[cfg(test)]
fn mark_woken(woken: &[(&str, &str)], now: i64) {
    let _g = FILE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut store = read_unlocked();
    for (id, target) in woken {
        let entry = store.entry((*id).to_string()).or_default();
        entry.woken_at = now;
        entry.target = (*target).to_string();
    }
    write_unlocked(&store);
}

/// One waiter the main chat is to be told about.
pub(crate) struct Waiter {
    pub main_id: String,
    pub sub_id: String,
    pub name: String,
    /// The name of the blocked target.
    pub target: String,
    /// The target's `why` from `held::after_state`.
    pub why: String,
    /// How many more queued subs wait behind the waiter.
    pub behind: usize,
}

/// What happened to the target, in fixed words: its own finish verdict is sub-written
/// text and never enters the line.
fn plain_why(why: &str) -> &'static str {
    if why.starts_with("it no longer exists") {
        "it no longer exists"
    } else if why.starts_with("it was ended") {
        "it was ended before it finished"
    } else {
        "it finished blocked"
    }
}

/// The line itself. Fixed words plus sub ids and plain-character names: it is `is_meta`
/// text, so nothing a sub wrote may enter it.
pub(crate) fn notice(waiters: &[&Waiter]) -> String {
    let named: Vec<String> = waiters
        .iter()
        .take(NAMED_CAP)
        .map(|w| {
            let (short, shown) = super::wake::short_and_shown(&w.name, &w.sub_id);
            let target = super::wake::safe_name(&w.target);
            let target = if target.is_empty() { "an earlier job".to_string() } else { format!("\"{target}\"") };
            let behind = match w.behind {
                0 => String::new(),
                n => format!(", {n} more queued behind it"),
            };
            format!("\"{shown}\" (id {short}) waited for {target} ({}){behind}", plain_why(&w.why))
        })
        .collect();
    let more = waiters.len().saturating_sub(NAMED_CAP);
    let tail = if more > 0 { format!(" and {more} more") } else { String::new() };
    format!(
        "Queued subs whose earlier job ended blocked will not start by themselves, and Joe was not asked: {}{tail}. Start each with the subchat tool (action start) or drop it (action drop), and ask Joe yourself only if the choice is his. Joe gets a card for any still queued after {} minutes.",
        named.join("; "),
        FALLBACK_SECS / 60
    )
}

/// Tells each main chat, in one line per chat, which of its queued subs were left behind.
pub(crate) fn announce(state: &Arc<DaemonState>, waiters: Vec<Waiter>) {
    let mut mains: Vec<&str> = waiters.iter().map(|w| w.main_id.as_str()).collect();
    mains.sort_unstable();
    mains.dedup();
    for main in mains {
        // A put-away main chat takes only a folded "subs changed" row, never these facts,
        // so its 30 minutes start when it is back and a pass finds the waiter due again.
        if super::put_away::is_gated(state, main) {
            continue;
        }
        let mine: Vec<&Waiter> = waiters.iter().filter(|w| w.main_id == main).collect();
        let claimed = claim_unwoken(&mine, chrono::Utc::now().timestamp());
        if claimed.is_empty() {
            continue;
        }
        super::wake::wake_main_chat(state, main, notice(&claimed));
    }
}

/// The waiters of `mine` not yet woken about their target, marked woken at `now` in the
/// same lock hold that found them: two passes that finish at once each collect the same
/// waiter, and only the one that marks it first may wake the main chat.
fn claim_unwoken<'a>(mine: &[&'a Waiter], now: i64) -> Vec<&'a Waiter> {
    let _g = FILE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut store = read_unlocked();
    let mut claimed = Vec::new();
    for w in mine {
        let entry = store.entry(w.sub_id.clone()).or_default();
        if entry.woken_at > 0 && (entry.target.is_empty() || entry.target == w.target) {
            continue;
        }
        entry.woken_at = now;
        entry.target = w.target.clone();
        claimed.push(*w);
    }
    write_unlocked(&store);
    claimed
}

/// The waiter is not blocked (its target runs again or finished clean): a later block is
/// news to the main chat and gets its own wake and 30 minutes.
pub(crate) fn forget(sub_id: &str) {
    let _g = FILE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut store = read_unlocked();
    if store.remove(sub_id).is_some() {
        write_unlocked(&store);
    }
}

/// Test support: the main chat was woken about each of `sub_ids` long ago, so Joe's
/// fallback card is due on the next pass.
#[cfg(test)]
pub(crate) fn due(sub_ids: &[&str]) {
    let woken: Vec<(&str, &str)> = sub_ids.iter().map(|id| (*id, "")).collect();
    mark_woken(&woken, 1);
}

#[cfg(test)]
mod tests;
