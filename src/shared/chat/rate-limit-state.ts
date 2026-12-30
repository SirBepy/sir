// The rate-limit predicate on its own, with no DOM or navigation imports: the chat-state readers (chat-status-class.ts,
// reached by node-env unit tests through the hover card) need it without loading the banner, which needs a window.

import type { Instance } from "../../types/ipc.generated";

/** Live predicate for "is this session's account currently blocked by a
 * usage-limit rejection". Purely time-derived (no clear-event): a session
 * born already-exhausted carries the same fields, and the state expires on
 * its own once `now` passes `resets_at`. Shared by every consumer that used
 * to read the old `rateLimitBanner.interruptedSet`. */
export function isBlocked(i: Instance): boolean {
  return i.rate_limited_resets_at != null && Number(i.rate_limited_resets_at) * 1000 > Date.now();
}
