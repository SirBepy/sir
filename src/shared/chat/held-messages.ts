// Held messages: while Claude is busy on a turn, follow-up messages are not
// sent immediately. They're "held" (staged) per session, shown as a count
// badge on the composer's Send button, and flushed as ONE bundled user message
// either when Claude finishes cleanly or when the user forces it via the
// list's "Interrupt & send".
//
// This controller owns the per-session held set and renders the badge + a
// floating dropdown of editable rows. It is a singleton (stored on
// `state.heldMessages`); the active pane re-`attach()`es it on every mount so
// the held set survives session switches, and is ALSO mirrored to localStorage
// (held-messages-persistence.ts) so it survives a full reload too. See
// docs/superpowers/specs/2026-06-13-held-messages-while-busy-design.md.

import type { ContentBlock } from "../../types/ipc.generated";
import { isSessionBusyError } from "../session-busy";
import { awaitsRetry, heldNoLongerFirst, onDelivered } from "./failed-sends";
import { blocksToText } from "./content-blocks";
import { AUQ_EXTRA_SENTINEL, isAuqAnswerBlock } from "./chat-transforms";
import { loadAllHeld, saveAllHeld } from "./held-messages-persistence";
import { HeldMessagesRender } from "./held-messages-render";
import { HeldDraftSync } from "./held-draft-sync";
import { HeldMessagesRescue } from "./held-messages-rescue";
import { HeldMessagesSend, type SendRun } from "./held-messages-send";
import "./held-messages.css";

export interface HeldItem {
  id: number;
  blocks: ContentBlock[];
  /** Typed before messages still waiting for their Retry, so the list may go
   *  out ahead of them for as long as this one is on it. */
  goesFirst?: boolean;
  /** The id of a send the PC refused as mid-turn, which it has to go out under
   *  again: the first copy may still land. */
  sendId?: string;
  /** Only this page holds it (see HeldDraftSync). */
  unsynced?: boolean;
}

const bundleSendIds = new WeakMap<ContentBlock[], string>();

/** Short, because a restarted PC hands the same item ids out again. */
const LANDED_MS = 60_000;
const copyKey =(sid: string, i: HeldItem): string => `${sid}\u0000${i.id}\u0000${JSON.stringify(i.blocks)}`;

/** The id for the exact array a flush of one such item hands its sender. The
 *  same words from anywhere else are another message. */
export function sendIdOf(blocks: ContentBlock[]): string | undefined {
  return bundleSendIds.get(blocks);
}

function bundleItems(items: HeldItem[], draftBlocks: ContentBlock[] = []): ContentBlock[] {
  const bundle = bundleHeld(items.map((i) => i.blocks), draftBlocks);
  const id = items.length === 1 && draftBlocks.length === 0 ? items[0]!.sendId : undefined;
  if (id) bundleSendIds.set(bundle, id);
  return bundle;
}

// Poll cadence for a deferred auto-flush. Sits just past the composer's 2000ms
// isComposing() keystroke window so a "staged then waited" message flushes on
// its own one tick after the user stops typing.
const DEFER_RETRY_MS = 2100;

// Local ids start above any the PC hands out (it counts each chat's items from its
// boot time in milliseconds, `draft_store.rs` `first_held_id`), so an item still on
// its way to the PC is never taken for one already there.
const LOCAL_ID_BASE = 100_000_000_000_000;

/** Everything the controller needs from the currently-mounted pane/composer.
 * Re-supplied on every `attach()` because the pane DOM and the per-session
 * send/interrupt closures are rebuilt on each session switch. */
export interface HeldAttach {
  sessionId: string;
  /** Slot inside the composer's `.composer-send-wrap` where the count badge renders. */
  chipSlot: HTMLElement;
  /** `.session-thinking` (position: relative) — anchors the floating dropdown. */
  anchor: HTMLElement;
  /** Bundled send for THIS session (same path as the composer's onSend). */
  send: (blocks: ContentBlock[]) => Promise<void> | void;
  /** Interrupt the in-flight turn for THIS session (cancel_turn). With
   *  `onlyIfStalled` the daemon leaves a working turn alone and answers false. */
  interrupt: (opts?: { onlyIfStalled: boolean }) => Promise<unknown> | void;
  getDraftBlocks: () => ContentBlock[];
  isDraftEmpty: () => boolean;
  isComposing: () => boolean;
  /** `refreshStrip` false when the draft is being sent: the chat reads finished until
   *  the daemon answers, and a refresh would bring the quick-reply strip back.
   *  `parked` is for a draft that goes onto the held list instead of out: the reply strip
   *  it carried is spent, not kept for a failed send to hand back. */
  clearComposer: (refreshStrip?: boolean, parked?: boolean) => void;
  /** Return focus to the composer's textarea (dropdown row Ctrl+Enter). */
  focusComposer: () => void;
  getIsBusy: () => boolean;
  /** True for a chat the PC also sends queued messages to (a hidden sub,
   *  `subchats::window_held`): its auto-flush asks the PC what it sent first. */
  pcSendsToo?: () => boolean;
  /** Re-evaluate the working-bar visibility + chip (-> updateThinkingBar). */
  onChange: () => void;
}


/** Join held items (+ optional trailing draft) into a single text block:
 * each message's text on its own, separated by a blank line. Non-text blocks
 * (none today — images become `<file:…>` text in the composer) are appended
 * after, preserving order.
 *
 * A group whose FIRST block is an AUQ sentinel (an answer, with or without its
 * `id` attribute, or AUQ_EXTRA_SENTINEL) stays its own protected block, whole, instead of
 * joining into the merged prose text - keeping the whole group (not just
 * block 0) lets an extra-sentinel group carry its attachments along too. */
export function bundleHeld(items: ContentBlock[][], draftBlocks: ContentBlock[] = []): ContentBlock[] {
  const groups = draftBlocks.length ? [...items, draftBlocks] : items;
  const texts: string[] = [];
  const extras: ContentBlock[] = [];
  for (const g of groups) {
    const first = g[0];
    if (isAuqAnswerBlock(first) || (first?.type === "text" && first.text.startsWith(AUQ_EXTRA_SENTINEL))) {
      extras.push(...g);
      continue;
    }
    const t = blocksToText(g).trim();
    if (t) texts.push(t);
    for (const b of g) if (b && b.type !== "text") extras.push(b);
  }
  const out: ContentBlock[] = [];
  if (texts.length) out.push({ type: "text", text: texts.join("\n\n") });
  out.push(...extras);
  return out;
}

export class HeldMessages {
  private map: Map<string, HeldItem[]>;
  private attached: HeldAttach | null = null;
  private deferredSid: string | null = null;
  // Sessions mid-sendNow: reconcile() must not overwrite their local set (see there).
  // The value is the run's own record so renameSession can re-key it and the
  // run's `finally` still finds its entry under the id it ends up with.
  private sendingNow = new Map<string, SendRun>();
  // Sessions whose background flush is asking the PC what it already sent: the items
  // are still listed then, so no other flush may take them.
  private claiming = new Set<string>();
  private deferRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private nextId = LOCAL_ID_BASE;
  private render = new HeldMessagesRender(this);
  private sync = new HeldDraftSync(() => this.persist());
  private landed = new Map<string, number>();
  // Auto-rescue fuse (todo 926, split out per todo 935 - see
  // held-messages-rescue.ts for the fuse itself and the safety argument).
  private rescue = new HeldMessagesRescue({
    isAttachedTo: (sid) => this.attached?.sessionId === sid,
    hasAuqAnswerFor: (sid) => this.hasAuqAnswerFor(sid),
    isBusy: () => this.attached?.getIsBusy() ?? false,
    awaitsRetry: (sid) => awaitsRetry(sid),
    sendNow: () => this.sendNow({ onlyIfStalled: true }),
  });
  // The runs behind "Send now" and the rescue (held-messages-send.ts).
  private sender = new HeldMessagesSend({
    sync: this.sync,
    getAttached: () => this.attached,
    activeSid: () => this.sid,
    itemsOf: (sid) => this.map.get(sid) ?? [],
    persist: () => this.persist(),
    renderChip: () => this.render.renderChip(),
    clearDeferral: () => {
      this.deferredSid = null;
      this.clearDeferRetry();
      this.render.reset();
    },
    clearRescue: () => this.rescue.clear(),
    scheduleRescue: (sid) => this.rescue.schedule(sid),
    dropDelivered: (sid, isGone) => this.dropDelivered(sid, isGone),
    stageFor: (sid, blocks) => this.stageFor(sid, blocks),
    onCompletion: (sid, isQuestion) => this.onCompletion(sid, isQuestion),
    flush: (includeDraft) => this.flush(includeDraft),
  });

  private _visibilityHandler = (): void => {
    if (document.visibilityState === "hidden") {
      this.sync.flushAllEdits();
    } else if (document.visibilityState === "visible" && this.sid) {
      void this.reconcile(this.sid);
    }
  };

  // Rehydrate any queue a prior reload would otherwise have dropped. nextId
  // continues past the highest restored id so a fresh stage() can't collide.
  constructor() {
    this.map = loadAllHeld();
    for (const items of this.map.values()) {
      for (const item of items) if (item.id >= this.nextId) this.nextId = item.id + 1;
    }
    // No matching destroy(): this controller is a per-window singleton living
    // for the window's whole lifetime (state.heldMessages), same as the
    // module-scope pattern main.ts documents for per-window installs.
    document.addEventListener("visibilitychange", this._visibilityHandler);
    onDelivered((sid, sendId) => this.dropArrived(sid, sendId));
  }

  /** A refused send whose first copy landed after all: left on the list, here or
   *  on the PC, it would reach Claude again. */
  private dropArrived(sid: string, sendId: string): void {
    const gone = new Set(this.map.get(sid)?.filter((i) => i.sendId === sendId));
    for (const item of gone) {
      // An unsynced item's id may name another message on the PC.
      if (this.sync.isUnsynced(item)) continue;
      this.landed.set(copyKey(sid, item), Date.now() + LANDED_MS);
      this.sync.remove(sid, item.id);
    }
    this.dropDelivered(sid, (i) => gone.has(i));
  }

  /** The PC's list without what `dropArrived` took off: a read that left before
   *  the removal, or a removal the link lost, still holds it. */
  private withoutLanded(sid: string, serverItems: HeldItem[]): HeldItem[] {
    return serverItems.filter((i) => {
      if ((this.landed.get(copyKey(sid, i)) ?? 0) < Date.now()) return true;
      this.sync.remove(sid, i.id);
      return false;
    });
  }

  private persist(): void {
    saveAllHeld(this.map);
  }

  /** Point the controller at the freshly-mounted active pane. */
  attach(opts: HeldAttach): void {
    this.render.reset();
    this.clearDeferRetry();
    // A rescue armed for a DIFFERENT session is about to lose its only valid
    // interrupt()/getIsBusy() context (the closures below, which the new
    // opts replaces) - cancel rather than let it fire against the wrong
    // turn later. Re-attaching to the SAME session (its own timer, still
    // counting) is left alone.
    if (this.rescue.sid && this.rescue.sid !== opts.sessionId) this.rescue.clear();
    this.rescue.paneBack();
    this.attached = opts;
    opts.onChange();
    // An answer staged while this chat was backgrounded had no fuse (it only
    // acts on the attached session); opening the chat arms it now.
    this.maybeArmRescueOnAttach(opts.sessionId);
    // Reconcile on session open: the local map may be stale or empty if a
    // message was held from a different surface (the push broadcast is lossy
    // - see notifier.rs - so this is the one call that's actually trustworthy).
    void this.reconcile(opts.sessionId);
  }

  /** Arm the rescue fuse for `sid` if it's the session just attached, it
   *  already carries a staged AUQ answer (staged here or reconciled in from
   *  another surface), and the turn is still busy. Re-checks attachment
   *  fresh rather than trusting the caller's timing, since this is also
   *  called from reconcile()'s async callback. */
  private maybeArmRescueOnAttach(sid: string): void {
    if (this.attached?.sessionId !== sid) return;
    if (this.hasAuqAnswerFor(sid) && this.attached.getIsBusy()) this.rescue.schedule(sid);
  }

  /** Replace the local held set with the daemon's copy - authoritative since
   *  items can be added from any surface. Merges in anything still awaiting
   *  its own add_held_message round trip, or whose add failed, so a snapshot
   *  that never saw a staged message can't drop it. */
  private reconcile(sessionId: string): Promise<void> {
    return this.sync.reconcile(sessionId, (serverItems) => {
      // sendNow's claim emptied the daemon's list while the local items wait
      // for the turn to end; merging that empty snapshot would wipe them. The
      // items are re-pushed (or flushed) when sendNow settles.
      if (this.sendingNow.has(sessionId) || this.claiming.has(sessionId)) return;
      const local = this.map.get(sessionId) ?? [];
      const moved = local.filter((i) => i.goesFirst);
      const merged = this.mergeHeld(local, this.withoutLanded(sessionId, serverItems));
      this.map.set(sessionId, merged);
      // The moved message can be sent or removed from another surface.
      if (moved.length > 0) this.released(sessionId, moved);
      this.persist();
      if (this.attached?.sessionId === sessionId) {
        this.render.renderChip();
        this.attached.onChange();
        // An answer staged from another window/phone arrives only here.
        this.maybeArmRescueOnAttach(sessionId);
      }
    });
  }

  /** The daemon's list with the local items it lacks put back, each ahead of the
   *  next local item it does have, so the order stays the one they were typed in. */
  private mergeHeld(local: HeldItem[], serverItems: HeldItem[]): HeldItem[] {
    const serverById = new Map(serverItems.map((i) => [i.id, i]));
    // An id still in the local range means no add ever answered: the page was reloaded
    // while it was in flight, so the PC may never have heard of the item.
    const unsynced = (i: HeldItem): boolean => !this.sync.isPending(i.id) && (this.sync.isUnsynced(i) || i.id >= LOCAL_ID_BASE);
    // Server copies no local item accounts for: one may be a failed add that did land.
    const unclaimed = new Set(serverItems);
    for (const item of local) {
      const copy = unsynced(item) ? undefined : serverById.get(item.id);
      if (copy) unclaimed.delete(copy);
    }
    const merged = [...serverItems];
    // Each local item's entry in `merged`, newest first.
    const ours: HeldItem[] = [];
    let next: HeldItem | undefined;
    for (const item of [...local].reverse()) {
      let copy: HeldItem | undefined;
      if (unsynced(item)) {
        // Its add failed, so the snapshot says nothing about it, unless the add
        // did land and only the answer was lost.
        const text = JSON.stringify(item.blocks);
        copy = [...unclaimed].find((s) => JSON.stringify(s.blocks) === text);
        if (copy) unclaimed.delete(copy);
      } else {
        copy = serverById.get(item.id);
        // Known to the daemon once and gone from it now: sent or removed elsewhere.
        if (!copy && !this.sync.isPending(item.id)) continue;
      }
      if (copy) {
        if (item.goesFirst) copy.goesFirst = true;
        if (item.sendId && JSON.stringify(copy.blocks) === JSON.stringify(item.blocks)) copy.sendId = item.sendId;
        ours.push(copy);
        next = copy;
        continue;
      }
      // A re-pushed item whose add failed still carries an old PC id, which another
      // item may hold now: one id must name one item.
      if (serverById.has(item.id)) item.id = this.nextId++;
      merged.splice(next ? merged.indexOf(next) : merged.length, 0, item);
      ours.push(item);
      next = item;
    }
    // A re-push lands on the PC's list behind a message staged while its run waited,
    // so the PC's order is not the typed one: the page's own items keep the page's
    // order, in the places they hold, and an item only the PC knows stays where it is.
    ours.reverse();
    const mine = new Set(ours);
    let k = 0;
    return merged.map((m) => (mine.has(m) ? ours[k++]! : m));
  }

  /** Migrate a held set when a pending placeholder id becomes the real session
   * id, so staged items + the active-session matching (chip render, completion
   * auto-flush) follow the session across the rename. */
  renameSession(from: string, to: string): void {
    if (from === to) return;
    const items = this.map.get(from);
    if (items && items.length) {
      const existing = this.map.get(to) ?? [];
      this.map.set(to, [...existing, ...items]);
    }
    this.map.delete(from);
    this.persist();
    // A rename mid-sendNow must not lift reconcile's guard on the moved items.
    const run = this.sendingNow.get(from);
    if (run) {
      this.sendingNow.delete(from);
      run.sid = to;
      for (const kept of this.map.get(to)?.filter((i) => !items?.includes(i)) ?? []) run.mergedIn.add(kept);
      this.sendingNow.set(to, run);
    }
    if (this.attached && this.attached.sessionId === from) {
      this.attached.sessionId = to;
      this.render.renderChip();
    }
    this.rescue.rename(from, to);
  }

  private get sid(): string | null {
    return this.attached?.sessionId ?? null;
  }

  /** HeldRenderHost. */
  itemsForActive(): HeldItem[] {
    const sid = this.sid;
    if (!sid) return [];
    return this.map.get(sid) ?? [];
  }

  /** HeldRenderHost. */
  getAttached(): HeldAttach | null {
    return this.attached;
  }

  hasItemsForActive(): boolean {
    return this.itemsForActive().length > 0;
  }

  /** Whether ANY session (attached or backgrounded) has staged items. */
  hasItemsFor(sid: string): boolean {
    return (this.map.get(sid) ?? []).length > 0;
  }

  /** Whether the held set already carries a question card's own answer. The
   *  "awaiting question" hold exists so prose waits for the answer; once the
   *  answer itself is what's queued (it was refused as SESSION_BUSY while the
   *  asking turn was still finishing, and that turn's own `question` report
   *  then re-armed the flag), holding it would strand it forever. */
  hasAuqAnswerFor(sid: string): boolean {
    return (this.map.get(sid) ?? []).some((i) => isAuqAnswerBlock(i.blocks[0]));
  }

  /** Stage a message for the active session (composer calls this while busy).
   *  The id is local until add_held_message resolves and swaps it for the
   *  server-assigned one, so two surfaces staging independently can't
   *  collide - see removeItem for the race guard against that swap. */
  stage(blocks: ContentBlock[]): boolean {
    const sid = this.sid;
    if (!sid) return false;
    return this.stageFor(sid, blocks);
  }

  /** Stage for ANY session, mounted or not - the daemon's held list is keyed
   *  by session id, so a backgrounded chat queues the same way. Used by the
   *  callers that re-stage a send the daemon refused as mid-turn (todo 873). */
  stageFor(sid: string, blocks: ContentBlock[], sendId?: string): boolean {
    const localId = this.nextId++;
    const list = this.map.get(sid) ?? [];
    const newItem: HeldItem = { id: localId, blocks, ...(sendId ? { sendId } : {}) };
    list.push(newItem);
    this.map.set(sid, list);
    this.persist();
    if (this.attached?.sessionId === sid) this.attached.onChange();
    // Swap only fires on success; a failed add leaves localId as the
    // permanent fallback (see HeldDraftSync.add).
    this.sync.add(sid, newItem, (serverId) => {
      // The staged object itself is swapped too: a flush that already emptied the
      // list still names it in its clear, and needs the id the daemon knows.
      const listed = this.map.get(sid)?.find((i) => i.id === localId);
      newItem.id = serverId;
      if (listed) listed.id = serverId;
      this.persist();
      if (this.attached?.sessionId === sid) this.render.renderChip();
    });
    // Auto-rescue fuse (todo 926): an AUQ answer staged for the session
    // that's actually on screen right now means `send_message` was just
    // refused as SESSION_BUSY. Arm the fuse so a stuck (never-clearing)
    // `busy` gets rescued instead of wedging the chat until freeze/unfreeze.
    if (isAuqAnswerBlock(blocks[0]) && sid === this.sid) this.rescue.schedule(sid);
    return true;
  }

  /** The newest item of `sid` is a failed message's Retry that found the chat
   *  mid-turn, while later ones still wait for theirs. */
  keepFirst(sid: string): void {
    const item = this.map.get(sid)?.at(-1);
    if (!item) return;
    item.goesFirst = true;
    this.persist();
  }

  // ---- flush paths -------------------------------------------------------

  private async flush(includeDraft: boolean): Promise<void> {
    const a = this.attached;
    const sid = this.sid;
    if (!a || !sid) return;
    // An earlier message is still waiting for its Retry tap: only an explicit
    // "Send now" may go out ahead of it.
    if (!includeDraft && (awaitsRetry(sid) || this.claiming.has(sid) || this.sendingNow.get(sid)?.holdCompletion)) return;
    const items = this.itemsForActive();
    // The PC sends a hidden sub's queue once no page has for a while, so a page that
    // slept with the sub open still holds what the PC sent. "Send now" and the
    // rescue run (still in `sendingNow` when it flushes) claimed already.
    if (!includeDraft && items.length > 0 && !this.sendingNow.has(sid) && a.pcSendsToo?.()) {
      if (this.rescue.sid === sid) this.rescue.clear();
      return this.flushAskingPc(sid, a.send, true);
    }
    const draftBlocks = includeDraft && !a.isDraftEmpty() ? a.getDraftBlocks() : [];
    if (items.length === 0 && draftBlocks.length === 0) return;
    const bundle = bundleItems(items, draftBlocks);
    // Clear state BEFORE sending so a re-render mid-send can't double-fire.
    this.map.set(sid, []);
    this.persist();
    this.clearServerHeld(sid, items);
    this.deferredSid = null;
    this.clearDeferRetry();
    if (this.rescue.sid === sid) this.rescue.clear();
    this.render.reset();
    if (includeDraft && draftBlocks.length) a.clearComposer(false);
    a.onChange();
    if (bundle.length === 0) return;
    try {
      await a.send(bundle);
      this.noteFlushed(sid, items, bundle);
    } catch (err) {
      // State was already cleared above so a failed send would otherwise lose
      // the bundle outright. Restage it - same recovery flushBackground uses -
      // rather than only swallowing SESSION_BUSY: unlike that background path,
      // this session is attached, so the next onCompletion/notifyDraftActivity
      // flush (or a manual "Send now") is the natural retry.
      if (!isSessionBusyError(err)) console.error("[held] flush send failed, restaging", err);
      this.stageFor(sid, bundle, sendIdOf(bundle));
      this.noteFlushed(sid, items, bundle);
    }
  }

  /** The flush of `gone` as `bundle` returned. A send refused or failed puts the
   *  bundle back as a new item, which keeps going first if one of them did. */
  private noteFlushed(sid: string, gone: HeldItem[], bundle: ContentBlock[]): void {
    if (gone.some((i) => i.goesFirst)) {
      // The very array, not equal text: the same words typed during the send are
      // another message, and bundling a bundle again can change its blocks.
      const back = this.map.get(sid)?.find((i) => i.blocks === bundle);
      if (back) {
        back.goesFirst = true;
        this.persist();
      }
    }
    this.released(sid, gone);
  }

  /** `gone` left the list. Once the message that went first is no longer on it,
   *  what is left waits behind the failures again. */
  private released(sid: string, gone: HeldItem[]): void {
    const rest = this.map.get(sid) ?? [];
    if (rest.length === 0 || (gone.some((i) => i.goesFirst) && !rest.some((i) => i.goesFirst))) {
      heldNoLongerFirst(sid);
    }
  }

  /** Fire-and-forget: the daemon's held list for `sid` is now stale (we just
   *  flushed/cleared locally). Never awaited - the local state already reflects
   *  the clear regardless of whether this reaches the daemon. */
  private clearServerHeld(sid: string, items: HeldItem[]): void {
    this.sync.clear(sid, items);
  }

  /** Explicit "Send now": interrupt the turn, wait for it to genuinely end,
   *  then send held + draft as one. The wait matters (todo 873): cancel_turn
   *  no longer force-clears busy, so flushing before the interrupted turn's
   *  own result line lands would write fresh stdin into a still-live child.
   *  Resolves false when the turn never ended - the set stays held.
   *  `onlyIfStalled` is the rescue's own run (`runRescue`). */
  async sendNow(opts: { onlyIfStalled?: boolean } = {}): Promise<boolean> {
    // A second run beside one in flight would claim the same items and send or
    // re-push them again. It waits for the run instead: what that run sent is not
    // sent twice, and a manual "Send now" still goes on when the rescue it met
    // found the turn working and sent nothing.
    // The chat is read once: the waits below outlast a switch to another chat.
    const sid = this.sid;
    if (!sid) return false;
    for (let live = this.sendingNow.get(sid); live; live = this.sendingNow.get(sid)) {
      const sent = await live.done;
      if (sent || opts.onlyIfStalled || !live.rescue) return sent;
    }
    if (this.sid !== sid) return false;
    const run: SendRun = { sid, holdCompletion: false, rescue: opts.onlyIfStalled === true, mergedIn: new Set(), done: Promise.resolve(false) };
    this.sendingNow.set(sid, run);
    run.done = this.settleRun(run, opts);
    return run.done;
  }

  private async settleRun(run: SendRun, opts: { onlyIfStalled?: boolean }): Promise<boolean> {
    try {
      return await (opts.onlyIfStalled ? this.sender.runRescue(run) : this.sender.runSendNow(run));
    } finally {
      if (this.sendingNow.get(run.sid) === run) this.sendingNow.delete(run.sid);
      // Reconciles that landed during the wait were skipped, so a held change
      // made on the daemon meanwhile is only picked up by re-running one now.
      // It waits for the re-pushed items' adds, or the snapshot could predate
      // them and replace the local set with a list missing them.
      this.sync
        .addsSettled()
        .then(() => this.reconcile(run.sid))
        .catch((e) => console.warn("[held] post-restage reconcile failed:", e));
    }
  }

  /** Public escape hatch for a full pane/view teardown (todo 926's "chat is
   *  destroyed" case) that isn't a same-controller attach() to a different
   *  session - e.g. leaving the Sessions view entirely. This controller is a
   *  per-window singleton that otherwise survives such a teardown by design
   *  (see the class-doc comment), so nothing else disarms the fuse here. */
  cancelPendingRescue(): void {
    this.rescue.stop();
  }

  /** Composer routed a normal (not-busy) send here because held items exist:
   * bundle the existing held set with this draft into one message. The composer
   * clears itself after calling, and puts the draft back when this returns
   * false - without that, an unattached controller ate the draft in silence. */
  async flushHeldWithDraft(draftBlocks: ContentBlock[]): Promise<boolean> {
    const a = this.attached;
    const sid = this.sid;
    if (!a || !sid) return false;
    // The listed items may already be the running turn's (a claim is asking the PC),
    // so a bundle sent now could send one twice. The callers ignore a false answer
    // and would lose the text, so it goes on the list behind them instead, and the
    // run that holds them sends it with the rest.
    if (this.claiming.has(sid) || this.sendingNow.get(sid)?.holdCompletion) {
      if (draftBlocks.length > 0) this.stageFor(sid, draftBlocks);
      return true;
    }
    const items = this.itemsForActive();
    const bundle = bundleItems(items, draftBlocks);
    this.map.set(sid, []);
    this.persist();
    this.clearServerHeld(sid, items);
    this.deferredSid = null;
    this.clearDeferRetry();
    if (this.rescue.sid === sid) this.rescue.clear();
    this.render.reset();
    a.onChange();
    if (bundle.length === 0) return true;
    try {
      await a.send(bundle);
      this.noteFlushed(sid, items, bundle);
    } catch (err) {
      // Same restage-on-failure as flush() above. Still returns true (not the
      // "no attached controller" false) - the bundle is recoverable via the
      // held queue itself, and returning false here would also hand the
      // draft text back to the composer, duplicating it against the restaged
      // held item.
      if (!isSessionBusyError(err)) console.error("[held] flushHeldWithDraft send failed, restaging", err);
      this.stageFor(sid, bundle, sendIdOf(bundle));
      this.noteFlushed(sid, items, bundle);
    }
    return true;
  }

  /** Flush the held set of a BACKGROUNDED (not-attached) session. The mounted
   * pane's HeldAttach.send closure only covers the attached session, so the
   * caller injects a sender that needs no mounted pane and deals with a failed
   * send itself (sendAsNewBubble).
   * No draft/composer semantics apply: nothing is mounted for this session.
   * The caller gates on the question-hold check, same as onCompletion's
   * isQuestion. Idempotent against the reselect-flush path: the held set is
   * cleared BEFORE the async send, so an attach() + onCompletion() landing
   * mid-send finds an empty set and no-ops. */
  async flushBackground(
    sid: string,
    send: (blocks: ContentBlock[]) => Promise<void> | void,
    { pcSendsToo = false }: { pcSendsToo?: boolean } = {},
  ): Promise<void> {
    // If the session is actually mounted (e.g. the user switched to it between
    // the caller's snapshot and now), the attached path owns it: it respects
    // the composing defer and bundles the draft. Never send around it.
    if (this.attached && this.attached.sessionId === sid) {
      this.onCompletion(sid, false);
      return;
    }
    // A rescue run switched away from mid-claim does not yet know which of
    // these the turn was already handed.
    if (this.sendingNow.get(sid)?.holdCompletion) return;
    const items = this.map.get(sid) ?? [];
    if (items.length === 0 || awaitsRetry(sid) || this.claiming.has(sid)) return;
    if (pcSendsToo) return this.flushAskingPc(sid, send, false);
    if (this.deferredSid === sid) this.deferredSid = null;
    // Cleared BEFORE any await so a concurrent flush path can't double-fire, and
    // no await at all: the send must take its place in the chat's order now.
    this.map.set(sid, []);
    this.persist();
    this.clearServerHeld(sid, items);
    const bundle = bundleItems(items);
    if (bundle.length === 0) {
      this.released(sid, items);
      return;
    }
    try {
      await send(bundle);
    } catch (err) {
      // The set was cleared before the send, so a refusal here would otherwise
      // eat the messages outright. A mid-turn refusal (todo 873) is a handled
      // outcome, not a failure - the next idle sweep sends the re-staged set.
      if (isSessionBusyError(err)) this.stageFor(sid, bundle, sendIdOf(bundle));
      else console.error("[held] background flush send failed", err);
    }
    this.noteFlushed(sid, items, bundle);
  }

  /** A flush for a chat the PC also sends to: the items stay listed while the PC is
   *  asked which it already sent, so no other flush takes them and a message typed
   *  meanwhile queues behind them, then only the rest goes out through `send`.
   *  `attached` is the open chat's own auto-flush, whose failed send is restaged
   *  whatever the error, as the plain attached flush does. */
  private async flushAskingPc(
    sid: string,
    send: (blocks: ContentBlock[]) => Promise<void> | void,
    attached: boolean,
  ): Promise<void> {
    if (this.sendingNow.has(sid)) return;
    const items = this.map.get(sid) ?? [];
    if (items.length === 0) return;
    if (this.deferredSid === sid) this.deferredSid = null;
    const asked = [...items];
    this.claiming.add(sid);
    const unsent = await this.sender.claimUnsent(sid, asked).finally(() => this.claiming.delete(sid));
    // No answer: they stay held, and the next sweep asks again. A "Send now" in
    // the chat opened meanwhile sends what is still listed itself. The open chat has
    // no sweep, and its completion already passed, so it asks again after a pause.
    if (!unsent) {
      if (this.attached?.sessionId === sid) {
        this.deferredSid = sid;
        this.scheduleDeferRetry();
      }
      return;
    }
    // That "Send now" claims after this one: unmarked, an item the PC put back reads as sent.
    if (this.sendingNow.has(sid)) {
      // What the PC sent is not that run's to send: the rescue's `onCompletion`
      // would send it again if its interrupt is refused.
      this.dropDelivered(sid, (i) => asked.includes(i) && !unsent.includes(i));
      this.sync.keepLocal(unsent);
      return;
    }
    // A row deleted or sent from that opened chat during the wait is not sent here.
    const live = this.map.get(sid) ?? [];
    const due = unsent.filter((i) => live.includes(i));
    const kept = live.filter((i) => due.includes(i) || !asked.includes(i));
    this.map.set(sid, kept);
    // What the PC sent leaves first: if a Retry's turn went with it, the rest waits.
    const gone = asked.filter((i) => !due.includes(i));
    this.released(sid, gone);
    const heldBack = gone.some((i) => i.goesFirst) && awaitsRetry(sid);
    // Opened and typed in meanwhile: defer as onCompletion does. Handing the items
    // back to the PC would change their ids and redraw the row being typed in.
    const typing = this.attached?.sessionId === sid && (this.attached.isComposing() || this.render.isEditingRow());
    if (typing || heldBack) {
      this.sync.keepLocal(due);
      if (gone.length > 0 && this.attached?.sessionId === sid && !this.render.isEditingRow()) this.attached.onChange();
      if (typing) {
        this.deferredSid = sid;
        this.scheduleDeferRetry();
      }
      return;
    }
    this.map.set(sid, kept.filter((i) => !asked.includes(i)));
    this.persist();
    // The chat may have been opened while the PC was being asked.
    if (this.attached?.sessionId === sid) {
      if (attached) this.render.reset();
      this.render.renderChip();
      this.attached.onChange();
    }
    const bundle = bundleItems(due);
    let sent = false;
    let failed = false;
    if (bundle.length === 0) {
      this.released(sid, due);
    } else {
      try {
        await send(bundle);
        sent = true;
      } catch (err) {
        failed = true;
        // The set was cleared before the send, so a refusal here would otherwise
        // eat the messages outright. A mid-turn refusal is a handled outcome, not
        // a failure: the next completion or idle sweep sends the re-staged set.
        if (attached || isSessionBusyError(err)) this.stageFor(sid, bundle, sendIdOf(bundle));
        if (!isSessionBusyError(err)) console.error("[held] flush send failed", err);
      }
      // Not `items`: a message staged while the PC was asked was pushed onto that array.
      this.noteFlushed(sid, due, bundle);
    }
    // A message typed into the open chat waited behind the claim; the completion it
    // would have flushed on already passed. In the open chat's own flush, a bundle
    // that went out starts a turn whose end flushes it. A refused send is restaged and
    // waits for the next completion, as the plain flush's does: flushing it again now
    // would ask and refuse in a loop while the chat reads idle.
    if (!failed && (!attached || !sent) && this.attached?.sessionId === sid && !this.attached.getIsBusy()) this.onCompletion(sid, false);
  }

  /** Busy went true->false for the active session. Auto-flush unless Claude is
   * asking a question (hold for the answer) or the user is mid-compose. When we
   * defer for composing, a self-retry timer keeps trying so the flush still
   * fires if the user simply WAITS (the input/blur-driven notifyDraftActivity
   * never fires when they don't touch the composer). */
  onCompletion(sid: string, isQuestion: boolean): void {
    if (sid !== this.sid) return;
    if (this.sendingNow.get(sid)?.holdCompletion) return;
    if (this.itemsForActive().length === 0) return;
    if (isQuestion && !this.hasAuqAnswerFor(sid)) return;
    if (this.attached?.isComposing() || this.render.isEditingRow()) {
      this.deferredSid = sid;
      this.scheduleDeferRetry();
      return;
    }
    void this.flush(false);
  }

  /** The composer's draft changed (input/blur). Retry a deferred auto-flush
   * once the user has stopped composing and the session is idle. */
  notifyDraftActivity(): void {
    const a = this.attached;
    if (!a) return;
    if (this.deferredSid && this.deferredSid === this.sid && !a.isComposing() && !a.getIsBusy() && !this.render.isEditingRow()) {
      this.deferredSid = null;
      this.clearDeferRetry();
      void this.flush(false);
    }
  }

  /** HeldRenderHost: a held row lost focus - same retry as notifyDraftActivity. */
  onRowBlur(): void {
    this.notifyDraftActivity();
  }

  /** Poll until a deferred flush can fire on its own: once the user stops
   * composing (the 2s keystroke window lapses) and the session is idle, send.
   * If they're still actively typing or the session is busy again, keep waiting
   * — this never force-interrupts an in-progress draft, it only covers the
   * "staged a message and walked away" case the blur/input path missed. */
  private scheduleDeferRetry(): void {
    if (this.deferRetryTimer !== null) return; // already polling
    this.deferRetryTimer = setTimeout(() => {
      this.deferRetryTimer = null;
      const a = this.attached;
      if (!this.deferredSid || this.deferredSid !== this.sid) return;
      if (!a || this.itemsForActive().length === 0) { this.deferredSid = null; return; }
      if (a.isComposing() || a.getIsBusy() || this.render.isEditingRow()) {
        // The PC sends a hidden sub's queue once it sits untouched, which a row
        // being edited must not look like.
        if (this.render.isEditingRow()) {
          for (const i of this.itemsForActive()) this.sync.edit(this.deferredSid, i.id, i.blocks);
        }
        this.scheduleDeferRetry(); // still typing / busy — check again shortly
        return;
      }
      this.deferredSid = null;
      void this.flush(false);
    }, DEFER_RETRY_MS);
  }

  private clearDeferRetry(): void {
    if (this.deferRetryTimer !== null) {
      clearTimeout(this.deferRetryTimer);
      this.deferRetryTimer = null;
    }
  }

  // ---- rendering (delegated to HeldMessagesRender; this class is its host) -

  renderChip(): void {
    this.render.renderChip();
  }

  /** Ctrl+Z pop-back: pull the most-recently-staged item off the active
   *  session's queue and return its blocks, same removal path as removeItem
   *  (syncs the drop to the daemon, re-renders the chip). Null if nothing's
   *  queued. Repeated calls walk the queue LIFO, one item per press. */
  popLastForActive(): ContentBlock[] | null {
    const sid = this.sid;
    if (!sid) return null;
    const list = this.map.get(sid) ?? [];
    const last = list[list.length - 1];
    if (!last) return null;
    this.map.set(sid, list.slice(0, -1));
    this.persist();
    this.released(sid, [last]);
    this.sync.remove(sid, last.id);
    this.render.renderChip();
    this.attached?.onChange();
    return last.blocks;
  }

  /** The daemon injected these items into a still-running turn instead of
   *  waiting for it to end (hooks_server::nudge), so they are sent, not
   *  queued. Drops them locally WITHOUT syncing a remove back: the daemon
   *  already removed them from its own list, and a redundant
   *  `remove_held_message` would race a same-id item staged since.
   *
   *  Works for any session, mounted or not - a chat delivering a nudge in the
   *  background must not keep showing a chip for a message it already sent. */
  markDelivered(sid: string, ids: number[]): void {
    const gone = new Set(ids);
    this.dropDelivered(sid, (i) => gone.has(i.id));
  }

  /** markDelivered's removal, by predicate so sendNow can match the exact items
   *  it judged injected (ids can collide between a failed item and a later one). */
  private dropDelivered(sid: string, isGone: (i: HeldItem) => boolean): void {
    const list = this.map.get(sid);
    if (!list?.length) return;
    const remaining = list.filter((i) => !isGone(i));
    if (remaining.length === list.length) return;
    this.map.set(sid, remaining);
    this.persist();
    this.released(sid, list.filter(isGone));
    if (this.attached?.sessionId === sid) {
      this.render.renderChip();
      this.attached.onChange();
    }
  }

  /** HeldRenderHost: drop one staged item (dropdown row emptied/removed). */
  removeItem(id: number): void {
    const sid = this.sid;
    if (!sid) return;
    const list = this.map.get(sid) ?? [];
    this.map.set(sid, list.filter((i) => i.id !== id));
    this.persist();
    this.released(sid, list.filter((i) => i.id === id));
    this.sync.remove(sid, id);
  }

  /** HeldRenderHost: live text edit of a staged row (caret-preserving, no re-render). */
  editItem(id: number, text: string): void {
    const sid = this.sid;
    const item = this.itemsForActive().find((i) => i.id === id);
    if (!item) return;
    item.blocks = [{ type: "text", text }];
    delete item.sendId;
    this.persist();
    if (sid) this.sync.edit(sid, id, item.blocks);
  }

  /** HeldRenderHost: flush a row's pending edit push immediately (row blur). */
  flushEditPush(id: number): void {
    this.sync.flushEdit(id);
  }
}
