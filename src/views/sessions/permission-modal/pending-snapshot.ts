// One `list_pending_prompts` source for the phone. The prompt feed (remote-prompt-poll.ts, driven from index.ts) already
// reads the daemon's pending set on every stream open and on its 3.5 s fallback timer; the Feed's tiny yes/no cards
// (chat-dashboard/tiny-source.ts) need the same list, because the daemon publishes no frame for a tiny question. Before
// this, the two read it apart, about 30 requests a minute with a chat open, so the phone's radio never rested
// (.for_bepy/phone-heat/diagnosis.md). The feed now hands every snapshot it reads to the listeners here, and a listener
// that needs a fresh one asks the feed to read (`requestPendingSnapshot`) instead of reading itself.
//
// The desktop registers no feed (its prompts come from the Rust poll as Tauri events), so `pendingFeedActive()` stays
// false there and the tiny cards keep their own read over the local pipe.

type Listener = (prompts: unknown) => void;

const listeners = new Set<Listener>();
let reader: (() => void) | null = null;
let last: unknown = undefined;
let asked = 0;
let applied = 0;

/** The prompt feed reads the pending set for everyone; `read` makes it read now. */
export function registerPendingFeed(read: () => void): void {
  reader = read;
}

/** True once a feed reads the pending set for this page (the phone). */
export function pendingFeedActive(): boolean {
  return reader !== null;
}

/** Asks the feed for a fresh snapshot; it lands through the listeners. */
export function requestPendingSnapshot(): void {
  reader?.();
}

/** The newest snapshot read so far, or undefined before the first. */
export function lastPendingSnapshot(): unknown {
  return last;
}

/** Called with every snapshot the feed reads, newest last. Returns the unsubscribe. */
export function onPendingSnapshot(cb: Listener): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** Wraps the feed's own read: the answer is handed to every listener, unless a read asked for later already answered
 *  (a slow link answers out of order, and an older list would put back a card a newer one had just removed). */
export async function readSharedPending(read: () => Promise<unknown>): Promise<unknown> {
  const mine = ++asked;
  const prompts = await read();
  if (mine > applied) {
    applied = mine;
    last = prompts;
    for (const cb of [...listeners]) {
      try {
        cb(prompts);
      } catch (e) {
        console.warn("[pending-snapshot] a listener failed:", e);
      }
    }
  }
  return prompts;
}

/** Test seam: forgets the feed, the listeners and the last snapshot. */
export function resetPendingSnapshotForTests(): void {
  listeners.clear();
  reader = null;
  last = undefined;
  asked = 0;
  applied = 0;
}
