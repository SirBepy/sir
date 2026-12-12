// The menu of a Feed card (PLAN-topic-cards.md round 7, frame v12-menu.png): Reply, Pin to top, Mute this
// topic and Dismiss. It opens where a right click (or a long press) landed, under the card for the context-menu
// key, or under the swipe tray's More; position-dropdown.ts keeps it on screen from every anchor. It closes on a
// pick, an outside press, a scroll or Escape. The card decides what each pick does; this file only draws and places the menu.

import { escapeHtml } from "../../../shared/escape-html";
import type { FeedRow } from "../../../shared/chat/dashboard/feed-model";
import { positionDropdown } from "../position-dropdown";
import "../session-ctx-menu.css";

export type FeedMenuId = "reply" | "pin" | "mute" | "dismiss";

export interface FeedMenuItem {
  id: FeedMenuId;
  icon: string;
  label: string;
  /** The key that does the same from the card ("R", "Del"). */
  hint?: string;
  /** Sits under a hairline: the one item that takes the card away. */
  apart?: boolean;
}

/** What the card offers: a card still being checked cannot be dismissed. */
export function feedMenuItems(row: Pick<FeedRow, "live" | "pinned" | "muted">): FeedMenuItem[] {
  const items: FeedMenuItem[] = [
    { id: "reply", icon: "ph-arrow-bend-up-left", label: "Reply", hint: "R" },
    row.pinned ? { id: "pin", icon: "ph-push-pin-slash", label: "Unpin" } : { id: "pin", icon: "ph-push-pin", label: "Pin to top" },
    row.muted ? { id: "mute", icon: "ph-bell", label: "Unmute this topic" } : { id: "mute", icon: "ph-bell-slash", label: "Mute this topic" },
  ];
  if (!row.live) items.push({ id: "dismiss", icon: "ph-x", label: "Dismiss", hint: "Del", apart: true });
  return items;
}

export function feedMenuHtml(items: readonly FeedMenuItem[]): string {
  return items.map((i) =>
    `<button type="button" class="session-ctx-item fd-menu-item${i.apart ? " is-apart" : ""}" role="menuitem" tabindex="-1" data-id="${i.id}">`
    + `<i class="ph ${i.icon}" aria-hidden="true"></i><span>${escapeHtml(i.label)}</span>${i.hint ? `<kbd class="fd-menu-key">${escapeHtml(i.hint)}</kbd>` : ""}</button>`).join("");
}

const CLOSE_MS = 120;

interface Open {
  menu: HTMLElement;
  anchor: HTMLElement;
  inTray: boolean;
  /** Where focus goes back to when the menu closes without a pick moving it elsewhere. */
  restore: () => HTMLElement | null;
  /** `picked` is the item that closed it, if one did. */
  afterClose: (picked?: FeedMenuId) => void;
  /** The card the anchor sits in: a re-draw swaps the anchor's node for a new one, found again by this. */
  item: HTMLElement | null;
}

let active: Open | null = null;
/** The anchor whose press just closed the menu: the click that follows that press must not open it again. */
let pressClosed: { anchor: HTMLElement; at: number } | null = null;

/** When the context-menu key (or Shift+F10) last went down. Chromium reports that key's contextmenu event with
 *  differing button and pointer fields (-1 in one build, 0 in another, even a second event on key up), so the
 *  event's own fields cannot tell a key from a long press; the key press just before it can. */
let menuKeyAt = 0;

/** True when a contextmenu event is the answer to the context-menu key rather than a pointer. */
export function contextMenuFromKey(e: MouseEvent): boolean {
  const byKey = Date.now() - menuKeyAt < 700;
  // One key press answers one menu: a pointer right click right after it must not read as the key.
  menuKeyAt = 0;
  return byKey || e.button === -1 || (e.clientX === 0 && e.clientY === 0);
}

/** True for the click that ends the press which closed this anchor's menu. */
export function closedByPressOn(anchor: HTMLElement): boolean {
  const hit = pressClosed !== null && pressClosed.anchor === anchor && Date.now() - pressClosed.at < 400;
  pressClosed = null;
  return hit;
}

export function feedMenuOpen(): boolean {
  return active !== null;
}

/** The open menu's element (a test and the card read it). */
export function feedMenuEl(): HTMLElement | null {
  return active?.menu ?? null;
}

export function closeFeedMenu(opts: { focus?: boolean; picked?: FeedMenuId } = {}): void {
  const open = active;
  if (!open) return;
  active = null;
  if (open.anchor.matches("button")) open.anchor.setAttribute("aria-expanded", "false");
  open.menu.classList.remove("is-open");
  open.menu.classList.add("is-closing");
  const gone = (): void => open.menu.remove();
  // The leave is a CSS transition; a window that never reports its end still loses the menu.
  open.menu.addEventListener("transitionend", gone, { once: true });
  window.setTimeout(gone, CLOSE_MS + 80);
  if (opts.focus) open.restore()?.focus({ preventScroll: true });
  open.afterClose(opts.picked);
}

/** A re-draw of the card replaces the tray's More the menu hangs from; the menu follows it to its new node, so the
 *  press that toggles it still lands on its anchor. */
export function rebindFeedMenuAnchor(item: HTMLElement): void {
  const open = active;
  if (!open || !open.inTray || open.anchor.isConnected || open.item !== item) return;
  const next = item.querySelector<HTMLElement>(".fd-tray [data-act='fd-more']");
  if (!next) return;
  open.anchor = next;
  next.setAttribute("aria-expanded", "true");
}

export interface FeedMenuOpts {
  anchor: HTMLElement;
  items: readonly FeedMenuItem[];
  pick(id: FeedMenuId): void;
  /** Opened by a key: the first item takes focus, so the arrows work at once. */
  fromKeyboard?: boolean;
  /** Where the menu opens: the pointer's spot. Without it the menu hangs under `anchor`. */
  at?: { x: number; y: number };
  /** The element focus returns to on Escape or a pick that leaves the card standing. */
  restore?: () => HTMLElement | null;
  afterClose?: (picked?: FeedMenuId) => void;
}

/** Opens the menu under `anchor`. One at a time: a second open closes the first. */
export function openFeedMenu(o: FeedMenuOpts): HTMLElement {
  closeFeedMenu();
  const menu = document.createElement("div");
  menu.className = "session-ctx-menu fd-menu";
  menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", "Card actions");
  menu.tabIndex = -1;
  menu.innerHTML = feedMenuHtml(o.items);
  document.body.appendChild(menu);
  if (o.anchor.matches("button")) o.anchor.setAttribute("aria-expanded", "true");
  active = { menu, anchor: o.anchor, inTray: !!o.anchor.closest(".fd-tray"), item: o.anchor.closest<HTMLElement>(".fd-item"), restore: o.restore ?? (() => o.anchor), afterClose: o.afterClose ?? (() => {}) };
  if (o.at) {
    // A zero-size box at the pointer: the menu's top-left corner lands there and flips or shifts to stay on screen.
    const spot = { getBoundingClientRect: () => new DOMRect(o.at!.x, o.at!.y, 0, 0) } as HTMLElement;
    positionDropdown(menu, spot, { align: "left" });
  } else positionDropdown(menu, o.anchor, { align: "right" });
  // Opens by fading and settling a few pixels (no scale: the placement above measured the menu's own size).
  void menu.offsetWidth;
  menu.classList.add("is-open");
  menu.addEventListener("click", (e) => {
    const item = (e.target as HTMLElement).closest<HTMLElement>(".fd-menu-item");
    if (!item) return;
    e.stopPropagation();
    const id = item.dataset.id as FeedMenuId;
    closeFeedMenu({ picked: id });
    o.pick(id);
  });
  (o.fromKeyboard ? menu.querySelector<HTMLElement>(".fd-menu-item") : menu)?.focus({ preventScroll: true });
  return menu;
}

function items(menu: HTMLElement): HTMLElement[] {
  return Array.from(menu.querySelectorAll<HTMLElement>(".fd-menu-item"));
}

// Wired once, like the sub card's menu. Escape is claimed in the capture phase: the chat view's "unfocus
// the message box" shortcut prevents every Escape at the document's bubble, and a side panel closes on a
// bubbling one, so a menu that waited for the bubble would lose the key to both.
if (typeof document !== "undefined") {
  document.addEventListener("keydown", (e) => {
    if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) menuKeyAt = Date.now();
    const open = active;
    if (!open) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closeFeedMenu({ focus: true });
      return;
    }
    const list = items(open.menu);
    const at = list.indexOf(document.activeElement as HTMLElement);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      e.stopPropagation();
      const step = e.key === "ArrowDown" ? 1 : -1;
      (list[at < 0 ? (step === 1 ? 0 : list.length - 1) : (at + step + list.length) % list.length])?.focus({ preventScroll: true });
    } else if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      e.stopPropagation();
      (e.key === "Home" ? list[0] : list[list.length - 1])?.focus({ preventScroll: true });
    } else if (e.key === "Tab") {
      // The menu sits at the end of the page, so Tab would carry focus out of the app: it goes back to the card.
      closeFeedMenu({ focus: true });
    } else if ((e.key === "Enter" || e.key === " ") && at >= 0) {
      // The button's own click does the pick; the composer's stray-input relay must not see the key.
      e.stopPropagation();
    }
  }, true);
  document.addEventListener("pointerdown", (e) => {
    // A press is a pointer, whatever the menu key said a moment ago.
    menuKeyAt = 0;
    const open = active;
    if (!open) return;
    const t = e.target as Node;
    // Pressing the tray's More that opened it is the click that closes it, not a reopen.
    if (open.menu.contains(t)) return;
    // Only a button anchor (the tray's More) toggles; a press on the card a right click opened the menu from is an ordinary outside press.
    if (open.anchor.matches("button") && open.anchor.contains(t)) {
      pressClosed = { anchor: open.anchor, at: Date.now() };
      closeFeedMenu();
      return;
    }
    closeFeedMenu();
  }, true);
  // A fixed menu would be left hanging where its card used to be. Only a scroll that moves the card counts: the
  // transcript following a streaming reply scrolls too, and must not shut a menu under Joe's finger.
  document.addEventListener("scroll", (e) => {
    const t = e.target;
    if (active && (t === document || (t instanceof Node && !active.menu.contains(t) && (t.contains(active.anchor) || !active.anchor.isConnected)))) closeFeedMenu();
  }, true);
  window.addEventListener("resize", () => closeFeedMenu());
}
