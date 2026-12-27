// The slice of a chat's cached events an open draws. The event store keeps
// every live event a chat ever received, so a reopen of a busy chat (a main
// chat with many subs reporting in) handed the renderer thousands of events
// to replay: 1,643 took 9.7s and 27.9s to draw on 2026-12-27. An open draws
// only the newest page, the size a cold open's first history page is capped
// at, and the rest is drawn by the paginator on scroll-up, the way a cold
// open's older pages are.

import type { ChatEvent } from "../../types/ipc.generated";

/** Same cap as MAX_PAGE_EVENTS in src-tauri/src/chat/history_page.rs, which
 *  is sized for a ~300ms first paint. */
export const OPEN_WINDOW_EVENTS = 200;

export interface OpenWindow {
  /** Cached events above the drawn window, oldest first. */
  older: ChatEvent[];
  /** The events to draw, oldest first. */
  newest: ChatEvent[];
}

/** Splits off the newest page of `events`. The cut lands on a turn's opening
 *  user message when one sits within half a page above the plain cut, so
 *  turns stay whole; otherwise on the next assistant message below it, so a
 *  tool call never loses its result; otherwise on the plain cut. */
export function splitNewestPage(events: readonly ChatEvent[], size = OPEN_WINDOW_EVENTS): OpenWindow {
  if (events.length <= size) return { older: [], newest: [...events] };
  const plain = events.length - size;
  let cut = -1;
  for (let i = plain; i >= Math.max(1, plain - Math.floor(size / 2)); i--) {
    if (events[i]!.type === "user_message") { cut = i; break; }
  }
  if (cut < 0) {
    // Bounded, so a long tool-only tail still draws at least half a page.
    for (let i = plain; i <= plain + Math.floor(size / 2); i++) {
      const t = events[i]!.type;
      if (t === "assistant_message" || t === "user_message") { cut = i; break; }
    }
  }
  if (cut <= 0) cut = plain;
  return { older: events.slice(0, cut), newest: events.slice(cut) };
}
