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
// legacy recap card still reads (feed-recap.ts), the Context fold
// (Joe's own messages only) reads the chat's transcript through `feed_context`, and a right click or Shift+F10 on a row opens the card
// menu above (onCardMenu), taking the click from the writing chat's menu that chatMenuAttr's mark would open. A row never leaves
// while the pointer or keyboard focus is on the Feed; it goes once they leave.

import { showToast } from "../../../shared/toast";
import { breaksMute } from "../../../shared/chat/dashboard/topic-model";
import { rodgeIdOfKey } from "../../../shared/chat/dashboard/rodge-drafts-model";
import { dismissableKeys, type FeedRecapCard, type FeedRow, type FeedState, type TinyRef } from "../../../shared/chat/dashboard/feed-model";
import { submittedReply, syncReplyButton } from "./feed-yesno";
import type { MessageDraft, PreviewMeta, RodgeDraftPointer } from "../../../types/ipc.generated";
import { draftCardOf, draftsById } from "../../../shared/chat/dashboard/draft-card-model";
import { FeedDrafts } from "./feed-draft-card";
import { FeedRodge } from "./feed-rodge-draft";
import { cachedSide, rememberSide } from "./answers-api";
import { feedApi, type FeedGone, type FeedMarkMaps } from "./feed-api";
import { FeedRail } from "./feed-rail";
import { enterItem, exitItem, reviveItem, staggerMs } from "./feed-motion";
import { drawnState, markKeysOf } from "../../../shared/chat/dashboard/topic-feed";
import type { TopicMarks } from "../../../shared/chat/dashboard/topic-model";
import { frameHtml, headHtml, itemKeyOf, listItems, rowHtml, runHtml, sourceDetails, type FeedCtx, type FeedHtmlCtx } from "./feed-html";
import { FeedHistory } from "./feed-history";
import { scrollerOf, swapIn, syncTabs, TabScroll, type FeedTab } from "./feed-tabs";
import { FeedFolds, growFrom } from "./feed-card-folds";
import { focusNeighbour, handleRowKey, type KeyHost } from "./feed-card-keys";
import { needsSeenMark } from "./feed-seen";
import { CLEAR_WORDS, completesWith, type ClearWhy } from "../../../shared/chat/dashboard/topic-clearing";
import { LAST_TICK_MS, syncSteps } from "./feed-checklist";
import { batchOf, clearableCards, showClearedToast, type ClearBatch } from "./feed-clear-all";
import { closedByPressOn, closeFeedMenu, contextMenuFromKey, feedMenuItems, openFeedMenu, rebindFeedMenuAnchor, type FeedMenuId } from "./feed-menu";
import { captureTops, daysShown, pinSignature, playFlip } from "./feed-pins";
import { FeedSwipe } from "./feed-swipe";
import { cancelRecap, recapRun, RECAP_MAX_ROWS, startRecap, watchRecaps, type RecapResult } from "./feed-recap";
import "./feed-card.css";
import "./feed-visual-slot.css";
import "./feed-menu.css";

/** Ctrl+Z reaches back this many dismisses. */
const UNDO_MAX = 20;
/** After a failed read of the marks, how long before the next draw tries again. */
const RETRY_MS = 20_000;
/** Recap cards open as the rows they replace are leaving, not before. */
const RECAP_ENTER_MS = 120;
/** How long the Feed waits for the dismissed rows before it draws the rows anyway (a slow or stuck daemon must not hide the Feed). */
export const MARKS_WAIT_MS = 1500;

export interface FeedDeps {
  sessionId(): string | null;
  /** The first line of a chat's task, "" until its brief was read (sub-kinds.ts). */
  task(chatId: string): string;
  /** The family's previews, for a preview row's miniature. */
  previews(): readonly PreviewMeta[];
  /** Opens a sub's peek (From <sub> in the Context fold). */
  openSub(subId: string): void;
  /** The dashboard derives again (a mark changed what is live). */
  schedule(): void;
  /** The passes a transcript row gets (code highlight, file and ticket links) on text Joe opened. */
  decorate(root: HTMLElement): void;
  /** After the list's DOM changed: hydrate the preview miniatures. */
  mountPreviews(): void;
  /** Quotes a row in the Composer's strip so Joe's next send answers it. `sent` clears the row once that send went out. */
  reply(row: FeedRow, sent: () => void): void;
  /** Keys the old Waiting removals kept in localStorage that the daemon has not been told yet; `done` records the upload. */
  legacy(sessionId: string): { keys: string[]; done(): void };
  /** The drafts store as last read: what a draft card shows and edits (feed-draft-card.ts). */
  drafts(): readonly MessageDraft[];
  /** A draft was written: the dashboard reads the store again. */
  refreshDrafts(): void;
  /** rodge's waiting drafts as last read: pointer rows only, the text is fetched when a card opens (feed-rodge-draft.ts). */
  rodgeDrafts(): readonly RodgeDraftPointer[];
  /** A rodge draft was saved or sent: the dashboard reads rodge's list again. */
  refreshRodge(): void;
  /** The tiny yes/no questions' source: an answer is held for its undo window before it is sent (tiny-source.ts). */
  tiny?: { answer(ref: TinyRef, question: string, text: string): { undo: () => boolean } };
}

/** One Ctrl+Z step. `keys` are message keys (what `dismissed` is stored under). */
interface UndoStep {
  keys: string[];
  cards?: FeedRecapCard[];
  /** A Clear all: the batch the daemon keeps with the topics it took. */
  batch?: ClearBatch;
  /** A mute that took its card out of the Feed: the topic to unmute. */
  unmute?: string;
  /** An answer, an opened opener or a last tick: the topics whose `gone` mark the undo lifts. */
  lift?: string[];
  /** The last tick of a checklist: the step the undo unticks, so the card stands again with it open. */
  untick?: string[];
  /** A tiny yes/no's answer, still held: takes it back and says whether it could. False once it was sent, and the card stays answered. */
  cancel?: () => boolean;
}

const INTERACTIVE = "button, a, input, textarea, select, details, summary, .file-ref, .attachment-chip, .copyable-block, [data-act], .fd-dr-ed, .fd-dr-rodge, .fd-yn, .fd-visf";

export class FeedCard {
  private host: HTMLElement | null = null;
  private listEl: HTMLElement | null = null;
  private headEl: HTMLElement | null = null;
  private state: FeedState | null = null;
  private dismissed = new Set<string>();
  private restored = new Set<string>();
  /** Topic key to when Joe opened or tapped the card (ms): the daemon's `seen` marks, plus the ones just written. */
  private seen: Record<string, number> = {};
  /** Topic key to when Joe pinned or muted the card, and to why it left (a Clear all): the daemon's marks, plus the ones just written. */
  private pinned: Record<string, number> = {};
  private muted: Record<string, number> = {};
  private gone: Record<string, FeedGone> = {};
  /** Checklist step key to when Joe ticked it: the daemon's marks, plus the ones just written. */
  private ticked: Record<string, number> = {};
  /** The merged cards of this chat's recaps, kept by the daemon with the marks. */
  private recaps: FeedRecapCard[] = [];
  private marksObj: TopicMarks = { dismissed: this.dismissed, restored: this.restored };
  private loadedFor: string | null = null;
  private loadingFor: string | null = null;
  /** The one flag the draw waits on: the chat whose dismissed state is known (read, failed or timed out). No row of a chat is drawn before this names it, so a dismissed row never flashes. */
  private marksReadyFor: string | null = null;
  private readyTimer: number | null = null;
  /** The first rows drawn after the wait animate in (staggered) instead of appearing. */
  private intro = false;
  /** Which tab shows. In memory only: a refresh opens on the Feed, where what needs Joe is. */
  private tab: FeedTab = "feed";
  private readonly tabScroll = new TabScroll();
  private histEl: HTMLElement | null = null;
  private history: FeedHistory | null = null;
  private readonly open = new Set<string>();
  private readonly ctxOpen = new Set<string>();
  /** Cards whose "N updates" fold is open. */
  private readonly updOpen = new Set<string>();
  /** Cards whose charts are opened under the body. */
  private readonly visOpen = new Set<string>();
  private readonly ctx = new Map<string, FeedCtx>();
  /** The drawn cards by key (a topic card's key, or a recap card's own), live and in History. */
  private readonly rows = new Map<string, FeedRow>();
  /** Which card each message key (what a mark is stored under) belongs to. */
  private readonly cardOfMark = new Map<string, string>();
  /** The markup each drawn item was last built from: an unchanged one is never touched. */
  private readonly htmls = new Map<string, string>();
  /** The pending removal of each leaving item (a revived one cancels it), and when its exit starts. */
  private readonly exits = new WeakMap<HTMLElement, { timer: number; delay: number }>();
  /** Rows just brought back: they slide in from the side they were swiped to. */
  private readonly returning = new Set<string>();
  /** Each step: the messages dismissed, the cards a recap put in their place, the Clear all batch they went in, or the topic a mute took away. */
  private readonly undo: UndoStep[] = [];
  /** The pinned cards as last drawn: a change of it slides the list into its new order (feed-pins.ts). */
  private pinSig = "";
  /** Closes the toast of the last Clear all (an undo by key closes it too). */
  private closeClearedToast: (() => void) | null = null;
  private swipe: FeedSwipe | null = null;
  private readonly unwatch: () => void;
  private pointerIn = false;
  private drawnOnce = false;
  /** The chat whose rows are drawn. */
  private shownFor: string | null = null;
  /** Counts Joe's marks: a read that began before one must not overwrite it. */
  private gen = 0;
  /** Marks sent so far, and how many of them are not answered yet. */
  private sent = 0;
  private inflight = 0;
  /** After a failed read, not before this time (ms). */
  private retryAt = 0;
  /** Counts chat changes: a Context read that began in another chat is dropped. */
  private epoch = 0;
  private ringTimer: number | null = null;
  private ringWatch: MutationObserver | null = null;
  private disposed = false;
  /** The detail cards of open rows: the rail left of the Feed, or inside the row where there is no room (feed-rail.ts). */
  private readonly rail = new FeedRail({
    rowEl: (key) => this.item(key)?.querySelector<HTMLElement>(".fd-row") ?? null,
    links: () => Array.from(this.listEl?.querySelectorAll<HTMLElement>(".fd-dlink") ?? []),
    decorate: (root) => this.deps.decorate(root),
    closed: (key) => this.refreshHtml(key),
  });
  /** Opening a row, its Context fold and its N updates fold (feed-card-folds.ts). */
  private readonly folds = new FeedFolds({
    open: this.open, ctxOpen: this.ctxOpen, updOpen: this.updOpen, visOpen: this.visOpen, ctx: this.ctx, rail: this.rail,
    row: (key) => this.rows.get(key), item: (key) => this.item(key), build: (html) => this.build(html), hctx: () => this.hctx(),
    cache: (key, html) => { this.htmls.set(key, html); }, decorate: (root) => this.deps.decorate(root),
    sessionId: () => this.deps.sessionId(), epoch: () => this.epoch,
  });
  /** The opened draft cards' editors (feed-draft-card.ts). */
  private readonly drafts = new FeedDrafts({
    sessionId: () => this.deps.sessionId(),
    card: (key) => { const r = this.rows.get(key); return r ? draftCardOf(r, draftsById(this.deps.drafts())) : null; },
    changed: () => this.deps.refreshDrafts(),
  });
  /** The opened rodge draft cards' editors (feed-rodge-draft.ts). */
  private readonly rodge = new FeedRodge({
    pointers: () => this.deps.rodgeDrafts(),
    changed: () => this.deps.refreshRodge(),
    close: (key) => { if (this.open.has(key)) this.foldDraft(key); },
  });
  private readonly keyHost: KeyHost = {
    list: () => this.listEl, rail: this.rail, dismiss: (keys) => this.dismiss(keys),
    replyTo: (key) => this.replyTo(key), toggleOpen: (key) => { this.markSeen(key); this.toggleOpen(key); }, toggleDetail: (key, id, kb) => this.toggleDetail(key, id, kb),
  };

  private readonly onDocKey = (e: KeyboardEvent): void => this.docKey(e);
  private readonly onWindowFocus = (): void => void this.reread();

  constructor(private readonly deps: FeedDeps) {
    if (typeof document !== "undefined") document.addEventListener("keydown", this.onDocKey);
    if (typeof window !== "undefined") window.addEventListener("focus", this.onWindowFocus);
    this.unwatch = watchRecaps({
      // A derive, never a draw from the old rows: that would revive the ones just leaving.
      changed: (sid) => { if (!this.disposed && sid === this.deps.sessionId()) this.deps.schedule(); },
      land: (sid, result) => this.land(sid, result),
      saved: (sid, maps, result) => this.saved(sid, maps, result),
    });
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
    return this.marksObj;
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
      this.host.removeEventListener("pointerenter", this.onEnter);
      this.host.removeEventListener("pointerleave", this.onLeave);
      this.host.removeEventListener("focusout", this.onFocusOut);
      this.host.removeEventListener("contextmenu", this.onContext, true);
      this.host.removeEventListener("pointerover", this.onOver);
      this.host.removeEventListener("submit", this.onReplySubmit);
      this.host.removeEventListener("input", syncReplyButton);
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
    this.unwatch();
    this.clearRing();
    this.clearReadyTimer();
    this.detach();
    if (typeof document !== "undefined") document.removeEventListener("keydown", this.onDocKey);
    if (typeof window !== "undefined") window.removeEventListener("focus", this.onWindowFocus);
  }

  // ---- Marks ---------------------------------------------------------------------------

  /** Also called before each derive: a recap card can be the only thing a chat's Feed holds, and the
   *  last chat's cards must not reach this one's derive. */
  ensureLoaded(): void {
    const sid = this.deps.sessionId();
    if (!sid) return;
    // Before the retry pause: the reset ends the pause, which belongs to the chat whose read failed.
    if (this.shownFor !== null && this.shownFor !== sid) this.resetForOtherChat();
    this.shownFor = sid;
    if (this.loadedFor === sid || this.loadingFor === sid || Date.now() < this.retryAt) return;
    this.loadingFor = sid;
    const gen = this.gen;
    this.startReadyTimer(sid);
    feedApi().load(sid)
      .then((maps) => {
        if (this.disposed || this.deps.sessionId() !== sid) return;
        // Joe acted while the read was out: a reply to his mark carries the whole state, so this older one is dropped.
        if (gen === this.gen && this.inflight === 0) this.setMarks(maps, sid, this.deps.legacy(sid).keys);
        this.loadedFor = sid;
        this.markReady(sid);
        void this.uploadLegacy(sid);
        this.deps.schedule();
      })
      .catch((err) => {
        // No schedule here: a derive per failure would read again at once, forever. The next draw after the pause tries again.
        if (!this.disposed && this.deps.sessionId() === sid) {
          this.retryAt = Date.now() + RETRY_MS;
          // The rows show rather than never: the next successful read hides the dismissed ones again.
          this.markReady(sid);
          this.draw();
        }
        console.warn("[feed] reading the dismissed rows failed; they show again until it works", err);
      })
      .finally(() => {
        if (this.loadingFor === sid) this.loadingFor = null;
      });
  }

  /** Another window may have dismissed or restored rows: the daemon pushes nothing, so focus reads again. */
  private async reread(): Promise<void> {
    const sid = this.deps.sessionId();
    if (this.disposed || !sid || this.loadedFor !== sid || this.inflight > 0) return;
    const gen = this.gen;
    try {
      const maps = await feedApi().load(sid, { background: true });
      if (this.disposed || this.deps.sessionId() !== sid || gen !== this.gen || this.inflight > 0) return;
      const { dismissed: before, restored, recaps } = this;
      const topicsBefore = this.topicMarksSig();
      this.setMarks(maps, sid, this.deps.legacy(sid).keys);
      const back = [...before].filter((k) => !this.dismissed.has(k));
      const sameCards = recaps.map((c) => c.key).join() === this.recaps.map((c) => c.key).join();
      if (back.length === 0 && this.dismissed.size === before.size && this.restored.size === restored.size && sameCards && topicsBefore === this.topicMarksSig()) return;
      // `returning` holds card keys, and a mark is stored under a message key.
      back.forEach((k) => this.returning.add(this.cardOfMark.get(k) ?? k));
      this.deps.schedule();
    } catch (err) {
      console.warn("[feed] reading the dismissed rows again failed; they stay as they were", err);
    }
  }

  private startReadyTimer(sid: string): void {
    this.clearReadyTimer();
    this.readyTimer = window.setTimeout(() => {
      this.readyTimer = null;
      if (this.disposed || this.marksReadyFor === sid || this.deps.sessionId() !== sid) return;
      this.markReady(sid);
      this.draw();
    }, MARKS_WAIT_MS);
  }

  private clearReadyTimer(): void {
    if (this.readyTimer !== null) window.clearTimeout(this.readyTimer);
    this.readyTimer = null;
  }

  private markReady(sid: string): void {
    if (this.marksReadyFor === sid) return;
    this.marksReadyFor = sid;
    this.intro = true;
    this.clearReadyTimer();
  }

  /** No chat to ask about counts as ready: there is nothing to wait for. */
  private ready(): boolean {
    const sid = this.deps.sessionId();
    return !sid || this.marksReadyFor === sid;
  }

  /** The dashboard now shows another chat: nothing of the last one's rows, marks or open state may carry over. */
  private resetForOtherChat(): void {
    // Typed text goes to the draft it was typed in before the list is emptied.
    this.drafts.dispose();
    this.rodge.dispose();
    this.closeClearedToast?.();
    this.closeClearedToast = null;
    closeFeedMenu();
    this.swipe?.closeTray();
    this.pinSig = "";
    this.setMarks({ dismissed: {}, restored: {} });
    this.loadedFor = null;
    this.marksReadyFor = null;
    this.clearReadyTimer();
    this.retryAt = 0;
    this.tab = "feed";
    this.tabScroll.reset();
    this.history?.reset();
    this.applyTab(false);
    this.undo.length = 0;
    this.rail.closeAll();
    this.open.clear();
    this.ctxOpen.clear();
    this.updOpen.clear();
    this.visOpen.clear();
    this.ctx.clear();
    this.rows.clear();
    this.cardOfMark.clear();
    this.htmls.clear();
    this.returning.clear();
    this.gen++;
    this.epoch++;
    this.clearRing();
    this.drawnOnce = false;
    this.intro = false;
    this.listEl?.replaceChildren();
    if (this.headEl) delete this.headEl.dataset.sig;
  }

  /** The old Waiting removals live in localStorage: they go up once per chat, through feed_mark. */
  private async uploadLegacy(sid: string): Promise<void> {
    const legacy = this.deps.legacy(sid);
    if (legacy.keys.length === 0) return;
    // Kept locally on failure: the next load uploads it again, and the dashboard still hides it meanwhile.
    if (await this.sync(sid, () => feedApi().mark(sid, legacy.keys, "dismissed"))) legacy.done();
  }

  /** Sends one mark. Replies can land out of order, so only the reply to the newest mark is read: it holds the daemon's
   *  whole state after every earlier mark, while an older reply would drop a mark Joe made since. */
  private async sync(sid: string, write: () => Promise<FeedMarkMaps>): Promise<boolean> {
    const seq = ++this.sent;
    this.inflight++;
    try {
      const maps = await write();
      if (this.disposed || this.deps.sessionId() !== sid) return true;
      if (seq === this.sent) {
        this.setMarks(maps, sid);
        this.deps.schedule();
      }
      return true;
    } catch (err) {
      console.warn("[feed] saving a mark failed", err);
      return false;
    } finally {
      this.inflight--;
    }
  }

  /** `pending`: the old Waiting removals not uploaded yet. They count as dismissed from the first draw, or the rows they hid would show until the upload is answered. */
  private setMarks(maps: FeedMarkMaps, sid?: string, pending: readonly string[] = []): void {
    this.dismissed = new Set(Object.keys(maps.dismissed));
    for (const k of pending) if (!(k in maps.restored)) this.dismissed.add(k);
    this.restored = new Set(Object.keys(maps.restored));
    this.recaps = maps.recaps ?? [];
    this.seen = { ...maps.seen };
    this.pinned = { ...maps.pinned };
    this.muted = { ...maps.muted };
    this.gone = { ...maps.gone };
    this.ticked = { ...maps.ticked };
    this.marksObj = this.freshMarks();
    // The chat head's unread count reads the answers store's copy.
    const side = sid ? cachedSide(sid) : undefined;
    if (sid && side) {
      side.store.dismissed = { ...maps.dismissed };
      side.store.restored = { ...maps.restored };
      rememberSide(sid, side);
    }
  }

  private freshMarks(): TopicMarks {
    return { dismissed: this.dismissed, restored: this.restored, recaps: this.recaps, seen: this.seen, pinned: this.pinned, muted: this.muted, gone: this.gone, ticked: this.ticked };
  }

  /** Joe opened or tapped a card: it is seen, so it fades once nothing on it needs him. Never by being on screen. */
  private markSeen(key: string): void {
    const sid = this.deps.sessionId();
    const row = this.rows.get(key);
    if (!sid || !row || !needsSeenMark(row, this.seen)) return;
    const before = this.seen[key];
    const stamp = Date.now();
    // The fade starts at once; a failed write puts this card back as it was and touches no other mark.
    this.seen = { ...this.seen, [key]: stamp };
    this.marksObj = this.freshMarks();
    this.gen++;
    this.deps.schedule();
    void this.sync(sid, () => feedApi().mark(sid, [key], "seen")).then((ok) => {
      if (ok || this.disposed || this.deps.sessionId() !== sid) return;
      if (this.seen[key] !== stamp) return;
      const next = { ...this.seen };
      if (before === undefined) delete next[key];
      else next[key] = before;
      this.seen = next;
      this.marksObj = this.freshMarks();
      this.deps.schedule();
    });
  }

  /** Dismisses rows: they animate out at once, the daemon keeps the mark, and Ctrl+Z can bring them back. */
  dismiss(keys: string[], how: "swipe" | "swipe-left" = "swipe"): void {
    const sid = this.deps.sessionId();
    // A card's marks are its messages' keys: dismissing the card dismisses each of them.
    const cards = keys.flatMap((k) => { const r = this.rows.get(k); return r && !r.live && !r.reason ? [r] : []; });
    const live = cards.flatMap((r) => [...markKeysOf(r)]);
    if (!sid || live.length === 0) return;
    cards.forEach((r, i) => this.leave(this.item(r.key), how, staggerMs(i)));
    const step = this.remember({ keys: live });
    this.applyLocal(live, "dismissed");
    void this.send(sid, live, "dismissed", () => {
      this.applyLocal(live, "restored");
      // The dismiss never happened, so Ctrl+Z has nothing to undo for it.
      this.forget(step);
    });
  }

  private remember<S extends UndoStep>(step: S): S {
    this.undo.push(step);
    if (this.undo.length > UNDO_MAX) this.undo.shift();
    return step;
  }

  private forget(step: UndoStep): void {
    const at = this.undo.indexOf(step);
    if (at >= 0) this.undo.splice(at, 1);
  }

  /** Recap & dismiss: the rows are read, and merged cards take their place once that lands. */
  private recap(): void {
    const sid = this.deps.sessionId();
    // The recap reads messages, not cards: a topic card stands for each message it holds.
    const rows = dismissableKeys(this.state?.live ?? []).flatMap((k) => { const r = this.rows.get(k); return r?.members?.length ? r.members : r ? [r] : []; }).slice(0, RECAP_MAX_ROWS);
    if (sid) void startRecap(sid, rows);
  }

  /** A recap of the shown chat landed: the rows leave and the cards open, in one Ctrl+Z step. */
  private land(sid: string, { cards, keys }: RecapResult): boolean {
    if (this.disposed || this.deps.sessionId() !== sid || this.marksReadyFor !== sid) return false;
    keys.forEach((k, i) => this.leave(this.item(this.cardOfMark.get(k) ?? k), "swipe", staggerMs(i)));
    // A row Joe dismissed by hand during the wait stays dismissed through an undo.
    const mine = keys.filter((k) => !this.dismissed.has(k));
    const step = this.remember({ keys: mine, cards });
    this.applyRecap(cards, keys, false);
    void this.sendRecap(sid, cards, keys, false, () => {
      this.applyRecap(cards, mine, true);
      this.forget(step);
      showToast("Could not save the recap. The messages are back.");
    });
    return true;
  }

  /** A recap saved while this Feed was elsewhere or still reading its marks, and shows the chat now. */
  private saved(sid: string, maps: FeedMarkMaps, result: RecapResult | null): void {
    if (this.disposed || this.shownFor !== sid || this.deps.sessionId() !== sid) return;
    // A read still out began before the write, so it must not overwrite this.
    this.gen++;
    if (result) this.remember({ keys: result.keys, cards: result.cards });
    // A mark still out answers with the whole state: this older reply would drop it meanwhile.
    if (this.inflight > 0) {
      if (result) this.applyRecap(result.cards, result.keys, false);
      return;
    }
    this.setMarks(maps, sid, this.deps.legacy(sid).keys);
    this.deps.schedule();
  }

  private unkeep(cards: FeedRecapCard[], keys: string[]): void {
    const sid = this.deps.sessionId();
    if (!sid) return;
    // Named here: under the pointer a row Joe did not ask about would wait, and these he did.
    cards.forEach((c) => this.leave(this.item(c.key), "fade", 0));
    this.applyRecap(cards, keys, true);
    void this.sendRecap(sid, cards, keys, true, () => {
      this.applyRecap(cards, keys, false);
      this.remember({ keys, cards });
      showToast("Could not save that. The recap is back.");
    });
  }

  private applyRecap(cards: FeedRecapCard[], keys: string[], undo: boolean): void {
    const ids = new Set(cards.map((c) => c.key));
    this.recaps = this.recaps.filter((c) => !ids.has(c.key));
    if (undo) {
      for (const k of ids) {
        this.dismissed.delete(k);
        this.restored.delete(k);
      }
      this.applyLocal(keys, "restored");
    } else {
      this.recaps = [...this.recaps, ...cards];
      this.applyLocal([...keys, ...cards.filter((c) => c.settled).map((c) => c.key)], "dismissed");
    }
  }

  private async sendRecap(sid: string, cards: FeedRecapCard[], keys: string[], undo: boolean, revert: () => void): Promise<void> {
    if (await this.sync(sid, () => feedApi().keepRecap(sid, cards, keys, undo)) || this.disposed || this.deps.sessionId() !== sid) return;
    revert();
  }

  /** Brings cards back: each card's messages are restored. */
  restore(keys: string[]): void {
    const marks = keys.flatMap((k) => { const r = this.rows.get(k); return r ? [...markKeysOf(r)] : [k]; });
    this.restoreMarks(marks);
    // A card that was ticked off is filtered from the Feed while every step stays ticked: bringing it back clears its ticks too.
    const ticks = Object.keys(this.ticked).filter((s) => marks.some((m) => s.startsWith(`${m}#`)));
    if (ticks.length > 0) this.setTicked(ticks, false);
    // A card that left by a Clear all or a mute is still held by that mark: bringing it back lifts it too.
    const gone = keys.filter((k) => k in this.gone);
    if (gone.length > 0) this.liftGone(gone);
    const muted = keys.filter((k) => k in this.muted);
    if (muted.length > 0) this.setMuted(muted, false);
  }

  /** Restores messages by the keys their marks are stored under (an undo step holds those, not the cards'). */
  private restoreMarks(keys: string[]): void {
    const sid = this.deps.sessionId();
    if (!sid || keys.length === 0) return;
    this.applyLocal(keys, "restored");
    void this.send(sid, keys, "restored", () => this.applyLocal(keys, "dismissed"));
  }

  private applyLocal(keys: string[], state: "dismissed" | "restored"): void {
    const from = state === "dismissed" ? this.restored : this.dismissed;
    const to = state === "dismissed" ? this.dismissed : this.restored;
    for (const k of keys) {
      from.delete(k);
      to.add(k);
      // `returning` names cards: a restored card slides in from the side it was swiped to.
      const card = this.cardOfMark.get(k) ?? k;
      if (state === "restored") this.returning.add(card);
      else this.returning.delete(card);
    }
    this.marksObj = this.freshMarks();
    this.gen++;
    this.deps.schedule();
  }

  private async send(sid: string, keys: string[], state: "dismissed" | "restored", revert: () => void): Promise<void> {
    if (await this.sync(sid, () => feedApi().mark(sid, keys, state)) || this.disposed || this.deps.sessionId() !== sid) return;
    revert();
    showToast("Could not save that. The row is back.");
  }

  private undoLast(): boolean {
    const step = this.undo.pop();
    if (!step) return false;
    this.undoStep(step);
    return true;
  }

  private undoStep(step: UndoStep): void {
    if (step.cancel && !step.cancel()) {
      showToast("Too late to undo: Claude already has that answer.");
      return;
    }
    if (step.batch) this.unclear(step.batch);
    else if (step.unmute) this.setMuted([step.unmute], false);
    else if (step.lift) this.unclearAs(step);
    else if (step.cards) this.unkeep(step.cards, step.keys);
    else this.restoreMarks(step.keys);
  }

  // ---- Pin, mute, Clear all ------------------------------------------------------------

  /** The pins, mutes and Clear all batches as one string: the focus re-read compares it to know a mark moved. */
  private topicMarksSig(): string {
    const gone = Object.entries(this.gone).map(([k, g]) => `${k}@${g.at}#${g.batch ?? ""}`).sort();
    return JSON.stringify([Object.keys(this.pinned).sort(), Object.keys(this.muted).sort(), gone, Object.keys(this.ticked).sort()]);
  }

  /** Writes one change of a topic mark and takes it back, with a word, if the daemon refuses it. */
  private async writeTopicMark(sid: string, write: () => Promise<FeedMarkMaps>, revert: () => void, failure: string): Promise<void> {
    if (await this.sync(sid, write) || this.disposed || this.deps.sessionId() !== sid) return;
    revert();
    showToast(failure);
  }

  private markedLocally(): void {
    this.marksObj = this.freshMarks();
    this.gen++;
    this.deps.schedule();
  }

  private setPinned(keys: string[], on: boolean): void {
    const sid = this.deps.sessionId();
    if (!sid || keys.length === 0) return;
    const before = this.pinned;
    const next = { ...before };
    for (const k of keys) {
      if (on) next[k] ??= Date.now();
      else delete next[k];
    }
    this.pinned = next;
    this.markedLocally();
    void this.writeTopicMark(sid, () => feedApi().mark(sid, keys, on ? "pinned" : "unpinned"), () => { this.pinned = before; this.markedLocally(); }, "Could not save that pin.");
  }

  private setMuted(keys: string[], on: boolean, failed?: () => void): void {
    const sid = this.deps.sessionId();
    if (!sid || keys.length === 0) return;
    const before = this.muted;
    const next = { ...before };
    for (const k of keys) {
      if (on) next[k] ??= Date.now();
      else delete next[k];
    }
    this.muted = next;
    this.markedLocally();
    void this.writeTopicMark(sid, () => feedApi().mark(sid, keys, on ? "muted" : "unmuted"), () => { this.muted = before; this.markedLocally(); failed?.(); }, "Could not save that mute.");
  }

  private togglePin(key: string): void {
    const row = this.rows.get(key);
    if (!row || row.reason || row.sources) return;
    this.setPinned([key], !row.pinned);
  }

  /** A muted topic still shows a question or a blocker; a card with only news on it leaves the Feed, and Ctrl+Z (or the toast) un-mutes it. */
  private toggleMute(key: string): void {
    const row = this.rows.get(key);
    if (!row || row.reason || row.sources) return;
    if (row.muted) {
      this.setMuted([key], false);
      return;
    }
    const leaves = !row.live && !(row.members ?? []).some((m) => breaksMute(m) || m.live);
    let failed: (() => void) | undefined;
    if (leaves) {
      this.leave(this.item(key), "swipe", 0);
      const step = this.remember({ keys: [], unmute: key });
      const close = showToast("Muted this topic. Click to undo.", {
        onClick: () => { if (this.undo.includes(step)) { this.forget(step); this.undoStep(step); } close(); },
      });
      // A refused write has nothing to undo: the step and its toast go with it.
      failed = () => { this.forget(step); close(); };
    }
    this.setMuted([key], true, failed);
  }

  /** A card leaves for a reason of Joe's own: his answer, the thing an opener opened, the last tick of a checklist. It goes at once,
   *  as a dismissal does (the `dismissed` marks beside it are what the chat heads' counts read), and the `gone` mark keeps the reason
   *  for History. Ctrl+Z brings it back. */
  private clearAs(keys: string[], why: ClearWhy, opts: { how?: "swipe" | "fade"; delay?: number; untick?: string[]; cancel?: () => boolean } = {}): boolean {
    const sid = this.deps.sessionId();
    const cards = keys.flatMap((k) => { const r = this.rows.get(k); return r && !r.live && !r.reason && !r.sources ? [r] : []; });
    const messages = cards.flatMap((r) => [...markKeysOf(r)]);
    if (!sid || messages.length === 0) return false;
    const topics = cards.map((r) => r.key);
    cards.forEach((r, i) => this.leave(this.item(r.key), opts.how ?? "swipe", (opts.delay ?? 0) + staggerMs(i)));
    const step = this.remember({ keys: messages, lift: topics, ...(opts.untick ? { untick: opts.untick } : {}), ...(opts.cancel ? { cancel: opts.cancel } : {}) });
    // A finger has no Ctrl+Z: the toast is the undo, for a few seconds, as a dismissal's History line is after that.
    const closeToast = showToast(`${CLEAR_WORDS[why]}. Click to undo.`, {
      onClick: () => { if (this.undo.includes(step)) { this.forget(step); this.undoStep(step); } closeToast(); },
    });
    const goneBefore = this.gone;
    const at = Date.now();
    this.gone = { ...goneBefore, ...Object.fromEntries(topics.map((t) => [t, { reason: why, at, batch: null }])) };
    this.applyLocal(messages, "dismissed");
    const writes = [this.sync(sid, () => feedApi().mark(sid, messages, "dismissed")), this.sync(sid, () => feedApi().gone(sid, topics, why))];
    void Promise.all(writes).then((done) => {
      if (done.every(Boolean) || this.disposed || this.deps.sessionId() !== sid) return;
      // One of the two writes may have landed (the dismissal without its reason): the card comes back for the daemon too,
      // and the undo has nothing to undo.
      this.gone = goneBefore;
      // The reason may have landed without the dismissal: lift it for the daemon too, or a reload hides the card again.
      void this.sync(sid, () => feedApi().unclear(sid, topics, null));
      this.restoreMarks(messages);
      this.forget(step);
      closeToast();
      // The card is back, so the held answer must not go.
      opts.cancel?.();
      if (opts.untick) this.setTicked(opts.untick, false);
      showToast("Could not save that. The card is back.");
    });
    return true;
  }

  /** A tiny yes/no was answered (a button, or a typed reply): the card leaves as any answered card does, and the answer is sent
   *  once its undo window has passed. Ctrl+Z or the toast inside that window takes the answer back. */
  private answerTiny(key: string, text: string): void {
    const row = this.rows.get(key);
    const tiny = row?.tiny;
    if (!row || !tiny || row.reason || tiny.answer !== undefined || !this.deps.tiny) return;
    const question = row.verdict === "Yes or no?" ? (row.text ?? "").trim() : row.verdict;
    const held = this.deps.tiny.answer(tiny, question, text);
    if (!this.clearAs([key], "answered", { cancel: held.undo })) held.undo();
  }

  /** A tiny answer never reached the daemon: the question stands again. */
  restoreTiny(id: string): void {
    this.restore([`tiny:${id}`]);
  }

  /** Takes an answered, opened or ticked-off card back: its messages return, its `gone` mark lifts and the step it was cleared by is unticked. */
  private unclearAs(step: UndoStep): void {
    this.restoreMarks(step.keys);
    if (step.lift?.length) this.liftGone(step.lift);
    if (step.untick?.length) this.setTicked(step.untick, false);
  }

  private setTicked(keys: string[], on: boolean): void {
    const sid = this.deps.sessionId();
    if (!sid || keys.length === 0) return;
    const before = this.ticked;
    const next = { ...before };
    for (const k of keys) {
      if (on) next[k] ??= Date.now();
      else delete next[k];
    }
    this.ticked = next;
    this.markedLocally();
    void this.writeTopicMark(sid, () => feedApi().mark(sid, keys, on ? "ticked" : "unticked"), () => { this.ticked = before; this.markedLocally(); }, "Could not save that tick.");
  }

  /** A step was tapped. It flips at once on the node Joe touched (a re-draw keeps that node). The tick that completes the checklist
   *  clears the card, a beat later so the check is seen to land, and Ctrl+Z unticks it and brings the card back. */
  private tick(key: string, stepKey: string, el: HTMLElement): void {
    const row = this.rows.get(key);
    if (!row || row.reason || row.live || !row.checklist) return;
    // Read the ticks Joe has made, not the drawn row: a quick second tap lands before the re-draw brings the first one in.
    const steps = row.checklist.map((s) => ({ ...s, ticked: Object.prototype.hasOwnProperty.call(this.ticked, s.key) }));
    const step = steps.find((s) => s.key === stepKey);
    if (!step) return;
    const on = !step.ticked;
    el.classList.toggle("is-ticked", on);
    el.setAttribute("aria-checked", String(on));
    if (on && completesWith(steps, stepKey)) {
      this.setTicked([stepKey], true);
      this.clearAs([key], "ticked", { how: "fade", delay: LAST_TICK_MS, untick: [stepKey] });
      return;
    }
    this.setTicked([stepKey], on);
  }

  /** A topic Joe brings back from History stops being held by its `gone` mark. */
  private liftGone(keys: string[]): void {
    const sid = this.deps.sessionId();
    if (!sid) return;
    const before = this.gone;
    const next = { ...before };
    for (const k of keys) delete next[k];
    this.gone = next;
    this.markedLocally();
    void this.writeTopicMark(sid, () => feedApi().unclear(sid, keys, null), () => { this.gone = before; this.markedLocally(); }, "Could not save that. The card is gone again.");
  }

  /** Clear all: every card that is not pinned and not being checked goes at once, as one batch. The `gone` mark keeps a card away
   *  until something on it needs Joe again; the `dismissed` marks beside it are what the chat heads' counts read. */
  private clearAll(): void {
    const sid = this.deps.sessionId();
    const cards = clearableCards(this.shown());
    if (!sid || cards.length === 0) return;
    const batch = batchOf(cards);
    cards.forEach((r, i) => this.leave(this.item(r.key), "swipe", staggerMs(i)));
    const step = this.remember({ keys: batch.messages, batch });
    const goneBefore = this.gone;
    const at = Date.now();
    this.gone = { ...goneBefore, ...Object.fromEntries(batch.topics.map((t) => [t, { reason: "cleared_all", at, batch: batch.id }])) };
    this.applyLocal(batch.messages, "dismissed");
    this.closeClearedToast?.();
    const close = showClearedToast(cards.length, () => {
      if (!this.undo.includes(step)) {
        close();
        return;
      }
      this.forget(step);
      this.undoStep(step);
    });
    this.closeClearedToast = close;
    const writes: Promise<boolean>[] = [this.sync(sid, () => feedApi().mark(sid, batch.messages, "dismissed"))];
    if (batch.topics.length > 0) writes.push(this.sync(sid, () => feedApi().clear(sid, batch.topics, batch.id)));
    void Promise.all(writes).then((done) => {
      if (done.every(Boolean) || this.disposed || this.deps.sessionId() !== sid) return;
      // Nothing was cleared as far as the daemon knows: the cards come back and the undo has nothing to undo.
      this.gone = goneBefore;
      this.applyLocal(batch.messages, "restored");
      this.forget(step);
      close();
      showToast("Could not save that. The cards are back.");
    });
  }

  /** Takes a Clear all back: exactly the cards of its batch return, from the side they left. */
  private unclear(b: ClearBatch): void {
    const sid = this.deps.sessionId();
    this.closeClearedToast?.();
    this.closeClearedToast = null;
    if (!sid) return;
    const before = this.gone;
    const next: Record<string, FeedGone> = {};
    for (const [k, g] of Object.entries(before)) if (g.batch !== b.id) next[k] = g;
    this.gone = next;
    b.cards.forEach((k) => this.returning.add(k));
    this.applyLocal(b.messages, "restored");
    const writes: Promise<boolean>[] = [this.sync(sid, () => feedApi().mark(sid, b.messages, "restored"))];
    if (b.topics.length > 0) writes.push(this.sync(sid, () => feedApi().unclear(sid, [], b.id)));
    void Promise.all(writes).then((done) => {
      if (done.every(Boolean) || this.disposed || this.deps.sessionId() !== sid) return;
      this.gone = before;
      this.applyLocal(b.messages, "dismissed");
      showToast("Could not save that. The cards are still cleared.");
    });
  }

  // ---- The card menu ----------------------------------------------------------------------

  private openMenu(key: string, anchor: HTMLElement, fromKeyboard: boolean, at?: { x: number; y: number }): void {
    const row = this.rows.get(key);
    if (!row || row.reason || !this.item(key)) return;
    // The press that closed this anchor's menu ends in this click: it is not a second open.
    if (closedByPressOn(anchor)) return;
    const inTray = !!anchor.closest(".fd-tray");
    openFeedMenu({
      anchor, fromKeyboard, at,
      items: feedMenuItems(row),
      restore: () => this.item(key)?.querySelector<HTMLElement>("[data-fd-key]") ?? anchor,
      // A Dismiss from the tray's menu carries the row on to the left, so the tray is left open for it to leave from.
      afterClose: (picked) => { if (inTray) { if (picked === "dismiss") this.swipe?.forget(); else this.swipe?.closeTray(); } },
      pick: (id) => this.pickMenu(id, key, fromKeyboard),
    });
  }

  private pickMenu(id: FeedMenuId, key: string, fromKeyboard: boolean): void {
    switch (id) {
      case "reply": this.replyTo(key); break;
      case "pin": this.togglePin(key); break;
      case "mute": this.toggleMute(key); break;
      case "dismiss": {
        const row = this.item(key)?.querySelector<HTMLElement>(".fd-row");
        if (row) focusNeighbour(this.listEl, row);
        this.dismiss([key]);
        return;
      }
    }
    // The menu's own button is gone; a key user lands back on the card.
    if (fromKeyboard) this.item(key)?.querySelector<HTMLElement>("[data-fd-key]")?.focus({ preventScroll: true });
  }

  // ---- Drawing -------------------------------------------------------------------------

  private attach(host: HTMLElement): void {
    this.detach();
    this.host = host;
    host.innerHTML = `<div class="fd-card"></div>`;
    const card = host.firstElementChild as HTMLElement;
    card.innerHTML = frameHtml();
    this.headEl = card.querySelector<HTMLElement>(".fd-head");
    this.listEl = card.querySelector<HTMLElement>(".fd-list");
    this.histEl = card.querySelector<HTMLElement>(".fd-hist");
    this.history = new FeedHistory(this.histEl!, {
      restore: (key) => this.restore([key]),
      decorate: (root) => this.deps.decorate(root),
      sessionId: () => this.deps.sessionId(),
    });
    this.applyTab(false);
    host.addEventListener("click", this.onClick);
    host.addEventListener("contextmenu", this.onCardMenu);
    host.addEventListener("keydown", this.onKey);
    host.addEventListener("pointerenter", this.onEnter);
    host.addEventListener("pointerleave", this.onLeave);
    host.addEventListener("focusout", this.onFocusOut);
    host.addEventListener("contextmenu", this.onContext, true);
    host.addEventListener("pointerover", this.onOver);
    host.addEventListener("submit", this.onReplySubmit);
    host.addEventListener("input", syncReplyButton);
    this.rail.attach(host, this.listEl!);
    this.swipe = new FeedSwipe(host, {
      canDismiss: (key) => { const r = this.rows.get(key); return !!r && !r.live && !r.reason; },
      dismiss: (key) => this.dismiss([key], "swipe-left"),
    });
  }

  private hctx(): FeedHtmlCtx {
    const drafts = draftsById(this.deps.drafts());
    return {
      sessionId: this.deps.sessionId(), open: this.open, updOpen: this.updOpen, visOpen: this.visOpen, ctxOpen: this.ctxOpen, ctx: this.ctx,
      task: (id) => this.deps.task(id), previews: this.deps.previews(), now: Date.now(),
      details: this.rail.keys(), inline: this.rail.inline(),
      draft: (row) => draftCardOf(row, drafts),
    };
  }

  /** Opens or closes a card. A draft card swaps its closed look (words and buttons) for the editor, so its markup is drawn again. */
  private toggleOpen(key: string): void {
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
    const item = this.item(key);
    const el = item?.querySelector<HTMLElement>(":scope > .fd-row");
    if (!item || !el || row?.kind !== "draft" || row.sources) return;
    const was = el.offsetHeight;
    const html = rowHtml(row, this.hctx());
    this.patch(item, html);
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
    return s.live.filter((r) => (r.live || !markKeysOf(r).every((k) => this.dismissed.has(k))) && (!r.sources || this.recaps.some((c) => c.key === r.key)));
  }

  private holding(): boolean {
    const a = document.activeElement;
    return this.pointerIn || (!!a && !!this.listEl && this.listEl.contains(a));
  }

  private draw(): void {
    const list = this.listEl;
    const host = this.host;
    if (!list || !host) return;
    const gated = !this.ready();
    // Not drawn at all while the dismissed state is unknown (not even the empty text): the zone collapses and the rows animate in once it is.
    host.closest(".cdash-feed")?.classList.toggle("is-loading", gated);
    if (gated) return;
    const rows = this.shown();
    // The pinned cards changed: the list is about to change order, so every item's place is read first and slid from afterwards.
    const pins = pinSignature(rows);
    const flip = this.drawnOnce && pins !== this.pinSig ? captureTops(list) : null;
    this.pinSig = pins;
    this.rows.clear();
    this.cardOfMark.clear();
    for (const r of [...(this.state?.live ?? []), ...(this.state?.hidden ?? [])]) {
      // A recap card's detail links open the details of the messages behind it.
      this.rows.set(r.key, r.sources ? { ...r, details: sourceDetails(r.sources) } : r);
      for (const k of markKeysOf(r)) this.cardOfMark.set(k, r.key);
    }
    // A card whose row folded, left or lost its detail goes before the rows are drawn from it.
    this.rail.prune(this.rows, this.open);
    this.drawHead();
    this.history?.update(this.state?.hidden ?? [], this.tab === "history", Date.now());
    const h = this.hctx();
    const wanted = listItems(rows.map((r) => this.rows.get(r.key) ?? r), h, daysShown(rows, h.now));
    const run = h.sessionId ? recapRun(h.sessionId) : null;
    if (run) wanted.unshift({ key: "run", html: runHtml(run) });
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
      // A row never leaves under the pointer or the keyboard focus: it goes once they do. The recap's
      // own wait is not a row Joe was reading.
      if (held && !isDay && k !== "run") {
        stuck.add(el);
        // A draft marked sent under the pointer draws its sent look where it stands, and goes once the pointer does.
        const away = this.rows.get(k);
        if (away?.kind === "draft" && away.reason) {
          const html = rowHtml(away, h);
          if (this.htmls.get(k) !== html) {
            this.patch(el, html);
            this.htmls.set(k, html);
          }
        }
        continue;
      }
      // Nor does the header over such a row, or any header while the list is to have none: the row would move up.
      if (isDay && stuck.size > 0 && (dayless || this.rowsUnder(el).some((r) => stuck.has(r)))) continue;
      existing.delete(k);
      this.leave(el, dismissedNow.has(k) ? "swipe" : "fade", isDay ? this.delayUnder(el) : 0);
    }
    const entering: [HTMLElement, "above" | "side"][] = [];
    const built: HTMLElement[] = [];
    // Wanted again before its exit ended (Ctrl+Z, a refused dismiss): the same node turns around, once the
    // walk below has patched it, so the height it opens to is the new markup's.
    const reviving = new Set<Element>();
    for (const w of wanted) {
      if (existing.has(w.key)) continue;
      const el = this.leavingItem(w.key);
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
        el = this.build(w.html);
        built.push(el);
        if (this.intro) {
          this.introduce(el, built.length - 1);
        } else if (this.drawnOnce) {
          entering.push([el, this.returning.has(w.key) ? "side" : "above"]);
        }
        this.htmls.set(w.key, w.html);
      } else if (this.htmls.get(w.key) !== w.html) {
        // The recap's wait turns into its failure in place: the item grows to it.
        const was = w.key === "run" ? el.offsetHeight : 0;
        this.patch(el, w.html);
        growFrom(el, was);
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
    const empty = rows.length === 0 && !run;
    list.dataset.empty = empty ? "true" : "false";
    this.drawEmpty(list, empty, entering);
    // Only what Joe opened is markdown: a closed row's text stays plain, so no link or chip appears inside a clamped line.
    // A row rebuilt with a detail unfolded inside it gets the card's body the same passes.
    for (const el of built) el.querySelectorAll<HTMLElement>(".fd-row.is-open .fd-text, .fd-ctx.is-open .fd-ctx-in, .fd-dcard-b").forEach((n) => this.deps.decorate(n));
    this.deps.mountPreviews();
    // Last, so each height is measured with its content in place.
    for (const el of reviving) this.revive(el as HTMLElement);
    let cardsIn = 0;
    for (const [el, from] of entering) {
      const k = el.dataset.fdItem ?? "";
      const delay = k === "empty" ? this.delayUnder(null) : k.startsWith("recap:") && from === "above" ? RECAP_ENTER_MS + staggerMs(cardsIn++) : 0;
      enterItem(el, from, delay);
    }
    if (flip) {
      playFlip(list, flip);
      // A moved node loses focus; the card Joe was on keeps it.
      if (focusKey && !host.contains(document.activeElement)) this.item(focusKey)?.querySelector<HTMLElement>("[data-fd-key]")?.focus({ preventScroll: true });
    }
    this.drafts.sync(list);
    this.rodge.sync(list);
    this.drawnOnce = true;
    this.intro = false;
    this.rail.relayout();
  }

  /** The header strip, patched: the tabs and Recap & dismiss stay the same nodes when the tab changes. */
  private drawHead(): void {
    const head = this.headEl;
    if (!head) return;
    const sid = this.deps.sessionId();
    const busy = !!sid && recapRun(sid)?.failed === null;
    const html = headHtml(this.tab, !busy && clearableCards(this.shown()).length > 0);
    if (head.dataset.sig === html) return;
    head.dataset.sig = html;
    const fresh = document.createElement("div");
    fresh.innerHTML = html;
    syncTabs(head, this.tab);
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

  /** The first draw after the wait: a CSS entrance, staggered. */
  private introduce(el: HTMLElement, i: number): void {
    el.classList.add("is-new");
    el.style.setProperty("--fd-i", String(i));
    const done = (e: Event): void => {
      if (e.target !== el) return;
      el.classList.remove("is-new");
      el.removeEventListener("animationend", done);
    };
    // The class goes once it ran: left on, the entrance would play again whenever the node moved.
    el.addEventListener("animationend", done);
  }

  /** "Nothing waiting for you." opens as the last rows close, and closes when a row arrives. */
  private drawEmpty(list: HTMLElement, empty: boolean, entering: [HTMLElement, "above" | "side"][]): void {
    const have = this.item("empty");
    if (!empty) {
      this.leave(have, "fade", 0);
      return;
    }
    if (have) return;
    const gone = this.leavingItem("empty");
    if (gone) {
      this.revive(gone);
      return;
    }
    const el = this.build(`<div class="fd-item" data-fd-item="empty"><div class="fd-empty">Nothing waiting for you.</div></div>`);
    list.appendChild(el);
    if (this.intro) this.introduce(el, 0);
    else if (this.drawnOnce) entering.push([el, "above"]);
  }

  /** New markup into the same nodes: a row keeps its identity, its focus and its running transitions. */
  private patch(el: HTMLElement, html: string): void {
    const row = el.querySelector<HTMLElement>(":scope > .fd-row");
    const fresh = this.build(html);
    const next = fresh.querySelector<HTMLElement>(":scope > .fd-row");
    if (!row || !next) return;
    // The swipe tray behind the row follows the card (a card still being checked has no Dismiss).
    const tray = el.querySelector<HTMLElement>(":scope > .fd-tray");
    const nextTray = fresh.querySelector<HTMLElement>(":scope > .fd-tray");
    if (tray && nextTray && tray.innerHTML !== nextTray.innerHTML) tray.innerHTML = nextTray.innerHTML;
    const ringed = row.classList.contains("is-ringed");
    for (const a of Array.from(row.attributes)) if (!next.hasAttribute(a.name)) row.removeAttribute(a.name);
    for (const a of Array.from(next.attributes)) row.setAttribute(a.name, a.value);
    row.classList.toggle("is-ringed", ringed);
    // An opened draft's editor (or rodge draft's, with its send in a hold) stays the same node (its caret and typed text are in it): what is around it is replaced.
    // A tiny yes/no's reply box is kept the same way, so a re-draw does not eat what Joe is typing.
    const editor = row.querySelector<HTMLElement>(":scope > .fd-dr-ed, :scope > .fd-dr-rodge, :scope > .fd-yn");
    const nextEditor = next.querySelector<HTMLElement>(":scope > .fd-dr-ed, :scope > .fd-dr-rodge, :scope > .fd-yn");
    const steps = row.querySelector<HTMLElement>(":scope > .fd-steps");
    const nextSteps = next.querySelector<HTMLElement>(":scope > .fd-steps");
    if (editor && nextEditor) {
      const around = Array.from(next.childNodes);
      const at = around.indexOf(nextEditor);
      for (const c of Array.from(row.childNodes)) if (c !== editor) c.remove();
      row.prepend(...around.slice(0, at));
      row.append(...around.slice(at + 1));
    } else if (steps && nextSteps) {
      // The drawn checklist keeps its nodes, so a tick runs its transition; only what is around it is replaced.
      syncSteps(steps, nextSteps);
      const around = Array.from(next.childNodes);
      const at = around.indexOf(nextSteps);
      for (const c of Array.from(row.childNodes)) if (c !== steps) c.remove();
      row.prepend(...around.slice(0, at));
      row.append(...around.slice(at + 1));
    } else row.replaceChildren(...Array.from(next.childNodes));
    rebindFeedMenuAnchor(el);
  }

  private build(html: string): HTMLElement {
    const t = document.createElement("template");
    t.innerHTML = html;
    return t.content.firstElementChild as HTMLElement;
  }

  /** The drawn item for a key, not one already on its way out. A key is an id, so it is compared, never put in a selector. */
  private item(key: string): HTMLElement | null {
    const kids = Array.from(this.listEl?.children ?? []) as HTMLElement[];
    return kids.find((el) => el.dataset.fdItem === key && !el.classList.contains("is-leaving")) ?? null;
  }

  private leavingItem(key: string): HTMLElement | null {
    const kids = Array.from(this.listEl?.children ?? []) as HTMLElement[];
    return kids.find((el) => el.dataset.fdItem === key && el.classList.contains("is-leaving")) ?? null;
  }

  /** The exit: the item plays it where it stands, then leaves the DOM. */
  private leave(el: HTMLElement | null, how: "swipe" | "swipe-left" | "fade", delay: number): void {
    if (!el || el.classList.contains("is-leaving")) return;
    el.classList.add("is-leaving");
    const key = el.dataset.fdItem;
    if (key) {
      this.htmls.delete(key);
      this.rail.releaseRow(key);
    }
    const ms = exitItem(el, how, delay);
    this.exits.set(el, { delay, timer: window.setTimeout(() => el.remove(), ms + 30) });
  }

  private revive(el: HTMLElement): void {
    const exit = this.exits.get(el);
    if (exit) window.clearTimeout(exit.timer);
    this.exits.delete(el);
    reviveItem(el);
  }

  /** The items from a day header to the next one (null: the whole list). */
  private rowsUnder(header: Element | null): HTMLElement[] {
    const out: HTMLElement[] = [];
    let el = (header ? header.nextElementSibling : this.listEl?.firstElementChild) as HTMLElement | null;
    while (el && !(header && el.dataset.fdItem?.startsWith("day:"))) {
      out.push(el);
      el = el.nextElementSibling as HTMLElement | null;
    }
    return out;
  }

  /** When the last of the leaving rows under a day header starts to go. */
  private delayUnder(header: Element | null): number {
    return Math.max(0, ...this.rowsUnder(header).map((el) => (el.classList.contains("is-leaving") ? this.exits.get(el)?.delay ?? 0 : 0)));
  }

  // ---- Events --------------------------------------------------------------------------

  private readonly onEnter = (): void => { this.pointerIn = true; };
  private readonly onLeave = (): void => {
    this.pointerIn = false;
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
    // A tap anywhere on a card but its x and the tray's More counts as seen: the x clears the card, and the menu is a place to act, not to read.
    if (row && act?.dataset.act !== "fd-x" && act?.dataset.act !== "fd-more") this.markSeen(key);
    if (act) {
      e.stopPropagation();
      this.act(act.dataset.act!, act, key, e.detail === 0);
      return;
    }
    // A preview row is cleared once Joe opens it; the dashboard's own handler opens the panel as the click bubbles on.
    if (t.closest("[data-act='open-preview']") && row?.dataset.kind === "preview") this.clearAs([key], "opened");
    if (!row || t.closest(INTERACTIVE)) return;
    // Selecting text to copy it is not a click to fold.
    if (window.getSelection()?.toString()) return;
    this.toggleOpen(key);
  };

  private act(name: string, el: HTMLElement, key: string, fromKeyboard: boolean): void {
    switch (name) {
      case "fd-x":
        if (el.closest(".fd-tray")) {
          // The card is already sitting to the left: it carries on that way.
          this.swipe?.forget();
          this.dismiss([key], "swipe-left");
        } else this.dismiss([key]);
        break;
      case "fd-more": this.openMenu(key, el, fromKeyboard); break;
      case "fd-tick": this.tick(key, el.dataset.step ?? "", el); break;
      case "fd-reply": this.replyTo(key); break;
      case "fd-all": this.clearAll(); break;
      case "fd-run-again": this.recap(); break;
      case "fd-run-cancel": cancelRecap(this.deps.sessionId() ?? ""); break;
      case "fd-tab": this.setTab(el.dataset.tab === "history" ? "history" : "feed"); break;
      case "fd-ctx": this.folds.toggleCtx(key); break;
      case "fd-upd": this.folds.toggleUpdates(key); break;
      case "fd-vis": this.folds.toggleVisuals(key); break;
      case "fd-earlier": void this.folds.loadCtx(key, true); break;
      case "fd-from": this.deps.openSub(el.dataset.sub ?? ""); break;
      case "fd-detail": this.toggleDetail(key, el.dataset.d ?? ""); break;
      case "fd-dr-open": this.toggleOpen(key); break;
      case "fd-dr-copy": void this.drafts.copy(key, el); break;
      case "fd-dr-sent": void this.drafts.setState(key, "copied"); break;
      case "fd-dr-unsent": void this.drafts.setState(key, "needs-you"); break;
      case "fd-dr-archive": void this.drafts.setState(key, "archived"); break;
      case "fd-dr-goto": this.goToDraft(el.dataset.id ?? ""); break;
      case "fd-yn": this.answerTiny(key, el.dataset.answer === "no" ? "no" : "yes"); break;
      default: break;
    }
  }

  private readonly onKey = (e: KeyboardEvent): void => handleRowKey(e, this.keyHost);

  private readonly onReplySubmit = (e: Event): void => {
    const reply = submittedReply(e);
    if (reply) this.answerTiny(reply.key, reply.text);
  };

  /** Reply (the hover button or R): the row is quoted above the message box, and sending clears it. */
  private replyTo(key: string): void {
    const row = this.rows.get(key);
    // A topic in History is a record, not something to answer.
    if (!row || row.reason) return;
    this.deps.reply(row, () => this.clearAs([key], "answered"));
  }

  /** Ctrl+Z restores the last dismiss, never while Joe types something in a text field. */
  private docKey(e: KeyboardEvent): void {
    if (this.disposed || !this.host?.isConnected || e.defaultPrevented) return;
    // The Feed stays mounted while its chat shows Messages or another chat is in front: only the visible dashboard owns Ctrl+Z.
    // (The attribute is chat-dashboard.ts's DASH_ATTR; importing it would loop back to this file.)
    if (this.host.closest("[hidden]")) return;
    const pane = this.host.closest(".session-pane");
    if (pane && pane.getAttribute("data-chat-view") !== "dashboard") return;
    if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== "z") return;
    const t = e.target as HTMLElement | null;
    const field = t?.closest<HTMLInputElement | HTMLTextAreaElement | HTMLElement>("input, textarea, [contenteditable]");
    if (field) {
      const text = "value" in field ? (field as HTMLInputElement).value : field.textContent ?? "";
      if (text.trim() !== "") return;
    }
    if (this.undoLast()) e.preventDefault();
  }

  /** A recap card's draft button: brings that draft's own card into view and opens it. A draft that left the Feed shows its History line instead,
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
    const item = this.item(key) ?? this.host?.querySelector<HTMLElement>(`[data-fd-item="${CSS.escape(key)}"]`) ?? null;
    if (!item) return;
    if (!off && !this.open.has(key)) this.toggleOpen(key);
    item.scrollIntoView({ block: "nearest", behavior: "smooth" });
    this.clearRing();
    item.querySelector<HTMLElement>(".fd-row, .fd-hl")?.classList.add("is-ringed");
    this.ringTimer = window.setTimeout(() => this.clearRing(), 1600);
    item.querySelector<HTMLElement>("[data-fd-key], [data-hl]")?.focus({ preventScroll: true });
  }

  /** The row stays ringed while its chat menu is open: the menu says which chat, the ring says which row. */
  private readonly onContext = (e: MouseEvent): void => {
    const row = (e.target as HTMLElement).closest<HTMLElement>(".fd-row");
    if (!row) return;
    this.clearRing();
    row.classList.add("is-ringed");
    if (typeof MutationObserver === "undefined") return;
    const menus = ".session-ctx-menu, .chat-menu-submenu, .session-more-menu";
    const check = (): void => {
      if (document.querySelector(menus)) return;
      this.clearRing();
    };
    this.ringWatch = new MutationObserver(check);
    this.ringWatch.observe(document.body, { childList: true, subtree: true });
    // The menu draws after this event: a check now would find none and drop the ring at once.
    this.ringTimer = window.setTimeout(check, 400);
  };

  /** Drops the ring and what watches for the menu closing, so nothing keeps observing the page after the Feed goes. */
  private clearRing(): void {
    this.ringWatch?.disconnect();
    this.ringWatch = null;
    if (this.ringTimer !== null) window.clearTimeout(this.ringTimer);
    this.ringTimer = null;
    this.listEl?.querySelectorAll(".is-ringed").forEach((r) => r.classList.remove("is-ringed"));
  }

  // ---- Detail cards --------------------------------------------------------------------

  /** A detail link was used: its card opens in the rail (or in the row), or closes when it is open. */
  private toggleDetail(key: string, id: string, fromKeyboard = false): void {
    const row = this.rows.get(key);
    const detail = row?.details?.find((d) => d.id === id);
    // A row on its way out has no card to open: its ref would outlive the row.
    if (!row || !detail || !this.item(key)) return;
    this.rail.toggle(row, detail);
    this.refreshHtml(key);
    if (fromKeyboard && this.rail.has(key, id)) this.rail.focusCard(key, id);
  }

  /** The row's markup carries its links' tint (and an inline card): the cache must match it, or the next draw rebuilds the row. */
  private refreshHtml(key: string): void {
    const row = this.rows.get(key);
    if (row && this.htmls.has(key)) this.htmls.set(key, rowHtml(row, this.hctx()));
  }

  private readonly onOver = (e: PointerEvent): void => this.rail.highlightFrom(e.target as HTMLElement);
}
