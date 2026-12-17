// The keyboard of a Feed row, split out of feed-card.ts: Delete dismisses, R replies, Enter or Space
// opens, the arrows move between rows, Escape closes a detail card and Shift+F10 opens the chat menu.
// Focus can still sit in a row that is leaving: there Delete and the arrows move on to a neighbour and
// what is typed is swallowed, so it clicks nothing and never reaches the composer.

import type { FeedRail } from "./feed-rail";
import { itemKeyOf } from "./feed-html";

/** What the keys do on the card that owns them. */
export interface KeyHost {
  list(): HTMLElement | null;
  readonly rail: FeedRail;
  dismiss(keys: string[]): void;
  replyTo(key: string): void;
  toggleOpen(key: string): void;
  toggleDetail(key: string, id: string, fromKeyboard: boolean): void;
}

/** The rows not on their way out. */
function standingRows(list: HTMLElement | null): HTMLElement[] {
  return Array.from(list?.querySelectorAll<HTMLElement>(".fd-item:not(.is-leaving) > .fd-row[data-fd-key]") ?? []);
}

/** Focus to the next row still standing (or the one before), so Delete can be pressed again after a dismiss. */
export function focusNeighbour(list: HTMLElement | null, row: HTMLElement, up = false): void {
  const all = Array.from(list?.querySelectorAll<HTMLElement>(".fd-item > .fd-row[data-fd-key]") ?? []);
  const i = all.indexOf(row);
  const standing = new Set(standingRows(list));
  const below = all.slice(i + 1).find((r) => standing.has(r));
  const above = all.slice(0, Math.max(i, 0)).reverse().find((r) => standing.has(r));
  (up ? above ?? below : below ?? above)?.focus({ preventScroll: true });
}

/** R with no modifier: the card's Reply. */
export function isReplyKey(e: KeyboardEvent): boolean {
  return e.key.toLowerCase() === "r" && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey;
}

export function handleRowKey(e: KeyboardEvent, h: KeyHost): void {
  const t = e.target as HTMLElement;
  const row = t.closest<HTMLElement>("[data-fd-key]");
  if (!row) return;
  if (row.closest(".fd-item.is-leaving")) {
    const moves = e.key === "Delete" || e.key === "ArrowDown" || e.key === "ArrowUp";
    const typed = (e.key.length === 1 || e.key === "Enter") && !e.ctrlKey && !e.metaKey && !e.altKey;
    const closes = e.key === "Escape" && !!t.closest(".fd-dlink, .fd-dcard");
    if (!moves && !typed && !closes) return;
    e.preventDefault();
    e.stopPropagation();
    if (moves) focusNeighbour(h.list(), row, e.key === "ArrowUp");
    return;
  }
  const key = itemKeyOf(row);
  const onRow = t === row;
  const onLink = t.classList.contains("fd-dlink");
  if (e.key === "Escape" && (onLink || t.closest(".fd-dcard"))) {
    const card = t.closest<HTMLElement>(".fd-dcard");
    if (card) {
      e.stopPropagation();
      h.rail.closeFromCard(card);
    } else if (h.rail.closeNewestOf(key)) {
      // The composer's own Esc handling is not for this key press.
      e.stopPropagation();
    }
    return;
  }
  if (onLink && (e.key === "Enter" || e.key === " ")) {
    // A span is no button: the key opens the link, and Space must not reach the composer's stray-input relay.
    e.preventDefault();
    e.stopPropagation();
    h.toggleDetail(key, t.dataset.d ?? "", true);
    return;
  }
  if (e.key === "Delete" && !t.closest("input, textarea, [contenteditable], .fd-dcard")) {
    e.preventDefault();
    e.stopPropagation();
    // A row still being written has no dismiss: Delete leaves it and the focus where they are.
    if (row.classList.contains("is-live")) return;
    focusNeighbour(h.list(), row);
    h.dismiss([key]);
  } else if (isReplyKey(e) && !t.closest("input, textarea, select, [contenteditable], .fd-dcard")) {
    // Focus anywhere in the card (its own buttons too) replies; a field inside it keeps its letters. Not typed into the
    // composer by its stray-input relay: the key is the row's.
    e.preventDefault();
    e.stopPropagation();
    h.replyTo(key);
  } else if ((onRow || t.matches(".fd-dr-text[role='button']")) && (e.key === "Enter" || e.key === " ")) {
    // Space on a focused row must not reach the composer's stray-input relay. A closed draft's wording is a button that opens its editor.
    e.preventDefault();
    e.stopPropagation();
    h.toggleOpen(key);
  } else if (e.key === "F10" && e.shiftKey || e.key === "ContextMenu") {
    e.preventDefault();
    e.stopPropagation();
    const r = row.getBoundingClientRect();
    row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: r.left + 24, clientY: r.top + 20 }));
  } else if (onRow && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
    const rows = standingRows(h.list());
    const next = rows[rows.indexOf(row) + (e.key === "ArrowDown" ? 1 : -1)];
    if (next) {
      e.preventDefault();
      next.focus();
    }
  }
}
