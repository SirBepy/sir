//! A holder that sits idle lets go of the writer slot (pc-2018).
//!
//! [`Slot::heal`] drops a holder only when its row is gone, ended or finished. A sub
//! that is alive but does nothing (no turn running, no card open, never woken again)
//! kept the slot for ever and every writer queued behind it waited with it. The
//! minute tick ([`sweep`]) now times every holder's idle stretch, and a holder seen idle
//! for [`IDLE_HOLDER_MINUTES`] in a row lets go once a sub waits behind it and the next starts, as
//! it does when a holder waits on Joe with its work committed.
//!
//! A holder with edits it has not committed is never released: a second writer in the
//! tree beside half-written files is what the slot prevents. The main chat is told
//! once instead (fixed words, ids and a plain name only), and `subchat end` or a
//! message to the sub is its way out. A holder that is mid-turn, running a background
//! task, waiting on a card, being started or put away never counts as idle.

use super::*;
use chrono::{DateTime, Utc};

/// How long a holder must be seen idle, tick after tick, before it lets go.
pub(crate) const IDLE_HOLDER_MINUTES: i64 = 10;

struct Mark {
    /// When this holder was first seen idle in the current stretch.
    since: DateTime<Utc>,
    /// Whether the main chat was told it is idle with uncommitted edits.
    noticed: bool,
}

/// holder id -> its idle stretch. Process-wide like [`TABLE`], and only ever read for
/// holders the calling registry knows.
static MARKS: Mutex<BTreeMap<String, Mark>> = Mutex::new(BTreeMap::new());

fn marks() -> std::sync::MutexGuard<'static, BTreeMap<String, Mark>> {
    MARKS.lock().unwrap_or_else(|p| p.into_inner())
}

/// What a settled holder came to.
#[derive(Debug, PartialEq)]
pub(crate) enum Settled {
    /// It let go of the slot and the next sub starts.
    Released,
    /// It has uncommitted edits: it keeps the slot and the main chat is told (once).
    Kept { told: bool },
}

/// Whether a holder has nothing running that the slot is for. A holder whose launch
/// recipe is still held and that is not being started is one the slot was granted to
/// and that never ran (no session, no turn): it holds the slot for nothing, so it counts.
fn is_idle(state: &DaemonState, id: &str) -> bool {
    let Some(inst) = state.registry.get(id) else { return false };
    alive(state, id) && !inst.busy && !inst.local_task_running && !held::launching(id) && !super::super::pause::held_back(state, id)
}

/// The holders to settle now: idle for [`IDLE_HOLDER_MINUTES`] in a row, in a slot where
/// a sub that could start is waiting. Also keeps the idle stretches.
pub(crate) fn due(state: &DaemonState, now: DateTime<Utc>) -> Vec<String> {
    // Idle holders of every slot, waiter or not: the stretch is how long the holder has been
    // idle, so it runs from the moment it went idle, not from the moment someone queued.
    let mut idle_now = Vec::new();
    let mut holders = Vec::new();
    let mut waited_on = Vec::new();
    {
        let table = table();
        for slot in table.values() {
            let Some(h) = slot.holder.as_deref() else { continue };
            holders.push(h.to_string());
            if is_idle(state, h) {
                idle_now.push(h.to_string());
                if slot.queue.iter().any(|e| alive(state, &e.sub_id) && !super::super::pause::held_back(state, &e.sub_id)) {
                    waited_on.push(h.to_string());
                }
            }
        }
    }
    let mut marks = marks();
    // A holder that is busy again, or no longer holds a slot, forgets its mark. A holder this
    // registry does not know keeps it while it holds: another registry in the process owns it.
    marks.retain(|id, _| idle_now.contains(id) || (state.registry.get(id).is_none() && holders.contains(id)));
    let limit = chrono::Duration::minutes(IDLE_HOLDER_MINUTES);
    idle_now
        .into_iter()
        .filter(|id| now - marks.entry(id.clone()).or_insert(Mark { since: now, noticed: false }).since >= limit)
        .filter(|id| waited_on.contains(id))
        .collect()
}

/// How many subs wait for the slot `holder` holds.
fn waiting_behind(holder: &str) -> usize {
    table().values().find(|s| s.holder.as_deref() == Some(holder)).map_or(0, |s| s.queue.len())
}

/// The text the main chat gets for a holder kept for its uncommitted edits. Fixed words,
/// the sub's id and a plain name, and the count: nothing the sub wrote.
pub(crate) fn kept_notice(name: &str, sub_id: &str, waiting: usize) -> String {
    let (short, shown) = super::super::wake::short_and_shown(name, sub_id);
    let who = if waiting == 1 { "1 sub waits".to_string() } else { format!("{waiting} subs wait") };
    format!(
        "Sub \"{shown}\" (id {short}) has sat idle for {IDLE_HOLDER_MINUTES} minutes holding this project's writer slot with edits it has not committed, and {who} for the slot. The app left it holding the slot so no second sub edits beside half-written files. Tell it to commit with the subchat tool (action send, sub \"{shown}\"): ending it would free the slot beside those files. The next queued sub starts when it lets go."
    )
}

/// Lets an idle holder go, or keeps it for its uncommitted edits. `dirty` is the answer
/// of the git check, so this part needs no repository.
pub(crate) fn settle(state: &Arc<DaemonState>, holder: &str, dirty: bool) -> Settled {
    if !dirty {
        marks().remove(holder);
        log::info!("subchats: sub {holder} sat idle for {IDLE_HOLDER_MINUTES} minutes holding the writer slot, releasing it");
        release(state, holder);
        // A holder that never started keeps its recipe: it goes to the back of the line and
        // starts when its turn comes, instead of holding the slot while it runs nothing.
        if held::is_held(holder) {
            requeue_one(state, holder);
        }
        return Settled::Released;
    }
    Settled::Kept { told: tell_main_once(state, holder, kept_notice) }
}

/// Tells the holder's main chat `text(name, holder, waiting)` once per idle stretch. Marked as told
/// only once a main chat is there to hear it; true when this call told it.
fn tell_main_once(state: &Arc<DaemonState>, holder: &str, text: fn(&str, &str, usize) -> String) -> bool {
    let main = super::super::family::main_of(state, holder);
    let first = main.is_some() && marks().get_mut(holder).is_some_and(|m| !std::mem::replace(&mut m.noticed, true));
    if let (true, Some(main)) = (first, main) {
        let name = super::super::decisions::sub_name(state, holder);
        super::super::wake::wake_main_chat(state, &main, text(&name, holder, waiting_behind(holder)));
    }
    first
}

/// The text for a holder kept because its transcript cannot be read, so its edits cannot be seen.
pub(crate) fn unreadable_notice(name: &str, sub_id: &str, waiting: usize) -> String {
    let (short, shown) = super::super::wake::short_and_shown(name, sub_id);
    let who = if waiting == 1 { "1 sub waits".to_string() } else { format!("{waiting} subs wait") };
    format!(
        "Sub \"{shown}\" (id {short}) has sat idle for {IDLE_HOLDER_MINUTES} minutes holding this project's writer slot, and {who} for the slot. The app cannot read its transcript, so it cannot tell whether it has edits it has not committed, and left it holding the slot. Ask it with the subchat tool (action send, sub \"{shown}\") to commit or finish; ending it is Joe's, from its card, since `subchat end` refuses a holder whose edits cannot be seen."
    )
}

/// The tick's pass: settles every due holder. A holder with a card open is waiting on
/// Joe, which `on_waiting_on_joe` handles, so its stretch is dropped.
pub(crate) async fn sweep(state: &Arc<DaemonState>, now: DateTime<Utc>) {
    for holder in due(state, now) {
        if crate::daemon::lifecycle::has_open_prompt(state, &holder).await {
            marks().remove(&holder);
            continue;
        }
        let Some(cwd) = state.registry.get(&holder).map(|i| i.cwd.clone()) else { continue };
        // A holder that ran has a transcript; one that cannot be read keeps the slot, since
        // its edits cannot be seen. A holder that never ran has none and nothing to lose.
        let dirty = match crate::context_status::resolve_transcript(&state.registry, &holder) {
            // A git read that panicked is not a clean tree: the holder keeps the slot.
            Some(t) => match tokio::task::spawn_blocking(move || super::super::git::own_uncommitted(&t, &cwd)).await {
                Ok(files) => files,
                Err(_) => continue,
            },
            None if held::is_held(&holder) => Vec::new(),
            None => {
                // Kept, but not silently: the main chat is the only one who can unblock the line.
                tell_main_once(state, &holder, unreadable_notice);
                continue;
            }
        };
        // The awaits above gave the holder time to start working: let go only if it is still idle.
        if !is_idle(state, &holder) || crate::daemon::lifecycle::has_open_prompt(state, &holder).await {
            marks().remove(&holder);
            continue;
        }
        settle(state, &holder, !dirty.is_empty());
    }
}

#[cfg(test)]
mod tests;
