// The number on the phone's "Needs you" tab: only what waits on Joe (his pick,
// 2026-12-04). Answers and reports in the Feed are not counted.

import { derivePlanQuestions, type DashboardInput, type DashboardState } from "./dashboard-model";
import { isUnseenCleared } from "./feed-model";
import { topicKeyOf } from "./topic-keys";

/** `feedKnown` is false while the chat's dismissed state is still being read: the Feed draws nothing then, and
 *  counting its rows would show Joe a number for cards he already cleared. */
export function waitsOnJoe(state: DashboardState, input: DashboardInput, feedKnown = true): number {
  let n = derivePlanQuestions(input).length + (input.openCard ? 1 : 0);
  for (const zone of state.left) {
    // `live` already leaves out what Joe dismissed; a resolved sub message stays listed but waits on nobody.
    // One card per job: the rows of one topic are one card, so they are one waiting item.
    if (zone.id === "feed") n += !feedKnown ? 0 : new Set(zone.state.live.filter((r) => (r.kind === "blocker" || r.kind === "do_this" || (r.sources !== undefined && r.tone === "danger")) && !isUnseenCleared(r)).map((r) => topicKeyOf(r))).size;
    else if (zone.id === "picks") n += zone.state.unreviewed.length;
  }
  return n;
}
