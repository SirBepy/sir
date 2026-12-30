import { invoke } from "../../shared/ipc";
import { confirmAllDeliveries } from "../../shared/chat/failed-sends";
import { sendAsNewBubble } from "./send-with-failure-recovery";
import { updateFaviconBadge } from "../../shared/favicon-badge";
import type { Instance } from "../../types/ipc.generated";
import {
  isJarvisOrWorker,
  loadUnreadSet,
  saveUnreadSet,
  isSubchat,
} from "./sessions-helpers";
import { state, windowIdOf } from "./state";
import { inPutAwayFamily, readPutAway } from "./put-away";
import { parkedDisplayIds, clearPendingPrompt } from "./permission-modal";
import { setRerenderCallback } from "./sidebar-ctx-menu";
import { markViewed, refreshViewed, setViewedOpenCheck, startViewedHeartbeat, stopViewedHeartbeat } from "./chat-seen";
import { isRemote } from "../../shared/transport";
import { SIDEBAR_RENDERED_EVENT } from "./chats-by-project-model";
import { supersededPredecessors } from "./successor-follow";
import { saveCachedInstances } from "./instances-cache";
import { prefetchRecentChats } from "../../shared/chat/history-prefetch";
import { pruneLiveQuestionProgress } from "./question-progress";
import { perfPhase } from "../../shared/perf";

export function isLive(i: Instance): boolean {
  return !i.ended_at && (i.kind === "interactive" || i.kind === "external" || i.kind === "automated");
}

/**
 * Re-fetch the live session list into `state.sessions`. Returns whether the
 * `list_instances` IPC actually succeeded: on failure the catch below empties
 * `state.sessions` (pre-existing behavior the sidebar render relies on), which
 * is indistinguishable from "everything genuinely ended" to callers that diff
 * the list - the event-store eviction hooks in sessions.ts MUST skip their
 * ended-session diff on a failed refresh or a transient IPC blip would evict
 * every cached background transcript. Existing callers ignore the return.
 */
export async function refreshSessions(background = true): Promise<boolean> {
  // Closed in the catch too; it opens only once the list has arrived, so the IPC wait is not named as work.
  let doneApply = () => {};
  try {
    // A refresh runs on every instances-changed frame and after chat actions:
    // nobody waits on it, so a slow one never raises the phone's "Waiting for
    // your PC" strip. Only the first load of the list passes `false`.
    const listing = invoke<Instance[]>("list_instances", undefined, { background });
    const [all, putAway] = await Promise.all([listing, readPutAway(background, listing)]);
    doneApply = perfPhase("sessions-refresh apply");
    const next = (all || []).filter(isLive);
    // The link answers again, so a message it seemed to swallow may be on the PC.
    // One that is frees its chat's held list, which only a refresh sends.
    void confirmAllDeliveries().then((found) => {
      if (found) void refreshSessions();
    });

    const unread = loadUnreadSet();
    // A put-away chat is not in the list but is not dead either: its unread marks and parked cards
    // wait for the reopen.
    const liveIds = new Set([...next, ...putAway].map(s => s.session_id));

    // GC: prune unread entries for sessions no longer alive
    for (const id of [...unread]) {
      if (!liveIds.has(id)) unread.delete(id);
    }

    // GC: drop parked permission/question prompts for dead sessions (e.g. the
    // chat was closed before the user switched back to answer).
    for (const id of parkedDisplayIds()) {
      if (!liveIds.has(id)) clearPendingPrompt(id);
    }

    // Mark unread for sessions that just finished a busy turn (busy true->false)
    // and are not currently open/selected. A hidden sub is never unread: it has
    // no row to badge, and its result reaches Joe as a card in the main chat.
    for (const s of next) {
      const wasBusy = state.prevBusyMap.get(s.session_id);
      if (wasBusy === true && !s.busy && s.session_id !== windowIdOf(state.selectedId) && !isSubchat(s)) {
        unread.add(s.session_id);
      }
    }

    // Auto-flush held messages for the ACTIVE session whenever it's idle with
    // something staged (unless Claude stopped to ask, in which case the held
    // set waits for the answer). Checked on every refresh rather than only on
    // the busy->false edge: the busy flag (instances-changed) and the chat
    // message stream (which derives questionSessions from the cc-status
    // marker) are separate, independently-lossy channels, so a one-shot edge
    // check can race and permanently strand a held message. onCompletion() is
    // idempotent (no-ops once the held set is empty), so re-checking on every
    // tick — including right after switching back to a chat that finished
    // while it wasn't selected — is safe.
    // `!frozen` matters for a "hold until unfrozen" set: frozen sessions are
    // never busy (the process is torn down), so without this gate the idle
    // check above would fire the moment items are staged instead of waiting
    // for an actual unfreeze.
    const active = next.find(s => s.session_id === state.selectedId);
    // A put-away chat keeps its staged messages until it is reopened: the daemon refuses every send to it
    // (`PUT_AWAY:`), and a background flush clears the set before that answer.
    if (active && !active.busy && !active.frozen && !inPutAwayFamily(active, next) && state.heldMessages?.hasItemsForActive()) {
      const isQuestion = active.awaiting === "question";
      state.heldMessages.onCompletion(active.session_id, isQuestion);
    }

    // Auto-flush held messages for BACKGROUNDED idle sessions too: a message
    // queued in chat A must send the moment A's turn finishes, even while a
    // different chat stays on screen. Same question gate as the active path,
    // evaluated per session; the send needs no mounted pane. A failed one
    // keeps its bubble for Retry only on a link error or with that chat on
    // screen by then (send-with-failure-recovery.ts), else the bubble is
    // rolled back and only a toast says so. flushBackground clears the held
    // set before the async send, so it can't double-fire against the reselect
    // flush in active-session.ts (which no-ops on an empty set).
    for (const s of next) {
      if (s.session_id === state.selectedId || s.busy || s.frozen || inPutAwayFamily(s, next)) continue;
      if (!state.heldMessages?.hasItemsFor(s.session_id)) continue;
      const isQuestion = s.awaiting === "question";
      if (isQuestion && !state.heldMessages.hasAuqAnswerFor(s.session_id)) continue;
      const sid = s.session_id;
      const cwd = s.cwd;
      // The PC sends a hidden sub's queue itself when no page does, so ask it first.
      const pcSendsToo = isSubchat(s);
      void state.heldMessages.flushBackground(sid, async (blocks) => {
        await sendAsNewBubble(sid, String(cwd ?? "."), blocks);
      }, { pcSendsToo });
    }

    // Update prevBusyMap for next call
    state.prevBusyMap = new Map(next.map(s => [s.session_id, s.busy]));

    saveUnreadSet(unread);
    state.sessions = next;
    state.putAway = putAway;
    pruneLiveQuestionProgress([...next, ...putAway].map((s) => s.session_id));
    if (isRemote()) {
      saveCachedInstances(next);
      // Warm the next taps: a chat opens from storage instead of waiting on the tunnel.
      void prefetchRecentChats(next);
    }
    // The badge counts chats the user can open, so subs stay out of it.
    updateFaviconBadge(next.filter((s) => !isSubchat(s)), unread);
    doneApply();
    return true;
  } catch (err) {
    doneApply();
    console.error("[sessions] list_instances failed", err);
    // The phone keeps its last-known list through a tunnel blip instead of
    // blanking it; the next successful refresh replaces it.
    if (!isRemote()) state.sessions = [];
    return false;
  }
}

/** The chats on screen when the view last looked: opening a chat marks it viewed and so does leaving
 *  it (what arrived while Joe was in it was seen). A sub open in its main chat's window marks both.
 *  The marks feed Jarvis's finished subs and the daemon's idle rule (chat-seen.ts). */
let viewedOpen: string[] = [];
let viewedListening = false;
let viewedHidden = false;
/** The router has the Chats screen hidden behind another one (the phone keeps it mounted). */
let sessionsCovered = false;

/** The Chats view is mounted in this window: its teardown leaves no pane behind. */
function chatsViewShown(): boolean {
  return !!document.querySelector(".view-sessions #session-pane");
}

/** Chats went behind another screen, or came back. Behind one, no chat is being read: leaving marks
 *  the chat that was open (what arrived while Joe was in it was seen), and nothing marks or beats
 *  until Chats shows again, which then re-marks the chat on screen like a window showing again. */
export function setSessionsCovered(covered: boolean): void {
  if (covered === sessionsCovered) return;
  sessionsCovered = covered;
  if (covered) {
    if (document.visibilityState !== "hidden" && !viewedHidden) for (const id of viewedOpen) markViewed(id, Date.now(), true);
    stopViewedHeartbeat();
    return;
  }
  viewedHidden = true;
  if (chatsViewShown()) noteViewedChat();
}

function noteViewedChat(): void {
  if (sessionsCovered) return;
  if (!viewedListening) {
    viewedListening = true;
    // Hidden, nothing marks; showing again re-marks the chat on screen, since what landed meanwhile was not seen
    // until now.
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") viewedHidden = true;
      else if (chatsViewShown()) noteViewedChat();
    });
    setViewedOpenCheck((id) => id === state.selectedId || id === windowIdOf(state.selectedId));
  }
  const now = [state.selectedId, windowIdOf(state.selectedId)].filter((id, i, all): id is string => !!id && all.indexOf(id) === i && state.sessions.some((s) => s.session_id === id));
  const hidden = document.visibilityState === "hidden";
  // Leaving a chat marks nothing while the window is hidden or has only just shown again: Joe did not see what arrived meanwhile.
  if (!hidden && !viewedHidden) for (const id of viewedOpen) if (!now.includes(id)) markViewed(id, Date.now(), true);
  // The window showing again re-marks the chats on screen: a mark skipped while hidden is made now.
  for (const id of now) if (!hidden && (!viewedOpen.includes(id) || viewedHidden)) markViewed(id);
  viewedHidden = hidden;
  viewedOpen = now;
  if (now.length > 0) startViewedHeartbeat(() => viewedOpen);
  else stopViewedHeartbeat();
  // Other devices' marks, and ours from before this window opened: a few seconds apart at most.
  refreshViewed(state.sessions.map((s) => s.session_id));
}

/** The chats Joe can open, oldest first: the command palette's order. Jarvis, its workers, a hidden sub and a chat
 *  its successor replaced are not among them. */
function listedChatIds(): string[] {
  const superseded = supersededPredecessors(state.sessions);
  return state.sessions
    .filter((s) => !isJarvisOrWorker(s) && (!isSubchat(s) || s.pinned_to_sidebar === true) && !superseded.has(s.session_id))
    .sort((a, b) => String(a.started_at ?? "").localeCompare(String(b.started_at ?? "")))
    .map((s) => s.session_id);
}

/** The chat list or the open chat changed. Nothing is drawn for it: the view keeps the viewed marks, the palette's
 *  order and the listeners of `SIDEBAR_RENDERED_EVENT` (the chats-by-project popover) up to date. */
export function syncChats(): void {
  setRerenderCallback(syncChats);
  state.sortedSessionIds = listedChatIds();
  noteViewedChat();
  document.dispatchEvent(new Event(SIDEBAR_RENDERED_EVENT));
}
