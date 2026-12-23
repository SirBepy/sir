//! The Sleep tick: every [`TICK`] while the stored mode carries the daemon-acting flags, read the
//! attention queue, decide each item with [`super::decide`], answer the stamps it may and log what it
//! holds. Between those ticks, when no acting mode is on, it hands over to the morning summary.
//!
//! Everything that decides is a pure function of a snapshot (`plan`), so a test feeds it records. The
//! only code that changes anything is `apply`, and a log row is written BEFORE the card is answered: a
//! crash between the two leaves a row that says "about to take", never an answer nobody recorded.

use super::{decide, Ctx, Decision};
use crate::daemon::attention::{self, AttentionItem, AttentionKind};
use crate::daemon::lifecycle;
use crate::daemon::modes::{self, mode_log, ModeState};
use crate::daemon::state::DaemonState;
use crate::daemon::subchats;
use crate::types::{Instance, Settings};
use chrono::Utc;
use serde_json::{json, Value};
use std::sync::Arc;
use std::time::Duration;

/// How often Sleep looks at the queue. A stamp waits at most this long for its answer; nothing here is
/// time-critical, and a slow tick keeps the cost of a night near zero.
const TICK: Duration = Duration::from_secs(20);

/// Boot: starts the tick. The first look waits one period so the registry and the prompt store are up.
pub fn spawn(state: Arc<DaemonState>) {
    tokio::spawn(async move {
        let mut ticker = tokio::time::interval_at(tokio::time::Instant::now() + TICK, TICK);
        loop {
            ticker.tick().await;
            run_once(&state).await;
        }
    });
}

/// One look. Public for the tests that drive a whole tick.
pub async fn run_once(state: &Arc<DaemonState>) {
    let Ok(mode) = tokio::task::spawn_blocking(modes::current).await else { return };
    if mode.daemon_acts(Utc::now()) {
        act(state, &mode).await;
    } else {
        super::summary::on_idle(state).await;
    }
}

/// What the tick will do about one queue item.
#[derive(Clone, Debug, PartialEq)]
pub(super) struct Planned {
    pub item: AttentionItem,
    /// The prompt record, for an item that is an open question card.
    pub rec: Option<Value>,
    pub decision: Decision,
}

/// Decides every item of `queue_items`. Pure over its inputs: no daemon, no clock.
pub(super) fn plan(
    items: &[AttentionItem],
    prompts: &[Value],
    instances: &[Instance],
    settings: &Settings,
    gate_running_in: &dyn Fn(&str) -> bool,
) -> Vec<Planned> {
    items
        .iter()
        .map(|item| {
            let rec = (item.source.source == "prompt").then(|| prompts.iter().find(|p| p["id"].as_str() == Some(item.source.id.as_str())).cloned()).flatten();
            let decision = match (&rec, item.kind) {
                (Some(rec), AttentionKind::Question) => decide(rec, &ctx_for(rec, items, instances, settings, gate_running_in)),
                // Class 2: every other kind of card waits for Joe, in the queue, in plain sight.
                (_, kind) => Decision::Hold(format!("a {} card waits for Joe", kind_words(kind))),
            };
            Planned { item: item.clone(), rec, decision }
        })
        .collect()
}

fn kind_words(kind: AttentionKind) -> &'static str {
    match kind {
        AttentionKind::Question => "question",
        AttentionKind::YesNo => "yes/no",
        AttentionKind::Permission => "permission",
        AttentionKind::Secret => "secret",
        AttentionKind::Stuck => "stuck-sub",
        AttentionKind::OnlyYou => "only-you",
        AttentionKind::Draft => "draft",
        AttentionKind::Reminder => "reminder",
    }
}

/// What the daemon can prove about one card from live state. A value it cannot compute stays `None`.
fn ctx_for(rec: &Value, items: &[AttentionItem], instances: &[Instance], settings: &Settings, gate_running_in: &dyn Fn(&str) -> bool) -> Ctx {
    let payload = &rec["payload"];
    let sub_id = payload["final_stamp"]["sub_id"].as_str().unwrap_or_default();
    let sub = instances.iter().find(|i| i.session_id == sub_id && subchats::is_sub(i));
    let chat = payload["display_session_id"].as_str().or_else(|| sub.and_then(|s| s.subchat_of.as_deref())).unwrap_or_default();
    let project = sub.map(|s| s.project_id.clone()).unwrap_or_default();
    let asker = payload["session_id"].as_str().unwrap_or_default();
    Ctx {
        project_allowed: sub.map(|_| settings.attention.sleep_stamp_projects.iter().any(|p| *p == project)),
        release_gate_running: sub.map(|_| gate_running_in(&project)),
        same_chat_needs_joe: Some(items.iter().any(|it| {
            it.chat_id == chat && matches!(it.kind, AttentionKind::Draft | AttentionKind::OnlyYou | AttentionKind::Stuck)
        })),
        mirrored: crate::ipc::chat::history::is_mirrored(instances, asker) || crate::ipc::chat::history::is_mirrored(instances, chat),
        sub_known: sub.is_some(),
    }
}

/// A push-gate sub that is still running in `project`: a release is under way there.
fn gate_running(instances: &[Instance], project: &str) -> bool {
    instances
        .iter()
        .any(|i| i.project_id == project && i.subchat_of.is_some() && !i.subchat_finished && i.ended_at.is_none() && subchats::is_gate(&i.session_id))
}

async fn act(state: &Arc<DaemonState>, mode: &ModeState) {
    let run = mode.set_at.clone().unwrap_or_default();
    let Ok(queue) = attention::queue_now(state).await else {
        // Nothing is answered on a queue that could not be read.
        return;
    };
    let prompts = state.list_prompts().await;
    let instances = state.registry.list();
    let settings = state.settings.snapshot();
    let planned_run = run.clone();
    let planned = tokio::task::spawn_blocking(move || {
        let planned = plan(&queue.items, &prompts, &instances, &settings, &|p| gate_running(&instances, p));
        let rows = mode_log::all();
        if !rows.iter().any(|r| r.kind == mode_log::MODE_STARTED && r.run == planned_run) {
            let _ = mode_log::append(mode_log::LogRow { kind: mode_log::MODE_STARTED.into(), mode: "sleep".into(), run: planned_run.clone(), ..Default::default() });
        }
        (planned, rows)
    })
    .await;
    let Ok((planned, rows)) = planned else { return };
    for p in planned {
        match &p.decision {
            Decision::Hold(reason) => {
                // Logged once per item per night; the reason of the first look stands.
                if !rows.iter().any(|r| r.kind == mode_log::HELD && r.run == run && r.item_id == p.item.id) {
                    let row = held_row(&run, &p, reason);
                    let _ = tokio::task::spawn_blocking(move || mode_log::append(row)).await;
                }
            }
            Decision::Take { answer } => {
                if stamp_already_failed(&rows, &run, &p) {
                    continue;
                }
                take(state, &run, &p, answer).await
            }
        }
    }
}

/// True when this night already tried this card and failed. A card that stays open after a failed
/// answer is decided Take again on every tick, so without this each tick would append a new
/// `stamp_taken` row, fail it, and fill the capped log with the same failure.
pub(super) fn stamp_already_failed(rows: &[mode_log::LogRow], run: &str, p: &Planned) -> bool {
    let prompt_id = p.rec.as_ref().and_then(|r| r["id"].as_str()).unwrap_or_default();
    !prompt_id.is_empty() && rows.iter().any(|r| r.kind == mode_log::STAMP_FAILED && r.run == run && r.prompt_id == prompt_id)
}

fn held_row(run: &str, p: &Planned, reason: &str) -> mode_log::LogRow {
    mode_log::LogRow {
        kind: mode_log::HELD.into(),
        mode: "sleep".into(),
        run: run.into(),
        item_id: p.item.id.clone(),
        chat_id: p.item.chat_id.clone(),
        project_id: p.item.project_id.clone(),
        prompt_id: p.rec.as_ref().and_then(|r| r["id"].as_str()).unwrap_or_default().into(),
        title: p.item.title.clone(),
        reason: reason.into(),
        ..Default::default()
    }
}

/// The text a chat receives for an answered question (`question-state.ts`'s format), so the sub reads the
/// stamp exactly as if Joe had answered it, plus one line saying who did.
pub(super) fn answer_message(prompt_id: &str, question: &str, answer: &str) -> String {
    format!(
        "<auq-answer id=\"{prompt_id}\"/>User answered the question(s):\nQ: {question}\nA: {answer}\n\n(Conductor's Sleep mode answered this final stamp for Joe while he was asleep, because he allowed it for this project. He sees it in his morning summary and can undo it.)"
    )
}

async fn take(state: &Arc<DaemonState>, run: &str, p: &Planned, answer: &str) {
    let Some(rec) = &p.rec else { return };
    let prompt_id = rec["id"].as_str().unwrap_or_default().to_string();
    let payload = &rec["payload"];
    let sub_id = payload["final_stamp"]["sub_id"].as_str().unwrap_or_default().to_string();
    let question = payload["questions"][0]["question"].as_str().unwrap_or_default().to_string();
    // A sub that is mid-turn or put away cannot take the answer now: nothing is changed, the next tick looks again.
    if lifecycle::is_busy(state, &sub_id) || lifecycle::refuse_if_put_away(state, &sub_id).is_err() {
        return;
    }
    let row = mode_log::LogRow {
        kind: mode_log::STAMP_TAKEN.into(),
        mode: "sleep".into(),
        run: run.into(),
        item_id: p.item.id.clone(),
        chat_id: p.item.chat_id.clone(),
        sub_id: sub_id.clone(),
        project_id: p.item.project_id.clone(),
        prompt_id: prompt_id.clone(),
        title: sub_name(state, &sub_id).unwrap_or_else(|| p.item.title.clone()),
        question: question.clone(),
        answer: answer.into(),
        ..Default::default()
    };
    // Written first: if this fails the card is left alone.
    let Ok(Ok(row)) = tokio::task::spawn_blocking(move || mode_log::append(row)).await else {
        log::warn!("sleep: the log could not be written, the stamp {prompt_id} was left for Joe");
        return;
    };
    let answers = json!({ question.clone(): answer });
    crate::daemon::methods::permission::respond_question_as(state, &prompt_id, answers, false, true).await;
    // The card is gone from the store once settled; one still there was not answered.
    if state.prompt_session_id(&prompt_id).await.is_some() {
        fail(&row.id, "the card could not be answered").await;
        return;
    }
    let message = answer_message(&prompt_id, &question, answer);
    if let Err(e) = lifecycle::send_message_with_respawn(state, &sub_id, &message, false).await {
        fail(&row.id, &format!("the card was answered but the sub could not be told: {e}")).await;
    }
}

fn sub_name(state: &Arc<DaemonState>, sub_id: &str) -> Option<String> {
    state.registry.get(sub_id).and_then(|i| i.name).map(|n| n.split_whitespace().collect::<Vec<_>>().join(" ")).filter(|n| !n.is_empty())
}

async fn fail(row_id: &str, why: &str) {
    let (id, why) = (row_id.to_string(), why.to_string());
    log::warn!("sleep: {why}");
    let _ = tokio::task::spawn_blocking(move || {
        mode_log::update(&id, |r| {
            r.kind = mode_log::STAMP_FAILED.into();
            r.reason = why;
        })
    })
    .await;
}
