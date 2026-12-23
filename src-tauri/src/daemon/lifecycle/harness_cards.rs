//! The two cards a Google chat raises by itself (round G3a, todo pc-2012). Read
//! docs/architecture/harness-adapter.md ("Round G3a") before editing.
//!
//! - **Client warning** (Decided 8): the first Google chat in a project whose payment group is
//!   `client` tells Joe once that the project's code goes to his own Google plan. The chat has
//!   already started; the card is a notice, never a refusal. The acknowledged set lives on the
//!   account (`HarnessConfig::client_warned`) and every spawn path (`spawn_chat`, a sub, a
//!   scheduled fire) reaches [`warn_client_code_once`] through `spawn_harness`.
//! - **Expired login**: agy answering `-32000` flags the account and raises one card, which goes
//!   away on the next turn that gets an answer.

use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex};

use crate::accounts::Account;
use crate::daemon::state::DaemonState;
use crate::daemon::subchats::cards::{raise_card, withdraw_card, CardOption, RaisedCard};

/// The payment group (`ProjectConfig::payment_group`) whose code is a client's.
pub(super) const CLIENT_GROUP: &str = "client";

pub const CLIENT_WARNING_KIND: &str = "harness_client_warning";
pub const LOGIN_EXPIRED_KIND: &str = "harness_login_expired";

const GOT_IT: &str = "Got it";

/// Where a card about this chat shows, and the sub it is about: a sub's card is shown in its
/// main chat's window, as every daemon card about a sub is.
fn card_home(state: &DaemonState, session_id: &str, sub_parent: Option<&str>) -> (String, Option<String>) {
    match crate::daemon::subchats::launch_parent(state, session_id, sub_parent) {
        Some(parent) => (parent, Some(session_id.to_string())),
        None => (session_id.to_string(), None),
    }
}

fn client_warning_card(display: String, sub_id: Option<String>) -> RaisedCard {
    RaisedCard {
        kind: CLIENT_WARNING_KIND,
        display_session_id: display,
        sub_id,
        header: "Client code".to_string(),
        question: "This is a client project, and this chat sends its code to your own Google plan, not to Claude. \
                   The chat has already started. You will not be told again for this project."
            .to_string(),
        options: vec![CardOption::new(GOT_IT, "Carry on.")],
        domain: None,
    }
}

/// Raises the client-code notice when `cwd` is in a client project this account was not yet
/// warned about. Called after the chat's row exists (a card needs a window to show in).
/// Never fails the spawn: a problem is logged and the chat goes ahead.
pub(super) async fn warn_client_code_once(state: &Arc<DaemonState>, account: &Account, cwd: &Path, session_id: &str, sub_parent: Option<&str>) {
    let Some(config) = account.harness.as_ref() else { return };
    let settings = state.settings.snapshot();
    let project = crate::routing::project_for(&settings, cwd);
    if crate::routing::group_of(project) != CLIENT_GROUP {
        return;
    }
    let Some(project) = project else { return };
    let key = crate::settings::identity::project_key(&project.path);
    // The account was read at the start of this spawn: most spawns end here with no file read.
    if config.client_warned.iter().any(|k| k == &key) {
        return;
    }
    match crate::accounts::harness::mark_client_warned(&account.id, &key) {
        // Another chat starting at the same moment recorded it first, and raises the card.
        Ok(false) => return,
        Ok(true) => {}
        Err(e) => {
            // The file could not be written: warn anyway, once per run of the daemon, because a
            // missing notice sends a client's code away unannounced.
            log::warn!("harness: could not record the client warning for {key}: {e}");
            if !first_unrecorded_this_run(&account.id, &key) {
                return;
            }
        }
    }
    let (display, sub_id) = card_home(state, session_id, sub_parent);
    match raise_card(state, client_warning_card(display, sub_id)).await {
        Ok(handle) => handle.on_answer(|_| async {}),
        Err(e) => {
            // No card was drawn, so the warning is still owed.
            log::warn!("harness: client warning for {key} not raised: {e}");
            let _ = crate::accounts::harness::unmark_client_warned(&account.id, &key);
        }
    }
}

/// Warnings whose acknowledgement could not be saved, so this run of the daemon still raises each
/// of them only once.
static UNRECORDED: Mutex<Option<std::collections::HashSet<(String, String)>>> = Mutex::new(None);

/// True for the first call with this account and project key in this run.
fn first_unrecorded_this_run(account_id: &str, key: &str) -> bool {
    let mut guard = UNRECORDED.lock().unwrap_or_else(|e| e.into_inner());
    guard.get_or_insert_with(Default::default).insert((account_id.to_string(), key.to_string()))
}

/// What the daemon knows of one account's expired login.
#[derive(Default)]
struct Outage {
    /// The open card about it, once raised.
    card: Option<String>,
    /// A card was raised, or is being raised, for this outage.
    raised: bool,
    /// The newest [`next_seq`] stamp of a failure seen, so a good turn that ended before it
    /// (its task ran late) cannot clear it.
    failed_at: u64,
}

/// Google accounts whose login is known to be expired. In memory so the common case, a good turn
/// of a healthy account, reads no file.
static EXPIRED: Mutex<Option<HashMap<String, Outage>>> = Mutex::new(None);

fn with_expired<R>(f: impl FnOnce(&mut HashMap<String, Outage>) -> R) -> R {
    let mut guard = EXPIRED.lock().unwrap_or_else(|e| e.into_inner());
    f(guard.get_or_insert_with(HashMap::new))
}

static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);

/// Orders result lines: the pump stamps one per line before it spawns the task that reads it,
/// and tasks run in any order.
pub(crate) fn next_seq() -> u64 {
    SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
}

/// A spawn that finds the account flagged (set before a restart) takes it back into the
/// in-memory set, so the first good turn can clear the flag on disk and the first failure raises
/// the card.
pub(super) fn remember_if_expired(account: &Account) {
    if account.harness.as_ref().is_some_and(|c| c.login_expired) {
        with_expired(|m| {
            m.entry(account.id.clone()).or_default();
        });
    }
}

fn login_expired_card(display: String, sub_id: Option<String>) -> RaisedCard {
    RaisedCard {
        kind: LOGIN_EXPIRED_KIND,
        display_session_id: display,
        sub_id,
        header: "Google sign-in".to_string(),
        question: "Your Google sign-in has expired, so this chat could not answer. Run `agy` in a terminal, \
                   sign in with your Google account, then send your message again."
            .to_string(),
        options: vec![CardOption::new(GOT_IT, "This note goes away once a chat gets an answer.")],
        domain: None,
    }
}

/// Whether [`on_result_line`] has anything to do with `line`: it names the expired-login text, or
/// the account is one a failure flagged. Lets the pump skip the task for every Claude result line.
pub(crate) fn interested(account_id: &str, line: &str) -> bool {
    line.contains(crate::harness::shim::AUTH_REQUIRED_TEXT) || with_expired(|m| m.contains_key(account_id))
}

/// Reads one `result` line of a Google chat's shim (`line` is the raw line): an expired login
/// flags the account and raises the card once; a good turn clears both. Anything else does
/// nothing. `good_turn` is the pump's verdict that this line ended a live turn that was neither
/// interrupted nor refused.
pub(crate) async fn on_result_line(state: &Arc<DaemonState>, account_id: &str, session_id: &str, line: &str, good_turn: bool, seq: u64) {
    if line.contains(crate::harness::shim::AUTH_REQUIRED_TEXT) && crate::harness::shim::is_login_expired_result(line) {
        on_login_expired(state, account_id, session_id, seq).await;
    } else if good_turn && is_success(line) {
        on_good_turn(state, account_id, seq).await;
    }
}

fn is_success(line: &str) -> bool {
    serde_json::from_str::<serde_json::Value>(line).ok().and_then(|v| v.get("is_error").and_then(|e| e.as_bool())) == Some(false)
}

async fn on_login_expired(state: &Arc<DaemonState>, account_id: &str, session_id: &str, seq: u64) {
    // The flag first: it is what a restart remembers.
    if let Err(e) = crate::accounts::harness::set_login_expired(account_id, true) {
        log::warn!("harness: could not flag {account_id} as signed out: {e}");
    }
    // Decided under one lock so two chats failing together raise one card.
    let owed = with_expired(|m| {
        let slot = m.entry(account_id.to_string()).or_default();
        slot.failed_at = slot.failed_at.max(seq);
        !std::mem::replace(&mut slot.raised, true)
    });
    if !owed {
        return;
    }
    let (display, sub_id) = card_home(state, session_id, None);
    match raise_card(state, login_expired_card(display, sub_id)).await {
        Ok(handle) => {
            let card_id = handle.card_id.clone();
            // A good turn that landed while the card was being raised already ended this outage.
            let still_out = with_expired(|m| match m.get_mut(account_id) {
                Some(slot) => {
                    slot.card = Some(card_id.clone());
                    true
                }
                None => false,
            });
            if still_out {
                handle.on_answer(|_| async {});
            } else {
                withdraw_card(state, &card_id).await;
            }
        }
        Err(e) => {
            log::warn!("harness: sign-in card for {account_id} not raised: {e}");
            // Still owed: the next failure tries again.
            with_expired(|m| {
                if let Some(slot) = m.get_mut(account_id) {
                    slot.raised = false;
                }
            });
        }
    }
}

async fn on_good_turn(state: &Arc<DaemonState>, account_id: &str, seq: u64) {
    // A good turn stamped before the newest failure says nothing about the login now.
    let taken = with_expired(|m| match m.get(account_id) {
        Some(slot) if slot.failed_at > seq => None,
        Some(_) => m.remove(account_id),
        None => None,
    });
    let Some(outage) = taken else { return };
    if let Some(card_id) = outage.card {
        withdraw_card(state, &card_id).await;
    }
    if let Err(e) = crate::accounts::harness::set_login_expired(account_id, false) {
        log::warn!("harness: could not clear the signed-out flag of {account_id}: {e}");
    }
}

#[cfg(test)]
#[path = "harness_cards_tests.rs"]
mod tests;
