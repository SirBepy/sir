// Clear all (PLAN-topic-cards.md round 7, frame muted-cleared-feed.png): the one bulk button of the Feed
// header. It clears every card that is not pinned and not still being checked, as ONE undo batch: the
// daemon keeps the batch id with each cleared topic (`gone`, reason `cleared_all`), so Ctrl+Z and the
// toast bring back exactly those cards and no other. Pure helpers; feed-card.ts owns the marks.

import { dayLabel, type FeedRow } from "../../../shared/chat/dashboard/feed-model";
import { markKeysOf } from "../../../shared/chat/dashboard/topic-feed";
import { showToast } from "../../../shared/toast";

/** The cards a Clear all takes: not pinned (a pin says keep), not one being checked (it has no dismiss), not a
 *  History line, and not a put-aside new-chat draft (its x deletes the draft, which a bulk clear must never do, and
 *  clearing it to History would leave the draft stored with no way back to it). */
export function clearableCards(rows: readonly FeedRow[]): FeedRow[] {
  return rows.filter((r) => !r.live && !r.pinned && !r.reason && !r.parkedDraft);
}

/** The cards a day's Clear takes, by the day header they sit under. It walks the rows the way the list draws its headers
 *  (feed-html.ts `listItems`): a pinned card is under the PINNED header, and a card with no time stays under the day above it. */
export function clearableByDay(rows: readonly FeedRow[], now: number): Map<string, FeedRow[]> {
  const days = new Map<string, FeedRow[]>();
  let day = "";
  for (const r of rows) {
    if (r.pinned || r.inAsks) continue;
    if (r.at > 0) day = dayLabel(r.at, now);
    if (!day || !clearableCards([r]).length) continue;
    days.set(day, [...(days.get(day) ?? []), r]);
  }
  return days;
}

/** What one Clear all wrote: the cards it took and the batch that undoes them. */
export interface ClearBatch {
  id: string;
  /** The cards' own keys (a topic key; a stored legacy card's own key). */
  cards: string[];
  /** The topics that carry the `gone` mark. A stored legacy card has none and is only dismissed. */
  topics: string[];
  /** The messages whose `dismissed` mark was written beside it. */
  messages: string[];
}

let counter = 0;

/** A batch id no other Clear all shares: the time and a counter (two within a millisecond differ). */
export function newBatchId(now = Date.now()): string {
  counter = (counter + 1) % 1_000_000;
  return `clear-${now.toString(36)}-${counter.toString(36)}`;
}

export function batchOf(cards: readonly FeedRow[], id = newBatchId()): ClearBatch {
  return {
    id,
    cards: cards.map((r) => r.key),
    topics: cards.filter((r) => !r.sources).map((r) => r.key),
    messages: cards.flatMap((r) => [...markKeysOf(r)]),
  };
}

/** The toast's words: the click is a tap on a phone, and the key only exists with a keyboard. */
export function clearedText(count: number, touch: boolean): string {
  const noun = count === 1 ? "card" : "cards";
  return touch ? `Cleared ${count} ${noun}. Tap to undo.` : `Cleared ${count} ${noun}. Click to undo, or press Ctrl+Z.`;
}

/** Whether the pointer is a finger (the toast then says tap, and offers no key). */
export function touchOnly(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia("(hover: none)").matches;
}

/** The undo toast of a Clear all, held a little longer than a plain one: the cards left on one click and
 *  Joe needs time to see what went. Returns the function that closes it (an undo by Ctrl+Z closes it too). */
export function showClearedToast(count: number, undo: () => void): () => void {
  return showToast(clearedText(count, touchOnly()), { onClick: undo, ttlMs: 8000 });
}
