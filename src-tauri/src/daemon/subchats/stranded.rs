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
//! A sub that stopped with its own plan still open (`write_plan` steps pending or active) is
//! judged after [`PLAN_STRANDED_AFTER`] instead, and a live idle child does not excuse it: it
//! stopped mid-job (2026-12-27, sub fx-a idle at step 1 of 8 for hours while its main chat
//! waited for it, pc-2087). A question card it waits on, a declared wait, background work and
//! the writer slot's queue all still exempt it.
//!
//! A sub that finished once, was sent on and whose last act is a `send_message` that is not a
//! blocker is waiting for its main chat and is skipped (`last_act.rs`, pc-2121), unless its own
//! plan is still open; one that never finished is still woken for.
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

/// The same for a sub whose own plan still has steps open: it stopped mid-job, so the main chat
/// hears within the ten minutes the stall card's wake gives (`card_watch::WAKE_AFTER`).
pub const PLAN_STRANDED_AFTER: chrono::Duration = chrono::Duration::minutes(10);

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

/// Whether the main chat was already woken for this sub's current stop.
pub(crate) fn woken(sub_id: &str) -> bool {
    let _g = FILE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    read_unlocked().get(sub_id).is_some_and(|e| e.woken_at != 0)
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
    let open_plan = has_open_plan(inst);
    // An idle child is no reason to wait for a sub whose own plan is unfinished: the Stop hook's
    // block, nudge and card have all had their turn by now, and the child being alive is exactly
    // how the 2026-12-27 sub sat at step 1 of 8 for hours with its main chat never told (pc-2087).
    let has_child = state.sessions.contains_key(id) && !open_plan;
    if inst.busy || inst.local_task_running || has_child || inst.progress.declared_wait.is_some() {
        return false;
    }
    if open_plan
        && (crate::daemon::subchats::finish::has_background_work(state.registry.turn_activity(id))
            || super::writers::waiting_behind(state, id).is_some()
            || super::asks::is_answering(id))
    {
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
    let limit = if open_plan { PLAN_STRANDED_AFTER } else { STRANDED_AFTER };
    last_active(inst).is_some_and(|at| now.signed_duration_since(at) >= limit)
}

/// Whether the plan the sub wrote this turn (`write_plan`, kept on its row until its next turn
/// opens) still has a step to do: a sub that stops there did not run out of work, it stopped.
fn has_open_plan(inst: &Instance) -> bool {
    inst.progress.plan.as_ref().is_some_and(|steps| steps.iter().any(|s| s.is_open()))
}

/// One stranded sub, for the line to its main chat.
pub(crate) struct Stranded {
    pub main_id: String,
    pub sub_id: String,
    pub name: String,
    pub idle_minutes: i64,
    /// Plan steps still to do and all steps, when the sub's own plan is unfinished.
    pub open_steps: Option<(usize, usize)>,
}

fn open_steps(inst: &Instance) -> Option<(usize, usize)> {
    let steps = inst.progress.plan.as_ref()?;
    let open = steps.iter().filter(|s| s.is_open()).count();
    (open > 0).then_some((open, steps.len()))
}

/// "12 min" under two hours, "7 h" after: a sub idle ten minutes and one idle a day read differently.
fn idle_words(minutes: i64) -> String {
    if minutes < 120 {
        format!("{minutes} min")
    } else {
        format!("{} h", minutes / 60)
    }
}

/// The line itself: fixed words plus ids and plain-character names, since it is `is_meta` text.
pub(crate) fn notice(subs: &[&Stranded]) -> String {
    let named: Vec<String> = subs
        .iter()
        .take(NAMED_CAP)
        .map(|s| {
            let (short, shown) = super::wake::short_and_shown(&s.name, &s.sub_id);
            let plan = s.open_steps.map(|(open, all)| format!(", {open} of {all} plan steps still open")).unwrap_or_default();
            format!("\"{shown}\" (id {short}, idle {}{plan})", idle_words(s.idle_minutes))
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
    tick_reporting(state, now, last_active, has_transcript, &|id| last_act::reported_after_finishing(state, id)).await
}

/// [`tick_with`] with the answer to "did this sub finish once and last send only a report":
/// the real one reads the finish record and the transcript's end.
pub(crate) async fn tick_reporting(
    state: &Arc<DaemonState>,
    now: DateTime<Utc>,
    last_active: &(dyn Fn(&Instance) -> Option<DateTime<Utc>> + Sync),
    has_transcript: &(dyn Fn(&str) -> bool + Sync),
    reported: &(dyn Fn(&str) -> bool + Sync),
) -> Due {
    let held = held::all();
    let mut candidates: Vec<Instance> = state.registry.list().into_iter().filter(|i| is_stranded(state, i, &held, now, last_active, has_transcript)).collect();
    // A sub that finished, was sent on and answered with a message is waiting for its main chat; its
    // plan, when it has one open, says it stopped mid-job instead.
    candidates.retain(|i| has_open_plan(i) || !reported(&i.session_id));
    // `awaiting` is not always set for a card restored after a restart, so an open question card
    // is asked for directly: a sub waiting on Joe's answer is not stalled.
    let mut open = Vec::new();
    for i in &candidates {
        if crate::daemon::lifecycle::has_open_question(state, &i.session_id).await {
            open.push(i.session_id.clone());
        }
    }
    candidates.retain(|i| !open.contains(&i.session_id));
    let found: Vec<Stranded> = candidates
        .into_iter()
        .filter_map(|i| {
            let idle = now.signed_duration_since(last_active(&i)?).num_minutes();
            Some(Stranded {
                main_id: i.subchat_of.clone()?,
                sub_id: i.session_id.clone(),
                name: i.name.clone().unwrap_or_default(),
                idle_minutes: idle,
                open_steps: open_steps(&i),
            })
        })
        .collect();
    let ids: Vec<String> = found.iter().map(|s| s.sub_id.clone()).collect();
    let mut due = plan(&ids, now.timestamp());
    // The stall card's watch may have told the main chat about this very stop already: one wake
    // per stall, whichever saw it first (`card_watch::tick_at` checks the other way round).
    due.wake.retain(|id| !super::card_watch::episode_woken(id));
    let mut mains: Vec<&str> = due.wake.iter().filter_map(|id| found.iter().find(|s| &s.sub_id == id)).map(|s| s.main_id.as_str()).collect();
    mains.sort_unstable();
    mains.dedup();
    for main in mains {
        let mine: Vec<&Stranded> = found.iter().filter(|s| s.main_id == main && due.wake.contains(&s.sub_id)).collect();
        super::wake::wake_main_chat(state, main, notice(&mine));
    }
    for id in &due.card {
        let note = format!("It has been idle and nothing will wake it. Its main chat was told at least {} minutes ago.", FALLBACK_SECS / 60);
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

mod last_act;

#[cfg(test)]
mod tests;
