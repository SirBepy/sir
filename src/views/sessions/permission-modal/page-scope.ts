/**
 * The project page narrows the Jarvis window's question cards to the project's own (Joe, 2026-12-30: "when I am in a
 * project, I do not want to see questions from other projects"). gating.ts holds the rule (`inPageScope`); this file
 * supplies the project's chat ids and re-applies the rule when the page opens, changes or closes: a card of another
 * project steps off the screen (with its draft, back to its slot) and the page's own next card comes up, and leaving the
 * page brings the cards the page held back.
 */

import { loadHiddenSessions } from "../sessions-helpers";
import { scopeOf } from "../chat-dashboard/project-scope-source";
import { isRemote } from "../../../shared/transport";
import { state } from "../state";
import { PROJECT_PAGE_EVENT } from "../project-page-event";
import { currentPageScope, getSelectedSessionId, inPageScope, isJarvisChat, peekPendingPrompt, savePendingPromptDraft, setPageScopeSource } from "./gating";
import { dismissQuestionCard, getActiveCardAsker, getActiveCardId, hasAnyCardUp, snapshotActiveCardDraft } from "./question-state";
import { rehydrateAndReplay, replayPendingPrompt, rerenderSidebar } from "./index";

/** The open project page's chats, or null when there is none (Jarvis's home, any other chat, the phone, which has no page). */
function pageChatIds(): ReadonlySet<string> | null {
  const page = state.projectPage;
  if (!page || isRemote()) return null;
  return scopeOf(page, state.sessions, loadHiddenSessions())?.chatIds ?? null;
}

/** The page changed: put the card now up away if it belongs to another project, then bring up what the new scope offers. */
export function reapplyPageScope(): void {
  const selected = getSelectedSessionId();
  if (!selected || !isJarvisChat(selected)) return;
  const asker = getActiveCardAsker();
  const held = asker ? peekPendingPrompt(asker) : null;
  if (asker && !inPageScope(held?.payload ?? { session_id: asker })) {
    // The card keeps its slot (it is parked while up), so only its half-typed answer needs saving before it goes.
    const draft = snapshotActiveCardDraft(asker);
    if (draft) savePendingPromptDraft(asker, draft);
    dismissQuestionCard(getActiveCardId() ?? undefined);
    rerenderSidebar();
  }
  // A card the page held back is still parked and replays; one lost with its webview comes from the daemon.
  if (!hasAnyCardUp() && !replayPendingPrompt(selected)) void rehydrateAndReplay(selected);
}

let lastScopeSig: string | null = null;

/** The chat list changed: a chat the open page owns can be listed only now (a sub just spawned), and its card was parked as
 *  another project's when it arrived. The scope is re-applied only when the page's chat set really changed, so a plain list
 *  refresh never replays a card. */
export function reapplyPageScopeOnSessions(): void {
  const ids = currentPageScope();
  const sig = ids ? [...ids].sort().join("\n") : null;
  if (sig === lastScopeSig) return;
  const hadPage = lastScopeSig !== null;
  lastScopeSig = sig;
  // Opening or leaving the page fires PROJECT_PAGE_EVENT, which re-applies on its own.
  if (hadPage && sig !== null) reapplyPageScope();
}

export function installPageScope(): void {
  setPageScopeSource(pageChatIds);
  window.addEventListener(PROJECT_PAGE_EVENT, reapplyPageScope);
}
