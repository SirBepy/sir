//! Wakes the asker `ask_dedupe_gate` refused when the open card it repeated settles
//! (pc-1968, round 3).
//!
//! A refusal that points at another asker's open card tells the second asker to end its
//! turn, and Joe's answer goes to the first asker, never to it: without a wake the
//! second asker would wait for a message nobody sends. So the gate registers it here
//! against the card's id, and `methods::permission::settle_prompt` (an answer, a Skip, an
//! answer that arrived as a message) and the take-down of an ended sub's cards call
//! [`on_settled`], which queues one daemon-built notice for each waiting asker.
//!
//! The notice is fixed text: it names no card, no sub and no byte either asker or Joe
//! wrote, because it travels as `is_meta` text that the app itself is taken to have
//! written. The asker reads Joe's answer in the decisions log, a tool result framed as
//! data.

use crate::daemon::state::DaemonState;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

/// Askers a single open card may keep waiting. More than this is a loop, not a crowd.
const MAX_WAITERS_PER_CARD: usize = 8;

/// Open card id to the sessions refused as a repeat of it. In memory only: a restart
/// ends every turn that was waiting, and a refused asker that is still alive asks again
/// (and is refused again, or let through once the card is gone) on its own.
static WAITERS: Mutex<Option<HashMap<String, Vec<String>>>> = Mutex::new(None);

/// What the woken asker is told. Fixed text, see the module note.
pub(crate) const SETTLED_NOTICE: &str = "The card you were refused as a repeat of an open one has been settled. \
If Joe answered it, his answer is in the main chat's decisions log (subchat tool, action log): read it and carry on. \
If it was skipped or taken down, ask your question again with differs_from naming that card.";

/// Remembers that `asker` was refused as a repeat of the open card `card_id`.
///
/// The gate saw the card open a moment ago; Joe may have settled it since, before this
/// entry existed to be woken. Registering first and looking again second closes that gap:
/// a settle after the entry wakes it, and one before it is caught by the second look.
pub(super) async fn register(state: &Arc<DaemonState>, card_id: &str, asker: &str) {
    {
        let mut guard = WAITERS.lock().unwrap_or_else(|p| p.into_inner());
        let askers = guard.get_or_insert_with(HashMap::new).entry(card_id.to_string()).or_default();
        if askers.len() < MAX_WAITERS_PER_CARD && !askers.iter().any(|a| a == asker) {
            askers.push(asker.to_string());
        }
    }
    if state.prompt_session_id(card_id).await.is_none() {
        on_settled(state, card_id);
    }
}

/// Wakes every asker waiting on `card_id`, once. Nothing to do for a card nobody was
/// refused for, which is nearly every card.
pub(crate) fn on_settled(state: &Arc<DaemonState>, card_id: &str) {
    let askers = {
        let mut guard = WAITERS.lock().unwrap_or_else(|p| p.into_inner());
        match guard.as_mut().and_then(|m| m.remove(card_id)) {
            Some(askers) => askers,
            None => return,
        }
    };
    for asker in askers {
        // An asker that is gone has nothing to wake; the registry knows every live chat.
        if state.registry.get(&asker).is_some_and(|i| i.ended_at.is_none()) {
            crate::daemon::subchats::wake::wake_main_chat(state, &asker, SETTLED_NOTICE.to_string());
        }
    }
}

#[cfg(test)]
pub(crate) fn waiting_on(card_id: &str) -> Vec<String> {
    let guard = WAITERS.lock().unwrap_or_else(|p| p.into_inner());
    guard.as_ref().and_then(|m| m.get(card_id).cloned()).unwrap_or_default()
}
