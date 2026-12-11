// A Feed card is seen when Joe opened or tapped it, never by being on screen (PLAN-topic-cards.md,
// round 6, Joe 2026-12-11). The mark is the daemon's `seen` verb, keyed by the card's topic key; the
// topic model decides what fades (topic-model.ts `fade`: seen after the card's latest change, and
// nothing on it needs Joe). This file only decides when a click is worth a write.

import type { FeedRow } from "../../../shared/chat/dashboard/feed-model";

/** Whether opening or tapping `row` should write a seen mark: a card in History is a record and
 *  has no fade, and a card already seen after its latest change has nothing to add. */
export function needsSeenMark(row: Pick<FeedRow, "key" | "at" | "reason" | "sources">, seen: Readonly<Record<string, number>>): boolean {
  if (row.reason || row.sources) return false;
  const at = Object.prototype.hasOwnProperty.call(seen, row.key) ? Number(seen[row.key]) || 0 : -1;
  return at < row.at || at < 0;
}
