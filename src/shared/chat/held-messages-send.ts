// The send runs behind "Send now" and the auto-rescue, split out of
// held-messages.ts (pc-1950). They take the daemon's held list (a claim), wait out
// the turn and send, or put the list back when nothing was sent; the controller
// owns the held map and the flush paths and lends them through `HeldSendHost`.

import { awaitsRetry } from "./failed-sends";
import type { ContentBlock } from "../../types/ipc.generated";
import type { HeldDraftSync } from "./held-draft-sync";
import type { HeldAttach, HeldItem } from "./held-messages";

// sendNow()'s post-interrupt poll: cancel_turn no longer force-
// clears busy, so flush() must wait for the real turn-end, not race fresh
// stdin into a still-live child. On timeout the set stays held rather than
// flushing anyway, which would be the same race the wait exists to avoid.
const SEND_NOW_IDLE_POLL_MS = 150;
const SEND_NOW_IDLE_TIMEOUT_MS = 20_000;

/** One `sendNow` in flight. `holdCompletion` makes `onCompletion` wait for it. */
export interface SendRun {
  sid: string;
  holdCompletion: boolean;
  /** The auto-rescue's own run, which only acts on a stalled turn. */
  rescue: boolean;
  /** Items a rename put on this chat's list from the id it was renamed onto. */
  mergedIn: Set<HeldItem>;
  /** Settles when the run has ended; a second `sendNow` waits on it. */
  done: Promise<boolean>;
}

export type HeldFilter = (item: HeldItem) => boolean;

/** What the send runs need from the controller. */
export interface HeldSendHost {
  sync: HeldDraftSync;
  getAttached(): HeldAttach | null;
  /** The session the mounted pane shows now. */
  activeSid(): string | null;
  itemsOf(sid: string): HeldItem[];
  persist(): void;
  renderChip(): void;
  /** Forget a deferred auto-flush and its retry timer, and redraw the list. */
  clearDeferral(): void;
  clearRescue(): void;
  scheduleRescue(sid: string): void;
  dropDelivered(sid: string, isGone: (i: HeldItem) => boolean): void;
  stageFor(sid: string, blocks: ContentBlock[]): boolean;
  onCompletion(sid: string, isQuestion: boolean): void;
  flush(includeDraft: boolean): Promise<void>;
}

export class HeldMessagesSend {
  constructor(private host: HeldSendHost) {}

  async runSendNow(run: SendRun): Promise<boolean> {
    const a = this.host.getAttached();
    if (!a) return false;
    // Manual override supersedes the auto-rescue fuse outright - flush()
    // below would clear it anyway on success, but this also covers the
    // "turn ignored the interrupt" path where flush() never runs.
    this.host.clearRescue();
    // Claim the daemon's held list BEFORE interrupting: the mid-turn inject hook
    // may have already handed an item to the running turn, and cancelling that
    // turn would kill the message it just received.
    const sid = a.sessionId;
    // Until the claim answers, the items are listed but may already be the turn's:
    // a turn end acted on now would send them again, or start a turn this run
    // then interrupts. Its own flush below sends what is left.
    run.holdCompletion = true;
    const { emptied, injected } = await this.claimHeld(sid, run).finally(() => { run.holdCompletion = false; });
    if (injected) {
      // The running turn just received a message, so interrupting would kill
      // it before it acts. Whatever is still held (and the draft) waits for
      // the turn's own end, where onCompletion flushes it.
      if (emptied) this.repushHeld(run.sid, emptied);
      // Switched away during the claim: `a` is the old pane, and the composer, the
      // render and the deferral now belong to the chat on screen.
      if (this.host.activeSid() !== run.sid) return true;
      if (!a.isDraftEmpty()) {
        const draft = a.getDraftBlocks();
        a.clearComposer(true, true);
        if (draft.length > 0) this.host.stageFor(run.sid, draft);
      }
      this.host.clearDeferral();
      a.onChange();
      // The turn may have ended while claimAll awaited: its completion
      // already fired, so nothing else would flush what was just parked.
      if (!a.getIsBusy()) this.host.onCompletion(run.sid, false);
      return true;
    }
    try {
      await a.interrupt();
    } catch {
      /* best-effort: cancel_turn may no-op if the turn already ended */
    }
    if (!(await this.turnEnded(a))) {
      // The child ignored the interrupt. Flushing anyway is the exact race the
      // wait exists to avoid, so the set stays queued and the chip stays up.
      console.warn("[held] send-now: turn still live after interrupt, keeping messages held");
      // The claim emptied the daemon's list; put the still-held items back so
      // the next reconcile does not replace the local set with nothing.
      if (emptied) this.repushHeld(run.sid, emptied);
      return false;
    }
    // Switched away during the wait: flush() would act on the other chat.
    if (this.host.activeSid() !== run.sid) {
      if (emptied) this.repushHeld(run.sid, emptied);
      return false;
    }
    await this.host.flush(true);
    return true;
  }

  /** The fuse's own run. The daemon is asked first and the held list is touched
   *  only once it has interrupted: a refusal comes every fuse for as long as one
   *  tool call runs, and claiming and re-pushing the list each time would double
   *  a message staged meanwhile, here or on another surface (pc-1913). Nobody
   *  asked for this send, so what is being typed stays in the box. */
  async runRescue(run: SendRun): Promise<boolean> {
    const a = this.host.getAttached();
    if (!a) return false;
    this.host.clearRescue();
    let interrupted = false;
    let emptied: HeldFilter | null = null;
    let ended = false;
    // This run does its own send. A turn end acted on before it gets there would
    // send an item the turn had already been handed, or start a new turn that
    // the wait below then sits out.
    run.holdCompletion = true;
    try {
      try {
        interrupted = (await a.interrupt({ onlyIfStalled: true })) !== false;
      } catch {
        /* outcome unknown: ask again a fuse later */
      }
      if (interrupted) {
        emptied = (await this.claimHeld(a.sessionId, run)).emptied;
        ended = await this.turnEnded(a);
      }
    } finally {
      run.holdCompletion = false;
    }
    // `a.sessionId` follows a rename during any of these waits.
    if (!interrupted) {
      if (this.host.activeSid() === a.sessionId) this.host.scheduleRescue(a.sessionId);
      if (!a.getIsBusy()) this.host.onCompletion(a.sessionId, false);
      return false;
    }
    if (ended && this.host.activeSid() === a.sessionId && !awaitsRetry(a.sessionId)) {
      await this.host.flush(false);
      return true;
    }
    if (!ended) console.warn("[held] rescue: turn still live after interrupt, keeping messages held");
    if (emptied) this.repushHeld(a.sessionId, emptied);
    return false;
  }

  /** Take the daemon's held list. What it reports as already injected into the
   *  running turn is sent, so it is dropped here, not re-sent. `emptied` is null
   *  when nothing was claimed, and otherwise picks the local items the claim
   *  took off the daemon's list: one staged after it has its own add. An item a
   *  rename merged in from the chat's new id is never one of them: it is on another
   *  list there, though its id may equal a removed one. */
  private async claimHeld(sid: string, run: SendRun): Promise<{ emptied: HeldFilter | null; injected: boolean }> {
    const snapshot = [...this.host.itemsOf(sid)];
    const claim = snapshot.length > 0 ? await this.host.sync.claimAll(sid, snapshot) : null;
    if (!claim) return { emptied: null, injected: false };
    const removedSet = new Set(claim.removed);
    const injectedSet = claim.injected ? new Set(claim.injected) : null;
    // Read ids now: claimAll awaited the add round trips that swap them.
    // With `injected` known, only a confirmed injection counts: an id the
    // daemon never held (it restarted) must still be sent, not dropped.
    const injected = snapshot
      .filter((i) => !removedSet.has(i.id) && !this.host.sync.isUnsynced(i))
      .filter((i) => !injectedSet || injectedSet.has(i.id));
    const injectedItems = new Set(injected);
    // run.sid, not `sid`: a rename during the claim moved the list to the chat's new id.
    this.host.dropDelivered(run.sid, (i) => injectedItems.has(i));
    const wasHeld = new Set(snapshot);
    const emptied: HeldFilter = (i) => wasHeld.has(i) || (removedSet.has(i.id) && !run.mergedIn.has(i));
    // The claim took these off the PC's list while the run waits out the turn. Marked
    // as held by this page alone, a reload reads them as sent by the PC and drops them;
    // a re-push (`repushHeld`) lifts the mark again.
    this.host.sync.keepLocal(this.host.itemsOf(run.sid).filter(emptied));
    return { emptied, injected: injected.length > 0 };
  }

  /** Wait out an interrupted turn. False when it never ended. */
  private async turnEnded(a: HeldAttach): Promise<boolean> {
    const deadline = Date.now() + SEND_NOW_IDLE_TIMEOUT_MS;
    while (a.getIsBusy() && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, SEND_NOW_IDLE_POLL_MS));
    }
    return !a.getIsBusy();
  }

  /** Re-add the items a claim took off the daemon's list when the send never
   *  happened. */
  private repushHeld(sid: string, taken: HeldFilter): void {
    for (const item of this.host.itemsOf(sid).filter(taken)) {
      this.host.sync.add(sid, item, (serverId) => {
        item.id = serverId;
        this.host.persist();
        if (this.host.getAttached()?.sessionId === sid) this.host.renderChip();
      });
    }
  }

  /** Empties the PC's held list for `sid` and returns which of `items` still go
   *  out from here. The PC sends a queued message itself when no page does, and a
   *  page that slept through that still holds its copy. Only an id the PC reports
   *  as sent is dropped. Null when the PC did not answer. */
  async claimUnsent(sid: string, items: HeldItem[]): Promise<HeldItem[] | null> {
    // Settled first, so a failed add has marked its item before the marks below are read.
    await this.host.sync.addsSettled();
    const wasUnsynced = new Set(items.filter((i) => this.host.sync.isUnsynced(i)));
    const marked = items.filter((i) => !wasUnsynced.has(i));
    // The claim empties the PC's list before it answers; a reload in that gap would read
    // an unmarked item as already sent by the PC and drop it. The claim still names these
    // items (and by the id they have when it runs: an add may swap it), as it did unmarked.
    this.host.sync.keepLocal(marked);
    const named = items.map((i) => ({ get id() { return i.id; }, unsynced: wasUnsynced.has(i) }));
    const claim = await this.host.sync.claimAll(sid, named);
    if (!claim) {
      // A call that never got an answer took nothing off the PC, so the items are its copies
      // again. An answer with no `removed_ids` may have cleared the list: keep the marks, or a
      // reload reads the items as sent by the PC and drops them (a duplicate is the lesser cost).
      if (!this.host.sync.takeUnreadableClaim(sid)) this.host.sync.unmark(marked);
      return null;
    }
    const removed = new Set(claim.removed);
    // An item staged while the claim waited on its adds was cleared with the rest.
    this.repushHeld(sid, (i) => !items.includes(i) && removed.has(i.id));
    if (!claim.injected) return items;
    const sent = new Set(claim.injected);
    return items.filter((i) => wasUnsynced.has(i) || removed.has(i.id) || !sent.has(i.id));
  }
}
