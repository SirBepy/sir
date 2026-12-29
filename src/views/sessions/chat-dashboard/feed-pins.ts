// Pins and mutes on the Feed's cards (PLAN-topic-cards.md round 7, frames v12-menu.png and
// muted-cleared-feed.png). The topic model sorts a pinned card first and hides a muted topic's news
// (topic-model.ts); this file draws what that means: the PINNED header over the pinned cards, the pink pin
// and the grey bell on a card, and the slide with which a pinned card (and the cards it passes) change
// places. Pure string builders plus one small FLIP helper, so feed-card.ts only calls.

import { escapeHtml } from "../../../shared/escape-html";
import { prefersReducedMotion } from "../../../shared/reduced-motion";
import type { FeedRow } from "../../../shared/chat/dashboard/feed-model";
import { dayLabel } from "../../../shared/chat/dashboard/feed-model";

/** The key of the PINNED header in the list. It shares the day dividers' `day:` namespace, so the
 *  draw holds and removes it like one, and no real day label can equal it ("Today", "Dec 8"). */
export const PINNED_KEY = "day:Pinned";

/** The list item that heads the pinned cards. */
export function pinnedHeaderHtml(): string {
  return `<div class="fd-item" data-fd-item="${PINNED_KEY}" role="presentation"><div class="fd-day fd-day-pin"><i class="ph-fill ph-push-pin" aria-hidden="true"></i>Pinned</div></div>`;
}

/** The key of the "Needs you" header over the Jarvis Feed's asks. Same `day:` namespace as the dividers, so the draw holds and
 *  removes it like one. */
export const ASKS_KEY = "day:Needs you";

/** The list item that heads the cards waiting on Joe. They sort above the news by need, not by time, so no day label could be true of them. */
export function asksHeaderHtml(): string {
  return `<div class="fd-item" data-fd-item="${ASKS_KEY}" role="presentation"><div class="fd-day"><span class="fd-day-t">Needs you</span></div></div>`;
}

/** The list item of a day divider. Its quiet Clear takes the day's cards (a day with none to clear draws no button). */
export function dayHeaderHtml(label: string, canClear = false): string {
  const clear = canClear
    ? `<button type="button" class="fd-day-clear" data-act="fd-day" data-day="${escapeHtml(label)}" title="Clear every card of this day that is not pinned (Ctrl+Z brings them back)" aria-label="Clear ${escapeHtml(label)}">Clear</button>`
    : "";
  return `<div class="fd-item" data-fd-item="day:${escapeHtml(label)}" role="presentation"><div class="fd-day"><span class="fd-day-t">${escapeHtml(label)}</span>${clear}</div></div>`;
}

/** Whether the unpinned cards get day dividers. Pinned cards have their own header, so a day header must
 *  name what is under it: with a pinned section above, the others are labelled even when they share a day. */
export function daysShown(rows: readonly FeedRow[], now: number): boolean {
  const rest = rows.filter((r) => !r.pinned && !r.inAsks);
  if (rest.length > 0 && rest.length < rows.length) return true;
  return new Set(rest.filter((r) => r.at > 0).map((r) => dayLabel(r.at, now))).size > 1;
}

/** The small marks a card carries before its time: a pink pin when pinned, a grey bell when muted. */
export function pinMarksHtml(row: Pick<FeedRow, "pinned" | "muted">): string {
  return (row.pinned ? `<i class="ph-fill ph-push-pin fd-pin" title="Pinned" aria-label="Pinned"></i>` : "")
    + (row.muted ? `<i class="ph ph-bell-slash fd-muted" title="Muted: only a question or a blocker comes through" aria-label="Muted"></i>` : "");
}

/** Which cards are pinned, in order: the draw compares it to know a pin changed the list's order. */
export function pinSignature(rows: readonly FeedRow[]): string {
  return rows.filter((r) => r.pinned).map((r) => r.key).join("\n");
}

/** Each standing item's top, before the draw changes the list. */
export function captureTops(list: HTMLElement): Map<HTMLElement, number> {
  const tops = new Map<HTMLElement, number>();
  for (const el of Array.from(list.children) as HTMLElement[]) {
    if (!el.classList.contains("is-leaving")) tops.set(el, el.getBoundingClientRect().top);
  }
  return tops;
}

const FLIP_MS = 260;
const EASE = "cubic-bezier(0.22, 1, 0.36, 1)";

/** After the draw: every item that changed place slides from where it was, so a pinned card travels to the
 *  top and the cards it passes make room instead of jumping. Items that arrived or left are not moved here. */
export function playFlip(list: HTMLElement, before: ReadonlyMap<HTMLElement, number>): void {
  if (prefersReducedMotion()) return;
  for (const [el, top] of before) {
    if (!el.isConnected || el.classList.contains("is-leaving") || el.parentElement !== list) continue;
    const moved = top - el.getBoundingClientRect().top;
    if (Math.abs(moved) < 1 || typeof el.animate !== "function") continue;
    el.animate([{ translate: `0 ${moved}px` }, { translate: "0 0" }], { duration: FLIP_MS, easing: EASE });
  }
}
