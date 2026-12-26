// The folds of a Feed card, split out of feed-card.ts: opening a row to its whole message, the Context
// fold (Joe's own messages that led up to it, read through `feed_context`) and the "N updates" fold of a
// topic card. Each patches the card's own nodes in place, so a node keeps its identity and its running
// transitions. The state (which cards are open) stays in FeedCard, which resets it per chat.

import { prefersReducedMotion } from "../../../shared/reduced-motion";
import { previewDocument } from "../permission-modal/option-preview-doc";
import { inlineLocalImages, prefetchLocalImages } from "../permission-modal/option-preview-images";
import type { FeedRow } from "../../../shared/chat/dashboard/feed-model";
import { feedApi } from "./feed-api";
import type { FeedRail } from "./feed-rail";
import { ctxBodyHtml, emptyCtx, mergeCtx, noContext, rowHtml, type FeedCtx, type FeedHtmlCtx } from "./feed-html";

/** Messages one Show earlier steps back. */
const EARLIER_STEP = 2;

/** What the folds need of the card that owns them. */
export interface FoldHost {
  readonly open: Set<string>;
  readonly ctxOpen: Set<string>;
  readonly updOpen: Set<string>;
  readonly noteTab: Set<string>;
  readonly noteRead: Set<string>;
  readonly visOpen: Set<string>;
  readonly ctx: Map<string, FeedCtx>;
  readonly rail: FeedRail;
  row(key: string): FeedRow | undefined;
  item(key: string): HTMLElement | null;
  build(html: string): HTMLElement;
  hctx(): FeedHtmlCtx;
  /** Records the markup a card was last built from, so the next draw leaves it alone. */
  cache(key: string, html: string): void;
  decorate(root: HTMLElement): void;
  sessionId(): string | null;
  /** Counts chat changes: a read that began in another chat is dropped. */
  epoch(): number;
}

/** The element's height moves from what it was to what its new content needs. */
export function growFrom(el: HTMLElement, was: number, clip = false): void {
  const to = el.offsetHeight;
  if (was <= 0 || to === was || typeof el.animate !== "function") return;
  if (prefersReducedMotion()) return;
  // A whole card clips while it grows: its content is taller or shorter than the box mid-move.
  const clipped = clip ? { overflow: "hidden" } : {};
  el.animate([{ height: `${was}px`, ...clipped }, { height: `${to}px`, ...clipped }], { duration: 200, easing: "cubic-bezier(0.22, 1, 0.36, 1)" });
}

export class FeedFolds {
  constructor(private readonly h: FoldHost) {}

  /** Opens or closes a row in place: its text grows to the whole message (height animated), nothing is rebuilt. */
  toggleOpen(key: string): void {
    const { h } = this;
    const item = h.item(key);
    const row = h.row(key);
    const el = item?.querySelector<HTMLElement>(".fd-row");
    if (!item || !row || !el) return;
    // The text is clamped while closed.
    const clamped = el.querySelector<HTMLElement>(".fd-body");
    const from = clamped?.offsetHeight ?? 0;
    const open = !h.open.has(key);
    if (open) h.open.add(key); else h.open.delete(key);
    // Folding a row takes its detail cards with it, and a legacy card's messages.
    if (!open) h.rail.closeRow(key);
    if (!open && row.sources && h.ctxOpen.has(key)) this.toggleCtx(key);
    el.classList.toggle("is-open", open);
    if (open) this.loadReplyPicture(el, row);
    const text = el.querySelector<HTMLElement>(".fd-text");
    if (text) {
      const fresh = h.build(rowHtml(row, h.hctx())).querySelector<HTMLElement>(".fd-text");
      if (fresh) text.innerHTML = fresh.innerHTML;
      if (open) h.decorate(text);
    }
    h.cache(key, rowHtml(row, h.hctx()));
    if (clamped) growFrom(clamped, from);
  }

  /** A reply's picture can name local files, which are read only once the row is opened. */
  private loadReplyPicture(el: HTMLElement, row: FeedRow): void {
    const html = row.replyPreview;
    if (!html) return;
    const chat = row.writer.id ?? this.h.hctx().sessionId ?? undefined;
    void prefetchLocalImages([html], chat, row.key).then((landed) => {
      const frame = el.querySelector<HTMLIFrameElement>(".fd-pic-frame");
      if (landed && frame) frame.srcdoc = previewDocument(inlineLocalImages(html, chat, row.key));
    });
  }

  toggleCtx(key: string): void {
    const { h } = this;
    const item = h.item(key);
    const row = h.row(key);
    const fold = item?.querySelector<HTMLElement>(".fd-ctx");
    if (!item || !row || !fold) return;
    const open = !h.ctxOpen.has(key);
    // A legacy card's messages are read in the open card: its detail links need the row open.
    if (open && row.sources && !h.open.has(key)) this.toggleOpen(key);
    if (open) h.ctxOpen.add(key); else h.ctxOpen.delete(key);
    fold.classList.toggle("is-open", open);
    fold.querySelector(".fd-ctx-t")?.setAttribute("aria-expanded", String(open));
    if (open) {
      this.patchCtx(key);
      // A failed first read tries again each time the fold opens.
      if (!h.ctx.get(key)?.loaded && row.contextKey) void this.loadCtx(key, false);
    }
    h.cache(key, rowHtml(row, h.hctx()));
  }

  /** Opens or closes the card's "N updates" fold in place: the entries are built on open, and the grid animates the height. */
  toggleUpdates(key: string): void {
    const { h } = this;
    const item = h.item(key);
    const row = h.row(key);
    const fold = item?.querySelector<HTMLElement>(".fd-upd");
    if (!item || !row || !fold) return;
    const open = !h.updOpen.has(key);
    if (open) h.updOpen.add(key); else h.updOpen.delete(key);
    const inner = fold.querySelector<HTMLElement>(".fd-upd-in");
    if (inner && open) inner.innerHTML = h.build(rowHtml(row, h.hctx())).querySelector<HTMLElement>(".fd-upd-in")?.innerHTML ?? "";
    if (inner && open) h.decorate(inner);
    // Measured first, so the grid has its closed height to open from.
    void fold.offsetHeight;
    fold.classList.toggle("is-open", open);
    fold.querySelector(".fd-upd-t")?.setAttribute("aria-expanded", String(open));
    h.cache(key, rowHtml(row, h.hctx()));
  }

  /** Moves a draft card between its Draft and Note tabs in place: the pressed button, the card's `data-ctab` (CSS shows the one
   *  pane) and the card's height, which animates because the two panes differ. Opening Note clears its unread dot for good. */
  setCardTab(key: string, note: boolean): void {
    const { h } = this;
    const row = h.row(key);
    const el = h.item(key)?.querySelector<HTMLElement>(".fd-row");
    if (!row || !el || h.noteTab.has(key) === note) return;
    const was = el.offsetHeight;
    if (note) { h.noteTab.add(key); h.noteRead.add(key); } else h.noteTab.delete(key);
    if (note) el.dataset.ctab = "note"; else delete el.dataset.ctab;
    for (const b of el.querySelectorAll<HTMLElement>(".fd-ctabs .fd-tab")) b.setAttribute("aria-pressed", String((b.dataset.ctab === "note") === note));
    if (note) {
      el.querySelector(".fd-ctab-dot")?.remove();
      el.querySelector<HTMLElement>(".fd-ctabs .fd-tab[data-ctab='note']")?.setAttribute("aria-label", "Note");
    }
    growFrom(el, was, true);
    h.cache(key, rowHtml(row, h.hctx()));
  }

  /** Opens or closes the card's charts under its body (the slot on the right was tapped): the grid animates the height, nothing is rebuilt. */
  toggleVisuals(key: string): void {
    const { h } = this;
    const item = h.item(key);
    const row = h.row(key);
    const fold = item?.querySelector<HTMLElement>(".fd-visf");
    if (!item || !row || !fold) return;
    const open = !h.visOpen.has(key);
    if (open) h.visOpen.add(key); else h.visOpen.delete(key);
    // Measured first, so the grid has its closed height to open from.
    void fold.offsetHeight;
    fold.classList.toggle("is-open", open);
    item.querySelector(".fd-vis-t")?.setAttribute("aria-expanded", String(open));
    h.cache(key, rowHtml(row, h.hctx()));
  }

  /** Reads the row's turn from the chat's transcript: the first read finds the message that started
   *  it and 2 before it, each Show earlier steps back 2 more. */
  async loadCtx(key: string, more: boolean): Promise<void> {
    const { h } = this;
    const row = h.row(key);
    // Only this chat's own messages carry a key the transcript can find.
    const sid = h.sessionId();
    if (!row || !sid || !row.contextKey) return;
    const cur = h.ctx.get(key) ?? emptyCtx();
    if (cur.loading) return;
    const epoch = h.epoch();
    h.ctx.set(key, { ...cur, loading: true });
    if (!more) this.patchCtx(key);
    try {
      const page = await feedApi().context(sid, row.contextKey, more ? cur.earlier.length : 0, EARLIER_STEP);
      if (epoch !== h.epoch()) return;
      h.ctx.set(key, mergeCtx(cur, page, !more));
    } catch (err) {
      if (epoch !== h.epoch()) return;
      console.warn("[feed] reading the context failed", err);
      // Not "loaded": opening the fold again reads once more.
      h.ctx.set(key, { ...cur, loading: false, failed: true });
    }
    this.patchCtx(key);
    const now = h.row(key);
    // Joe has nothing earlier in this chat: the fold has nothing to hold, so it goes.
    if (now && noContext(now, h.ctx.get(key))) h.item(key)?.querySelector(".fd-ctx")?.remove();
    if (now) h.cache(key, rowHtml(now, h.hctx()));
  }

  private patchCtx(key: string): void {
    const row = this.h.row(key);
    const inner = this.h.item(key)?.querySelector<HTMLElement>(".fd-ctx-in");
    if (!row || !inner) return;
    // A hand-over Joe opened stays open when Show earlier redraws the fold around it.
    const opened = new Set([...inner.querySelectorAll<HTMLElement>("details.fd-ctx-ev[open]")].map((d) => d.dataset.ev));
    inner.innerHTML = ctxBodyHtml(row, this.h.ctx.get(key), this.h.hctx());
    for (const d of inner.querySelectorAll<HTMLDetailsElement>("details.fd-ctx-ev")) if (opened.has(d.dataset.ev)) d.open = true;
    // A quote is markdown: the transcript's passes (links, code) apply to it.
    this.h.decorate(inner);
  }
}
