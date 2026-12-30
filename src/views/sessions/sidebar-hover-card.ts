import type { Instance } from "../../types/ipc.generated";
import { state } from "./state";
import { cwdToProjectName, sessionSubtitle } from "./sessions-helpers";
import { ctxPctOf, ctxStatusCache } from "./session-statusbar-helpers";
import { questionProgressFor } from "./question-progress";
import { buildHoverCardHtml } from "./sidebar-hover-card-html";
import { mainChatInfo, showsSubs } from "./main-chat";
import { tierLabel } from "../../shared/model-name";
import { CLOSES_WHEN_SUBS_FINISH } from "./sidebar-row-visuals";
import { putAwayLine, putAwayMainOf } from "./put-away";
import { mainChatTitle } from "./project-main-chats";
import { scheduledCountFor } from "./scheduled-counts";
import { chatStatusClass } from "./chat-status-class";

// The card of one chat (plan steps or question list, a state line with a timer, the context %),
// shown behind a card header's chat name (permission-modal/from-hover.ts).

function contextPct(sessionId: string): number | null {
  return ctxPctOf(ctxStatusCache.get(sessionId));
}

/** The chat's quiet facts, one line each, only when there is something to say. */
function factsFor(s: Instance, main: ReturnType<typeof mainChatInfo> | null): Array<{ icon: string; text: string }> {
  const out: Array<{ icon: string; text: string }> = [];
  // First: it is the one thing about a put-away chat that changes what Joe can do with it.
  const away = putAwayMainOf(s, state.sessions);
  if (away) out.push({ icon: "ph-pause-circle", text: s.subchat_of ? "Paused with its main chat" : putAwayLine(away, state.sessions) });
  const scheduled = scheduledCountFor(s.session_id);
  if (scheduled) out.push({ icon: "ph-clock-countdown", text: `${scheduled} scheduled` });
  if (s.held_count) out.push({ icon: "ph-paper-plane-tilt", text: `${s.held_count} held` });
  if (s.machine) out.push({ icon: "ph-desktop", text: `On ${s.machine.label}${s.machine.online === false ? " (offline)" : ""}` });
  if (s.autopilot) out.push({ icon: "ph-robot", text: "Autopilot active" });
  if (main?.closesWhenSubsFinish) out.push({ icon: "ph-hourglass-medium", text: CLOSES_WHEN_SUBS_FINISH });
  return out;
}

/** The card of one chat as markup, or null when the chat is gone. Its state and its scheduled and
 *  held lines are read from state, never from a drawn row. */
export function rowCardHtml(sessionId: string): string | null {
  const s = state.sessions.find((x) => x.session_id === sessionId);
  if (!s) return null;
  // Read fresh on every render so the rows track the subs while the card is up.
  const main = showsSubs(sessionId, state.sessions) ? mainChatInfo(s, state.sessions) : null;
  return buildHoverCardHtml({
    subs: main?.hoverRows,
    title: sessionSubtitle(s),
    // A main chat is already titled by its project, so the line under it does not repeat it.
    project: mainChatTitle(s, state.sessions) === null ? cwdToProjectName(String(s.cwd ?? "")) : "",
    tier: tierLabel(s.model, s.effort),
    st: chatStatusClass(s),
    plan: s.progress?.plan,
    question: questionProgressFor(sessionId),
    stateSince: s.progress?.state_since,
    contextPct: contextPct(sessionId),
    now: Date.now(),
    facts: factsFor(s, main),
  });
}
