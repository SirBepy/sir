//! Subs that stopped without finishing and that nothing will ever wake.
//!
//! A sub whose turn ended unfinished draws one "Sub stopped" card, raised at the turn's end and
//! never persisted (`cards.rs`: a restart drops it). After that the row is idle and childless, the
//! stuck sweep leaves it alone ("idle, not dead: the next message respawns it") and no hold, queue
//! or `after` will start it, so it stayed in the project lists for good (2026-12-29, Joe: "I keep
//! seeing a whole lot of things queued up... They're queued up forever"; seven rows 2 to 14 days
//! old, none of them in `held.json`, drawn "queued" because the lists called every open chat that
//! was not running by that word).
//!
//! After [`STRANDED_AFTER`] of silence the main chat is woken once per sub with the facts, so it
//! can send the sub on or end it (Joe 2026-12-23: the main chat decides, a card is the fallback).
//! A sub still stranded [`FALLBACK_SECS`] later gets the usual "Sub stopped" card, quietly, and
//! again only after [`RECARD_SECS`], so a card Joe skipped is not asked every minute.
//!
//! The marks live in `<data_dir>/subchats/stranded-subs[suffix].json` (every field
//! `#[serde(default)]`, an unreadable file kept as `.bad`), so a restart neither wakes twice nor
//! restarts the clocks.

use super::held::{self, Held};
use crate::daemon::state::DaemonState;
use crate::types::Instance;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

/// How long an unfinished, idle sub may sit before its main chat is told. Longer than any wait a
/// sub does on purpose without saying so (a build it watches, a message it expects).
pub const STRANDED_AFTER: chrono::Duration = chrono::Duration::hours(6);

/// How long the main chat has to send the sub on or end it before Joe's card.
pub(crate) const FALLBACK_SECS: i64 = 30 * 60;

/// How long before a card Joe skipped or lost to a restart is raised again.
pub(crate) const RECARD_SECS: i64 = 24 * 60 * 60;

/// The most subs one wake line names.
const NAMED_CAP: usize = 8;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
struct Entry {
    /// Unix seconds the main chat was woken about this sub; 0 = not yet.
    #[serde(default)]
    woken_at: i64,
    /// Unix seconds Joe's card was last raised; 0 = never.
    #[serde(default)]
    carded_at: i64,
}

type Store = BTreeMap<String, Entry>;

static FILE_LOCK: Mutex<()> = Mutex::new(());

fn file_path() -> Option<PathBuf> {
    let suffix = crate::daemon::instance::instance_suffix();
    crate::settings::paths::data_dir().ok().map(|d| d.join("subchats").join(format!("stranded-subs{suffix}.json")))
}

fn read_unlocked() -> Store {
    file_path().map(|p| super::jsonfile::read_or_keep::<Store>(&p)).unwrap_or_default()
}

fn write_unlocked(store: &Store) {
    let Some(path) = file_path() else { return };
    if let Err(e) = super::jsonfile::write_json(&path, store) {
        log::warn!("subchats: could not store the stranded-sub marks: {e}");
    }
}

/// Whether `inst` stopped unfinished and is waiting for nothing that will wake it: a started sub
/// (a never-started one is `queue_watch`'s), idle with no turn, no background job and no wait it
/// declared, not held by a queue, not paused by Joe or a limit, with no question open for him,
/// whose main chat is open and not put away, and silent since before `now - STRANDED_AFTER`.
/// `last_active` is when it last spoke, `None` when unknown (an unknown never counts).
pub(crate) fn is_stranded(
    state: &DaemonState,
    inst: &Instance,
    held: &[Held],
    now: DateTime<Utc>,
    last_active: &(dyn Fn(&Instance) -> Option<DateTime<Utc>> + Sync),
    has_transcript: &(dyn Fn(&str) -> bool + Sync),
) -> bool {
    let id = inst.session_id.as_str();
    if !super::is_sub(inst) || inst.ended_at.is_some() || inst.end_reason.is_some() || inst.subchat_finished || inst.subchat_moving {
        return false;
    }
    if inst.busy || inst.local_task_running || state.sessions.contains_key(id) || inst.progress.declared_wait.is_some() {
        return false;
    }
    if inst.awaiting.as_deref() == Some("question") || held.iter().any(|h| h.sub_id == id) || held::launching(id) {
        return false;
    }
    if super::lost_hold::never_started(state, inst, has_transcript) || super::merge_followup::unresolved(id) || super::merge_followup::landing_in_flight(id) {
        return false;
    }
    // A pause of Joe's, a usage limit and gaming mode lift by themselves or by him; an idle freeze
    // the app set itself (`auto_frozen`) wakes nothing, which is why it still counts here.
    if super::pause::held_back(state, id) || super::pause::is_rate_limited(inst, now.timestamp()) || crate::daemon::gaming_mode::is_parked(id) {
        return false;
    }
    let Some(main) = inst.subchat_of.as_deref() else { return false };
    if !held::chat_live(state, main) {
        return false;
    }
    last_active(inst).is_some_and(|at| now.signed_duration_since(at) >= STRANDED_AFTER)
}

/// One stranded sub, for the line to its main chat.
pub(crate) struct Stranded {
    pub main_id: String,
    pub sub_id: String,
    pub name: String,
    pub idle_hours: i64,
}

/// The line itself: fixed words plus ids and plain-character names, since it is `is_meta` text.
pub(crate) fn notice(subs: &[&Stranded]) -> String {
    let named: Vec<String> = subs
        .iter()
        .take(NAMED_CAP)
        .map(|s| {
            let (short, shown) = super::wake::short_and_shown(&s.name, &s.sub_id);
            format!("\"{shown}\" (id {short}, idle {} h)", s.idle_hours)
        })
        .collect();
    let more = subs.len().saturating_sub(NAMED_CAP);
    let tail = if more > 0 { format!(" and {more} more") } else { String::new() };
    format!(
        "Subs that stopped without finishing and that nothing will wake: {}{tail}. Check each with the subchat tool (action status), then send it on (action send) or close it (action end). Joe gets a card for any still idle after {} minutes.",
        named.join("; "),
        FALLBACK_SECS / 60
    )
}

/// What this pass owes: the subs to tell their main chat about (marked woken in the same lock
/// hold that found them, so two passes wake once) and the subs whose card is due.
#[derive(Default, Debug, PartialEq, Eq)]
pub(crate) struct Due {
    pub wake: Vec<String>,
    pub card: Vec<String>,
}

/// Forgets the marks of subs that are no longer stranded and decides what is due at `now`.
fn plan(stranded: &[String], now: i64) -> Due {
    let _g = FILE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut store = read_unlocked();
    let before = store.clone();
    store.retain(|id, _| stranded.contains(id));
    let mut due = Due::default();
    for id in stranded {
        let entry = store.entry(id.clone()).or_default();
        if entry.woken_at == 0 {
            entry.woken_at = now;
            due.wake.push(id.clone());
        } else if now - entry.woken_at >= FALLBACK_SECS && (entry.carded_at == 0 || now - entry.carded_at >= RECARD_SECS) {
            entry.carded_at = now;
            due.card.push(id.clone());
        }
    }
    if store != before {
        write_unlocked(&store);
    }
    due
}

/// One pass. Returns the subs whose main chat was woken and the subs carded now.
pub(crate) async fn tick_with(
    state: &Arc<DaemonState>,
    now: DateTime<Utc>,
    last_active: &(dyn Fn(&Instance) -> Option<DateTime<Utc>> + Sync),
    has_transcript: &(dyn Fn(&str) -> bool + Sync),
) -> Due {
    let held = held::all();
    let found: Vec<Stranded> = state
        .registry
        .list()
        .into_iter()
        .filter(|i| is_stranded(state, i, &held, now, last_active, has_transcript))
        .filter_map(|i| {
            let idle = now.signed_duration_since(last_active(&i)?).num_hours();
            Some(Stranded {
                main_id: i.subchat_of.clone()?,
                sub_id: i.session_id.clone(),
                name: i.name.clone().unwrap_or_default(),
                idle_hours: idle,
            })
        })
        .collect();
    let ids: Vec<String> = found.iter().map(|s| s.sub_id.clone()).collect();
    let due = plan(&ids, now.timestamp());
    let mut mains: Vec<&str> = due.wake.iter().filter_map(|id| found.iter().find(|s| &s.sub_id == id)).map(|s| s.main_id.as_str()).collect();
    mains.sort_unstable();
    mains.dedup();
    for main in mains {
        let mine: Vec<&Stranded> = found.iter().filter(|s| s.main_id == main && due.wake.contains(&s.sub_id)).collect();
        super::wake::wake_main_chat(state, main, notice(&mine));
    }
    for id in &due.card {
        let note = format!("It has been idle for hours and nothing will wake it. Its main chat was told at least {} minutes ago.", FALLBACK_SECS / 60);
        super::stall::raise_noted_quietly(state, id, super::stall::Stall::Unfinished, Some(&note)).await;
    }
    due
}

/// The production pass, against the real transcripts: a sub's last activity is the later of its
/// last event stamp and its transcript's last write.
pub(crate) async fn tick(state: &Arc<DaemonState>, now: DateTime<Utc>, transcript_mtime: &(dyn Fn(&Instance) -> Option<DateTime<Utc>> + Sync)) -> Due {
    let last_active = |i: &Instance| {
        let stamp = i.last_event_at.as_deref().and_then(|t| DateTime::parse_from_rfc3339(t).ok()).map(|t| t.with_timezone(&Utc));
        [stamp, transcript_mtime(i)].into_iter().flatten().max()
    };
    let has = |id: &str| crate::context_status::resolve_transcript(&state.registry, id).is_some();
    tick_with(state, now, &last_active, &has).await
}

#[cfg(test)]
mod tests;
