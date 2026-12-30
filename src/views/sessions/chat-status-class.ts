import type { Instance } from "../../types/ipc.generated";
import { isBlocked } from "../../shared/chat/rate-limit-banner";
import { deriveQuestionSet, loadUnreadSet, statusDotClass } from "./sessions-helpers";
import { pendingPromptSessionIds } from "./permission-modal/gating";
import { state } from "./state";

/** Status class (st-working / st-question / ...) of one chat, from the same sets everywhere a
 *  chat's state is drawn (the open chat's header ring, a chat's card), so they never disagree. */
export function chatStatusClass(sess: Instance): string {
  const unread = loadUnreadSet();
  // A prompt shown for the currently-viewed chat is parked so it survives a
  // switch-away, but its card is already on screen - don't also alarm its own
  // row. Backgrounded chats with parked prompts still badge.
  const attention = pendingPromptSessionIds();
  if (state.selectedId) attention.delete(state.selectedId);
  // Registry-backed only (see deriveQuestionSet): the single source every surface reads.
  const question = deriveQuestionSet(state.sessions);
  // A permission-shaped prompt has no
  // `awaiting==="question"` fallback, so the open chat's own header ring must
  // still see it as "needs input" once `attention` excludes it above.
  for (const id of pendingPromptSessionIds()) question.add(id);
  const rateLimited = new Set(state.sessions.filter(isBlocked).map((s) => s.session_id));
  return statusDotClass(sess, unread, attention, question, rateLimited);
}
