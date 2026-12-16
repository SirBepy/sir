//! The one card Joe gets when a chat's retries ran out (`net_retry::give_up`), and
//! what each answer does. A sub's main chat is also woken as plumbing, with fixed
//! words (`subchats::plumbing`), so it can tell the sub to go on once the network is
//! back without asking Joe.

use super::{Sender, MAX_ATTEMPTS};
use crate::daemon::state::DaemonState;
use crate::daemon::subchats::card_log::{self, Alert, AlertText};
use crate::daemon::subchats::cards::{self, CardAnswer, CardOption, RaisedCard};
use crate::daemon::subchats::plumbing::{self, Problem};
use std::sync::Arc;

pub(crate) const KIND: &str = "net_retry_exhausted";
pub(crate) const START_AGAIN: &str = "Start again";
pub(crate) const DROP_IT: &str = "Drop it";

/// Raises the card in the window that shows this chat: a sub's main chat, or the chat itself.
/// Returns whether a card is open for it now; `false` means Joe has nothing to answer, so
/// the caller must not park the chat as given up.
pub(super) async fn raise(state: &Arc<DaemonState>, session_id: &str, error: &str) -> bool {
    let Some(inst) = state.registry.get(session_id) else { return false };
    let is_sub = crate::daemon::subchats::is_sub(&inst);
    let who = inst.name.clone().filter(|n| !n.trim().is_empty()).unwrap_or_else(|| if is_sub { "A sub".into() } else { "This chat".into() });
    let display = if is_sub {
        match inst.subchat_of.clone() {
            Some(parent) => parent,
            None => return false,
        }
    } else {
        session_id.to_string()
    };
    if is_sub && cards::open_card_for(state, KIND, session_id).await.is_some() {
        // The earlier card still stands and is the one Joe answers.
        return true;
    }
    let question = format!(
        "**{who}** could not reach the API after {MAX_ATTEMPTS} tries over about half an hour, so it stopped.\n\nLast error: {error}\n\nWhat should happen to it?"
    );
    // The Feed's row, drawn before the card so a chat with no window open does not leave the outage unsaid.
    card_log::raise_alert(
        state,
        &display,
        is_sub.then_some(session_id),
        Alert::RetriesRanOut,
        AlertText { verdict: "Cannot reach the API".into(), text: question.strip_suffix("\n\nWhat should happen to it?").unwrap_or(&question).to_string(), points: Vec::new() },
    );
    let card = RaisedCard {
        kind: KIND,
        display_session_id: display,
        sub_id: is_sub.then(|| session_id.to_string()),
        header: "Cannot reach the API".to_string(),
        question,
        options: vec![
            CardOption::new(START_AGAIN, "Try the turn again"),
            CardOption::new(DROP_IT, if is_sub { "End it" } else { "Leave it stopped" }),
        ],
        domain: None,
    };
    let handle = match cards::raise_card(state, card).await {
        Ok(h) => h,
        Err(e) => {
            log::warn!("net_retry: could not raise the card for {session_id}: {e}");
            return false;
        }
    };
    if is_sub {
        // Plumbing: the main chat decides what to do about the sub without asking Joe.
        plumbing::report(
            state,
            session_id,
            Problem::CouldNotReach,
            format!("The API could not be reached after {MAX_ATTEMPTS} tries. Last error: {error}"),
            Vec::new(),
        );
    }
    let (state, id) = (state.clone(), session_id.to_string());
    handle.on_answer(move |answer| async move { apply_answer(&state, &id, answer, super::real_sender()) });
    true
}

/// What each answer does. Skipped or withdrawn leaves the chat as it is.
pub(crate) fn apply_answer(state: &Arc<DaemonState>, session_id: &str, answer: CardAnswer, sender: Sender) {
    let CardAnswer::Picked(picked) = answer else { return };
    match picked.split(" (note: ").next().unwrap_or(&picked) {
        START_AGAIN => {
            plumbing::clear(session_id);
            super::start_again(state, session_id, sender);
        }
        DROP_IT => {
            super::on_ok_turn(state, session_id);
            if state.registry.get(session_id).is_some_and(|i| crate::daemon::subchats::is_sub(&i)) {
                crate::daemon::subchats::end_sub(state, session_id);
            }
        }
        other => log::info!("net_retry: ignoring card answer {other:?} for {session_id}"),
    }
}
