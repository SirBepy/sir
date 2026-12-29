// A main chat's dashboard on the phone: two swipe pages under a tab strip
// (docs/design/phone-dashboard/). "Needs you" and "Progress" are the dashboard's left
// and right columns, and the message box stays under both. The chat itself is not a
// page: the status icon in the message box opens it as the chat sheet (chat-sheet.ts),
// which this file only gives a place to stand (`body`). The dashboard element stays one
// node with all its listeners and spans both pages, so no card knows it was paged.

import "./phone-pages.css";
import { prefersReducedMotion } from "../../../shared/reduced-motion";

export const PHONE_PAGE = { needs: 0, progress: 1 } as const;
export type PhonePage = (typeof PHONE_PAGE)[keyof typeof PHONE_PAGE];

export const PHONE_VIEW = "pages";

const TABS: readonly { label: string; empty: string }[] = [
  { label: "Needs you", empty: "Nothing needs you right now." },
  { label: "Progress", empty: "No plan or tests yet." },
];

export interface PhonePagesParts {
  pane: HTMLElement;
  /** The dashboard's own root (`.cdash`). */
  dash: HTMLElement;
  left: HTMLElement;
  right: HTMLElement;
  /** The pane was rebuilt under the pages: its owner must dispose them. */
  onDropped: () => void;
}

export class PhonePages {
  /** The tabs and the pages: the chat sheet's host, so its scrim and its sheet cover both and stop at the header. */
  readonly body: HTMLElement;
  private readonly tabs: HTMLElement;
  private readonly scroller: HTMLElement;
  private page: PhonePage = PHONE_PAGE.needs;
  /** The width the page offsets were last set for: a scroll event during a resize reads stale offsets. */
  private width = 0;
  private readonly resize: ResizeObserver | null;
  private readonly cards: MutationObserver;
  private readonly rebuilt: MutationObserver;

  constructor(private readonly parts: PhonePagesParts) {
    const { pane, dash, left, right } = parts;

    this.body = document.createElement("div");
    this.body.className = "cdp-body";
    this.tabs = document.createElement("nav");
    this.tabs.className = "cdp-tabs";
    this.tabs.setAttribute("role", "tablist");
    this.tabs.innerHTML = TABS.map((t, i) =>
      `<button type="button" role="tab" class="cdp-tab" data-page="${i}" aria-selected="false"><span>${t.label}</span><span class="cdp-count" hidden></span></button>`,
    ).join("") + `<span class="cdp-ink" aria-hidden="true"></span>`;
    this.tabs.addEventListener("click", (e) => {
      const tab = (e.target as HTMLElement).closest<HTMLElement>(".cdp-tab");
      if (tab) this.go(Number(tab.dataset.page) as PhonePage);
    });

    this.scroller = document.createElement("div");
    this.scroller.className = "cdp-scroller";

    // The dashboard sat right before the transcript; the body takes its place and the transcript
    // leaves for the sheet on the dashboard's first draw.
    dash.before(this.body);
    this.scroller.append(dash);
    this.body.append(this.tabs, this.scroller);

    const grid = left.parentElement!;
    const pageOf = (i: PhonePage, ...nodes: Element[]): HTMLElement => {
      const page = document.createElement("div");
      page.className = "cdp-page cdp-col";
      page.dataset.page = String(i);
      const empty = document.createElement("p");
      empty.className = "cdp-empty";
      empty.textContent = TABS[i]!.empty;
      page.append(...nodes, empty);
      return page;
    };
    grid.append(pageOf(PHONE_PAGE.needs, left), pageOf(PHONE_PAGE.progress, right));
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

  /** Scrolls to a page, as a tap on its tab does. */
  go(page: PhonePage, smooth = true): void {
    const calm = prefersReducedMotion();
    this.page = page;
    this.paintTabs(page);
    this.scroller.scrollTo?.({ left: page * this.scroller.clientWidth, behavior: smooth && !calm ? "smooth" : "auto" });
  }

  /** The numbers on the Needs you and Progress tabs. Zero shows nothing. */
  setCounts(needsYou: number, working: number): void {
    const say = (page: PhonePage, n: number, what: string): void => {
      const tab = this.tabs.querySelector<HTMLElement>(`.cdp-tab[data-page="${page}"]`)!;
      const chip = tab.querySelector<HTMLElement>(".cdp-count")!;
      const text = n > 0 ? String(n) : "";
      if (chip.textContent !== text) chip.textContent = text;
      chip.hidden = !text;
      if (text) tab.setAttribute("aria-label", `${TABS[page]!.label}, ${n} ${what}`);
      else tab.removeAttribute("aria-label");
    };
    say(PHONE_PAGE.needs, needsYou, "waiting on you");
    say(PHONE_PAGE.progress, working, "working");
  }

  /** The first draw has happened, so an empty column is really empty. */
  drawn(): void {
    this.parts.dash.classList.add("cdp-drawn");
  }

  private paintTabs(page: PhonePage): void {
    this.tabs.querySelectorAll<HTMLElement>(".cdp-tab").forEach((t) => {
      t.setAttribute("aria-selected", String(Number(t.dataset.page) === page));
    });
    this.tabs.style.setProperty("--cdp-at", String(page));
  }

  private onScroll(): void {
    const w = this.scroller.clientWidth;
    if (!w || w !== this.width) return;
    const at = this.scroller.scrollLeft / w;
    const page = Math.round(at) as PhonePage;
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
      if (w) this.scroller.scrollLeft = this.page * w;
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
