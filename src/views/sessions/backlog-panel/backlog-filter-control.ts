// The Backlog's filter state and the button and dialog that edit it. The panel
// reads `filters` and `open`; everything else about the filter lives here.

import { activeFilterCount, emptyFilters, toggled, type Difficulty, type Origin, type TodoFilters } from "./backlog-filter";
import { openFilterModal, type FilterModal } from "./backlog-filter-modal";
import { filterBodyHtml, filterButtonHtml } from "./backlog-render";

export interface FilterHost {
  /** The search box's host, where the filter button sits. */
  searchHost: HTMLElement;
  /** Per-repo todo counts in a group's list, null elsewhere. */
  repoCounts(): ReturnType<typeof import("./backlog-group").repoCounts> | null;
  closeMenu(): void;
  /** The filters changed: the panel re-picks its selection and repaints. */
  changed(): void;
}

export class FilterController {
  /** What the filter dialog hides. In memory: a filter is a moment, and a new
   *  chat starts with the whole list. */
  filters: TodoFilters = emptyFilters();
  open = false;
  /** The filter dialog while it is up (the app's shared modal host). */
  private modal: FilterModal | null = null;

  constructor(private readonly host: FilterHost) {}

  contains(node: Node): boolean {
    return !!this.modal?.contains(node);
  }

  /** A new scope starts with the whole list and no dialog. */
  reset(): void {
    this.filters = emptyFilters();
    this.open = false;
    this.syncDialog();
  }

  /** A todo asked for from outside the filter: lift the filter so it is shown. */
  clear(): void {
    this.filters = emptyFilters();
    this.syncDialog();
  }

  /** The button's badge and pressed state follow the filter without rebuilding
   *  the search box, so typing keeps its focus. */
  renderButton(): void {
    const btn = this.host.searchHost.querySelector<HTMLElement>(".bl-fbtn");
    if (!btn) return;
    const tpl = document.createElement("template");
    tpl.innerHTML = filterButtonHtml(activeFilterCount(this.filters), this.open);
    const next = tpl.content.firstElementChild as HTMLElement;
    if (btn.outerHTML === next.outerHTML) return;
    const hadFocus = document.activeElement === btn;
    btn.replaceWith(next);
    if (hadFocus) next.focus();
  }

  /** Keeps the filter dialog in step with `open` and the filters: opens, redraws or closes it. */
  syncDialog(): void {
    if (!this.open) {
      const modal = this.modal;
      this.modal = null;
      modal?.close();
      return;
    }
    if (this.modal) {
      this.modal.refresh();
      return;
    }
    this.modal = openFilterModal({
      body: () => ({
        html: filterBodyHtml(this.filters, this.host.repoCounts()),
        active: activeFilterCount(this.filters) > 0,
      }),
      act: (act, v) => this.onAct(act, v),
      closed: () => {
        // Dismissed from inside the dialog (Done, backdrop, back): the panel's flag follows and the
        // keyboard returns to the button that opened it. A close the panel itself asked for has the flag off already.
        this.modal = null;
        if (!this.open) return;
        this.open = false;
        this.renderButton();
        this.host.searchHost.querySelector<HTMLElement>(".bl-fbtn")?.focus();
      },
    });
  }

  toggle(): void {
    this.open = !this.open;
    if (this.open) this.host.closeMenu();
    this.renderButton();
    this.syncDialog();
  }

  close(): void {
    if (!this.open) return;
    this.open = false;
    this.renderButton();
    this.syncDialog();
  }

  private set(next: TodoFilters): void {
    this.filters = next;
    this.host.changed();
    this.syncDialog();
  }

  private onAct(act: string, v: string): void {
    const f = this.filters;
    if (act === "f-repo") this.set({ ...f, hiddenRepos: toggled(f.hiddenRepos, v) });
    else if (act === "f-status") this.set(v === "running" ? { ...f, hideRunning: !f.hideRunning } : { ...f, hideNotStarted: !f.hideNotStarted });
    else if (act === "f-diff") this.set({ ...f, hiddenDifficulty: toggled(f.hiddenDifficulty, v as Difficulty) });
    else if (act === "f-origin") this.set({ ...f, hiddenOrigin: toggled(f.hiddenOrigin, v as Origin) });
    else if (act === "f-reset") this.set(emptyFilters());
  }
}
