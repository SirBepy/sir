// A question card whose answer already left this window can never be opened again:
// every show path first asks answered-gate.ts, which refuses a prompt that was
// settled here, parked as answered, or answered in the loaded transcript. The
// transcript row of such a card can still read "open" (its answer was folded
// into a different row, or a rebuild from the file lost it), and the dashboard
// then said "Waiting on your answer" over a card a click could not bring up
// (pc-1962, Joe 2026-12-10; a refresh cleared it). The dashboard asks this same
// question, so a card the click would refuse is read as settled, never as waiting.
//
// Only the three sources are repeated here, not answered-gate.ts itself: that
// module imports the permission modal's index, which the dashboard must not pull in.

import { extractAuqAnswerCardId } from "../../../shared/chat/chat-transforms";
import { sessionEvents } from "../../../shared/chat/event-store";
import { isQuestionSettled, peekPendingPrompt } from "../permission-modal/gating";

/** Whether the question `cardId` of chat `sessionId` was answered or skipped from this window, or its answer is in the loaded transcript. */
export function cardAlreadyAnswered(sessionId: string | null, cardId: string): boolean {
  if (isQuestionSettled(cardId)) return true;
  if (!sessionId) return false;
  const parked = peekPendingPrompt(sessionId);
  if (parked?.kind === "question" && parked.payload.id === cardId && parked.answered) return true;
  return sessionEvents.events(sessionId).some((ev) => ev.type === "user_message" && extractAuqAnswerCardId(ev.content) === cardId);
}
