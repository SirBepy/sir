// The Backlog panel's two keydown handlers: the panel's own (menu arrows,
// search box, "/") and the document-level one (Escape, Ctrl/Cmd+F).

import type { FilterController } from "./backlog-filter-control";
import type { TodoMenu } from "./backlog-menu";

export interface KeyHost {
  root: HTMLElement;
  searchHost: HTMLElement;
  menu: TodoMenu;
  filterCtl: FilterController;
  query(): string;
  clearQuery(): void;
  focusSearch(): void;
  searchInput(): HTMLInputElement | null;
}

/** A field a typed "/" belongs to. */
function isTextEntry(el: HTMLElement): boolean {
  return el.isContentEditable || el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement;
}

export function onPanelKeydown(ev: KeyboardEvent, h: KeyHost): void {
  const t = ev.target as HTMLElement;
  // Arrow keys walk the buttons of an open menu (the filter dialog walks its own).
  const floating = t.closest(".bl-menu");
  if (floating && (ev.key === "ArrowDown" || ev.key === "ArrowUp")) {
    ev.preventDefault();
    const items = [...floating.querySelectorAll<HTMLButtonElement>("button:not([disabled])")];
    const at = items.indexOf(t as HTMLButtonElement);
    items[(at + (ev.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus();
    return;
  }
  // Right opens Move to...'s groups, Left leaves them.
  if (floating && ev.key === "ArrowRight" && t.dataset.blAct === "move-open") {
    ev.preventDefault();
    h.menu.openSub(true);
    return;
  }
  if (floating?.classList.contains("bl-submenu") && ev.key === "ArrowLeft") {
    ev.preventDefault();
    h.menu.closeSub(true);
    return;
  }
  if (t.classList.contains("bl-search-input")) {
    if (ev.key !== "Escape") return;
    // Escape clears a typed query first; with nothing typed it leaves the box.
    if (h.query() !== "") {
      ev.preventDefault();
      ev.stopPropagation();
      h.clearQuery();
    } else t.blur();
    return;
  }
  // "/" jumps to the box from anywhere in the panel that is not a field. Only
  // inside the panel: from the page body the composer's type-anywhere relay
  // owns a bare "/" (it opens the slash menu there).
  if (ev.key === "/" && !ev.ctrlKey && !ev.metaKey && !ev.altKey && !isTextEntry(t)) {
    ev.preventDefault();
    ev.stopPropagation();
    h.focusSearch();
  }
}

/** Ctrl/Cmd+F while the panel is open and focus is in it or on nothing. */
export function onDocKeydown(ev: KeyboardEvent, h: KeyHost): void {
  if (ev.key === "Escape" && (h.menu.isOpen || h.filterCtl.open)) {
    // Only an Escape from this panel, its dialog or nowhere: another field's Escape is not ours to swallow.
    const from = ev.target;
    const ours = from instanceof Node && (h.root.contains(from) || !!h.filterCtl.contains(from));
    if (from instanceof Node && from !== document && from !== document.body && !ours) return;
    ev.preventDefault();
    ev.stopPropagation();
    // Escape in Move to...'s groups only steps back to the menu.
    if (h.menu.hasSub) {
      h.menu.closeSub(true);
      return;
    }
    const wasFilter = h.filterCtl.open;
    h.menu.close();
    h.filterCtl.close();
    // Focus goes back to what opened the dialog, so the keyboard is not lost.
    if (wasFilter) h.searchHost.querySelector<HTMLElement>(".bl-fbtn")?.focus();
    return;
  }
  if (!(ev.ctrlKey || ev.metaKey) || ev.altKey || ev.shiftKey || ev.key.toLowerCase() !== "f") return;
  if (h.root.clientWidth === 0) return;
  const t = ev.target as HTMLElement | null;
  if (!t || !(h.root.contains(t) || t === document.body)) return;
  if (!h.searchInput()) return;
  ev.preventDefault();
  h.focusSearch();
}
