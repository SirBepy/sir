//! Reads the live daemon into candidates: the registry, the card logs, the open prompts, the drafts
//! stores, the reminders and Joe's per-chat Feed marks. Blocking file reads run off the async
//! runtime (`spawn_blocking`); the ordering itself is `super::build`.

use super::sources::{self, SubState};
use super::{build, AttentionQueue, Candidate};
use crate::ask::answer_state::{self, AnswerState};
use crate::daemon::state::DaemonState;
use crate::daemon::subchats::{self, card_log};
use crate::types::{now_epoch_ms, AttentionConfig, Instance, ProjectConfig};
use serde_json::Value;
use std::collections::HashMap;
use std::sync::Arc;

/// Everything `collect` reads, taken from the daemon first so the blocking part holds no lock.
pub(super) struct Snapshot {
    pub now_ms: i64,
    pub cfg: AttentionConfig,
    pub instances: Vec<Instance>,
    pub projects: Vec<ProjectConfig>,
    pub prompts: Vec<Value>,
}

/// The whole queue as of now. A read that could not be gathered is an error, never an empty queue: an empty
/// list reads as "nothing waits on Joe".
pub async fn queue_now(state: &Arc<DaemonState>) -> Result<AttentionQueue, String> {
    let settings = state.settings.snapshot();
    let now_ms = now_epoch_ms();
    let mut prompts = state.list_prompts().await;
    state.stamp_prompt_first_seen(&mut prompts, now_ms);
    let snap = Snapshot {
        now_ms,
        cfg: settings.attention.clone(),
        instances: state.registry.list(),
        projects: settings.effective_projects(),
        prompts,
    };
    let cfg = snap.cfg.clone();
    let now = snap.now_ms;
    match tokio::task::spawn_blocking(move || collect(snap)).await {
        Ok(cands) => Ok(build(cands, &cfg, now)),
        Err(e) => {
            log::warn!("attention queue: gathering failed: {e}");
            Err(format!("attention queue could not be gathered: {e}"))
        }
    }
}

/// Parses the registry's `last_event_at` stamp into Unix ms.
fn stamp_ms(s: &str) -> Option<i64> {
    chrono::DateTime::parse_from_rfc3339(s).ok().map(|t| t.timestamp_millis())
}

pub(super) fn collect(snap: Snapshot) -> Vec<Candidate> {
    let Snapshot { now_ms, instances, projects, prompts, .. } = snap;
    let project_of: HashMap<&str, &str> = instances.iter().map(|i| (i.session_id.as_str(), i.project_id.as_str())).collect();
    let project_for = |chat: &str| project_of.get(chat).map(|p| p.to_string()).unwrap_or_default();
    let mut marks: HashMap<String, AnswerState> = HashMap::new();
    let mut marks_of = |chat: &str| marks.entry(chat.to_string()).or_insert_with(|| answer_state::load(chat)).clone();
    let mut out: Vec<Candidate> = Vec::new();

    // A main chat's subs: their cards (`card_log`), and a sub that stopped with nothing said.
    for chat in instances.iter().filter(|i| !subchats::is_sub(i) && i.ended_at.is_none()) {
        let cards = card_log::read(&chat.session_id);
        let chat_marks = marks_of(&chat.session_id);
        // A finished sub's registry stamp dates its finish for `subMovedOn`.
        let finished_at: HashMap<String, i64> = instances
            .iter()
            .filter(|s| s.subchat_finished && s.subchat_of.as_deref() == Some(chat.session_id.as_str()))
            .filter_map(|s| Some((s.session_id.clone(), s.last_event_at.as_deref().and_then(stamp_ms)?)))
            .collect();
        out.extend(sources::sub_card_candidates(&chat.session_id, &chat.project_id, &cards, &chat_marks, &finished_at, now_ms));
        for sub in instances.iter().filter(|s| subchats::is_sub(s) && s.subchat_of.as_deref() == Some(chat.session_id.as_str())) {
            let state = SubState {
                id: sub.session_id.clone(),
                name: sub.name.clone().unwrap_or_default(),
                idle_since_ms: sub.last_event_at.as_deref().and_then(stamp_ms),
                active: sub.busy || sub.awaiting.is_some() || sub.frozen || sub.closing || sub.local_task_running || sub.ended_at.is_some(),
                finished: sub.subchat_finished,
            };
            out.extend(sources::stopped_candidate(&chat.session_id, &chat.project_id, &state, &cards, &chat_marks, now_ms));
        }
    }

    // Open question, permission and secret cards.
    // `list_prompts` is oldest first (by `seq`), so an undated prompt gets a stamp that keeps that order.
    let n = prompts.len() as i64;
    out.extend(prompts.iter().enumerate().filter_map(|(i, rec)| sources::prompt_candidate(rec, &project_for, now_ms.saturating_sub(n - i as i64))));

    // Drafts that wait to be sent, by project (a group's member repos are projects in `effective_projects`).
    for project in &projects {
        for d in crate::sessions::message_drafts::list(&project.id) {
            let chat = d.origin_main_session_id.clone().filter(|s| !s.is_empty()).unwrap_or_else(|| d.origin_session_id.clone());
            // A draft no chat owns has no marks to load (and no window to show a card in).
            let chat_marks = if chat.is_empty() { AnswerState::default() } else { marks_of(&chat) };
            out.extend(sources::draft_candidate(&chat, &project.id, &d, &chat_marks, now_ms));
        }
    }

    // Reminders that fired and are not cleared.
    for r in crate::daemon::reminders::all_fired() {
        let chat_marks = if r.session_id.is_empty() { AnswerState::default() } else { marks_of(&r.session_id) };
        out.extend(sources::reminder_candidate(&r.session_id, &project_for(&r.session_id), &r, &chat_marks));
    }
    out
}
