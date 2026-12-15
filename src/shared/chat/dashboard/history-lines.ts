// The History tab's lines (PLAN-topic-cards.md round 5, frames h1-tabs.png and q5-hist.png): every
// topic Joe cleared or a rule cleared, as one quiet line. Pure, so a unit test reads the rules without a
// document. Which topics are in History is the topic model's work (topic-model.ts); this says how many a
// page shows, in what order, and whose icon is coloured.

import type { FeedRow } from "./feed-model";

/** Lines the tab draws first, and each later page adds when the end of the list nears (or "Show more" is pressed). A chat
 *  keeps up to HISTORY_MAX cleared topics, so drawing them all at once on every derive was most of the tab's cost. */
export const HISTORY_PAGE = 10;

/** How many cleared topics the Feed keeps for the tab: a way back, not an archive. */
export const HISTORY_MAX = 200;

/** Only an answered and a pinned line are coloured (teal and pink); every other icon stays grey. */
export type HistoryMark = "answered" | "pinned" | "quiet";

/** The reasons that say Joe answered: his own reply, or the daemon's `answered` mark. */
const ANSWERED: ReadonlySet<string> = new Set(["Answered", "You replied"]);

export function isAnswered(row: Pick<FeedRow, "reason">): boolean {
  return row.reason !== null && ANSWERED.has(row.reason);
}

/** A line's colour: pinned outranks answered, because a pin is something Joe set by hand. */
export function historyMarkOf(row: Pick<FeedRow, "reason" | "pinned">): HistoryMark {
  if (row.pinned) return "pinned";
  return isAnswered(row) ? "answered" : "quiet";
}

/** Newest first, whatever the topic model's own order: the tab groups by day, and a pinned line sits
 *  in its day (its pink icon says it is pinned) rather than breaking the dates. */
export function historyOrder(rows: readonly FeedRow[]): FeedRow[] {
  return [...rows].sort((a, b) => (b.at - a.at) || (b.order - a.order));
}

/** The lines shown of `total`, and how many the next "Show more" adds. `pages` counts the pages asked for. */
export function historyWindow(total: number, pages: number): { shown: number; more: number } {
  const shown = Math.min(total, Math.max(1, pages) * HISTORY_PAGE);
  return { shown, more: Math.min(HISTORY_PAGE, total - shown) };
}
