// The Feed's History tab (PLAN-topic-cards.md round 5, frames h1-tabs.png and q5-hist.png): one quiet line
// per topic that left the Feed, in place of the old eye. A line is its kind's icon, the title and the time;
// a tap reads it open in place, and the arrow (or the open line's button) puts it back in the Feed. Nothing
// fades here: a line's icon is grey, except an answered one (teal) and a pinned one (pink).
//
// Like the Feed (feed-card.ts) this owns its DOM, so a derive patches the lines in place: a line keeps its
// node, its open state and its focus. The reason a line is here ("Dismissed", "Read", "Answered") is its
// tooltip, never a word on the line. A stored legacy card is a line like any other; opened, it reads
// the messages it stood for.

import { escapeHtml } from "../../../shared/escape-html";
import { localTime } from "../../../shared/formatters";
import { chatMenuAttr } from "../../../shared/chat/chat-menu-target";
import { renderMarkdown } from "../../../shared/chat/chat-transforms";
import { dayLabel, spansDays, type FeedRow } from "../../../shared/chat/dashboard/feed-model";
import { historyMarkOf, historyOrder, historyWindow } from "../../../shared/chat/dashboard/history-lines";
import { topicKindOf } from "../../../shared/chat/dashboard/topic-kind";
import { tipAttrs } from "../../../shared/chat/dashboard/feed-kind-marks";
import { kindIcon } from "./feed-card-anatomy";
import { applyFilter, type HistoryFilter } from "../../../shared/chat/dashboard/history-filter";
import { HistoryFilterBar } from "./feed-history-filter";
import { enterItem, exitItem } from "./feed-motion";
import { scrollerOf } from "./feed-tabs";
import { linkDetails, plainOf, replyPictureHtml, rowBody, rowVerdict } from "./feed-html";
import "./feed-history.css";

/** How far short of the column's bottom edge the "Show more" row may stand and still load the next page. */
const HISTORY_REACH_PX = 120;
/** The entrance of new lines (feed-motion.ts ENTER_LAG_MS + ENTER_MS) plus a frame: until then their height is still
 *  growing, so the button's place says nothing yet. */
const HISTORY_SETTLE_MS = 330;

export interface HistoryDeps {
  /** Puts a topic back in the Feed (the `restored` marks of every message it holds). */
  restore(key: string): void;
  /** The passes a transcript row gets (code highlight, file and ticket links) on text Joe opened. */
  decorate(root: HTMLElement): void;
  /** The chat this dashboard shows: a line it wrote carries no id of its own. */
  sessionId(): string | null;
}

const NO_DETAILS: ReadonlySet<string> = new Set();

/** The messages behind a legacy card, each as one plain paragraph, so reading the line reads what it summed up. */
function sourcesHtml(row: FeedRow): string {
  return (row.sources ?? []).map((s) => {
    const text = plainOf(s.text);
    return `<p class="fd-hl-src"><span class="fd-hl-sv">${escapeHtml(s.verdict)}</span>${text ? ` ${escapeHtml(text)}` : ""}</p>`;
  }).join("");
}

/** What an opened line reads: the message as written (its detail links read as plain words), or the card's
 *  messages, the picture a reply was shown with, then the way back. */
export function historyBodyHtml(row: FeedRow, sessionId: string | null): string {
  const body = rowBody(row).trim();
  const text = body ? `<div class="fd-hl-text">${linkDetails(renderMarkdown(body), { ...row, details: [] }, NO_DETAILS)}</div>` : "";
  return `${text}${sourcesHtml(row)}${replyPictureHtml(row, row.writer.id ?? sessionId)}`
    + `<button type="button" class="fd-hl-back" data-act="hl-restore"><i class="ph ph-arrow-counter-clockwise"></i><span>Put back in the Feed</span></button>`;
}

/** One line. The item's key is the topic key; the line's `data-hl` is the same, so a click names it. The
 *  body is only built while the line is open. */
export function historyLineHtml(row: FeedRow, open: boolean, sessionId: string | null): string {
  const kind = row.topicKind ?? topicKindOf(row);
  const mark = historyMarkOf(row);
  const reason = row.reason ?? "";
  const chat = row.writer.id ?? sessionId;
  const time = row.at ? localTime(new Date(row.at)) : "";
  const title = rowVerdict(row) || "Message";
  return `<div class="fd-item fd-hi" data-fd-item="${escapeHtml(row.key)}"><div class="fd-hl${open ? " is-open" : ""}" role="listitem" tabindex="0" data-hl="${escapeHtml(row.key)}" data-mark="${mark}" data-topic-kind="${kind}"`
    + `${reason ? ` title="${escapeHtml(reason)}"` : ""} aria-expanded="${open}" aria-label="${escapeHtml(title)}"${chatMenuAttr(chat)}>`
    + `<div class="fd-hl-top"><span class="fd-hl-mark" ${tipAttrs(kind, escapeHtml)} aria-hidden="true"><i class="ph ${kindIcon(kind)}"></i></span>`
    + `<span class="fd-hl-t">${escapeHtml(title)}</span>`
    + `<span class="fd-hl-meta"><time class="fd-hl-at"${row.at ? ` title="${escapeHtml(new Date(row.at).toLocaleString())}"` : ""}>${escapeHtml(time)}</time>`
    + `<button type="button" class="fd-hl-undo" data-act="hl-restore" title="Put back in the Feed" aria-label="Put back in the Feed"><i class="ph ph-arrow-counter-clockwise"></i></button></span></div>`
    + `<div class="fd-hl-more"><div class="fd-hl-in">${open ? historyBodyHtml(row, sessionId) : ""}</div></div></div></div>`;
}

interface Item {
  key: string;
  html: string;
}

const dayHtml = (label: string): Item => ({
  key: `day:${label}`,
  html: `<div class="fd-item" data-fd-item="day:${escapeHtml(label)}" role="presentation"><div class="fd-day">${escapeHtml(label)}</div></div>`,
});

/** The tab's list items: lines under their day, then "Show more" and the one-line hint. */
export function historyItems(rows: readonly FeedRow[], open: ReadonlySet<string>, pages: number, now: number, sessionId: string | null, filter?: HistoryFilter): Item[] {
  const ordered = historyOrder(filter ? applyFilter(rows, filter) : rows);
  if (ordered.length === 0) {
    const word = rows.length > 0 && filter && filter.size > 0 ? "Nothing here matches the filter." : "Nothing cleared yet.";
    return [{ key: "hist-empty", html: `<div class="fd-item" data-fd-item="hist-empty"><div class="fd-empty">${word}</div></div>` }];
  }
  const { shown, more } = historyWindow(ordered.length, pages);
  const spans = spansDays(ordered, now);
  const out: Item[] = [];
  let day = "";
  for (const row of ordered.slice(0, shown)) {
    const label = spans && row.at > 0 ? dayLabel(row.at, now) : "";
    if (label && label !== day) {
      day = label;
      out.push(dayHtml(label));
    }
    out.push({ key: row.key, html: historyLineHtml(row, open.has(row.key), sessionId) });
  }
  if (more > 0) {
    out.push({ key: "hist-more", html: `<div class="fd-item" data-fd-item="hist-more"><button type="button" class="fd-hl-morebtn" data-act="hl-more">Show ${more} more</button></div>` });
  }
  out.push({ key: "hist-hint", html: `<div class="fd-item" data-fd-item="hist-hint"><p class="fd-hl-hint">Tap a line to read it. Nothing fades here.</p></div>` });
  return out;
}

export class FeedHistory {
  private rows: readonly FeedRow[] = [];
  private visible = false;
  private now = 0;
  /** Topic keys of the open lines. */
  private readonly open = new Set<string>();
  /** The markup each drawn item was last built from: an unchanged one is never touched. */
  private readonly htmls = new Map<string, string>();
  private readonly byKey = new Map<string, FeedRow>();
  /** Pages of `HISTORY_PAGE` lines asked for with "Show more". */
  private pages = 1;
  private drawnOnce = false;
  /** The filter row at the top of the pane: not a keyed item, so a derive never touches it. */
  private readonly bar = new HistoryFilterBar(() => {
    this.pages = 1;
    this.draw();
  });

  /** True while the scroll listener that loads the next page is on the document. */
  private watching = false;
  private settleTimer = 0;

  /** `head` is the Feed header: the filter's button row sits at its right end while History is the tab shown
   *  (`setFilterAway`); without one the row stays above the lines. */
  constructor(readonly el: HTMLElement, private readonly deps: HistoryDeps, head?: HTMLElement | null) {
    el.prepend(this.bar.el);
    if (head) {
      this.bar.row.classList.add("is-away");
      head.append(this.bar.row);
    }
    el.addEventListener("click", this.onClick);
    el.addEventListener("keydown", this.onKey);
  }

  /** The filter belongs to History: on the Feed tab its button fades out in place, so the tabs never move. */
  setFilterAway(away: boolean): void {
    const row = this.bar.row;
    row.classList.toggle("is-away", away);
    for (const b of row.querySelectorAll<HTMLElement>("button")) {
      if (away) b.setAttribute("tabindex", "-1");
      else b.removeAttribute("tabindex");
    }
  }

  dispose(): void {
    this.bar.dispose();
    this.bar.row.remove();
    this.el.removeEventListener("click", this.onClick);
    this.el.removeEventListener("keydown", this.onKey);
    this.stopPaging();
  }

  /** Another chat: nothing of the last one's lines, open state or pages may carry over. */
  reset(): void {
    this.open.clear();
    this.htmls.clear();
    this.byKey.clear();
    this.rows = [];
    this.pages = 1;
    this.drawnOnce = false;
    this.bar.reset();
    this.stopPaging();
    this.el.replaceChildren(this.bar.el);
  }

  /** The tab's lines changed, or the tab turned visible. A hidden tab is patched without motion: it has no height to animate. */
  update(rows: readonly FeedRow[], visible: boolean, now: number): void {
    this.rows = rows;
    this.visible = visible;
    this.now = now;
    this.draw();
  }

  private draw(): void {
    const list = this.el;
    this.byKey.clear();
    for (const r of this.rows) this.byKey.set(r.key, r);
    const wanted = historyItems(this.rows, this.open, this.pages, this.now, this.deps.sessionId(), this.bar.value);
    // A line cleared while open has no open state to keep.
    for (const k of [...this.open]) if (!this.byKey.has(k)) this.open.delete(k);
    const keep = new Set(wanted.map((w) => w.key));
    const existing = new Map<string, HTMLElement>();
    for (const el of Array.from(list.children) as HTMLElement[]) {
      if (el.classList.contains("is-leaving")) continue;
      const k = el.dataset.fdItem;
      if (!k) continue;
      if (keep.has(k)) existing.set(k, el);
      else this.leave(el);
    }
    const entering: HTMLElement[] = [];
    let cursor: Element | null = list.firstElementChild;
    for (const w of wanted) {
      while (cursor && (cursor.classList.contains("is-leaving") || !keep.has((cursor as HTMLElement).dataset.fdItem ?? ""))) cursor = cursor.nextElementSibling;
      let el = existing.get(w.key) ?? null;
      if (!el) {
        el = this.build(w.html);
        if (this.drawnOnce && this.visible) entering.push(el);
      } else if (this.htmls.get(w.key) !== w.html) {
        this.patch(el, w.html);
      }
      this.htmls.set(w.key, w.html);
      if (el === cursor) cursor = cursor.nextElementSibling;
      else list.insertBefore(el, cursor);
    }
    for (const k of [...this.htmls.keys()]) if (!keep.has(k)) this.htmls.delete(k);
    for (const el of entering) enterItem(el, "above");
    this.drawnOnce = true;
    this.watchMore();
  }

  /** Listens to every scroll in the page (scroll does not bubble, so in the capture phase) while a "Show more" row
   *  stands: whichever ancestor of the Feed scrolls, reaching the row's end loads the next page. A page already short
   *  of the column's edge when drawn is not loaded on its own (the first paint stays ten lines); the button is the way
   *  on there, and a scroll is the other. */
  private watchMore(): void {
    this.unwatch();
    if (!this.visible || !this.moreButton()) return;
    document.addEventListener("scroll", this.onScroll, { capture: true, passive: true });
    this.watching = true;
  }

  private unwatch(): void {
    if (this.watching) document.removeEventListener("scroll", this.onScroll, { capture: true });
    this.watching = false;
  }

  /** Nothing of the paging outlives the list: no listener and no pending recheck. A redraw only re-arms the listener, since
   *  the settle wait that follows a load must survive the derive that comes with it. */
  private stopPaging(): void {
    this.unwatch();
    if (this.settleTimer) window.clearTimeout(this.settleTimer);
    this.settleTimer = 0;
  }

  private moreButton(): HTMLElement | null {
    return this.item("hist-more")?.querySelector<HTMLElement>('[data-act="hl-more"]') ?? null;
  }

  private readonly onScroll = (e: Event): void => {
    if (this.settleTimer) return;
    const t = e.target;
    // A scroll that is not the Feed's own column (a code block, another pane) says nothing about this list's end.
    if (t instanceof Element && !t.contains(this.el)) return;
    this.loadIfReached(t instanceof Element ? t.getBoundingClientRect().bottom : window.innerHeight);
  };

  /** One page, when the button stands within reach of the column's bottom edge. The next check waits out the entrance
   *  of the new lines (their height grows in), so a half-open page never reads as short and loads the one after it. */
  private loadIfReached(edge: number): void {
    const btn = this.moreButton();
    // A hidden tab has no geometry: every button would read as in reach.
    if (!this.visible || !btn || btn.getBoundingClientRect().top > edge + HISTORY_REACH_PX) return;
    this.pages++;
    this.draw();
    this.settleTimer = window.setTimeout(() => {
      this.settleTimer = 0;
      this.loadIfReached(this.edgeOf());
    }, HISTORY_SETTLE_MS);
  }

  /** The bottom edge of the column the lines scroll in: the nearest scrolling ancestor, else the window. */
  private edgeOf(): number {
    const s = scrollerOf(this.el);
    return s ? s.getBoundingClientRect().bottom : window.innerHeight;
  }

  /** The exit: the line fades and closes up where it stands, then leaves the DOM. A hidden tab drops it at once. */
  private leave(el: HTMLElement): void {
    el.classList.add("is-leaving");
    if (!this.visible) {
      el.remove();
      return;
    }
    const ms = exitItem(el, "fade", 0);
    window.setTimeout(() => el.remove(), ms + 30);
  }

  /** New markup into the same node: the line keeps its identity, its focus and its running transitions. */
  private patch(el: HTMLElement, html: string): void {
    const inner = el.firstElementChild as HTMLElement | null;
    const next = this.build(html).firstElementChild as HTMLElement | null;
    if (!inner || !next) return;
    for (const a of Array.from(inner.attributes)) if (!next.hasAttribute(a.name)) inner.removeAttribute(a.name);
    for (const a of Array.from(next.attributes)) if (inner.getAttribute(a.name) !== a.value) inner.setAttribute(a.name, a.value);
    inner.replaceChildren(...Array.from(next.childNodes));
    if (inner.classList.contains("is-open")) this.deps.decorate(inner.querySelector<HTMLElement>(".fd-hl-text") ?? inner);
  }

  private build(html: string): HTMLElement {
    const t = document.createElement("template");
    t.innerHTML = html;
    return t.content.firstElementChild as HTMLElement;
  }

  private item(key: string): HTMLElement | null {
    return (Array.from(this.el.children) as HTMLElement[]).find((c) => c.dataset.fdItem === key && !c.classList.contains("is-leaving")) ?? null;
  }

  /** Opens or closes a line in place. The body is filled on opening and left in the node on closing, so the
   *  height can animate down; the next patch drops it. */
  private toggle(key: string): void {
    const row = this.byKey.get(key);
    const line = this.item(key)?.querySelector<HTMLElement>(".fd-hl");
    if (!row || !line) return;
    const open = !this.open.has(key);
    if (open) this.open.add(key);
    else this.open.delete(key);
    if (open) {
      const inner = line.querySelector<HTMLElement>(".fd-hl-in");
      if (inner) {
        inner.innerHTML = historyBodyHtml(row, this.deps.sessionId());
        this.deps.decorate(inner);
      }
    }
    line.classList.toggle("is-open", open);
    line.setAttribute("aria-expanded", String(open));
    if (!open) this.dropBody(key);
    // The cache names what a patch would draw, so an unchanged line is not rebuilt under the open one.
    this.htmls.set(key, historyLineHtml(row, open, this.deps.sessionId()));
  }

  /** A closed line keeps nothing focusable: once its height transition ran, the body goes (CSS hides it meanwhile). */
  private dropBody(key: string): void {
    window.setTimeout(() => {
      if (this.open.has(key)) return;
      this.item(key)?.querySelector<HTMLElement>(".fd-hl-in")?.replaceChildren();
    }, 320);
  }

  /** A line leaving by keyboard hands focus to its neighbour, so the arrow keys and Tab carry on from where they were. */
  private keepFocus(line: HTMLElement): void {
    if (!line.contains(document.activeElement)) return;
    const lines = Array.from(this.el.querySelectorAll<HTMLElement>(".fd-item:not(.is-leaving) .fd-hl"));
    (lines[lines.indexOf(line) + 1] ?? lines[lines.indexOf(line) - 1])?.focus();
  }

  private readonly onClick = (e: MouseEvent): void => {
    const t = e.target as HTMLElement;
    const act = t.closest<HTMLElement>("[data-act^='hl-']");
    const line = t.closest<HTMLElement>(".fd-hl");
    const key = line?.dataset.hl ?? "";
    if (act?.dataset.act === "hl-more") {
      this.pages++;
      this.draw();
      return;
    }
    if (act?.dataset.act === "hl-restore" && key) {
      e.stopPropagation();
      if (line) this.keepFocus(line);
      this.deps.restore(key);
      return;
    }
    // Links and code inside an opened body are theirs; selecting text to copy it is not a click to fold.
    if (!line || t.closest("a, button, .file-ref, .copyable-block, .attachment-chip")) return;
    if (window.getSelection()?.toString()) return;
    this.toggle(key);
  };

  private readonly onKey = (e: KeyboardEvent): void => {
    const line = (e.target as HTMLElement).closest<HTMLElement>(".fd-hl");
    if (!line || e.target !== line) return;
    if (e.key === "Enter" || e.key === " ") {
      // Space on a focused line must not reach the composer's stray-input relay.
      e.preventDefault();
      e.stopPropagation();
      this.toggle(line.dataset.hl ?? "");
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const lines = Array.from(this.el.querySelectorAll<HTMLElement>(".fd-item:not(.is-leaving) .fd-hl"));
      const next = lines[lines.indexOf(line) + (e.key === "ArrowDown" ? 1 : -1)];
      if (next) {
        e.preventDefault();
        next.focus();
      }
    }
  };
}
