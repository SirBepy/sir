// A main chat's dashboard on the phone: swipe pages under a tab strip
// (docs/design/phone-dashboard/, docs/design/phone-tabs/). "Feed" and "Progress" are the dashboard's left
// and right columns, and a "Dashboard" page comes before them (Joe 2026-12-31: Jarvis's holds the usage dials,
// the other main chats' get cards later), so the Feed is the page in the middle. The message box stays under every page. The chat itself is not a
// page: the status icon in the message box opens it as the chat sheet (chat-sheet.ts),
// which this file only gives a place to stand (`body`). The dashboard element stays one
// node with all its listeners and spans every page, so no card knows it was paged.

import "./phone-pages.css";
import { prefersReducedMotion } from "../../../shared/reduced-motion";

/** A page's name. Its place in the strip is `PhonePages.indexOf(key)`. */
export type PhonePage = "dashboard" | "feed" | "progress";

export const PHONE_VIEW = "pages";

const TABS: Readonly<Record<PhonePage, { label: string; empty: string; aria: string }>> = {
  dashboard: { label: "Dashboard", empty: "Nothing here yet.", aria: "" },
  feed: { label: "Feed", empty: "Nothing needs you right now.", aria: "waiting on you" },
  progress: { label: "Progress", empty: "No plan or tests yet.", aria: "working" },
};

export interface PhonePagesParts {
  pane: HTMLElement;
  /** The dashboard's own root (`.cdash`). */
  dash: HTMLElement;
  left: HTMLElement;
  right: HTMLElement;
  /** The column the Dashboard page holds. */
  home: HTMLElement;
  /** The pane was rebuilt under the pages: its owner must dispose them. */
  onDropped: () => void;
  /** A sub's dashboard: its Feed and Progress pages only (Progress holds its Brief, Changes and Checks, and it opens there), since
   *  a sub has no Dashboard page of its own (Joe, 2026-12-31, pc-2054). Every main chat keeps the three. */
  sub?: boolean;
}

/** The pages of a sub's dashboard, left to right. */
export const SUB_PAGES: readonly PhonePage[] = ["feed", "progress"];
const MAIN_PAGES: readonly PhonePage[] = ["dashboard", "feed", "progress"];

export class PhonePages {
  /** The tabs and the pages: the chat sheet's host, so its scrim and its sheet cover both and stop at the header. */
  readonly body: HTMLElement;
  private readonly tabs: HTMLElement;
  private readonly scroller: HTMLElement;
  /** Left to right, as the strip draws them. */
  private readonly order: readonly PhonePage[];
  /** Where it opens: the Feed on a main chat, Progress on a sub. */
  private page: PhonePage = "feed";
  /** The width the page offsets were last set for: a scroll event during a resize reads stale offsets. */
  private width = 0;
  private readonly resize: ResizeObserver | null;
  private readonly cards: MutationObserver;
  private readonly rebuilt: MutationObserver;

  constructor(private readonly parts: PhonePagesParts) {
    const { pane, dash, left, right, home } = parts;
    this.order = parts.sub ? SUB_PAGES : MAIN_PAGES;
    if (parts.sub) this.page = "progress";

    this.body = document.createElement("div");
    this.body.className = "cdp-body";
    this.tabs = document.createElement("nav");
    this.tabs.className = "cdp-tabs";
    this.tabs.setAttribute("role", "tablist");
    this.tabs.innerHTML = this.order.map((key, i) =>
      `<button type="button" role="tab" class="cdp-tab" data-page="${i}" data-key="${key}" aria-selected="false"><span>${TABS[key].label}</span><span class="cdp-count" hidden></span></button>`,
    ).join("") + `<span class="cdp-ink" aria-hidden="true"></span>`;
    // The strip and the pages size themselves from this count (phone-pages.css).
    this.body.style.setProperty("--cdp-n", String(this.order.length));
    this.tabs.addEventListener("click", (e) => {
      const tab = (e.target as HTMLElement).closest<HTMLElement>(".cdp-tab");
      if (tab) this.go(tab.dataset.key as PhonePage);
    });

    this.scroller = document.createElement("div");
    this.scroller.className = "cdp-scroller";

    // The dashboard sat right before the transcript; the body takes its place and the transcript
    // leaves for the sheet on the dashboard's first draw.
    dash.before(this.body);
    this.scroller.append(dash);
    this.body.append(this.tabs, this.scroller);

    const grid = left.parentElement!;
    const pageOf = (key: PhonePage, ...nodes: Element[]): HTMLElement => {
      const page = document.createElement("div");
      page.className = "cdp-page cdp-col";
      page.dataset.page = String(this.indexOf(key));
      page.dataset.key = key;
      const empty = document.createElement("p");
      empty.className = "cdp-empty";
      empty.textContent = TABS[key].empty;
      page.append(...nodes, empty);
      return page;
    };
    grid.append(...this.order.map((key) => pageOf(key, key === "dashboard" ? home : key === "feed" ? left : right)));
    dash.classList.add("cdp-dash");

    this.scroller.addEventListener("scroll", () => this.onScroll(), { passive: true });
    this.resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => this.layout());
    this.resize?.observe(this.scroller);
    // A question or permission card mounts inside the message box, at any time.
    this.cards = new MutationObserver(() => this.measureCardBar());
    // A chat switch rewrites the pane long before the next chat attaches; the
    // pages' pane attributes must not dress that chat in the meantime.
    this.rebuilt = new MutationObserver(() => {
      if (this.body.parentElement !== pane) parts.onDropped();
    });

    this.watchPane();
    this.paintTabs(this.page);
    this.layout();
  }

  /** The pane's observers: the message box's cards, and the pane being rebuilt under the pages. */
  private watchPane(): void {
    const { pane } = this.parts;
    this.cards.disconnect();
    this.cards.observe(pane.querySelector(".session-composer") ?? pane, { childList: true, subtree: true });
    this.rebuilt.disconnect();
    this.rebuilt.observe(pane, { childList: true });
  }

  /** Off screen but alive: the pages keep their cards and the page they were on, the pane's observers stop (the pane
   *  is rebuilt for another chat, which must not read as this one being dropped). */
  park(): void {
    this.resize?.disconnect();
    this.cards.disconnect();
    this.rebuilt.disconnect();
    this.body.remove();
    this.parts.pane.style.removeProperty("--cdp-bar-h");
  }

  /** Back into the pane, whose chrome was rebuilt for the chat: before its transcript, as it first stood. */
  adopt(): void {
    const { pane } = this.parts;
    const msgs = pane.querySelector<HTMLElement>(".session-messages");
    if (msgs) msgs.before(this.body);
    else pane.appendChild(this.body);
    this.resize?.observe(this.scroller);
    this.watchPane();
    // A detached scroller lost its offset: the width counts as new, so layout puts the page back.
    this.width = 0;
    this.layout();
  }

  /** The page's place in the strip, left to right. */
  indexOf(page: PhonePage): number {
    return this.order.indexOf(page);
  }

  /** Scrolls to a page, as a tap on its tab does. */
  go(page: PhonePage, smooth = true): void {
    const calm = prefersReducedMotion();
    this.page = page;
    this.paintTabs(page);
    this.scroller.scrollTo?.({ left: this.indexOf(page) * this.scroller.clientWidth, behavior: smooth && !calm ? "smooth" : "auto" });
  }

  /** The numbers on the Feed and Progress tabs. Zero shows nothing. */
  setCounts(needsYou: number, working: number): void {
    const say = (page: PhonePage, n: number): void => {
      const tab = this.tabs.querySelector<HTMLElement>(`.cdp-tab[data-key="${page}"]`);
      if (!tab) return;
      const chip = tab.querySelector<HTMLElement>(".cdp-count")!;
      const text = n > 0 ? String(n) : "";
      if (chip.textContent !== text) chip.textContent = text;
      chip.hidden = !text;
      if (text) tab.setAttribute("aria-label", `${TABS[page].label}, ${n} ${TABS[page].aria}`);
      else tab.removeAttribute("aria-label");
    };
    say("feed", needsYou);
    say("progress", working);
  }

  /** The first draw has happened, so an empty column is really empty. */
  drawn(): void {
    this.parts.dash.classList.add("cdp-drawn");
  }

  private paintTabs(page: PhonePage): void {
    this.tabs.querySelectorAll<HTMLElement>(".cdp-tab").forEach((t) => {
      t.setAttribute("aria-selected", String(t.dataset.key === page));
    });
    this.tabs.style.setProperty("--cdp-at", String(this.indexOf(page)));
  }

  private onScroll(): void {
    const w = this.scroller.clientWidth;
    if (!w || w !== this.width) return;
    const at = this.scroller.scrollLeft / w;
    const page = this.order[Math.min(this.order.length - 1, Math.max(0, Math.round(at)))]!;
    if (page !== this.page) {
      this.page = page;
      this.paintTabs(page);
    }
    this.tabs.style.setProperty("--cdp-at", at.toFixed(3));
  }

  /** Keeps the page in view across a width change, and places it the first time there is a width. */
  private layout(): void {
    const w = this.scroller.clientWidth;
    // A hidden pane loses its scroll offset, so coming back counts as a new width.
    if (w !== this.width) {
      this.width = w;
      if (w) this.scroller.scrollLeft = this.indexOf(this.page) * w;
    }
    this.measureCardBar();
  }

  /** The collapsed question bar and the permission card stand on the message
   *  box, over the foot of whichever page shows: the columns pad by its height. */
  private measureCardBar(): void {
    const { pane } = this.parts;
    const host = pane.querySelector<HTMLElement>(".session-composer #prompt-card-host.prompt-card-host--composer");
    // A question card with its pager is the full-screen one: nothing shows around it.
    const card = host && !host.querySelector(".prompt-card__header .prompt-pager")
      ? host.querySelector<HTMLElement>(".prompt-card, .prompt-collapsed")
      : null;
    if (card) this.resize?.observe(card);
    pane.style.setProperty("--cdp-bar-h", `${card ? card.offsetHeight + 8 : 0}px`);
  }

  /** Takes the tabs and pages out of the pane; the dashboard element leaves with them. The chat
   *  sheet has already put the transcript back (its dispose runs first). */
  dispose(): void {
    this.resize?.disconnect();
    this.cards.disconnect();
    this.rebuilt.disconnect();
    this.body.remove();
    this.parts.pane.style.removeProperty("--cdp-bar-h");
  }
}
