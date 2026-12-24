// Held-message half of cross-surface draft sync: the daemon round trips
// (add/update/remove/clear) plus the local-id -> server-id swap that keeps
// the chip responsive while offline. held-messages.ts owns the local
// Map<sessionId, HeldItem[]> and its persistence; this only talks to the daemon.

import type { ContentBlock } from "../../types/ipc.generated";
import { debounce, type Debounced } from "../debounce";
import { inHeldOrder, pendingHeldWrites } from "../send-lane";
import {
  addHeldMessage, updateHeldMessage, removeHeldMessage, clearHeldMessages, getSessionDrafts,
} from "./session-draft-sync";
import { isPendingSessionId } from "./pending-session-id";

const EDIT_PUSH_DEBOUNCE_MS = 500;

/** Names this page to the daemon's claims: two pages holding one message both
 *  claim it, and the second has to be told the first got it. */
const CLAIMER = `page-${Math.random().toString(36).slice(2)}-${Date.now().toString(36)}`;

export interface HeldClaimItem {
  id: number;
  unsynced?: boolean;
}

export class HeldDraftSync {
  // Per-item debounced `update_held_message` push, keyed by the item's
  // CURRENT id (local until add_held_message resolves, then server-assigned).
  private editPushDebounced = new Map<number, Debounced<[sessionId: string, id: number, blocks: ContentBlock[]]>>();
  // Tracks an in-flight add_held_message round trip so a remove that races it
  // chains onto the resolved server id instead of racing to delete an id the
  // daemon has never heard of (would silently orphan the item server-side).
  private pendingServerIds = new Map<number, Promise<number | null>>();

  // `unsynced` marks an item whose add_held_message failed: the daemon never saw
  // it, so an absence from clear_held_messages' removed_ids says nothing about it.
  // Marked on the item, not by its id: a re-pushed item still carries an old
  // server id, which the daemon (numbering each session's items from 1) can hand
  // to a later item. Saved with the item, or a reload would read it as sent.
  constructor(private persist: () => void) {}

  isPending(id: number): boolean {
    return this.pendingServerIds.has(id);
  }

  /** True when this item's add never reached the daemon (so it cannot have been
   *  injected mid-turn by the daemon's own copy of the list). */
  isUnsynced(item: { unsynced?: boolean }): boolean {
    return item.unsynced === true;
  }

  /** Marks items a claim took off the daemon, so its later snapshots cannot drop them. */
  keepLocal(items: { unsynced?: boolean }[]): void {
    for (const item of items) item.unsynced = true;
    this.persist();
  }

  /** Lifts a `keepLocal` mark when the claim that asked for it took nothing off the daemon. */
  unmark(items: { unsynced?: boolean }[]): void {
    for (const item of items) delete item.unsynced;
    this.persist();
  }

  /** Resolves once every in-flight add_held_message has finished, so a snapshot
   *  requested afterwards already includes those items. */
  async addsSettled(): Promise<void> {
    await Promise.all([...this.pendingServerIds.values()]);
  }

  /** Fetch the daemon's held-items snapshot and hand it to `onResolved`, which
   *  fires from the SAME `.then` as the fetch - no extra hop, so this can't
   *  reorder against stage()'s pendingServerIds swap. Caller reads its own
   *  live item map (not a snapshot passed in here) for the merge. */
  reconcile(sessionId: string, onResolved: (serverItems: { id: number; blocks: ContentBlock[] }[]) => void): Promise<void> {
    if (isPendingSessionId(sessionId)) return Promise.resolve();
    // After this chat's own writes, or a clear still waiting its turn would hand back items already sent.
    const earlier = pendingHeldWrites(sessionId);
    const drafts = earlier ? earlier.then(() => getSessionDrafts(sessionId, true)) : getSessionDrafts(sessionId, true);
    return drafts.then(
      (drafts) => {
        onResolved(drafts.held.map((h) => ({ id: h.id, blocks: h.blocks })));
      },
      (e) => {
        console.warn("[held] reconcile (get_session_drafts) failed:", e);
      },
    );
  }

  /** Push a newly staged item; `onResolved` fires ONLY on success so a failed
   *  add leaves the local id in place as the permanent fallback. */
  add(sessionId: string, item: { id: number; blocks: ContentBlock[]; unsynced?: boolean }, onResolved: (serverId: number) => void): void {
    const localId = item.id;
    // A retry (repushHeld) starts from a clean slate; only a fresh failure re-marks it.
    delete item.unsynced;
    const pending: Promise<number | null> = inHeldOrder(sessionId, () => addHeldMessage(sessionId, item.blocks))
      .then((res) => {
        onResolved(res.id);
        return res.id;
      })
      .catch((e) => {
        console.warn("[held] add_held_message failed (offline?):", e);
        this.keepLocal([item]);
        return null;
      })
      .finally(() => this.pendingServerIds.delete(localId));
    this.pendingServerIds.set(localId, pending);
  }

  /** Drop a staged item. If the add for this id is still in flight, chain
   *  onto its resolved server id instead of racing to delete an id the
   *  daemon never assigned. */
  remove(sessionId: string, id: number): void {
    this.editPushDebounced.get(id)?.cancel();
    this.editPushDebounced.delete(id);
    const doRemove = (serverId: number): void => {
      void removeHeldMessage(sessionId, serverId).catch((e) => console.warn("[held] remove_held_message failed:", e));
    };
    const pending = this.pendingServerIds.get(id);
    if (pending) void pending.then((serverId) => doRemove(serverId ?? id));
    else doRemove(id);
  }

  /** Debounced live-edit push. */
  edit(sessionId: string, id: number, blocks: ContentBlock[]): void {
    this.getEditPush(id)(sessionId, id, blocks);
  }

  flushEdit(id: number): void {
    this.editPushDebounced.get(id)?.flush();
  }

  flushAllEdits(): void {
    for (const d of this.editPushDebounced.values()) d.flush();
  }

  /** Take the daemon's whole held list for `sessionId` in one step and report
   *  which ids it removed (`removed`) and which the mid-turn inject hook had
   *  already handed to Claude (`injected`). Both remove under the same lock, so
   *  an id lands in exactly one of them. An id in neither was never held by
   *  this daemon (it restarted and lost its in-memory list). `injected` is null
   *  from a daemon that only reports `removed_ids`. Awaits every in-flight add
   *  first, so local ids have been swapped for the server ids both lists speak
   *  in. Null when the call fails or `removed_ids` is missing (outcome unknown). */
  async claimAll(sessionId: string, items?: HeldClaimItem[]): Promise<{ removed: number[]; injected: number[] | null } | null> {
    await this.addsSettled();
    this.unreadableClaims.delete(sessionId);
    try {
      const res = await inHeldOrder(sessionId, () => this.callClear(sessionId, items));
      if (!Array.isArray(res?.removed_ids)) {
        // The PC answered, so it may have cleared its list: the caller keeps its marks.
        this.unreadableClaims.add(sessionId);
        return null;
      }
      // An id another page claimed first is sent from there, the same as one the
      // mid-turn inject sent: neither may be sent again from here.
      const injected = Array.isArray(res.injected_ids) ? [...res.injected_ids, ...(res.taken_ids ?? [])] : null;
      return { removed: res.removed_ids, injected };
    } catch (e) {
      console.warn("[held] clear_held_messages (claim) failed:", e);
      return null;
    }
  }

  /** Chats whose last claim got an answer with no `removed_ids`, so what the PC cleared is unknown. */
  private readonly unreadableClaims = new Set<string>();

  /** True once when `sessionId`'s last claim reached the PC but its outcome could not be read. A
   *  mark kept then risks a duplicate send; a mark lifted risks a reload dropping a held message. */
  takeUnreadableClaim(sessionId: string): boolean {
    return this.unreadableClaims.delete(sessionId);
  }

  /** Fire-and-forget: the caller already cleared local state. Queued on this chat's
   *  write lane at once, so a message sent right after goes out behind it. */
  clear(sessionId: string, items?: HeldClaimItem[]): void {
    // Only the adds of these items are waited for, inside the lane: a later add
    // queues behind this clear and could never finish first.
    const own = (items ?? []).map((i) => this.pendingServerIds.get(i.id)).filter((p): p is Promise<number | null> => !!p);
    void inHeldOrder(sessionId, async () => {
      await Promise.all(own);
      return this.callClear(sessionId, items);
    }).catch((e) => console.warn("[held] clear_held_messages failed:", e));
  }

  /** The claim naming the items this page holds, read by their ids NOW: an add that
   *  was in flight has swapped its local id for the daemon's by the time this runs.
   *  An item whose add failed is unknown to the daemon, and its old id may name
   *  another message there, so it is not named. */
  private callClear(sessionId: string, items?: HeldClaimItem[]): ReturnType<typeof clearHeldMessages> {
    if (!items) return clearHeldMessages(sessionId);
    return clearHeldMessages(sessionId, items.filter((i) => !this.isUnsynced(i)).map((i) => i.id), CLAIMER);
  }

  private getEditPush(id: number): Debounced<[sessionId: string, id: number, blocks: ContentBlock[]]> {
    let d = this.editPushDebounced.get(id);
    if (!d) {
      d = debounce((sessionId, itemId, blocks) => {
        void updateHeldMessage(sessionId, itemId, blocks).catch((e) => console.warn("[held] update_held_message failed:", e));
      }, EDIT_PUSH_DEBOUNCE_MS);
      this.editPushDebounced.set(id, d);
    }
    return d;
  }
}
