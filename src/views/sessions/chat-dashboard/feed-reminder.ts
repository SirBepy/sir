// The reminder card's two buttons (PLAN-topic-cards.md round 13): Done clears the card, Snooze brings it back later. Pure string
// builder; feed-card.ts owns the behaviour (the card leaves at once, Ctrl+Z brings it back) and reminder-source.ts tells the daemon.
// The buttons are the tiny yes/no's (feed-yesno.css), so the two cards that wait on Joe share one look.

import type { FeedRow } from "../../../shared/chat/dashboard/feed-model";
import "./feed-yesno.css";
import "./feed-reminder.css";

/** How long Snooze waits: one hour, the daemon's own default (daemon/reminders/rpc.rs), so the button names no number the daemon does not hold. */
export const SNOOZE_WORDS = "Snooze 1 hour";

/** Done and Snooze under the text. A cleared card, or one in History, has none. */
export function reminderHtml(row: FeedRow): string {
  if (!row.reminder || row.reminder.done || row.reason !== null) return "";
  return `<div class="fd-rem" data-rem>`
    + `<button type="button" class="fd-yn-b is-yes" data-act="fd-rem-done"><i class="ph ph-check"></i>Done</button>`
    + `<button type="button" class="fd-yn-b" data-act="fd-rem-snooze" title="${SNOOZE_WORDS}" aria-label="${SNOOZE_WORDS}"><i class="ph ph-clock-countdown"></i>Snooze</button>`
    + `</div>`;
}
