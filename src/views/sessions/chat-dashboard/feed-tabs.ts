// The Feed | History tabs (PLAN-topic-cards.md round 5, frames feed-tabs.png and h1-tabs.png). The
// switch is the Plan card's Doing | Done switch (features-html.ts `switchHtml`, `.pf-tabs` and `.pf-tab` in
// features-card.css), the same classes and markup, so the two read as one control. This file holds
// the markup, the in-place patch of the pressed tab, and the scroll memory that gives each tab its own
// place in the column the Feed sits in.

import "./features-card.css";

export type FeedTab = "feed" | "history";

/** The switch. No icons: the frames draw two words, like the Doing | Done switch minus its marks. */
export function tabsHtml(tab: FeedTab): string {
  const one = (id: FeedTab, word: string): string =>
    `<button type="button" class="pf-tab fd-tab" data-act="fd-tab" data-tab="${id}" aria-pressed="${tab === id}"><span>${word}</span></button>`;
  return `<span class="pf-tabs fd-tabs" role="group" aria-label="Feed or History">${one("feed", "Feed")}${one("history", "History")}</span>`;
}

/** The pressed tab moves in place, so a click never rebuilds the button it landed on (focus and the press stay). */
export function syncTabs(root: ParentNode, tab: FeedTab): void {
  for (const b of root.querySelectorAll<HTMLElement>(".fd-tab")) b.setAttribute("aria-pressed", String(b.dataset.tab === tab));
}

/** The pane that arrives fades in (`.is-swap`, feed-history.css), restarted each time and dropped when it ran. */
export function swapIn(el: HTMLElement): void {
  el.classList.remove("is-swap");
  // Read the layout so the class re-added below starts the fade again.
  void el.offsetWidth;
  el.classList.add("is-swap");
  el.addEventListener("animationend", () => el.classList.remove("is-swap"), { once: true });
}

/** The nearest ancestor that scrolls: the column the Feed sits in (the dashboard body, or a phone page). */
export function scrollerOf(el: HTMLElement | null): HTMLElement | null {
  for (let p = el?.parentElement ?? null; p; p = p.parentElement) {
    const y = getComputedStyle(p).overflowY;
    if (y === "auto" || y === "scroll") return p;
  }
  return null;
}

/** Each tab's place in the column: leaving a tab saves where it was, coming back sets it again. */
export class TabScroll {
  private readonly at = new Map<FeedTab, number>();

  /** Called before the swap, with the tab being left. */
  save(from: FeedTab, scroller: HTMLElement | null): void {
    if (scroller) this.at.set(from, scroller.scrollTop);
  }

  /** Called after the swap, with the tab arrived at. A tab never visited keeps the column where it is: its
   *  list starts where the Feed's header already is, not at the column's top. */
  restore(to: FeedTab, scroller: HTMLElement | null): void {
    const y = this.at.get(to);
    if (scroller && y !== undefined) scroller.scrollTop = y;
  }

  reset(): void {
    this.at.clear();
  }
}
