// The Feed zone (docs/chat-dashboard-feed-spec.md): Claude's messages to Joe as colour-edged rows.
// It owns the DOM inside the zone's fixed `.fd-host` like the Answers card does, so a
// re-derive never wipes an open row, a half-read Context fold or a row mid-animation: the rows are
// kept by key and only the ones whose markup changed are patched, inside the same node.
//
// An item that is leaving stays where it is in the list until its exit ran, and the others are never
// moved around it: a moved node replays its animations and reloads its iframes. How an item moves is
// feed-motion.ts.
//
// Behaviour kept here: click opens a row (every row starts closed), x or Delete dismisses with an
// animated exit, Ctrl+Z restores the last dismiss, mute or Clear all from an in-memory stack, the History tab lists what left
// the Feed (feed-history.ts, one line each, with the way back), Clear all in the header takes every card that is not pinned as one
// undo batch (feed-clear-all.ts), the card menu (a right click or long press) and the touch swipe (feed-menu.ts, feed-swipe.ts) pin, mute, reply and dismiss, a stored
// legacy card still reads, the Context fold
// (Joe's own messages only) reads the chat's transcript through `feed_context`, and a right click or Shift+F10 on a row opens the card
// menu above (onCardMenu), taking the click from the writing chat's menu that chatMenuAttr's mark would open. A row never leaves
// while the pointer or keyboard focus is on the Feed; it goes once they leave.

import { showToast } from "../../../shared/toast";
import { rodgeIdOfKey } from "../../../shared/chat/dashboard/rodge-drafts-model";
import { type FeedRow, type FeedState } from "../../../shared/chat/dashboard/feed-model";
import { tinyButtonAnswer } from "./feed-yesno";
import { draftCardOf, draftsById } from "../../../shared/chat/dashboard/draft-card-model";
import { FeedDrafts } from "./feed-draft-card";
import { FeedRodge } from "./feed-rodge-draft";
import { FeedRail } from "./feed-rail";
import { enterItem } from "./feed-motion";
import { drawnState, markKeysOf } from "../../../shared/chat/dashboard/topic-feed";
import type { TopicMarks } from "../../../shared/chat/dashboard/topic-model";
import { frameHtml, headHtml, itemKeyOf, listItems, rowHtml, sourceDetails, type FeedCtx, type FeedHtmlCtx } from "./feed-html";
import { FeedHistory } from "./feed-history";
import { FeedMarks } from "./feed-card-marks";
import { FeedClearing } from "./feed-card-clearing";
import { buildNode, FeedNodes, introduce } from "./feed-card-nodes";
import { FeedRing } from "./feed-card-ring";
import type { FeedDeps } from "./feed-card-deps";
import { scrollerOf, swapIn, syncTabs, TabScroll, type FeedTab } from "./feed-tabs";
import { FeedFolds, growFrom } from "./feed-card-folds";
import { focusNeighbour, handleRowKey, isReplyKey, type KeyHost } from "./feed-card-keys";
import { clearableCards } from "./feed-clear-all";
import { isAnyModalOpen } from "../../../shared/modal-input-lock";
import { stopKindFor, stopShowing } from "./feed-stop";
import { attachTooltips } from "../../../shared/row-tooltip";
import { closeFeedMenu, contextMenuFromKey, feedMenuOpen, feedMenuItems, openFeedMenu, type FeedMenuId } from "./feed-menu";
import { captureTops, daysShown, pinSignature, playFlip } from "./feed-pins";
import { FeedSwipe } from "./feed-swipe";
import { hydrateFaces, openFace, type FaceMode } from "./feed-face";
import "./feed-card.css";
import "./feed-visual-slot.css";
import "./feed-menu.css";

/** How long after the pointer moved over a card an R still means "reply to it" while the (empty) message box holds focus. */
const HOVER_REPLY_MS = 4000;

/** The topic keys of the cards drawn under a day header, up to the next header (a Pinned header ends a day too). */
function dayKeysUnder(button: HTMLElement): string[] {
  const keys: string[] = [];
  for (let n = button.closest(".fd-item")?.nextElementSibling ?? null; n && !n.querySelector(":scope > .fd-day"); n = n.nextElementSibling) {
    const key = (n as HTMLElement).dataset.fdItem;
    if (key) keys.push(key);
  }
  return keys;
}

const INTERACTIVE ="button, a, input, textarea, select, details, summary, .file-ref, .attachment-chip, .copyable-block, [data-act], .fd-dr-ed, .fd-dr-rodge, .fd-yn, .fd-rem, .fd-visf";

export class FeedCard {
  private host: HTMLElement | null = null;
  private listEl: HTMLElement | null = null;
  private headEl: HTMLElement | null = null;
  private state: FeedState | null = null;
  /** The first rows drawn after the wait animate in (staggered) instead of appearing. */
  private intro = false;
  /** The last draw showed the loading rows: the next real one is the first after the wait. */
  private waited = false;
  /** Which tab shows. In memory only: a refresh opens on the Feed, where what needs Joe is. */
  private tab: FeedTab = "feed";
  private readonly tabScroll = new TabScroll();
  private histEl: HTMLElement | null = null;
  private history: FeedHistory | null = null;
  private readonly open = new Set<string>();
  private readonly ctxOpen = new Set<string>();
  /** Cards whose "N updates" fold is open. */
  private readonly updOpen = new Set<string>();
  /** Draft cards on their Note tab, and the ones whose Note Joe has opened (the unread dot): in memory, per chat, like the folds. */
  private readonly noteTab = new Set<string>();
  private readonly noteRead = new Set<string>();
  /** Cards whose charts are opened under the body. */
  private readonly visOpen = new Set<string>();
  private readonly ctx = new Map<string, FeedCtx>();
  /** The drawn cards by key (a topic card's key, or a legacy card's own), live and in History. */
  private readonly rows = new Map<string, FeedRow>();
  /** Which card each message key (what a mark is stored under) belongs to. */
  private readonly cardOfMark = new Map<string, string>();
  /** The markup each drawn item was last built from: an unchanged one is never touched. */
  private readonly htmls = new Map<string, string>();
  /** Rows just brought back: they slide in from the side they were swiped to. */
  private readonly returning = new Set<string>();
  /** The pinned cards as last drawn: a change of it slides the list into its new order (feed-pins.ts). */
  private pinSig = "";
  private swipe: FeedSwipe | null = null;
  private pointerIn = false;
  private drawnOnce = false;
  /** Counts chat changes: a Context read that began in another chat is dropped. */
  private epoch = 0;
  private disposed = false;
  /** What Joe dismissed, pinned, muted and so on: read from the daemon and written back (feed-card-marks.ts). */
  private readonly store: FeedMarks;
  /** What takes a card away or brings it back, with its undo (feed-card-clearing.ts). */
  private readonly clearing: FeedClearing;
  private readonly nodes = new FeedNodes({
    list: () => this.listEl,
    released: (key) => { this.htmls.delete(key); this.rail.releaseRow(key); },
  });
  private readonly ring = new FeedRing(() => this.listEl);
  /** The detail cards of open rows: the rail left of the Feed, or inside the row where there is no room (feed-rail.ts). */
  private readonly rail = new FeedRail({
    rowEl: (key) => this.nodes.item(key)?.querySelector<HTMLElement>(".fd-row") ?? null,
    links: () => Array.from(this.listEl?.querySelectorAll<HTMLElement>(".fd-dlink") ?? []),
    decorate: (root) => this.deps.decorate(root),
    closed: (key) => this.refreshHtml(key),
  });
  /** Opening a row, its Context fold and its N updates fold (feed-card-folds.ts). */
  private readonly folds = new FeedFolds({
    open: this.open, ctxOpen: this.ctxOpen, updOpen: this.updOpen, noteTab: this.noteTab, noteRead: this.noteRead, visOpen: this.visOpen, ctx: this.ctx, rail: this.rail,
    row: (key) => this.rows.get(key), item: (key) => this.nodes.item(key), build: (html) => buildNode(html), hctx: () => this.hctx(),
    cache: (key, html) => { this.htmls.set(key, html); }, decorate: (root) => this.deps.decorate(root),
    sessionId: () => this.deps.sessionId(), epoch: () => this.epoch,
  });
  /** The opened draft cards' editors (feed-draft-card.ts). */
  private readonly drafts = new FeedDrafts({
    // A draft another project wrote (the Jarvis Feed) lives in that project's store: its ask names the chat.
    sessionId: (key) => this.rows.get(key)?.ask?.storeChat ?? this.rows.get(key)?.ask?.chatId ?? this.deps.sessionId(),
    card: (key) => { const r = this.rows.get(key); return r ? draftCardOf(r, draftsById(this.deps.drafts())) : null; },
    changed: () => this.deps.refreshDrafts(),
    ask: {
      hint: (card) => this.deps.askDraft.hint(card), send: (card, note, body) => this.deps.askDraft.send(card, note, body),
      check: (card, body, thenSend) => this.deps.askDraft.check(card, body, thenSend),
    },
    // A Send pressed in the open card folds it first: the hold and its Undo live on the closed card.
    close: (key) => { if (this.open.has(key)) this.foldDraft(key); },
  });
  /** The opened rodge draft cards' editors (feed-rodge-draft.ts). */
  private readonly rodge = new FeedRodge({
    pointers: () => this.deps.rodgeDrafts(),
    changed: () => this.deps.refreshRodge(),
    close: (key) => { if (this.open.has(key)) this.foldDraft(key); },
  });
  private readonly keyHost: KeyHost = {
    list: () => this.listEl, rail: this.rail, dismiss: (keys) => this.dismiss(keys),
    replyTo: (key) => this.replyTo(key), toggleOpen: (key) => { this.store.markSeen(key); this.toggleOpen(key); }, toggleDetail: (key, id, kb) => this.toggleDetail(key, id, kb),
  };

  /** The card the pointer is over, for R (a hover is what shows the Reply button, so the key follows it). */
  private hovered: HTMLElement | null = null;
  /** When the pointer last moved over the Feed: an empty message box lets R through to a card only for a moment after that. */
  private movedAt = 0;

  private readonly onDocKey = (e: KeyboardEvent): void => this.docKey(e);
  // Capture phase: the composer's stray-input relay (a bubbling document listener) would type the R into the message box first.
  private readonly onDocKeyCapture = (e: KeyboardEvent): void => this.hoverReply(e);
  private readonly onWindowFocus = (): void => void this.store.reread();

  constructor(private readonly deps: FeedDeps) {
    this.store = new FeedMarks({
      sessionId: () => deps.sessionId(), legacy: (sid) => deps.legacy(sid), schedule: () => deps.schedule(), draw: () => this.draw(),
      resetForOtherChat: () => this.resetForOtherChat(), becameReady: () => { this.intro = true; },
      rows: this.rows, cardOfMark: this.cardOfMark, returning: this.returning,
    });
    this.clearing = new FeedClearing({
      deps, rows: this.rows, returning: this.returning, item: (key) => this.nodes.item(key), leave: (el, how, delay) => this.nodes.leave(el, how, delay),
      shown: () => this.shown(),
    }, this.store);
    if (typeof document !== "undefined") {
      document.addEventListener("keydown", this.onDocKey);
      document.addEventListener("keydown", this.onDocKeyCapture, true);
    }
    if (typeof window !== "undefined") window.addEventListener("focus", this.onWindowFocus);
  }

  /** The ids of rodge's drafts whose card is open now. */
  openRodgeIds(): string[] {
    const ids: string[] = [];
    for (const key of this.open) {
      const id = rodgeIdOfKey(key);
      if (id) ids.push(id);
    }
    return ids;
  }

  /** What Joe dismissed or restored, for the dashboard's derive. A stable object while nothing changed. */
  marks(): TopicMarks {
    return this.store.marksObj;
  }

  /** True once the chat's dismissed state is known: until then no Feed row is drawn, so none may be counted either. */
  marksKnown(): boolean {
    return this.store.ready();
  }

  /** Also called before each derive: a legacy card can be the only thing a chat's Feed holds. */
  ensureLoaded(): void {
    this.store.ensureLoaded();
  }

  /** Dismisses rows: they animate out at once, the daemon keeps the mark, and Ctrl+Z can bring them back. */
  dismiss(keys: string[], how: "swipe" | "swipe-left" = "swipe"): void {
    // A put-aside draft's x (or swipe) deletes the draft itself: with it gone its card leaves the derive, so it never sits
    // in History holding a draft nothing else can reach.
    const rest: string[] = [];
    for (const key of keys) {
      const parked = this.parkedOf(key);
      if (parked) this.deps.parkedDrafts!.discard(parked);
      else rest.push(key);
    }
    if (rest.length) this.clearing.dismiss(rest, how);
  }

  /** Brings cards back: each card's messages are restored. */
  restore(keys: string[]): void {
    this.clearing.restore(keys);
  }

  /** A Done or Snooze never reached the daemon: the card stands again. */
  restoreReminder(key: string): void {
    this.restore([key]);
  }

  /** A tiny answer never reached the daemon: the question stands again. */
  restoreTiny(id: string): void {
    // Another chat's question answered by a button on its ask card comes back as that card (its row is not drawn while held).
    const ask = this.clearing.pickKey(id);
    this.restore([`tiny:${id}`, ...(ask ? [ask] : [])]);
  }

  /** Called after every derive: the zone's fixed host and the feed it holds (null when the zone is not drawn). */
  update(host: HTMLElement, state: FeedState | null): void {
    if (this.disposed) return;
    this.ensureLoaded();
    if (host !== this.host) this.attach(host);
    this.state = state && drawnState(state);
    this.draw();
  }

  detach(): void {
    if (this.host) {
      this.host.removeEventListener("click", this.onClick);
      this.host.removeEventListener("contextmenu", this.onCardMenu);
      this.host.removeEventListener("keydown", this.onKey);
      this.host.removeEventListener("input", this.onInput);
      this.host.removeEventListener("pointerenter", this.onEnter);
      this.host.removeEventListener("pointerleave", this.onLeave);
      this.host.removeEventListener("focusout", this.onFocusOut);
      this.host.removeEventListener("contextmenu", this.ring.onContext, true);
      this.host.removeEventListener("pointerover", this.onOver);
      this.host.removeEventListener("pointermove", this.onMove);
    }
    this.swipe?.dispose();
    this.swipe = null;
    // Typed text is written before the nodes go.
    this.drafts.dispose();
    this.rodge.dispose();
    closeFeedMenu();
    this.rail.detach();
    this.host = null;
    this.listEl = null;
    this.headEl = null;
    this.history?.dispose();
    this.history = null;
    this.histEl = null;
    this.htmls.clear();
    this.drawnOnce = false;
    // The leave event goes to the old host, so a pointer that was over it would otherwise count as still there.
    this.pointerIn = false;
  }

  dispose(): void {
    this.disposed = true;
    this.ring.clear();
    this.store.dispose();
    this.detach();
    if (typeof document !== "undefined") {
      document.removeEventListener("keydown", this.onDocKey);
      document.removeEventListener("keydown", this.onDocKeyCapture, true);
    }
    if (typeof window !== "undefined") window.removeEventListener("focus", this.onWindowFocus);
  }

  /** The dashboard now shows another chat: nothing of the last one's rows, marks or open state may carry over. */
  private resetForOtherChat(): void {
    // Typed text goes to the draft it was typed in before the list is emptied.
    this.drafts.dispose();
    this.rodge.dispose();
    this.clearing.reset();
    closeFeedMenu();
    this.swipe?.closeTray();
    this.pinSig = "";
    this.store.reset();
    this.tab = "feed";
    this.tabScroll.reset();
    this.history?.reset();
    this.applyTab(false);
    this.rail.closeAll();
    this.open.clear();
    this.ctxOpen.clear();
    this.updOpen.clear();
    this.noteTab.clear();
    this.noteRead.clear();
    this.visOpen.clear();
    this.ctx.clear();
    this.rows.clear();
    this.cardOfMark.clear();
    this.htmls.clear();
    this.returning.clear();
    this.epoch++;
    this.ring.clear();
    this.drawnOnce = false;
    this.intro = false;
    this.listEl?.replaceChildren();
    if (this.headEl) delete this.headEl.dataset.sig;
  }

  // ---- The card menu ----------------------------------------------------------------------

  private openMenu(key: string, anchor: HTMLElement, fromKeyboard: boolean, at?: { x: number; y: number }): void {
    const row = this.rows.get(key);
    if (!row || row.reason || !this.nodes.item(key)) return;
    openFeedMenu({
      anchor, fromKeyboard, at,
      items: feedMenuItems(row, stopKindFor(row, this.deps.projectId())),
      restore: () => this.nodes.item(key)?.querySelector<HTMLElement>("[data-fd-key]") ?? anchor,
      pick: (id) => this.pickMenu(id, key, fromKeyboard),
    });
  }

  private pickMenu(id: FeedMenuId, key: string, fromKeyboard: boolean): void {
    switch (id) {
      case "reply": this.replyTo(key); break;
      case "pin": this.clearing.togglePin(key); break;
      case "mute": this.clearing.toggleMute(key); break;
      case "stop-all":
      case "stop-here": {
        const row = this.rows.get(key);
        if (row) void stopShowing(row, id === "stop-all" ? "all" : "here", this.deps.projectId()).catch((err) => console.error("[feed] stopping a kind failed", err));
        break;
      }
      case "ask": {
        // The draft card's own note box: the card opens first when it is closed.
        if (!this.open.has(key)) this.toggleOpen(key);
        this.drafts.askAgain(key);
        return;
      }
      case "dismiss": {
        const row = this.nodes.item(key)?.querySelector<HTMLElement>(".fd-row");
        if (row) focusNeighbour(this.listEl, row);
        this.dismiss([key]);
        return;
      }
    }
    // The menu's own button is gone; a key user lands back on the card.
    if (fromKeyboard) this.nodes.item(key)?.querySelector<HTMLElement>("[data-fd-key]")?.focus({ preventScroll: true });
  }

  // ---- Drawing -------------------------------------------------------------------------

  private attach(host: HTMLElement): void {
    this.detach();
    this.host = host;
    host.innerHTML = `<div class="fd-card"></div>`;
    const card = host.firstElementChild as HTMLElement;
    card.innerHTML = frameHtml();
    // The kind marks' hover tips (feed-kind-marks.ts): one delegated listener for the live list and History alike.
    attachTooltips(card, { placement: "below" });
    this.headEl = card.querySelector<HTMLElement>(".fd-head");
    this.listEl = card.querySelector<HTMLElement>(".fd-list");
    this.histEl = card.querySelector<HTMLElement>(".fd-hist");
    this.history = new FeedHistory(this.histEl!, {
      restore: (key) => this.restore([key]),
      decorate: (root) => this.deps.decorate(root),
      sessionId: () => this.deps.sessionId(),
    }, this.headEl);
    this.applyTab(false);
    host.addEventListener("click", this.onClick);
    host.addEventListener("contextmenu", this.onCardMenu);
    host.addEventListener("keydown", this.onKey);
    host.addEventListener("input", this.onInput);
    host.addEventListener("pointerenter", this.onEnter);
    host.addEventListener("pointerleave", this.onLeave);
    host.addEventListener("focusout", this.onFocusOut);
    host.addEventListener("contextmenu", this.ring.onContext, true);
    host.addEventListener("pointerover", this.onOver);
    host.addEventListener("pointermove", this.onMove);
    this.rail.attach(host, this.listEl!);
    this.swipe = new FeedSwipe(host, {
      canDismiss: (key) => { const r = this.rows.get(key); return !!r && !r.live && !r.reason; },
      canPin: (key) => { const r = this.rows.get(key); return !!r && !r.reason && !r.sources; },
      dismiss: (key) => this.dismiss([key], "swipe-left"),
      pin: (key) => this.clearing.togglePin(key),
    });
  }

  private hctx(): FeedHtmlCtx {
    const drafts = draftsById(this.deps.drafts());
    return {
      sessionId: this.deps.sessionId(), open: this.open, updOpen: this.updOpen, noteTab: this.noteTab, noteRead: this.noteRead, visOpen: this.visOpen, ctxOpen: this.ctxOpen, ctx: this.ctx,
      task: (id) => this.deps.task(id), previews: this.deps.previews(), now: Date.now(),
      details: this.rail.keys(), inline: this.rail.inline(),
      draft: (row) => draftCardOf(row, drafts),
      faces: this.faceMode(),
    };
  }

  /** The Jarvis chat leads each card another project holds with that project's face: in a column on a desktop, in
   *  the card's second line on a phone's paged dashboard, which has no width for a column. Any other chat draws none. */
  private faceMode(): FaceMode {
    if (!this.deps.jarvis?.()) return null;
    return this.host?.closest('[data-chat-view="pages"]') ? "inline" : "side";
  }

  /** The placeholder id of the put-aside draft the live card `key` stands for, when its source can act on it. */
  private parkedOf(key: string): string | null {
    const row = this.rows.get(key);
    return row?.parkedDraft && !row.reason && this.deps.parkedDrafts ? row.parkedDraft : null;
  }

  /** Opens or closes a card. A draft card swaps its closed look (words and buttons) for the editor, so its markup is drawn again. */
  private toggleOpen(key: string): void {
    // A put-aside draft's card has nothing to unfold: opening it reopens the draft (click, Enter and Reply all land here).
    const parked = this.parkedOf(key);
    if (parked) {
      this.deps.parkedDrafts!.open(parked);
      return;
    }
    // Words typed into a rodge draft that rodge does not hold yet are never folded away by a stray click.
    if (this.open.has(key) && this.rodge.dirty(key)) {
      showToast("Save the draft first, or press its back arrow.");
      return;
    }
    this.foldDraft(key);
  }

  /** The fold itself, with no guard: the editor's own Back and a finished send close their card through it. */
  private foldDraft(key: string): void {
    this.folds.toggleOpen(key);
    const row = this.rows.get(key);
    const item = this.nodes.item(key);
    const el = item?.querySelector<HTMLElement>(":scope > .fd-row");
    if (!item || !el || row?.kind !== "draft" || row.sources) return;
    const was = el.offsetHeight;
    const html = rowHtml(row, this.hctx());
    this.nodes.patch(item, html);
    this.htmls.set(key, html);
    this.drafts.sync(this.listEl);
    this.rodge.sync(this.listEl);
    growFrom(el, was);
    if (this.open.has(key)) el.querySelector<HTMLElement>(".fd-dr-body")?.focus({ preventScroll: true });
  }

  /** Rows to draw: the live ones (what left is on the History tab). */
  private shown(): FeedRow[] {
    const s = this.state;
    if (!s) return [];
    // Joe's newest mark counts before the derive that carries it: the pointer leaving draws from the
    // old state, which would turn a leaving row around and then hold it under the focus.
    // A card goes with its last message: one still standing keeps it.
    return s.live.filter((r) => (r.live || !markKeysOf(r).every((k) => this.store.dismissed.has(k))) && (!r.sources || this.store.legacy.some((c) => c.key === r.key)));
  }

  private holding(): boolean {
    const a = document.activeElement;
    return this.pointerIn || (!!a && !!this.listEl && this.listEl.contains(a));
  }

  private draw(): void {
    const list = this.listEl;
    const host = this.host;
    if (!list || !host) return;
    const gated = !this.store.ready() || !!this.state?.loading;
    // No row and no empty text while the dismissed state or the chat's history is unknown: the card shows its
    // shimmer rows (feed-card.css), and the rows animate in once both are known.
    host.closest(".cdash-feed")?.classList.toggle("is-loading", gated);
    // Set before the gate, so the shimmer rows already keep the faces' column.
    host.querySelector(".fd-card")?.classList.toggle("has-faces", this.faceMode() === "side");
    if (gated) {
      this.waited = true;
      return;
    }
    if (this.waited) {
      this.waited = false;
      this.intro = true;
    }
    const rows = this.shown();
    // The pinned cards changed: the list is about to change order, so every item's place is read first and slid from afterwards.
    const pins = pinSignature(rows);
    const flip = this.drawnOnce && pins !== this.pinSig ? captureTops(list) : null;
    this.pinSig = pins;
    this.rows.clear();
    this.cardOfMark.clear();
    for (const r of [...(this.state?.live ?? []), ...(this.state?.hidden ?? [])]) {
      // A legacy card's detail links open the details of the messages behind it.
      this.rows.set(r.key, r.sources ? { ...r, details: sourceDetails(r.sources) } : r);
      for (const k of markKeysOf(r)) this.cardOfMark.set(k, r.key);
    }
    // A card whose row folded, left or lost its detail goes before the rows are drawn from it.
    this.rail.prune(this.rows, this.open);
    this.drawHead();
    this.history?.update(this.state?.hidden ?? [], this.tab === "history", Date.now());
    const h = this.hctx();
    const wanted = listItems(rows.map((r) => this.rows.get(r.key) ?? r), h, daysShown(rows, h.now));
    const keep = new Set(wanted.map((w) => w.key));
    const existing = new Map<string, HTMLElement>();
    for (const el of Array.from(list.children) as HTMLElement[]) {
      if (el.classList.contains("is-leaving")) continue;
      const k = el.dataset.fdItem;
      if (k && k !== "empty") existing.set(k, el);
    }
    const active = document.activeElement as HTMLElement | null;
    const focusKey = active?.closest<HTMLElement>("[data-fd-key]") ? itemKeyOf(active) : null;
    // A focused detail link keeps focus when its row is patched, so Enter/Esc keep working from it.
    const focusLink = active?.classList.contains("fd-dlink") ? active.dataset.d ?? null : null;
    const held = this.holding();
    const dismissedNow = new Set((this.state?.hidden ?? []).filter((r) => r.reason === "Dismissed").map((r) => r.key));
    // Rows first, then the day headers: a header waits for the rows under it.
    const gone = [...existing].filter(([k]) => !keep.has(k)).sort(([a], [b]) => Number(a.startsWith("day:")) - Number(b.startsWith("day:")));
    const stuck = new Set<Element>();
    const dayless = !wanted.some((w) => w.key.startsWith("day:"));
    for (const [k, el] of gone) {
      const isDay = k.startsWith("day:");
      // A row never leaves under the pointer or the keyboard focus: it goes once they do.
      if (held && !isDay) {
        stuck.add(el);
        // A draft marked sent under the pointer draws its sent look where it stands, and goes once the pointer does.
        const away = this.rows.get(k);
        if (away?.kind === "draft" && away.reason) {
          const html = rowHtml(away, h);
          if (this.htmls.get(k) !== html) {
            this.nodes.patch(el, html);
            this.htmls.set(k, html);
          }
        }
        continue;
      }
      // Nor does the header over such a row, or any header while the list is to have none: the row would move up.
      if (isDay && stuck.size > 0 && (dayless || this.nodes.rowsUnder(el).some((r) => stuck.has(r)))) continue;
      existing.delete(k);
      this.nodes.leave(el, dismissedNow.has(k) ? "swipe" : "fade", isDay ? this.nodes.delayUnder(el) : 0);
    }
    const entering: [HTMLElement, "above" | "side"][] = [];
    const built: HTMLElement[] = [];
    // Wanted again before its exit ended (Ctrl+Z, a refused dismiss): the same node turns around, once the
    // walk below has patched it, so the height it opens to is the new markup's.
    const reviving = new Set<Element>();
    for (const w of wanted) {
      if (existing.has(w.key)) continue;
      const el = this.nodes.leavingItem(w.key);
      if (!el) continue;
      reviving.add(el);
      existing.set(w.key, el);
      this.returning.delete(w.key);
    }
    // Leaving and held items keep their place: the walk steps over them instead of moving others around them.
    const stays = (el: Element): boolean => {
      const k = (el as HTMLElement).dataset.fdItem ?? "";
      return (el.classList.contains("is-leaving") && !reviving.has(el)) || !existing.has(k) || !keep.has(k);
    };
    let cursor: Element | null = list.firstElementChild;
    for (const w of wanted) {
      while (cursor && stays(cursor)) cursor = cursor.nextElementSibling;
      let el = existing.get(w.key) ?? null;
      if (!el) {
        el = buildNode(w.html);
        built.push(el);
        if (this.intro) {
          introduce(el, built.length - 1);
        } else if (this.drawnOnce) {
          entering.push([el, this.returning.has(w.key) ? "side" : "above"]);
        }
        this.htmls.set(w.key, w.html);
      } else if (this.htmls.get(w.key) !== w.html) {
        this.nodes.patch(el, w.html);
        built.push(el);
        this.htmls.set(w.key, w.html);
        if (focusKey === w.key && !el.contains(document.activeElement)) {
          const link = focusLink === null ? null : Array.from(el.querySelectorAll<HTMLElement>(".fd-dlink")).find((l) => l.dataset.d === focusLink);
          (link ?? el.querySelector<HTMLElement>("[data-fd-key]"))?.focus({ preventScroll: true });
        }
      }
      this.returning.delete(w.key);
      if (el === cursor) cursor = cursor.nextElementSibling;
      else list.insertBefore(el, cursor);
    }
    const empty = rows.length === 0;
    list.dataset.empty = empty ? "true" : "false";
    this.drawEmpty(list, empty, entering);
    // Only what Joe opened is markdown: a closed row's text stays plain, so no link or chip appears inside a clamped line.
    // A row rebuilt with a detail unfolded inside it gets the card's body the same passes.
    for (const el of built) el.querySelectorAll<HTMLElement>(".fd-row.is-open .fd-text, .fd-ctx.is-open .fd-ctx-in, .fd-dcard-b").forEach((n) => this.deps.decorate(n));
    this.deps.mountPreviews();
    hydrateFaces(list);
    // Last, so each height is measured with its content in place.
    for (const el of reviving) this.nodes.revive(el as HTMLElement);
    for (const [el, from] of entering) enterItem(el, from, el.dataset.fdItem === "empty" ? this.nodes.delayUnder(null) : 0);
    if (flip) {
      playFlip(list, flip);
      // A moved node loses focus; the card Joe was on keeps it.
      if (focusKey && !host.contains(document.activeElement)) this.nodes.item(focusKey)?.querySelector<HTMLElement>("[data-fd-key]")?.focus({ preventScroll: true });
    }
    this.drafts.sync(list);
    this.rodge.sync(list);
    this.drawnOnce = true;
    this.intro = false;
    this.rail.relayout();
  }

  /** The header strip, patched: the tabs and Clear all stay the same nodes when the tab changes. */
  private drawHead(): void {
    const head = this.headEl;
    if (!head) return;
    const html = headHtml(this.tab, clearableCards(this.shown()).length > 0);
    if (head.dataset.sig === html) return;
    head.dataset.sig = html;
    const fresh = document.createElement("div");
    fresh.innerHTML = html;
    syncTabs(head, this.tab);
    this.history?.setFilterAway(this.tab !== "history");
    const all = head.querySelector<HTMLButtonElement>(".fd-all");
    const next = fresh.querySelector<HTMLButtonElement>(".fd-all");
    if (!all || !next) return;
    all.disabled = next.disabled;
    all.classList.toggle("is-away", next.classList.contains("is-away"));
    if (next.hasAttribute("tabindex")) all.setAttribute("tabindex", "-1");
    else all.removeAttribute("tabindex");
  }

  /** Shows the pane of the tab: the other is `hidden`. A pane that arrives fades in, like Doing | Done. */
  private applyTab(animate: boolean): void {
    const feed = this.tab === "feed";
    for (const [el, on] of [[this.listEl, feed], [this.histEl, !feed]] as const) {
      if (!el) continue;
      const was = el.hidden;
      el.hidden = !on;
      if (on && was && animate) swapIn(el);
    }
  }

  /** A tab was chosen: each tab keeps its own place in the column. */
  private setTab(tab: FeedTab): void {
    if (tab === this.tab) return;
    const scroller = scrollerOf(this.listEl);
    this.tabScroll.save(this.tab, scroller);
    this.tab = tab;
    this.applyTab(true);
    this.tabScroll.restore(tab, scroller);
    this.draw();
  }

  /** "Nothing waiting for you." opens as the last rows close, and closes when a row arrives. */
  private drawEmpty(list: HTMLElement, empty: boolean, entering: [HTMLElement, "above" | "side"][]): void {
    const have = this.nodes.item("empty");
    if (!empty) {
      this.nodes.leave(have, "fade", 0);
      return;
    }
    if (have) return;
    const gone = this.nodes.leavingItem("empty");
    if (gone) {
      this.nodes.revive(gone);
      return;
    }
    const el = buildNode(`<div class="fd-item" data-fd-item="empty"><div class="fd-empty">Nothing waiting for you.</div></div>`);
    list.appendChild(el);
    if (this.intro) introduce(el, 0);
    else if (this.drawnOnce) entering.push([el, "above"]);
  }

  // ---- Events --------------------------------------------------------------------------

  private readonly onEnter = (): void => { this.pointerIn = true; };
  private readonly onLeave = (): void => {
    this.pointerIn = false;
    this.hovered = null;
    this.rail.highlight(null);
    this.draw();
  };
  private readonly onFocusOut = (e: FocusEvent): void => {
    if (e.relatedTarget instanceof Node && this.host?.contains(e.relatedTarget)) return;
    // Focus left the Feed: rows that stood in for the pointer's sake can go now.
    window.setTimeout(() => { if (!this.disposed) this.draw(); }, 0);
  };

  /** A right click, a long press or the context-menu key on a card opens its menu. A link, a field, a card's own
   *  body and a selection of text keep the menu they already have. */
  private readonly onCardMenu = (e: MouseEvent): void => {
    if (e.defaultPrevented) return;
    const t = e.target as HTMLElement;
    const row = t.closest<HTMLElement>(".fd-row[data-fd-key]");
    if (!row || t.closest("a[href], input, textarea, [contenteditable], iframe, img, video, .file-ref, .fd-dcard, .fd-dlink, .fd-tray, .mc-root")) return;
    if (window.getSelection()?.toString().trim()) return;
    const key = itemKeyOf(row);
    if (!this.rows.get(key)) return;
    // The claim: the document's chat menu and the shown-badly menu both stand down for a prevented event.
    e.preventDefault();
    // The context-menu key (or Shift+F10) puts the menu under the card and focuses its first item; a mouse and a long press open it at the pointer.
    const keyboard = contextMenuFromKey(e);
    this.openMenu(key, row, keyboard, keyboard ? undefined : { x: e.clientX, y: e.clientY });
  };

  private readonly onClick = (e: MouseEvent): void => {
    const t = e.target as HTMLElement;
    const act = t.closest<HTMLElement>("[data-act^='fd-']");
    const row = t.closest<HTMLElement>("[data-fd-key]");
    const key = itemKeyOf(row ?? t);
    // The click that ends a swipe, or the press that only shut the tray, is not a tap on a card.
    if (this.swipe?.eatsClick() && !t.closest(".fd-tray")) {
      e.stopPropagation();
      e.preventDefault();
      return;
    }
    // A card unfolded inside its row has its own x, and a click on its text is not a click on the row.
    const cardX = t.closest<HTMLElement>("[data-fd-rail-act='close']");
    if (cardX) {
      e.stopPropagation();
      this.rail.closeFromCard(cardX);
      return;
    }
    if (t.closest(".fd-dcard") && !act) return;
    // A tap anywhere on a card but its x counts as seen: the x clears the card. The tray's Pin is a place to act, not to read (it sits outside the row).
    // A face opens its project, which is not reading the card.
    if (row && act?.dataset.act !== "fd-x" && act?.dataset.act !== "fd-face") this.store.markSeen(key);
    if (act) {
      e.stopPropagation();
      this.act(act.dataset.act!, act, key);
      return;
    }
    // A preview row is cleared once Joe opens it; the dashboard's own handler opens the panel as the click bubbles on.
    if (t.closest("[data-act='open-preview']") && row?.dataset.kind === "preview") this.clearing.clearAs([key], "opened");
    if (!row || t.closest(INTERACTIVE)) return;
    // Selecting text to copy it is not a click to fold.
    if (window.getSelection()?.toString()) return;
    this.toggleOpen(key);
  };

  private act(name: string, el: HTMLElement, key: string): void {
    switch (name) {
      case "fd-x":
        if (el.closest(".fd-tray")) {
          // The card is already sitting to the left: it carries on that way.
          this.swipe?.forget();
          this.dismiss([key], "swipe-left");
        } else this.dismiss([key]);
        break;
      case "fd-pin":
        // The tray's Pin: the card slides back over it, and the pin moves the card.
        this.swipe?.closeTray();
        this.clearing.togglePin(key);
        break;
      case "fd-tick": this.clearing.tick(key, el.dataset.step ?? "", el); break;
      case "fd-reply": this.replyTo(key); break;
      case "fd-all": this.clearing.clearAll(); break;
      case "fd-day": this.clearing.clearDay(dayKeysUnder(el)); break;
      case "fd-tab": this.setTab(el.dataset.tab === "history" ? "history" : "feed"); break;
      case "fd-ctx": this.folds.toggleCtx(key); break;
      case "fd-upd": this.folds.toggleUpdates(key); break;
      case "fd-ctab": this.folds.setCardTab(key, el.dataset.ctab === "note"); break;
      case "fd-vis": this.folds.toggleVisuals(key); break;
      case "fd-earlier": void this.folds.loadCtx(key, true); break;
      case "fd-from": this.deps.openSub(el.dataset.sub ?? ""); break;
      case "fd-detail": this.toggleDetail(key, el.dataset.d ?? ""); break;
      case "fd-dr-open": this.toggleOpen(key); break;
      case "fd-dr-copy": void this.drafts.copy(key, el); break;
      case "fd-dr-send": this.drafts.send(key); break;
      case "fd-dr-send-open": void this.drafts.sendFromOpen(key); break;
      case "fd-dr-sent": void this.drafts.setState(key, "copied"); break;
      case "fd-dr-unsent": void this.drafts.setState(key, "needs-you"); break;
      case "fd-dr-archive": void this.drafts.setState(key, "archived"); break;
      case "fd-dr-goto": this.goToDraft(el.dataset.id ?? ""); break;
      case "fd-rem-done": this.clearing.actReminder(key, "done"); break;
      case "fd-rem-snooze": this.clearing.actReminder(key, "snooze"); break;
      case "fd-yn": this.clearing.answerTiny(key, tinyButtonAnswer(el)); break;
      case "fd-ask": this.clearing.answerPick(key, el.dataset.choice ?? ""); break;
      case "fd-secret-save": this.answerSecret(key, el.closest<HTMLElement>(".fd-yn"), false); break;
      case "fd-secret-cancel": this.answerSecret(key, el.closest<HTMLElement>(".fd-yn"), true); break;
      case "fd-face": openFace(el); break;
      default: break;
    }
  }

  /** A secret card's Save or Cancel. The typed value is read once into a local, the field is emptied before the daemon is asked, and
   *  the controls stay off until it answers: a value is never left in the page, and a second press cannot send it twice. */
  private answerSecret(key: string, strip: HTMLElement | null, cancel: boolean): void {
    const input = strip?.querySelector<HTMLInputElement>(".fd-secret-in");
    if (!strip || !input) return;
    const value = cancel ? null : input.value;
    if (value === "") return;
    input.value = "";
    const controls = Array.from(strip.querySelectorAll<HTMLElement>("input, button"));
    const off = (on: boolean): void => controls.forEach((c) => { (c as HTMLInputElement | HTMLButtonElement).disabled = on; });
    off(true);
    void this.clearing.answerSecret(key, value).then((took) => {
      // A refusal leaves the card (the field is empty: Joe pastes it again); the Save button waits for a typed value.
      if (took || !strip.isConnected) return;
      off(false);
      strip.querySelector<HTMLButtonElement>('[data-act="fd-secret-save"]')!.disabled = true;
      input.focus({ preventScroll: true });
    });
  }

  /** Save stays off until the field holds something. */
  private readonly onInput = (e: Event): void => {
    const field = e.target as HTMLElement;
    if (!field.classList.contains("fd-secret-in")) return;
    const save = field.closest<HTMLElement>(".fd-yn")?.querySelector<HTMLButtonElement>('[data-act="fd-secret-save"]');
    if (save) save.disabled = (field as HTMLInputElement).value === "";
  };

  private readonly onKey = (e: KeyboardEvent): void => {
    const t = e.target as HTMLElement;
    // Enter in a secret card's field saves it, and nothing else in the card reads the key.
    if (t.classList?.contains("fd-secret-in")) {
      if (e.key === "Enter" && !e.isComposing) {
        e.preventDefault();
        e.stopPropagation();
        const row = t.closest<HTMLElement>("[data-fd-key]");
        if (row) this.answerSecret(itemKeyOf(row), t.closest<HTMLElement>(".fd-yn"), false);
      }
      return;
    }
    handleRowKey(e, this.keyHost);
  };

  /** Reply (the hover button or R): the row is quoted above the message box, and sending clears it. */
  private replyTo(key: string): void {
    const row = this.rows.get(key);
    // A topic in History is a record, not something to answer.
    if (!row || row.reason) return;
    if (this.parkedOf(key)) {
      this.toggleOpen(key);
      return;
    }
    // An unanswered tiny yes/no takes the typed words as its answer (the card leaves, Ctrl+Z inside the undo window brings it back).
    if (row.tiny && row.tiny.answer === undefined && !row.tiny.choices?.length) {
      this.deps.reply(row, () => {}, (text) => this.clearing.answerTiny(key, text));
      return;
    }
    this.deps.reply(row, () => this.clearing.clearAs([key], "answered"));
  }

  /** R replies to the card under the pointer when focus is not in the Feed (a focused card handles its own R, feed-card-keys.ts).
   *  The message box has focus in nearly every open chat, so an EMPTY one lets R through, but only just after the pointer moved
   *  over the card: a message that starts with r ("run the tests") must stay typeable with the pointer resting on the Feed.
   *  Never in any other field, under a modal or with the card's menu open. */
  private hoverReply(e: KeyboardEvent): void {
    if (this.disposed || e.defaultPrevented || !isReplyKey(e) || !this.visible()) return;
    const t = e.target as HTMLElement | null;
    const row = this.hovered;
    if (!row?.isConnected || !t || this.host?.contains(t) || isAnyModalOpen() || feedMenuOpen()) return;
    if (t.closest(".fd-menu")) return;
    const field = t.closest<HTMLElement>("input, textarea, select, [contenteditable]");
    if (field) {
      const emptyBox = field instanceof HTMLTextAreaElement && field.classList.contains("composer-textarea") && field.value === "" && !!this.host?.closest(".session-pane")?.contains(field);
      if (!emptyBox || performance.now() - this.movedAt > HOVER_REPLY_MS) return;
    }
    e.preventDefault();
    e.stopPropagation();
    this.replyTo(itemKeyOf(row));
  }

  /** Whether this Feed is the one on screen (it stays mounted while its chat shows Messages or another chat is in front). */
  private visible(): boolean {
    if (!this.host?.isConnected || this.host.closest("[hidden]")) return false;
    const pane = this.host.closest(".session-pane");
    return !pane || pane.getAttribute("data-chat-view") === "dashboard";
  }

  /** Ctrl+Z restores the last dismiss, never while Joe types something in a text field. */
  private docKey(e: KeyboardEvent): void {
    if (this.disposed || e.defaultPrevented || !this.visible()) return;
    // Only the visible dashboard owns Ctrl+Z. (The attribute is chat-dashboard.ts's DASH_ATTR; importing it would loop back to this file.)
    if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== "z") return;
    const t = e.target as HTMLElement | null;
    const field = t?.closest<HTMLInputElement | HTMLTextAreaElement | HTMLElement>("input, textarea, [contenteditable]");
    if (field) {
      const text = "value" in field ? (field as HTMLInputElement).value : field.textContent ?? "";
      if (text.trim() !== "") return;
    }
    if (this.clearing.undoLast()) e.preventDefault();
  }

  /** A legacy card's draft button: brings that draft's own card into view and opens it. A draft that left the Feed shows its History line instead,
   *  and one that is nowhere says so, so the button is never a click that does nothing. */
  private goToDraft(id: string): void {
    const key = `draft:${id}`;
    const row = this.rows.get(key);
    if (!id || !row) {
      showToast("That draft is not in the Feed or in History.");
      return;
    }
    const off = !!row.reason;
    this.setTab(off ? "history" : "feed");
    // History draws its lines in its own list, so the lookup covers the whole host.
    const item = this.nodes.item(key) ?? this.host?.querySelector<HTMLElement>(`[data-fd-item="${CSS.escape(key)}"]`) ?? null;
    if (!item) return;
    if (!off && !this.open.has(key)) this.toggleOpen(key);
    item.scrollIntoView({ block: "nearest", behavior: "smooth" });
    this.ring.flash(item);
    item.querySelector<HTMLElement>("[data-fd-key], [data-hl]")?.focus({ preventScroll: true });
  }

  // ---- Detail cards --------------------------------------------------------------------

  /** A detail link was used: its card opens in the rail (or in the row), or closes when it is open. */
  private toggleDetail(key: string, id: string, fromKeyboard = false): void {
    const row = this.rows.get(key);
    const detail = row?.details?.find((d) => d.id === id);
    // A row on its way out has no card to open: its ref would outlive the row.
    if (!row || !detail || !this.nodes.item(key)) return;
    this.rail.toggle(row, detail);
    this.refreshHtml(key);
    if (fromKeyboard && this.rail.has(key, id)) this.rail.focusCard(key, id);
  }

  /** The row's markup carries its links' tint (and an inline card): the cache must match it, or the next draw rebuilds the row. */
  private refreshHtml(key: string): void {
    const row = this.rows.get(key);
    if (row && this.htmls.has(key)) this.htmls.set(key, rowHtml(row, this.hctx()));
  }

  private readonly onMove = (): void => { this.movedAt = performance.now(); };

  private readonly onOver = (e: PointerEvent): void => {
    this.movedAt = performance.now();
    this.hovered = (e.target as HTMLElement).closest<HTMLElement>(".fd-list .fd-item:not(.is-leaving) > .fd-row[data-fd-key]");
    this.rail.highlightFrom(e.target as HTMLElement);
  };
}
