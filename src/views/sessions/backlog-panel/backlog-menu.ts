// The Backlog's todo menu (right-click, or the reader's ... button) and its
// Move to... submenu. Owns the two floating elements; the panel owns what a
// row key means and what the menu's buttons do.

import type { AiTodoEntry } from "../../../types/ipc.generated";
import { moveBodyHtml, todoMenuHtml } from "./backlog-render";

export interface TodoMenuHost {
  /** The live todo a row key stands for, if any. */
  entryOf(key: string): AiTodoEntry | undefined;
  canAct(): boolean;
  /** The plan groups Move to... offers for a todo. */
  moveGroupsFor(entry: AiTodoEntry): string[];
  /** The filter dialog and the menu never stay open together. */
  closeFilter(): void;
}

export class TodoMenu {
  /** The todo menu and the row it acts on (`data-bl-key`). */
  private menuEl: HTMLElement | null = null;
  /** Move to...'s plan groups, a second menu beside `menuEl` while that row is hovered or opened. */
  private subEl: HTMLElement | null = null;

  constructor(private readonly panel: HTMLElement, private readonly host: TodoMenuHost) {}

  get isOpen(): boolean {
    return !!this.menuEl;
  }

  get hasSub(): boolean {
    return !!this.subEl;
  }

  /** The row key the open menu was opened for. */
  get key(): string | null {
    return this.menuEl?.dataset.blKey ?? null;
  }

  /** Opens the menu for the row `key`, with its top-left at (x, y) in viewport
   *  coordinates, or its top-right there when `alignRight`. Kept inside the panel. */
  open(key: string, x: number, y: number, alignRight = false): void {
    const entry = this.host.entryOf(key);
    if (!entry || !this.host.canAct()) return;
    this.host.closeFilter();
    this.close();
    const tpl = document.createElement("template");
    tpl.innerHTML = todoMenuHtml(entry);
    const menu = tpl.content.firstElementChild as HTMLElement;
    menu.dataset.blKey = key;
    menu.style.visibility = "hidden";
    this.panel.appendChild(menu);
    const pr = this.panel.getBoundingClientRect();
    const left = (alignRight ? x - menu.offsetWidth : x) - pr.left;
    const top = y - pr.top;
    menu.style.left = `${Math.max(4, Math.min(left, pr.width - menu.offsetWidth - 4))}px`;
    menu.style.top = `${Math.max(4, Math.min(top, pr.height - menu.offsetHeight - 4))}px`;
    menu.style.visibility = "";
    this.menuEl = menu;
    menu.querySelector<HTMLElement>(".bl-mi:not([disabled])")?.focus();
  }

  close(): void {
    this.closeSub();
    this.menuEl?.remove();
    this.menuEl = null;
  }

  /** Move to...'s plan groups, beside the menu (the todo's own repo's PLAN.md in a group). The panel's
   *  list sits at its right edge, so it opens to the left unless the right has room. `focus` moves the
   *  keyboard into it (a click or ArrowRight); a hover leaves focus where it is. */
  openSub(focus: boolean): void {
    const menu = this.menuEl;
    const key = this.key;
    if (!menu || !key) return;
    if (!this.subEl) {
      const entry = this.host.entryOf(key);
      if (!entry) return;
      const tpl = document.createElement("template");
      tpl.innerHTML = `<div class="bl-menu bl-submenu" role="menu" aria-label="Move to">${moveBodyHtml(entry, this.host.moveGroupsFor(entry))}</div>`;
      const sub = tpl.content.firstElementChild as HTMLElement;
      sub.dataset.blKey = key;
      sub.style.visibility = "hidden";
      this.panel.appendChild(sub);
      const pr = this.panel.getBoundingClientRect();
      const mr = menu.getBoundingClientRect();
      const row = menu.querySelector<HTMLElement>('[data-bl-act="move-open"]')?.getBoundingClientRect() ?? mr;
      // Overlaps the menu's border by 2px so the pointer never crosses a dead gap on its way in.
      const fitsRight = pr.right - mr.right - 4 >= sub.offsetWidth;
      const left = (fitsRight ? mr.right - 2 : mr.left - sub.offsetWidth + 2) - pr.left;
      const top = row.top - 5 - pr.top;
      sub.style.left = `${Math.max(4, Math.min(left, pr.width - sub.offsetWidth - 4))}px`;
      sub.style.top = `${Math.max(4, Math.min(top, pr.height - sub.offsetHeight - 4))}px`;
      sub.style.visibility = "";
      this.subEl = sub;
      menu.querySelector('[data-bl-act="move-open"]')?.setAttribute("aria-expanded", "true");
    }
    if (focus) (this.subEl.querySelector<HTMLElement>(".bl-mi.is-on") ?? this.subEl.querySelector<HTMLElement>(".bl-mi"))?.focus();
  }

  /** Closes Move to...'s menu; `refocus` hands the keyboard back to the row that opened it. */
  closeSub(refocus = false): void {
    if (!this.subEl) return;
    this.subEl.remove();
    this.subEl = null;
    const row = this.menuEl?.querySelector<HTMLElement>('[data-bl-act="move-open"]');
    row?.setAttribute("aria-expanded", "false");
    if (refocus) row?.focus();
  }

  /** A pointer over the menu: Move to... opens its groups, any other item closes them. */
  onHover = (ev: PointerEvent): void => {
    if (!this.menuEl || ev.pointerType === "touch") return;
    const item = (ev.target as HTMLElement).closest<HTMLElement>(".bl-mi");
    if (!item || item.closest(".bl-submenu")) return;
    if (item.dataset.blAct === "move-open") this.openSub(false);
    // Keyboard focus inside the groups would be dropped with them, so it goes back to the Move to row.
    else this.closeSub(!!this.subEl?.contains(document.activeElement));
  };
}
