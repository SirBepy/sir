//! The task that turns a due batch into a voice sub. It wakes on every export and every 30
//! seconds, and a batch that cannot start (no No project chat open, gaming mode, put away, the
//! daily cap, a refused spawn) goes back to the queue and is tried again on a later tick.

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde_json::json;

use super::{brief, cap, queue, report};
use crate::daemon::state::DaemonState;
use crate::daemon::subchats::main_pointer::is_no_project_main;

const TICK: Duration = Duration::from_secs(30);
/// Wait after boot so the chats a restart restores are in the registry before the first look.
const BOOT_WAIT: Duration = Duration::from_secs(20);

pub fn spawn(state: Arc<DaemonState>) {
    tokio::spawn(async move {
        tokio::time::sleep(BOOT_WAIT).await;
        loop {
            tick(&state).await;
            tokio::select! {
                _ = queue::woken() => {}
                _ = tokio::time::sleep(TICK) => {}
            }
        }
    });
}

/// The newest open No project main chat: where the sub's parent and the card live.
pub fn find_main(state: &Arc<DaemonState>) -> Option<String> {
    state
        .registry
        .list()
        .into_iter()
        .filter(|i| !i.closing && is_no_project_main(state, &i.session_id))
        .max_by(|a, b| a.started_at.cmp(&b.started_at))
        .map(|i| i.session_id)
}

/// `preferred` when it is still an open No project main chat, else the newest one.
pub fn main_for(state: &Arc<DaemonState>, preferred: &str) -> Option<String> {
    if is_no_project_main(state, preferred) {
        return Some(preferred.to_string());
    }
    find_main(state)
}

/// How long a started sub has to call `voice_report` before it is ended and its notes given up on.
const REPORT_DEADLINE: Duration = Duration::from_secs(20 * 60);

/// Started subs that have not reported yet: sub id -> (when it started, the audio files it reads).
static PENDING: std::sync::Mutex<BTreeMap<String, (Instant, Vec<PathBuf>)>> = std::sync::Mutex::new(BTreeMap::new());

fn pending() -> std::sync::MutexGuard<'static, BTreeMap<String, (Instant, Vec<PathBuf>)>> {
    PENDING.lock().unwrap_or_else(|p| p.into_inner())
}

/// Takes out of `map` every sub that has run past `limit` at `now`, and every one whose report is
/// stored (`reported`), returning only the overdue unreported ones.
pub(super) fn overdue(map: &mut BTreeMap<String, (Instant, Vec<PathBuf>)>, now: Instant, limit: Duration, reported: impl Fn(&str) -> bool) -> Vec<(String, Vec<PathBuf>)> {
    let ids: Vec<String> = map.keys().cloned().collect();
    let mut out = Vec::new();
    for id in ids {
        if reported(&id) {
            map.remove(&id);
        } else if map.get(&id).is_some_and(|(at, _)| now.saturating_duration_since(*at) >= limit) {
            if let Some((_, audios)) = map.remove(&id) {
                out.push((id, audios));
            }
        }
    }
    out
}

/// Marks each recording as given up on: the sub never reported, so it is not read again (the day's
/// cap has already counted the run, and a note that makes a sub stall would stall every retry).
pub(super) fn give_up(audios: &[PathBuf]) {
    for a in audios {
        queue::set_state(a, "skipped", json!({ "triage_reason": "the voice sub ended without a report" }));
    }
}

async fn tick(state: &Arc<DaemonState>) {
    let late = overdue(&mut pending(), Instant::now(), REPORT_DEADLINE, |id| report::load(id).is_some());
    for (id, audios) in late {
        // Checked in this order, in-flight first and the stored file second: a report that finished
        // between the sweep and here is on disk by the time it is no longer in flight.
        if report::in_flight(&id) || report::load(&id).is_some() {
            // Its report is being stored this very moment: keep watching it, give up on nothing.
            if report::load(&id).is_none() {
                pending().insert(id, (Instant::now(), audios));
            }
            continue;
        }
        log::warn!("voice inbox: sub {id} did not report in time; ended");
        crate::daemon::subchats::end_sub(state, &id);
        give_up(&audios);
    }
    for r in report::list_awaiting() {
        if let Err(e) = super::card::raise(state, &r).await {
            log::debug!("voice inbox: card for {} waits: {e}", r.id);
        }
    }
    if must_wait(backoff(), Instant::now()) {
        return;
    }
    let Some(batch) = queue::lock().take_due(queue::now_ms()) else { return };
    if let Err(why) = start(state, &batch).await {
        log::info!("voice inbox: a batch of {} waits: {why}", batch.len());
        queue::lock().put_back(still_waiting(batch));
    }
}

/// The entries of a batch that did not start and are still to be read. One `start` marked as
/// skipped (gone, processed, empty, too long) is not read again, so it must not come back to be
/// checked and logged on every retry.
pub(super) fn still_waiting(batch: Vec<queue::Entry>) -> Vec<queue::Entry> {
    batch
        .into_iter()
        .filter(|e| {
            let state = crate::daemon::voice_upload::store::receipt_of(&e.audio).and_then(|r| r.get("triage").and_then(|t| t.as_str().map(str::to_string)));
            state.as_deref() != Some("skipped")
        })
        .collect()
}

/// A launch that was attempted and failed is not tried again at once: each attempt counts against
/// the daily cap, so a failure that repeats must not use up the day in six minutes.
const LAUNCH_BACKOFF: Duration = Duration::from_secs(5 * 60);

static BACKOFF_UNTIL: std::sync::Mutex<Option<Instant>> = std::sync::Mutex::new(None);

pub(super) fn backoff() -> Option<Instant> {
    *BACKOFF_UNTIL.lock().unwrap_or_else(|p| p.into_inner())
}

/// Whether a launch wait set earlier (`until`) is still running at `now`.
pub(super) fn must_wait(until: Option<Instant>, now: Instant) -> bool {
    until.is_some_and(|u| now < u)
}

pub(super) fn back_off_from(now: Instant) {
    *BACKOFF_UNTIL.lock().unwrap_or_else(|p| p.into_inner()) = Some(now + LAUNCH_BACKOFF);
}

/// Starts the sub for `batch`. `Err` means nothing was started and the batch should wait.
async fn start(state: &Arc<DaemonState>, batch: &[queue::Entry]) -> Result<(), String> {
    let main = find_main(state).ok_or("no No project chat is open")?;
    if crate::daemon::gaming_mode::is_parked(&main) {
        return Err("gaming mode has the chat parked".into());
    }
    let day = cap::today();
    if !cap::has_room(&day) {
        return Err(format!("the daily cap of {} is used", super::DAILY_CAP));
    }
    let mut loaded = Vec::new();
    for e in batch {
        match brief::load(e) {
            Ok(note) => loaded.push((e.clone(), note)),
            Err(why) => {
                // Gone, already processed, empty or too long: it is not read, and not asked for again.
                log::info!("voice inbox: {} is skipped: {why}", e.note.display());
                queue::set_state(&e.audio, "skipped", json!({ "triage_reason": why }));
            }
        }
    }
    if loaded.is_empty() {
        return Ok(());
    }
    let sub_id = uuid::Uuid::new_v4().to_string();
    let dir = super::batch_dir(&sub_id);
    let index = brief::write_batch(&dir, &main, &loaded)?;
    let projects = report::candidates(state);
    let name = brief::name(loaded.len());
    let accounts = crate::accounts::load_registry();
    // Whether the cap was charged for this attempt (a refusal by the spawn rules costs nothing).
    let counted = std::sync::atomic::AtomicBool::new(false);
    let started = async {
        let plan = crate::daemon::subchats::spawn::plan_for_daemon(state, &main, &name, &brief::args(), &brief::first_message(&dir, &index, &projects), &accounts)?;
        for (e, _) in &loaded {
            queue::set_state(&e.audio, "running", json!({ "triage_batch": sub_id }));
        }
        // Counted as soon as a launch is attempted: a spawn that keeps failing after the child
        // began would otherwise be retried every tick with no limit, each try a billed run.
        cap::bump(&day);
        counted.store(true, std::sync::atomic::Ordering::SeqCst);
        crate::daemon::methods::spawn_chat::spawn_daemon_sub(state, plan, &sub_id, &name).await
    }
    .await;
    match started {
        Ok(_) => {
            pending().insert(sub_id.clone(), (Instant::now(), loaded.iter().map(|(e, _)| e.audio.clone()).collect()));
            Ok(())
        }
        Err(e) => {
            if counted.load(std::sync::atomic::Ordering::SeqCst) {
                back_off_from(Instant::now());
            }
            for (entry, _) in &loaded {
                queue::set_state(&entry.audio, "queued", json!({}));
            }
            let _ = std::fs::remove_dir_all(&dir);
            // The entries that were skipped above are not in `loaded`; the rest go back.
            let back: Vec<queue::Entry> = loaded.into_iter().map(|(e, _)| e).collect();
            queue::lock().put_back(back);
            Err(e)
        }
    }
}
