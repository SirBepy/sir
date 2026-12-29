// The Feed's rows as living topic cards (PLAN-topic-cards.md, round 3): the topic model's cards
// (topic-model.ts) turned back into the `FeedRow`s the Feed zone draws. A card's `key` is its topic
// key, so a new message on the topic rewrites the same node instead of building another; the keys
// Joe's marks are stored under stay the messages' own (`memberKeys`), so every old dismissed or
// restored key still means what it meant. Pure: no DOM, no daemon.
//
// `topicCards` is the one flag. It is a code constant, not a setting: nothing about it is worth
// keeping across a restart, and the tests flip it through `setTopicCards`.

import { NO_MARKS, buildFeed, type FeedMarks, type FeedRow, type FeedState } from "./feed-model";
import { HISTORY_MAX } from "./history-lines";
import { buildTopics, type TopicCard, type TopicCandidate, type TopicMarks } from "./topic-model";

let enabled = true;

/** Whether the Feed draws topic cards (true) or one row per message folded by turn (false). */
export function topicCardsOn(): boolean {
  return enabled;
}

/** Test seam: null puts the default back. */
export function setTopicCards(on: boolean | null): void {
  enabled = on ?? true;
}

/** The marks the card of `row` is stored under: its messages' keys, or its own key for a row that is no topic card. */
export function markKeysOf(row: Pick<FeedRow, "key" | "memberKeys">): readonly string[] {
  return row.memberKeys ?? [row.key];
}

function cardRow(card: TopicCard, asksFirst: boolean): FeedRow {
  const live = card.members.length > 0;
  return {
    ...(asksFirst && live && card.needsJoe && !card.pinned ? { inAsks: true } : {}),
    ...card.head,
    key: card.key,
    headKey: card.head.key,
    topicKind: card.topicKind,
    // A card in History carries every message it stands for: restoring it brings them all back.
    memberKeys: (live ? card.members : card.rows).map((m) => m.key),
    members: live ? card.members : [],
    live: card.live,
    reason: card.reason,
    pinned: card.pinned,
    muted: card.muted,
    faded: card.fade,
    ...(card.steps ? { checklist: card.steps } : {}),
  };
}

/** What `buildFeed` returns, as cards: one row per topic, and the History tab's lines capped at `HISTORY_MAX`. */
export function topicFeedState(cands: readonly TopicCandidate[], marks: FeedMarks | TopicMarks): FeedState {
  const topics = buildTopics(cands, marks);
  const asksFirst = !!(marks as TopicMarks).asksFirst;
  return { live: topics.feed.map((c) => cardRow(c, asksFirst)), hidden: topics.history.map((c) => cardRow(c, false)).slice(0, HISTORY_MAX) };
}

/** The Feed's state for the chat: the message rows every reader of the derive knows (the counts, the tests of the rules), and, while
 *  the flag is on, the same messages as topic cards in `cards`, which is what the Feed zone draws. */
export function feedStateOf(cands: readonly TopicCandidate[], marks: FeedMarks | undefined): FeedState {
  const state = buildFeed(cands, marks);
  return topicCardsOn() ? { ...state, cards: topicFeedState(cands, marks ?? NO_MARKS) } : state;
}

/** What the Feed zone draws: the topic cards when the derive made them, else the message rows. */
export function drawnState(state: FeedState): FeedState {
  return state.cards ?? state;
}
