//! A plain chat that reported "waiting" and that nothing will ever wake.
//!
//! `report_turn_status` with status `waiting` ends a turn on something the chat does not run
//! itself: another chat, a person, a machine. The daemon wakes none of those, so a chat that waited
//! on a sibling chat sat idle for two days, drawn as queued on Jarvis's Projects card (2026-12-27,
//! sir-piggy waiting for the SirSay chat to free a USB phone, pc-2108 b). What does wake a chat is
//! exempt: a turn or background job running, a scheduled wake, a sub of its own still moving, a
//! pause, a limit. A sub that stopped is `stranded`'s.
//!
//! After [`STALE_AFTER`] of silence the chat is woken once and told what it said it waited for.
//! If it is still idle [`FALLBACK_SECS`] later, or goes idle and waiting again after that wake,
//! Joe gets a Feed row (`Alert::StaleWaiting`), once per [`RECARD_SECS`]. A chat that
//! says it waits on Joe is left alone: that is his to answer, not a stale wait.
//!
//! The marks live in `<data_dir>/subchats/stale-waiting[suffix].json` (every field
//! `#[serde(default)]`, an unreadable file kept as `.bad`), so a restart neither wakes twice nor
//! restarts the clocks. The label the chat gave is kept in memory only: after a restart the wake
//! does not name it and the Joe exemption is lost with it, so a chat that waits on Joe may get the
//! one wake, whose text asks it to say who it waits on (its new label then exempts it). A chat is
//! woken once until it settles (done, a question, ended); after that only Joe's row repeats.

use super::card_log::{self, Alert, AlertText};
use crate::daemon::state::DaemonState;
use crate::types::Instance;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

/// How long a chat may sit idle on "waiting" before it is woken. Longer than a build or a CI run
/// a chat watches, shorter than the two days the first case sat.
pub const STALE_AFTER: chrono::Duration = chrono::Duration::hours(3);

/// How long the chat has to move after its wake before Joe's row.
pub(crate) const FALLBACK_SECS: i64 = 30 * 60;

/// How long before a row Joe skipped is raised again.
pub(crate) const RECARD_SECS: i64 = 24 * 60 * 60;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
struct Entry {
    /// Unix seconds the chat was woken about its wait; 0 = not yet.
    #[serde(default)]
    woken_at: i64,
    /// Unix seconds Joe's row was last raised; 0 = never.
    #[serde(default)]
    carded_at: i64,
}

type Store = BTreeMap<String, Entry>;

static FILE_LOCK: Mutex<()> = Mutex::new(());

/// Session id -> what the chat said it waits for and when (unix seconds).
static LABELS: Mutex<Option<HashMap<String, (String, i64)>>> = Mutex::new(None);

fn file_path() -> Option<PathBuf> {
    let suffix = crate::daemon::instance::instance_suffix();
    crate::settings::paths::data_dir().ok().map(|d| d.join("subchats").join(format!("stale-waiting{suffix}.json")))
}

fn read_unlocked() -> Store {
    file_path().map(|p| super::jsonfile::read_or_keep::<Store>(&p)).unwrap_or_default()
}

fn write_unlocked(store: &Store) {
    let Some(path) = file_path() else { return };
    if let Err(e) = super::jsonfile::write_json(&path, store) {
        log::warn!("subchats: could not store the stale-waiting marks: {e}");
    }
}

/// Keeps what a turn's `report_turn_status` said it waits for (`waitingOn.label`), cut to plain
/// characters since it may come back inside the wake line.
pub(crate) fn note_target(session_id: &str, target: &serde_json::Value) {
    let Some(label) = target["label"].as_str().map(super::wake::safe_name).filter(|l| !l.is_empty()) else { return };
    LABELS.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(HashMap::new).insert(session_id.to_string(), (label, Utc::now().timestamp()));
}

/// The label of the wait the chat went idle on: one noted at or after its last act, less a margin
/// for the transcript write that follows the report.
fn label_of(session_id: &str, idle_since: DateTime<Utc>) -> Option<String> {
    let guard = LABELS.lock().unwrap_or_else(|e| e.into_inner());
    let (label, at) = guard.as_ref()?.get(session_id)?;
    (*at >= idle_since.timestamp() - 10 * 60).then(|| label.clone())
}

/// A chat that waits on a person is not stale: nothing but his answer moves it.
fn waits_on_joe(label: &str) -> bool {
    label.split(|c: char| !c.is_alphanumeric()).any(|w| w.eq_ignore_ascii_case("joe") || w.eq_ignore_ascii_case("user"))
}

/// Whether a plain chat reported "waiting", is idle with nothing that would wake it, and has been
/// silent since before `now - STALE_AFTER`. `last_active` is when it last spoke, `None` when
/// unknown (an unknown never counts).
pub(crate) fn is_stale(
    state: &DaemonState,
    inst: &Instance,
    now: DateTime<Utc>,
    last_active: &(dyn Fn(&Instance) -> Option<DateTime<Utc>> + Sync),
) -> bool {
    let id = inst.session_id.as_str();
    if !matches!(inst.kind, crate::sessions::kinds::InstanceKind::Interactive) || super::is_sub(inst) || inst.jarvis {
        return false;
    }
    if inst.ended_at.is_some() || inst.end_reason.is_some() || inst.closing || inst.hidden_at.is_some() || super::put_away::is_gated(state, id) {
        return false;
    }
    if inst.awaiting.as_deref() != Some("waiting") || inst.busy || inst.local_task_running || inst.frozen || inst.progress.declared_wait.is_some() {
        return false;
    }
    // A background job or a scheduled wake is what the chat waits on, and it wakes the chat itself.
    if super::finish::has_background_work(state.registry.turn_activity(id)) {
        return false;
    }
    if super::pause::held_back(state, id) || super::pause::is_rate_limited(inst, now.timestamp()) || crate::daemon::gaming_mode::is_parked(id) {
        return false;
    }
    // Waiting for its own subs is the stranded pass's business: it chases each one that stopped.
    let has_open_sub = state.registry.list().iter().any(|s| s.subchat_of.as_deref() == Some(id) && !s.subchat_finished && s.ended_at.is_none() && s.end_reason.is_none());
    if has_open_sub {
        return false;
    }
    let Some(idle_since) = last_active(inst) else { return false };
    if label_of(id, idle_since).is_some_and(|l| waits_on_joe(&l)) {
        return false;
    }
    now.signed_duration_since(idle_since) >= STALE_AFTER
}

/// What this pass owes: the chats to wake and the chats whose Feed row is due.
#[derive(Default, Debug, PartialEq, Eq)]
pub(crate) struct Due {
    pub wake: Vec<String>,
    pub card: Vec<String>,
}

/// Forgets the marks of chats that settled (done, a question, ended) and decides what is due at
/// `now`. A chat that is only mid-turn or briefly not stale keeps its mark: the wake it got is
/// what made it busy, and a second wake for the same wait is the loop this exists to avoid.
fn plan(stale: &[String], settled: &dyn Fn(&str) -> bool, now: i64) -> Due {
    let _g = FILE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut store = read_unlocked();
    let before = store.clone();
    store.retain(|id, _| stale.contains(id) || !settled(id));
    let mut due = Due::default();
    for id in stale {
        let entry = store.entry(id.clone()).or_default();
        // A chat idle again a day after its last wake or row was already told once: Joe's row is due again, a
        // second billed wake for the same chat is not (it would only answer "still waiting", every day).
        if entry.woken_at != 0 && now - entry.woken_at.max(entry.carded_at) >= RECARD_SECS {
            entry.carded_at = 0;
        }
        if entry.woken_at == 0 {
            entry.woken_at = now;
            due.wake.push(id.clone());
        } else if now - entry.woken_at >= FALLBACK_SECS && entry.carded_at == 0 {
            entry.carded_at = now;
            due.card.push(id.clone());
        }
    }
    if store != before {
        write_unlocked(&store);
    }
    due
}

/// "3 h" for the wake line and the row.
fn hours_words(minutes: i64) -> String {
    format!("{} h", (minutes / 60).max(1))
}

/// The wake line: fixed words plus the label the chat itself gave, kept to plain characters.
pub(crate) fn notice(label: Option<&str>, idle_minutes: i64) -> String {
    let what = label.map(|l| format!(" for \"{l}\"")).unwrap_or_default();
    format!(
        "You reported waiting{what} {} ago and nothing has woken you since. Check whether it is done and go on, or say in one line what still blocks you and who it waits on. Joe gets a Feed row for it if you stay idle for {} more minutes.",
        hours_words(idle_minutes),
        FALLBACK_SECS / 60
    )
}

/// One pass. Returns what was woken and carded.
pub(crate) async fn tick_with(
    state: &Arc<DaemonState>,
    now: DateTime<Utc>,
    last_active: &(dyn Fn(&Instance) -> Option<DateTime<Utc>> + Sync),
) -> Due {
    let found: Vec<Instance> = state.registry.list().into_iter().filter(|i| is_stale(state, i, now, last_active)).collect();
    let ids: Vec<String> = found.iter().map(|i| i.session_id.clone()).collect();
    let settled = |id: &str| {
        state.registry.get(id).map_or(true, |i| {
            i.ended_at.is_some() || i.end_reason.is_some() || matches!(i.awaiting.as_deref(), Some("done") | Some("question"))
        })
    };
    let due = plan(&ids, &settled, now.timestamp());
    // A settled chat's label is dead weight, and a later wait of the same chat reports its own.
    if let Some(labels) = LABELS.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
        labels.retain(|id, _| !settled(id));
    }
    for inst in found.iter().filter(|i| due.wake.contains(&i.session_id) || due.card.contains(&i.session_id)) {
        let Some(idle_since) = last_active(inst) else { continue };
        let minutes = now.signed_duration_since(idle_since).num_minutes();
        let label = label_of(&inst.session_id, idle_since);
        if due.wake.contains(&inst.session_id) {
            super::wake::wake_main_chat(state, &inst.session_id, notice(label.as_deref(), minutes));
        } else {
            let who = inst.name.clone().filter(|n| !n.trim().is_empty()).unwrap_or_else(|| "A chat".to_string());
            let what = label.map(|l| format!(" for \"{l}\"")).unwrap_or_default();
            card_log::raise_alert(
                state,
                &inst.session_id,
                None,
                Alert::StaleWaiting,
                AlertText {
                    verdict: "Chat still waiting".into(),
                    text: format!("**{who}** said it was waiting{what} {} ago. It was told once and nothing moved it.", hours_words(minutes)),
                    points: Vec::new(),
                },
            );
        }
    }
    due
}

/// The production pass, against the real transcripts: a chat's last activity is the later of its
/// last event stamp and its transcript's last write.
pub(crate) async fn tick(state: &Arc<DaemonState>, now: DateTime<Utc>, transcript_mtime: &(dyn Fn(&Instance) -> Option<DateTime<Utc>> + Sync)) -> Due {
    let last_active = |i: &Instance| {
        let stamp = i.last_event_at.as_deref().and_then(|t| DateTime::parse_from_rfc3339(t).ok()).map(|t| t.with_timezone(&Utc));
        [stamp, transcript_mtime(i)].into_iter().flatten().max()
    };
    tick_with(state, now, &last_active).await
}

#[cfg(test)]
mod tests;
