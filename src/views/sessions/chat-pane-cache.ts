// LRU of fully-rendered chat panes. A retained chat keeps its ChatRenderer
// alive and subscribed plus the `.session-messages` element it rendered into,
// so re-selecting it is an element swap - not the replay + re-highlight +
// fade-in rebuild that, rather than the JSONL read, was the switch latency.

import type { ChatRenderer } from "../../shared/chat/chat-renderer";
import { sessionEvents } from "../../shared/chat/event-store";

/** Hot chats kept warm; each costs a live renderer + a detached DOM tree. */
const CAPACITY = 5;

/** Parked-event count past which draining costs more than a cold reload, so
 *  the retained pane is dropped instead. */
const MAX_PARKED_EVENTS = 300;

export interface RetainedChat {
  renderer: ChatRenderer;
  /** The `.session-messages` element `renderer` owns and renders into. */
  messagesEl: HTMLElement;
  /** The Jarvis chat, Joe's home screen: never evicted and never parked, so going back to it
   *  never waits on a reload or a drain (Joe, 2026-12-28, the memory is accepted). */
  pinned?: boolean;
}

// Insertion-ordered, and every hit re-inserts, so the first key is always the
// least-recently-used one.
const retained = new Map<string, RetainedChat>();

/** The retained pane for `sessionId`, marked most-recently-used. Null on miss,
 *  when it parked so many events that a cold reload is cheaper, or when its
 *  history never loaded (a /respawn successor opened before its transcript
 *  existed, todo 1122) - only a cold reload can learn its older history. */
export function takeRetainedChat(sessionId: string): RetainedChat | null {
  const hit = retained.get(sessionId);
  if (!hit) return null;
  if (hit.renderer.parkedEventCount > MAX_PARKED_EVENTS || sessionEvents.historyLoadFailed(sessionId)) {
    dropRetainedChat(sessionId);
    return null;
  }
  retained.delete(sessionId);
  retained.set(sessionId, hit);
  return hit;
}

export function isRetainedRenderer(renderer: ChatRenderer): boolean {
  for (const entry of retained.values()) {
    if (entry.renderer === renderer) return true;
  }
  return false;
}

export function retainChat(sessionId: string, renderer: ChatRenderer, messagesEl: HTMLElement, opts: { pinned?: boolean } = {}): void {
  retained.delete(sessionId);
  retained.set(sessionId, { renderer, messagesEl, pinned: opts.pinned === true });
  // A pinned chat does not count against the cap and is never the one dropped.
  for (;;) {
    const unpinned = [...retained].filter(([, e]) => !e.pinned);
    if (unpinned.length <= CAPACITY) break;
    dropRetainedChat(unpinned[0]![0]);
  }
}

/** Park live rendering for a chat leaving the screen. A pinned chat keeps rendering
 *  off-screen, so its return has nothing to drain. */
export function backgroundRetainedChat(sessionId: string): void {
  const hit = retained.get(sessionId);
  if (!hit || hit.pinned) return;
  hit.renderer.pauseLiveRender();
}

/** Told when a retained transcript is let go, so what was kept for it (the parked Jarvis
 *  dashboard, chat-dashboard.ts) does not outlive it. */
const droppedListeners = new Set<(renderer: ChatRenderer) => void>();

export function onRetainedChatDropped(fn: (renderer: ChatRenderer) => void): () => void {
  droppedListeners.add(fn);
  return () => droppedListeners.delete(fn);
}

export function dropRetainedChat(sessionId: string): void {
  const hit = retained.get(sessionId);
  if (!hit) return;
  retained.delete(sessionId);
  hit.renderer.detach();
  hit.messagesEl.remove();
  for (const fn of droppedListeners) fn(hit.renderer);
}

/** Follow a session id change (pending placeholder -> real id, takeover).
 *  Carries the renderer's live subscription across via swapSubscription -
 *  without this the renderer stays bound to `oldId` in the event store and
 *  every future event for `newId` silently never reaches it. */
export async function rekeyRetainedChat(oldId: string, newId: string): Promise<void> {
  const hit = retained.get(oldId);
  if (!hit) return;
  dropRetainedChat(newId);
  // hit stays under oldId across this await so isRetainedRenderer keeps
  // seeing it as retained mid-swap - delete+reinsert only happen back-to-back
  // once the await settles, never straddling it.
  await hit.renderer.swapSubscription(newId);
  retained.delete(oldId);
  retained.set(newId, hit);
}

export function dropAllRetainedChats(): void {
  for (const id of [...retained.keys()]) dropRetainedChat(id);
}

/** Test seam: ids currently held, least-recently-used first. */
export function retainedChatIds(): string[] {
  return [...retained.keys()];
}
