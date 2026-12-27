// The slice of a chat's cached events an open draws. The event store keeps
// every live event a chat ever received, so a reopen of a busy chat (a main
// chat with many subs reporting in) handed the renderer thousands of events
// to replay: 1,643 took 9.7s and 27.9s to draw on 2026-12-27. An open draws
// only the newest page, the size a cold open's first history page is capped
// at, and the rest is drawn by the paginator on scroll-up, the way a cold
// open's older pages are.

import type { ChatEvent } from "../../types/ipc.generated";
import type { CumulativeUsage, SessionMeta } from "./chat-renderer";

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

/** The session meta and cumulative usage the held events add up to, by the same
 *  rules the replay applies per event (chat-event-handler-lifecycle.ts): a
 *  session start restarts the meta, every usage line adds to both. A load seeds
 *  the renderer with these before it replays the drawn window, so the cost chip,
 *  /cost and the model cover every cached event, not only the newest page, and a
 *  reload of the same events counts each line once. */
export function heldTotals(events: readonly ChatEvent[]): { meta: SessionMeta; cumulative: CumulativeUsage } {
  let meta: SessionMeta = { model: null, inputTokens: 0, hasThinking: false, totalCostUsd: 0, hasUsage: false };
  const cumulative: CumulativeUsage = { input: 0, output: 0, cacheCreate: 0, cacheRead: 0, turns: 0, costUsd: 0 };
  for (const ev of events) {
    if (ev.type === "session_started") {
      meta = { model: ev.model || null, inputTokens: 0, hasThinking: false, totalCostUsd: 0, hasUsage: false };
    } else if (ev.type === "turn_usage") {
      meta.inputTokens = Number(ev.input_tokens) + Number(ev.cache_creation_input_tokens) + Number(ev.cache_read_input_tokens);
      meta.totalCostUsd += ev.total_cost_usd;
      meta.hasUsage = true;
      if (ev.has_thinking) meta.hasThinking = true;
      if (ev.model) meta.model = ev.model;
      cumulative.input += Number(ev.input_tokens) || 0;
      cumulative.output += Number(ev.output_tokens) || 0;
      cumulative.cacheCreate += Number(ev.cache_creation_input_tokens) || 0;
      cumulative.cacheRead += Number(ev.cache_read_input_tokens) || 0;
      cumulative.costUsd += Number(ev.total_cost_usd) || 0;
      cumulative.turns += 1;
    }
  }
  return { meta, cumulative };
}
