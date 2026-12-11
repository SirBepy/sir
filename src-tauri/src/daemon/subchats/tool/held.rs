use super::*;

pub(super) fn is_live_busy(state: &DaemonState, sub_id: &str) -> bool {
    state.registry.get(sub_id).is_some_and(|i| i.busy) && state.sessions.contains_key(sub_id)
}

/// Puts `text` in the sub's held queue, where it reaches the running turn at its
/// next step (`hooks_server::nudge`). Returns the held item id.
pub(in super::super) fn hold(state: &Arc<DaemonState>, sub_id: &str, text: &str) -> u64 {
    hold_plain(state, sub_id, text)
}

/// [`hold`] for text that has a line in the sub's held file: delivering the item
/// then settles the line.
pub(super) fn hold_linked(state: &Arc<DaemonState>, sub_id: &str, text: &str, entry: &str) -> u64 {
    let id = hold_plain(state, sub_id, text);
    followup::link(sub_id, id, entry);
    id
}

/// Puts `text` in the sub's held queue with no file behind it.
pub(in super::super) fn hold_plain(state: &Arc<DaemonState>, sub_id: &str, text: &str) -> u64 {
    // Held by the main chat or the daemon: Joe's own words reach a sub's queue through the
    // draft store, never through here. Delivery (`nudge`) must not count this as his message.
    super::super::joe_log::mark_not_joe(sub_id, text);
    super::super::joe_unlock::disown(sub_id, text);
    let (id, _) = state.draft_store.add_held(sub_id, vec![ContentBlock::Text { text: text.to_string() }]);
    crate::daemon::methods::drafts::sync_held_count(state, sub_id);
    id
}

/// Holds `text` for a busy sub (line `entry` of its held file) and starts the loop
/// that delivers it once the sub is idle. Without a runtime the text stays held
/// and the next boot's [`followup::restore`] picks it up.
pub(in super::super) fn hold_and_flush<F, Fut>(state: &Arc<DaemonState>, sub_id: &str, text: &str, entry: &str, resume: F)
where
    F: Fn(String, String) -> Fut + Clone + Send + Sync + 'static,
    Fut: Future<Output = Result<(), ContinueError>> + Send + 'static,
{
    let item = hold_linked(state, sub_id, text, entry);
    if tokio::runtime::Handle::try_current().is_ok() {
        let (state, id) = (state.clone(), sub_id.to_string());
        tokio::spawn(async move {
            flush_when_idle(&state, &id, item, HOLD_POLL, resume).await;
        });
    }
}

/// Takes a held item back out and sends it, once the sub is idle. The mid-turn
/// hook drains a text item at the sub's next tool batch, but a turn that ends
/// without another batch would strand it, and nothing flushes a hidden sub's
/// held queue the way an open chat window flushes its own. `remove_held`
/// returning `Some` is what settles who owns the item, so the hook, a window
/// and this loop can race without sending it twice. True when this loop sent it.
///
/// There is no deadline: the text was reported to Joe as passed on, so it waits
/// as long as the sub lives. If the sub ends first, the text goes to a card in the
/// main chat ([`followup::raise_undelivered`]) instead of vanishing.
pub(crate) async fn flush_when_idle<F, Fut>(
    state: &Arc<DaemonState>,
    sub_id: &str,
    mut item_id: u64,
    poll: Duration,
    resume: F,
) -> bool
where
    F: Fn(String, String) -> Fut,
    Fut: Future<Output = Result<(), ContinueError>>,
{
    loop {
        let held = state.draft_store.get(sub_id).held;
        let Some(item) = held.iter().find(|h| h.id == item_id) else {
            // The mid-turn hook delivered it, a window took it, or Joe cleared
            // it: not this loop's to send any more.
            followup::settle(sub_id, item_id);
            return false;
        };
        let blocks = item.blocks.clone();
        let text = text_of(&blocks);
        if sub_is_gone(state, sub_id) {
            if state.draft_store.remove_held(sub_id, item_id).is_some() {
                crate::daemon::methods::drafts::sync_held_count(state, sub_id);
                // Only text Joe sent has a line on disk. A daemon's own note held for
                // the same sub (the writer slot is free) is not his, and a sub that
                // ended has no use for it.
                let entry = followup::entry_of(sub_id, item_id);
                followup::forget_link(sub_id, item_id);
                if !entry.is_empty() && followup::claim_entry(sub_id, &entry) {
                    followup::raise_undelivered(state, sub_id, &[text]).await;
                }
            }
            return false;
        }
        if is_live_busy(state, sub_id) {
            tokio::time::sleep(poll).await;
            continue;
        }
        let entry = followup::entry_of(sub_id, item_id);
        if state.draft_store.remove_held(sub_id, item_id).is_none() {
            return false;
        }
        crate::daemon::methods::drafts::sync_held_count(state, sub_id);
        // Images become `<file:..>` mentions here, once: the re-held text below then keeps them.
        let text = delivery_text(sub_id, &blocks);
        state.notifier.publish(
            "held_messages_delivered",
            json!({ "session_id": sub_id, "ids": [item_id], "blocks": blocks }),
        );
        match resume(sub_id.to_string(), text.clone()).await {
            Ok(()) => {
                followup::forget_link(sub_id, item_id);
                followup::settle_entry(sub_id, &entry);
                return true;
            }
            Err(ContinueError::Busy(_)) => {
                // Went busy between the check and the send: hold it again, and
                // look again after a beat rather than straight away.
                followup::forget_link(sub_id, item_id);
                item_id = hold_linked(state, sub_id, &text, &entry);
                tokio::time::sleep(poll).await;
            }
            // `CopyGone` is as final as an end: held again, the text would sit unsent for good.
            Err(ContinueError::Ended(_) | ContinueError::NotFound(_) | ContinueError::CopyGone(_)) => {
                followup::forget_link(sub_id, item_id);
                if followup::claim_entry(sub_id, &entry) {
                    followup::raise_undelivered(state, sub_id, &[text]).await;
                }
                return false;
            }
            Err(ContinueError::NotASub(_)) => {
                // Moved to the sidebar: it is an ordinary chat now, and its own
                // window flushes a held message.
                followup::forget_link(sub_id, item_id);
                followup::settle_entry(sub_id, &entry);
                hold(state, sub_id, &text);
                return false;
            }
            Err(e) => {
                log::warn!("subchats: could not send a held message to {sub_id}: {e}; it is back in the queue");
                followup::forget_link(sub_id, item_id);
                hold_linked(state, sub_id, &text, &entry);
                return false;
            }
        }
    }
}

/// What is sent to the sub for held `blocks`: their text, then one `<file:PATH>`
/// mention per image. A `claude` child takes text only, so this is how a composer
/// hands it a pasted image too (the file lands where `paste_image` puts it). An image
/// that cannot be written is left out rather than failing the whole message.
pub(in super::super) fn delivery_text(sub_id: &str, blocks: &[ContentBlock]) -> String {
    let mut parts = Vec::new();
    for b in blocks {
        match b {
            ContentBlock::Text { text } => parts.push(text.clone()),
            ContentBlock::Image { mime, data } => {
                let written = crate::settings::paths::data_dir()
                    .map_err(|e| e.to_string())
                    .and_then(|root| crate::ipc::chat::attachments::write_attachment(&root, sub_id, data, mime));
                match written {
                    Ok(path) => parts.push(format!("<file:{}>", path.to_string_lossy())),
                    Err(e) => log::warn!("subchats: an image in a held message for {sub_id} was not delivered: {e}"),
                }
            }
        }
    }
    // An image-only message whose image could not be written must not resume the sub with
    // nothing at all.
    if parts.is_empty() && !blocks.is_empty() {
        parts.push("(An attachment was sent here but could not be delivered.)".to_string());
    }
    parts.join("\n")
}

pub(super) fn text_of(blocks: &[ContentBlock]) -> String {
    blocks
        .iter()
        .filter_map(|b| match b {
            ContentBlock::Text { text } => Some(text.as_str()),
            ContentBlock::Image { .. } => None,
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// The sub's row is gone or ended: nothing will ever take the text.
pub(in super::super) fn sub_is_gone(state: &DaemonState, sub_id: &str) -> bool {
    state.registry.get(sub_id).is_none_or(|i| i.ended_at.is_some() || i.end_reason.is_some())
}
