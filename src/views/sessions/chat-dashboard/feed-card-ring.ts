// The ring on a Feed row: it stays while the row's chat menu is open (the menu says which chat, the ring says which row),
// and it flashes on a row a draft button took Joe to.

export class FeedRing {
  private timer: number | null = null;
  private watch: MutationObserver | null = null;

  constructor(private readonly list: () => HTMLElement | null) {}

  /** The row stays ringed while its chat menu is open: the menu says which chat, the ring says which row. */
  readonly onContext = (e: MouseEvent): void => {
    const row = (e.target as HTMLElement).closest<HTMLElement>(".fd-row");
    if (!row) return;
    this.clear();
    row.classList.add("is-ringed");
    if (typeof MutationObserver === "undefined") return;
    const menus = ".session-ctx-menu, .chat-menu-submenu, .session-more-menu";
    const check = (): void => {
      if (document.querySelector(menus)) return;
      this.clear();
    };
    this.watch = new MutationObserver(check);
    this.watch.observe(document.body, { childList: true, subtree: true });
    // The menu draws after this event: a check now would find none and drop the ring at once.
    this.timer = window.setTimeout(check, 400);
  };

  /** Rings the item's row for a moment. */
  flash(item: HTMLElement): void {
    this.clear();
    item.querySelector<HTMLElement>(".fd-row, .fd-hl")?.classList.add("is-ringed");
    this.timer = window.setTimeout(() => this.clear(), 1600);
  }

  /** Drops the ring and what watches for the menu closing, so nothing keeps observing the page after the Feed goes. */
  clear(): void {
    this.watch?.disconnect();
    this.watch = null;
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.timer = null;
    this.list()?.querySelectorAll(".is-ringed").forEach((r) => r.classList.remove("is-ringed"));
  }
}
