// The ⋯ menu of a Feed card (PLAN-topic-cards.md round 7, frame v12-menu.png): Reply, Pin to top, Mute this
// topic, Open context and Dismiss. It opens under the card's ⋯ (or the swipe tray's More), is placed by
// position-dropdown.ts so it stays on screen from every anchor, and closes on a pick, an outside press, a
// scroll or Escape. The card decides what each pick does; this file only draws and places the menu.

import { escapeHtml } from "../../../shared/escape-html";
import type { FeedRow } from "../../../shared/chat/dashboard/feed-model";
import { positionDropdown } from "../position-dropdown";
import "../session-ctx-menu.css";

export type FeedMenuId = "reply" | "pin" | "mute" | "context" | "dismiss";

export interface FeedMenuItem {
  id: FeedMenuId;
  icon: string;
  label: string;
  /** The key that does the same from the card ("R", "Del"). */
  hint?: string;
  /** Sits under a hairline: the one item that takes the card away. */
  apart?: boolean;
}

/** What the card offers: a card still being checked cannot be dismissed, and Open context only shows where the
 *  card has a context to read. */
export function feedMenuItems(row: Pick<FeedRow, "live" | "pinned" | "muted">, hasContext: boolean): FeedMenuItem[] {
  const items: FeedMenuItem[] = [
    { id: "reply", icon: "ph-arrow-bend-up-left", label: "Reply", hint: "R" },
    row.pinned ? { id: "pin", icon: "ph-push-pin-slash", label: "Unpin" } : { id: "pin", icon: "ph-push-pin", label: "Pin to top" },
    row.muted ? { id: "mute", icon: "ph-bell", label: "Unmute this topic" } : { id: "mute", icon: "ph-bell-slash", label: "Mute this topic" },
  ];
  if (hasContext) items.push({ id: "context", icon: "ph-chat-centered-text", label: "Open context" });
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
  open.anchor.setAttribute("aria-expanded", "false");
  open.menu.classList.remove("is-open");
  open.menu.classList.add("is-closing");
  const gone = (): void => open.menu.remove();
  // The leave is a CSS transition; a window that never reports its end still loses the menu.
  open.menu.addEventListener("transitionend", gone, { once: true });
  window.setTimeout(gone, CLOSE_MS + 80);
  if (opts.focus) open.restore()?.focus({ preventScroll: true });
  open.afterClose(opts.picked);
}

/** A re-draw of the card replaces the ⋯ the menu hangs from; the menu follows it to its new node, so the press that
 *  toggles it still lands on its anchor. */
export function rebindFeedMenuAnchor(item: HTMLElement): void {
  const open = active;
  if (!open || open.anchor.isConnected || open.item !== item) return;
  const next = item.querySelector<HTMLElement>(open.inTray ? ".fd-tray [data-act='fd-more']" : ".fd-row .fd-more");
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
  o.anchor.setAttribute("aria-expanded", "true");
  active = { menu, anchor: o.anchor, inTray: !!o.anchor.closest(".fd-tray"), item: o.anchor.closest<HTMLElement>(".fd-item"), restore: o.restore ?? (() => o.anchor), afterClose: o.afterClose ?? (() => {}) };
  positionDropdown(menu, o.anchor, { align: "right" });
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
      // The menu sits at the end of the page, so Tab would carry focus out of the app: it goes back to the card's button.
      closeFeedMenu({ focus: true });
    } else if ((e.key === "Enter" || e.key === " ") && at >= 0) {
      // The button's own click does the pick; the composer's stray-input relay must not see the key.
      e.stopPropagation();
    }
  }, true);
  document.addEventListener("pointerdown", (e) => {
    const open = active;
    if (!open) return;
    const t = e.target as Node;
    // Pressing the ⋯ that opened it is the click that closes it, not a reopen.
    if (open.menu.contains(t)) return;
    if (open.anchor.contains(t)) {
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
    if (active && (t === document || (t instanceof Node && !active.menu.contains(t) && t.contains(active.anchor)))) closeFeedMenu();
  }, true);
  window.addEventListener("resize", () => closeFeedMenu());
}
