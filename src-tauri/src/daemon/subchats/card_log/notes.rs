//! A sub's `do_this` and `correction` cards: the two kinds that ask something of Joe or take
//! back an earlier claim, so they must reach the main chat's Feed like a blocker does.

use super::*;

/// What a sub's `do_this` or `correction` message carries into the main chat.
#[derive(Clone, Debug, Default)]
pub struct NoteCard {
    /// [`KIND_DO_THIS`] or [`KIND_CORRECTION`].
    pub kind: String,
    pub text: String,
    pub verdict: String,
    pub tone: Option<String>,
    pub points: Vec<String>,
    /// `do_this` only: the paste-ready payload.
    pub copy: Option<String>,
    /// `correction` only: the earlier claim being corrected.
    pub was: Option<String>,
}

/// Draws a sub's `do_this` or `correction` into its main chat: the id its card goes by in this
/// turn's send list, which a later `update_message` finds it with. A visiting sub's card is not
/// carried to its home (the host-to-home card wire knows only blocker, answer and rating), so
/// it stays in the sub, as every kind did before this one.
pub fn send_note(state: &Arc<DaemonState>, sub_id: &str, card: NoteCard) -> Option<String> {
    if crate::daemon::subchats::is_visiting(sub_id) {
        return None;
    }
    let root = crate::settings::paths::data_dir().ok()?;
    let parent = state.registry.get(sub_id)?.subchat_of.clone()?;
    on_note_in(&root, state, &parent, sub_id, card).map(|e| e.id)
}

pub(crate) fn on_note_in(root: &Path, state: &Arc<DaemonState>, parent: &str, sub_id: &str, card: NoteCard) -> Option<CardEntry> {
    let inst = state.registry.get(sub_id)?;
    let kind = if card.kind == KIND_CORRECTION { KIND_CORRECTION } else { KIND_DO_THIS };
    let mut entry = CardEntry {
        id: format!("{kind}-{}", uuid::Uuid::new_v4()),
        ts: now_ms(),
        parent_id: parent.to_string(),
        kind: kind.into(),
        sub_id: Some(sub_id.to_string()),
        sub_name: Some(sub_name(&inst)),
        model: Some(inst.model.clone()).filter(|m| !m.is_empty()),
        effort: Some(inst.effort.clone()).filter(|e| !e.is_empty()),
        verdict: card.verdict,
        tone: card.tone,
        text: card.text,
        points: card.points,
        copy: card.copy.filter(|c| !c.trim().is_empty()),
        was: card.was.filter(|w| !w.trim().is_empty()),
        ..CardEntry::default()
    };
    store_and_announce(state, root, &mut entry).then_some(entry)
}
