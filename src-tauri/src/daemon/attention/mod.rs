//! The attention queue: one ordered list of everything that waits on Joe, across
//! every project, read from the daemon's own data (docs/design/jarvis-dashboard/plan.md
//! section 3; docs/architecture/attention-queue.md).
//!
//! The Feed (`src/shared/chat/dashboard/`) stays the page's own derive of one chat's
//! transcript. This module mirrors the part of it the daemon can see (a sub's cards,
//! open prompts, drafts, fired reminders, a sub that stopped) so the dashboard, modes and
//! voice read one list instead of each re-deriving it. Nothing is persisted: the queue is
//! rebuilt from its sources on every read.
//!
//! `build` is pure over candidates and the order Joe set; `sources` derives candidates
//! from stored records without touching the daemon; `gather` reads the live daemon; `rpc`
//! registers the read. What the daemon cannot see is `GAPS`.

mod gather;
pub mod rpc;
mod sources;
#[cfg(test)]
mod tests;

use crate::types::AttentionConfig;
use serde::Serialize;

pub use gather::queue_now;
pub use rpc::register_attention;

/// What a queue item asks of Joe, in the order plan.md section 3 ranks them (`rank_group`).
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq, ts_rs::TS)]
#[serde(rename_all = "snake_case")]
#[ts(export_to = "../../src/types/ipc.generated.ts")]
pub enum AttentionKind {
    /// A question card (a bigger question or a rating).
    Question,
    /// A tiny yes/no card.
    YesNo,
    /// A tool-permission card.
    Permission,
    /// A secret request.
    Secret,
    /// A blocker that is Joe's to read, a finish whose work did not land, a sub that stopped.
    Stuck,
    /// Something only Joe can do (`do_this`, a finish that names his move).
    OnlyYou,
    /// A draft to send.
    Draft,
    /// A fired reminder.
    Reminder,
}

impl AttentionKind {
    /// The rank group: question, yes/no, permission and secret share the first one (a card
    /// open on the screen), then stuck, only-you, draft, reminder.
    fn rank_group(self) -> u8 {
        match self {
            Self::Question | Self::YesNo | Self::Permission | Self::Secret => 0,
            Self::Stuck => 1,
            Self::OnlyYou => 2,
            Self::Draft => 3,
            Self::Reminder => 4,
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::Question => "question",
            Self::YesNo => "yes/no",
            Self::Permission => "permission",
            Self::Secret => "secret",
            Self::Stuck => "stuck on you",
            Self::OnlyYou => "only you",
            Self::Draft => "draft",
            Self::Reminder => "reminder",
        }
    }
}

/// Where an item's data lives, so a consumer can open the real card.
#[derive(Serialize, Clone, Debug, PartialEq, Eq, ts_rs::TS)]
#[ts(export_to = "../../src/types/ipc.generated.ts")]
pub struct SourceRef {
    /// `card` (a sub's card in the main chat's log), `prompt` (an open question, permission or secret
    /// card), `draft`, `reminder` or `stopped` (a sub that ended its turn with no finish).
    pub source: String,
    /// The card, prompt, draft or reminder id; a stopped sub's session id.
    pub id: String,
}

/// An item before it is ranked: one Feed topic of one chat that waits on Joe.
#[derive(Clone, Debug, PartialEq)]
pub struct Candidate {
    /// The chat whose window shows the card (a sub's card shows in its main chat).
    pub chat_id: String,
    pub project_id: String,
    /// The Feed's topic key (`ticket:`, `job:`, `sub:`, `draft:`, `tiny:`, `reminder:`), so the Feed's one card per
    /// topic is one item here.
    pub topic: String,
    pub kind: AttentionKind,
    /// When the thing began waiting (Unix ms); the age is read from it.
    pub at_ms: i64,
    pub title: String,
    pub text: String,
    /// The sub or person that wrote it, when it is not the chat itself.
    pub writer: Option<String>,
    pub source: SourceRef,
}

#[derive(Serialize, Clone, Debug, PartialEq, ts_rs::TS)]
#[ts(export_to = "../../src/types/ipc.generated.ts")]
pub struct AttentionItem {
    /// `<chat id>/<topic>`: stable while the card stands, the same one the Feed's card keeps.
    pub id: String,
    pub chat_id: String,
    pub project_id: String,
    pub topic: String,
    pub kind: AttentionKind,
    #[ts(type = "number")]
    pub at_ms: i64,
    /// How long it has waited, in ms, as of the read.
    #[ts(type = "number")]
    pub age_ms: i64,
    pub title: String,
    pub text: String,
    pub writer: Option<String>,
    pub source: SourceRef,
    /// 1-based place in the queue.
    pub rank: u32,
    /// Plain words for why it sits there ("focus project, question, waited 14m").
    pub rank_reason: String,
    /// The project is Joe's pinned focus.
    pub focus: bool,
}

#[derive(Serialize, Clone, Debug, PartialEq, ts_rs::TS)]
#[ts(export_to = "../../src/types/ipc.generated.ts")]
pub struct AttentionQueue {
    pub items: Vec<AttentionItem>,
    /// Joe set neither a project order nor a focus pin, so the queue ordered by kind then age only.
    pub no_order_set: bool,
    #[ts(type = "number")]
    pub generated_ms: i64,
    /// What the daemon cannot see yet (`GAPS`), so a consumer never reads this list as complete.
    pub gaps: Vec<String>,
}

/// What the daemon cannot see, in plain words. The same list is in docs/architecture/attention-queue.md.
pub const GAPS: &[&str] = &[
    "a chat's own send_message cards (blocker, do_this, report with a move for you) live only in its transcript",
    "a question typed as plain text, and a chat that reads as stuck on you only from its words",
    "a sub that kept working after its blocker (a tool call later than the card) still reads as stuck",
    "a blocker of a sub that is queued behind another sub reads as stuck, where the page calls it waiting",
    "a checklist ticked to the end, and a chat's report that folds into a sub's ticket card",
    "rodge's Gmail drafts, and any chat that runs on a paired machine",
    "a sub whose main chat has ended is not read (the page lists only live chats)",
    "a sub's stopped state is an approximation of the page's (idle over a minute, under a day, no word)",
];

fn age_words(ms: i64) -> String {
    let s = (ms.max(0) / 1000) as u64;
    match s {
        0..=59 => format!("{s}s"),
        60..=3599 => format!("{}m", s / 60),
        3600..=86_399 => format!("{}h", s / 3600),
        _ => format!("{}d", s / 86_400),
    }
}

/// Orders candidates by plan.md section 3 (without the urgent step, which is a no-op until Joe sets a
/// rule): focus pin, project order, kind, age (longest waiting first), then topic key so equal items never swap.
/// Two candidates for one chat and topic are one item: the newer wins, as the Feed's card head does.
pub fn build(mut cands: Vec<Candidate>, cfg: &AttentionConfig, now_ms: i64) -> AttentionQueue {
    // Newest first; at the same time the more urgent kind, then the card id, so the kept one never depends on read order.
    cands.sort_by(|a, b| b.at_ms.cmp(&a.at_ms).then_with(|| a.kind.rank_group().cmp(&b.kind.rank_group())).then_with(|| a.source.id.cmp(&b.source.id)));
    let mut seen = std::collections::HashSet::new();
    cands.retain(|c| seen.insert((c.chat_id.clone(), c.topic.clone())));

    let project_pos = |id: &str| cfg.project_order.iter().position(|p| p == id);
    let focused = |id: &str| cfg.focus_project.as_deref() == Some(id) && !id.is_empty();
    cands.sort_by(|a, b| {
        let key = |c: &Candidate| (!focused(&c.project_id), project_pos(&c.project_id).unwrap_or(usize::MAX), c.kind.rank_group(), c.at_ms);
        key(a).cmp(&key(b)).then_with(|| a.topic.cmp(&b.topic)).then_with(|| a.chat_id.cmp(&b.chat_id))
    });

    let items = cands
        .into_iter()
        .enumerate()
        .map(|(i, c)| {
            let focus = focused(&c.project_id);
            let pos = project_pos(&c.project_id);
            let mut why: Vec<String> = Vec::new();
            if focus {
                why.push("focus project".into());
            } else if let Some(p) = pos {
                why.push(format!("project {}", p + 1));
            }
            why.push(c.kind.label().into());
            let age = now_ms.saturating_sub(c.at_ms).max(0);
            why.push(format!("waited {}", age_words(age)));
            AttentionItem {
                id: format!("{}/{}", c.chat_id, c.topic),
                chat_id: c.chat_id,
                project_id: c.project_id,
                topic: c.topic,
                kind: c.kind,
                at_ms: c.at_ms,
                age_ms: age,
                title: c.title,
                text: c.text,
                writer: c.writer,
                source: c.source,
                rank: (i + 1) as u32,
                rank_reason: why.join(", "),
                focus,
            }
        })
        .collect();
    AttentionQueue {
        items,
        no_order_set: cfg.project_order.is_empty() && cfg.focus_project.is_none(),
        generated_ms: now_ms,
        gaps: GAPS.iter().map(|s| s.to_string()).collect(),
    }
}
