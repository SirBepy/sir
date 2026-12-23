//! The morning summary and Undo (plan.md section 4, E1). When Sleep is no longer acting, each main chat
//! that had a final stamp taken (or one that failed to reach its sub) gets ONE tiny card in its Feed:
//! what Sleep answered, how many cards waited, and two buttons, `Got it` and `Undo`.
//!
//! **Undo never reverts anything.** It reopens the question: a full card in the main chat that shows the
//! stamp again with `Still good` and `Change something`, and Joe's pick is sent to the sub as a message.
//! Git, merges and pushes are never touched, because Sleep never did any of them (a stamp's own facts
//! already proved nothing was left to merge or push).
//!
//! Restart: a summary card is memory only (a daemon card is never persisted), so the log rows stay
//! unsummarised until the card is answered or skipped, and the next tick raises it again.

use crate::daemon::lifecycle;
use crate::daemon::modes::mode_log::{self, LogRow};
use crate::daemon::state::DaemonState;
use crate::daemon::subchats::cards::{raise_card, raise_tiny_card, CardAnswer, CardOption, RaisedCard};
use serde_json::json;
use std::collections::HashSet;
use std::sync::{Arc, Mutex};

pub const CARD_KIND: &str = "sleep_summary";
pub const UNDO_KIND: &str = "sleep_undo";
pub const GOT_IT: &str = "Got it";
pub const UNDO: &str = "Undo";
pub const STILL_GOOD: &str = "Still good";
pub const CHANGE: &str = "Change something";

/// Chats whose summary card is open right now, so a tick never raises a second one.
static OPEN: Mutex<Option<HashSet<String>>> = Mutex::new(None);

fn open_set<R>(f: impl FnOnce(&mut HashSet<String>) -> R) -> R {
    let mut g = OPEN.lock().unwrap_or_else(|e| e.into_inner());
    f(g.get_or_insert_with(HashSet::new))
}

/// One chat's share of a night.
#[derive(Debug, PartialEq)]
pub(super) struct Group {
    pub chat_id: String,
    pub taken: Vec<LogRow>,
    pub failed: Vec<LogRow>,
    pub waited: usize,
}

/// Groups the unread rows by main chat. A chat with no stamp taken or failed gets no card: what waited is
/// still in the queue, and a card that only says "nothing happened" would be noise.
pub(super) fn groups(rows: &[LogRow]) -> Vec<Group> {
    let mut out: Vec<Group> = Vec::new();
    for r in rows.iter().filter(|r| !r.summarised && !r.chat_id.is_empty()) {
        let g = match out.iter().position(|g| g.chat_id == r.chat_id) {
            Some(i) => &mut out[i],
            None => {
                out.push(Group { chat_id: r.chat_id.clone(), taken: vec![], failed: vec![], waited: 0 });
                out.last_mut().expect("just pushed")
            }
        };
        match r.kind.as_str() {
            k if k == mode_log::STAMP_TAKEN && !r.undone => g.taken.push(r.clone()),
            k if k == mode_log::STAMP_FAILED => g.failed.push(r.clone()),
            k if k == mode_log::HELD => g.waited += 1,
            _ => {}
        }
    }
    out.retain(|g| !g.taken.is_empty() || !g.failed.is_empty());
    out
}

/// The card's words. Names the subs, never the sub's own question text (a model wrote that).
pub(super) fn summary_text(g: &Group) -> String {
    let names = |rows: &[LogRow]| rows.iter().map(|r| if r.title.is_empty() { "a sub".to_string() } else { r.title.clone() }).collect::<Vec<_>>().join(", ");
    let mut parts: Vec<String> = Vec::new();
    if !g.taken.is_empty() {
        let n = g.taken.len();
        parts.push(format!("Sleep answered {n} final stamp{} with Good: {}.", if n == 1 { "" } else { "s" }, names(&g.taken)));
    }
    if !g.failed.is_empty() {
        parts.push(format!("Could not finish {}: look at the sub.", names(&g.failed)));
    }
    if g.waited > 0 {
        parts.push(format!("{} other card{} waited for you.", g.waited, if g.waited == 1 { "" } else { "s" }));
    }
    parts.join(" ")
}

/// Called every tick while no acting mode is on: closes the night's log and raises the summaries.
pub(super) async fn on_idle(state: &Arc<DaemonState>) {
    let Ok(rows) = tokio::task::spawn_blocking(|| {
        let rows = mode_log::all();
        // A night that started and never got an end row ended some time ago: say so once.
        for run in rows.iter().filter(|r| r.kind == mode_log::MODE_STARTED).map(|r| r.run.clone()) {
            if !rows.iter().any(|r| r.kind == mode_log::MODE_ENDED && r.run == run) {
                let _ = mode_log::append(LogRow { kind: mode_log::MODE_ENDED.into(), mode: "sleep".into(), run, ..Default::default() });
            }
        }
        rows
    })
    .await
    else {
        return;
    };
    for g in groups(&rows) {
        if open_set(|s| s.contains(&g.chat_id)) {
            continue;
        }
        raise_summary(state, g).await;
    }
}

async fn raise_summary(state: &Arc<DaemonState>, g: Group) {
    let mut labels = vec![GOT_IT.to_string()];
    if !g.taken.is_empty() {
        labels.push(UNDO.to_string());
    }
    let card = RaisedCard {
        kind: CARD_KIND,
        display_session_id: g.chat_id.clone(),
        sub_id: None,
        header: "Sleep summary".into(),
        question: summary_text(&g),
        options: labels.iter().map(|l| CardOption::new(l, "")).collect(),
        domain: None,
    };
    let extra = json!({ "tiny_choices": labels, "sleep_summary": true });
    // A chat that has ended has no window to show it in: the rows stay unread and the next tick tries again.
    let Ok(handle) = raise_tiny_card(state, card, extra).await else { return };
    open_set(|s| s.insert(g.chat_id.clone()));
    let state = state.clone();
    handle.on_answer(move |answer| async move {
        open_set(|s| s.remove(&g.chat_id));
        let all: Vec<String> = g.taken.iter().chain(&g.failed).map(|r| r.id.clone()).collect();
        let held: Vec<String> = mode_log::all().into_iter().filter(|r| r.kind == mode_log::HELD && r.chat_id == g.chat_id && !r.summarised).map(|r| r.id).collect();
        match answer {
            // The card was taken down without an answer: it comes back, the rows stay unread.
            CardAnswer::Withdrawn => {}
            CardAnswer::Skipped | CardAnswer::Picked(_) => {
                let undo = matches!(&answer, CardAnswer::Picked(l) if l == UNDO);
                let ids: Vec<String> = all.into_iter().chain(held).collect();
                let _ = tokio::task::spawn_blocking(move || mode_log::mark_summarised(&ids)).await;
                if undo {
                    for row in &g.taken {
                        if let Err(e) = reopen_stamp(&state, &row.id).await {
                            log::warn!("sleep: undo of {} did not reopen: {e}", row.id);
                        }
                    }
                }
            }
        }
    });
}

/// Joe pressed Undo on one stamp: reopen it as a full card in the main chat. `Err` is plain words for the caller.
pub async fn reopen_stamp(state: &Arc<DaemonState>, row_id: &str) -> Result<(), String> {
    let rid = row_id.to_string();
    let row = tokio::task::spawn_blocking(move || mode_log::all().into_iter().find(|r| r.id == rid)).await.map_err(|e| e.to_string())?.ok_or("no such log row")?;
    if row.kind != mode_log::STAMP_TAKEN {
        return Err("only a stamp Sleep took can be undone".into());
    }
    if row.undone {
        return Err("this stamp was already undone".into());
    }
    let who = if row.title.is_empty() { "a sub".to_string() } else { row.title.clone() };
    let card = RaisedCard {
        kind: UNDO_KIND,
        display_session_id: row.chat_id.clone(),
        sub_id: (!row.sub_id.is_empty()).then(|| row.sub_id.clone()),
        header: "Sleep took a stamp".into(),
        question: format!("Sleep answered Good on {who}'s final stamp while you slept. Is it still good? The question was: {}", row.question),
        options: vec![CardOption::new(STILL_GOOD, "Keep the answer Sleep gave"), CardOption::new(CHANGE, "Tell the sub to change something")],
        domain: None,
    };
    let handle = raise_card(state, card).await?;
    let (state, row) = (state.clone(), row);
    handle.on_answer(move |answer| async move {
        let CardAnswer::Picked(said) = answer else { return };
        let (id, sub, said_row) = (row.id.clone(), row.sub_id.clone(), said.clone());
        let _ = tokio::task::spawn_blocking(move || {
            let _ = mode_log::update(&id, |r| r.undone = true);
            mode_log::append(LogRow { kind: mode_log::UNDONE.into(), mode: "sleep".into(), item_id: row.item_id.clone(), chat_id: row.chat_id.clone(), sub_id: row.sub_id.clone(), title: row.title.clone(), answer: said_row, ..Default::default() })
        })
        .await;
        if sub.is_empty() {
            return;
        }
        let text = format!(
            "Joe reviewed the final stamp that Conductor's Sleep answered for you while he slept. His answer now: {}. {}",
            if said == CHANGE { "Change something" } else { "Still good" },
            if said == CHANGE { "Ask him what to change with a new question, and do not treat the earlier Good as final." } else { "The earlier Good stands." }
        );
        if let Err(e) = lifecycle::send_message_with_respawn(&state, &sub, &text, false).await {
            log::warn!("sleep: the sub could not be told about the undo answer: {e}");
        }
    });
    Ok(())
}

/// The RPC's name for [`reopen_stamp`].
pub async fn undo_row(state: &Arc<DaemonState>, row_id: &str) -> Result<(), String> {
    reopen_stamp(state, row_id).await
}
