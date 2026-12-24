//! `siblings tell_main`: a sub hands Joe's message to its main chat. Joe 2026-12-23: "if i
//! tell one subchat 'do all these things' it should be able to detect 'i should tell the
//! main chat about this'" (pc-2033). Everything feels like one chat: an ask bigger than the
//! sub's own job reaches the chat that queues the work, and Joe never relays it.
//!
//! The sub only picks the target. It writes no text: the words are what the daemon took as
//! Joe's own (`joe_unlock`, the same proof `pass` and a sibling spawn use), copied
//! unchanged, so a model's paraphrase cannot change what he asked and a sub cannot put its
//! own words in his mouth. A sub is otherwise refused any post to its main chat
//! (`parent_post_refusal`: a sub must not wake its parent by itself), so this is the one
//! carve-out and it carries Joe's words only.
//!
//! Delivery is the project channel's direct message plus the wake every peer post gets, so
//! a busy main chat reads it at its next idle and a put-away one takes none. The channel
//! caps one message, so a long ask travels as consecutive messages that read as the one
//! text when joined.

use super::{joe_unlock, siblings};
use crate::daemon::state::DaemonState;
use serde_json::{json, Value};
use std::sync::Arc;

/// What `joe_unlock::claim_pass` counts the main chat as, so one message of Joe's reaches
/// it once whichever siblings it also went to.
const MAIN_TARGET: &str = "(main chat)";

/// Characters of Joe's words per channel message, under the channel's own cap
/// (`repo_channel::MAX_TEXT_LEN`) so none is cut.
const CHUNK: usize = 1800;

/// Most pieces one delivery may have. The channel keeps 50 messages per project and a
/// first read shows only the newest 15, so a longer text could lose its start unseen.
const MAX_PIECES: usize = 8;

const TOO_LONG: &str = "Joe's message is too long to hand over whole (the channel would cut its start). Nothing was sent. Tell Joe in one line that it is long and ask him to send the main chat the part for it directly; do not shorten or retype it.";

const ALREADY_TOLD: &str = "Your main chat already has this message of Joe's from you.";

/// Said to the sub with the result: what it does next.
const TOLD_NOTE: &str = "Joe's message went word for word, and your main chat was woken with it: it queues the work. Do not retype it or send it again. Tell Joe in one line that you passed it to the main chat, then carry on with your own job.";

fn refusal(why: impl Into<String>) -> Value {
    json!({"ok": false, "error": why.into()})
}

/// The words as consecutive pieces no longer than [`CHUNK`] characters, so that joining
/// them gives the text back exactly.
fn pieces(words: &str) -> Vec<String> {
    let chars: Vec<char> = words.chars().collect();
    chars.chunks(CHUNK).map(|c| c.iter().collect()).collect()
}

/// The message that opens the delivery. Fixed text built from the name the daemon shows
/// for the sub, no byte a sub wrote.
fn header(from: &str, parts: usize, card: bool) -> String {
    let follow = if parts == 1 {
        "Joe's words follow in the next message".to_string()
    } else {
        format!("Joe's words follow in the next {parts} messages from this sub, one text when joined in order")
    };
    let card_note = if card { format!(" {}", joe_unlock::CARD_NOTE) } else { String::new() };
    format!(
        "Joe typed this to the sub \"{from}\", not to you. The sub judged that it asks for work beyond its own job, and the app copied it unchanged and woke you with it; the sub wrote none of it. {follow}. Queue what it asks for (spawn_chat, run_plan) the way you would had Joe typed it to you, and take anything for the sub's own job as that sub's.{card_note}"
    )
}

/// `siblings tell_main`: gives Joe's message, word for word, to the caller's main chat.
pub(crate) fn tell_main(state: &Arc<DaemonState>, caller_id: &str) -> Value {
    let Some(caller) = state.registry.get(caller_id).filter(super::is_sub) else { return refusal(siblings::NOT_A_SUB) };
    let main = match super::sibling_spawn::main_chat_of(state, &caller) {
        Ok(m) => m,
        Err(e) => return refusal(e),
    };
    if super::put_away::is_gated(state, &main) {
        return refusal(super::put_away::refusal(&main));
    }
    let Some(main_row) = state.registry.get(&main) else { return refusal("your main chat is gone") };
    let ticket = match joe_unlock::claim_pass(caller_id, MAIN_TARGET) {
        Ok(t) => t,
        Err(e) if e == joe_unlock::ALREADY_PASSED => return refusal(ALREADY_TOLD),
        Err(e) => return refusal(e),
    };
    let parts = pieces(&ticket.words);
    if parts.len() > MAX_PIECES {
        joe_unlock::unclaim_pass(caller_id, MAIN_TARGET, &ticket);
        return refusal(TOO_LONG);
    }
    let from = super::wake::short_and_shown(&super::tool::label(&caller), caller_id).1;
    let author = crate::daemon::methods::channel::display_name(state, caller_id);
    // The sub's own main chat is the right chat for this by construction, so the generic
    // "check you are the right chat" first-contact line would only talk it out of the ask.
    crate::daemon::repo_channel_wake::note_met(&main, caller_id);
    let mut texts = vec![header(&from, parts.len(), ticket.card)];
    texts.extend(parts);
    for text in &texts {
        let msg = crate::sessions::repo_channel::post(&main_row.project_id, caller_id, &author, text, Some(&main));
        crate::daemon::repo_channel_wake::enqueue(state, &main, caller_id, msg.text);
    }
    if tokio::runtime::Handle::try_current().is_ok() {
        crate::daemon::repo_channel_wake::spawn_drain(state, &main);
    }
    log::info!("subchats: sub {caller_id} passed Joe's message to its main chat {main} ({} messages)", texts.len());
    json!({"ok": true, "told": super::wake::short_and_shown(&super::tool::label(&main_row), &main).1, "note": TOLD_NOTE})
}

#[cfg(test)]
#[path = "tell_main_tests.rs"]
mod tests;
