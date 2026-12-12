// The swipe on a Feed card (PLAN-topic-cards.md round 7, frame v12-menu.png, phone: "swipe left for
// actions"). A finger drags the card left over a tray holding More (the card menu) and Dismiss. A short
// drag that carries on past half the tray opens it; a long or fast one dismisses the card straight
// away. It follows the polish bar for a drag: the card moves with the finger, rubber-bands past the
// edges, and a release hands its velocity to the settle, which snaps by where the card would come to
// rest. Only a touch pointer swipes; a mouse has the right click and the x.
//
// The row moves by the CSS variable `--fd-sx` on its item (feed-card.css reads it as the row's
// `translate`), never by a style on the row: a re-draw patches the row's attributes in place and
// would drop it.

import { escapeHtml } from "../../../shared/escape-html";
import type { FeedRow } from "../../../shared/chat/dashboard/feed-model";
import { feedMenuOpen } from "./feed-menu";

/** The width of one tray button: wide enough for a thumb, the same as the drawn frame. */
const BUTTON_PX = 66;
/** The drag has to travel this far sideways, and further sideways than up, before it is a swipe and not a scroll. */
const LOCK_PX = 8;
/** A release that would come to rest past this share of the card's width dismisses it. */
const FAR = 0.55;
/** How far ahead a release's velocity is projected to find the rest position. */
const PROJECT_MS = 140;
/** Velocity is read over the last stretch of the drag. */
const WINDOW_MS = 100;
const SETTLE_MIN_MS = 140;
const SETTLE_MAX_MS = 320;
/** A click this soon after a swipe is the finger lifting, not a tap. */
const CLICK_GUARD_MS = 350;

/** The tray behind a card: More always, Dismiss unless the card is still being checked. */
export function trayHtml(row: Pick<FeedRow, "live">): string {
  const more = `<button type="button" class="fd-tray-b" data-act="fd-more" tabindex="-1"><i class="ph ph-dots-three" aria-hidden="true"></i><span>More</span></button>`;
  const dismiss = row.live ? "" : `<button type="button" class="fd-tray-b is-danger" data-act="fd-x" tabindex="-1"><i class="ph ph-x" aria-hidden="true"></i><span>${escapeHtml("Dismiss")}</span></button>`;
  return `<div class="fd-tray" aria-hidden="true">${more}${dismiss}</div>`;
}

/** Where a drag to `x` is drawn: dragging right of rest resists, and dragging left past the tray gives way
 *  more slowly, so the edge is felt but a long swipe can still reach the far edge. */
export function rubberBand(x: number, tray: number, width: number): number {
  if (x > 0) return x * 0.2;
  if (x >= -tray) return x;
  const past = -tray - x;
  return Math.max(-width, -tray - past * 0.7);
}

/** Where a release comes to rest: dismissed, the tray open, or closed. `velocity` is px per ms, negative leftwards. */
export function restOf(x: number, velocity: number, tray: number, width: number, canDismiss: boolean): "dismiss" | "open" | "closed" {
  const projected = x + velocity * PROJECT_MS;
  if (canDismiss && projected < -width * FAR) return "dismiss";
  return projected < -tray * 0.5 ? "open" : "closed";
}

export interface SwipeHost {
  canDismiss(key: string): boolean;
  /** The card was swiped away: it leaves toward the left, where the finger took it. */
  dismiss(key: string): void;
}

interface Drag {
  id: number;
  item: HTMLElement;
  key: string;
  x0: number;
  y0: number;
  /** Where the row was when the finger landed: 0, or the tray's width negated when the tray was open. */
  base: number;
  locked: boolean;
  x: number;
  samples: { t: number; x: number }[];
}

export class FeedSwipe {
  private drag: Drag | null = null;
  private open: HTMLElement | null = null;
  private guardUntil = 0;

  private readonly onDown = (e: PointerEvent): void => this.down(e);
  private readonly onMove = (e: PointerEvent): void => this.move(e);
  private readonly onUp = (e: PointerEvent): void => this.end(e, false);
  private readonly onCancel = (e: PointerEvent): void => this.end(e, true);
  private readonly onOutside = (e: PointerEvent): void => {
    const o = this.open;
    if (!o || !o.isConnected) return;
    // A press on the menu the tray's More opened: the menu shuts the tray itself when it closes.
    if (feedMenuOpen()) return;
    if (e.target instanceof Node && o.contains(e.target)) return;
    this.closeTray();
  };

  constructor(private readonly root: HTMLElement, private readonly host: SwipeHost) {
    root.addEventListener("pointerdown", this.onDown);
    root.addEventListener("pointermove", this.onMove);
    root.addEventListener("pointerup", this.onUp);
    root.addEventListener("pointercancel", this.onCancel);
    document.addEventListener("pointerdown", this.onOutside, true);
  }

  dispose(): void {
    this.root.removeEventListener("pointerdown", this.onDown);
    this.root.removeEventListener("pointermove", this.onMove);
    this.root.removeEventListener("pointerup", this.onUp);
    this.root.removeEventListener("pointercancel", this.onCancel);
    document.removeEventListener("pointerdown", this.onOutside, true);
    this.drag = null;
    this.open = null;
  }

  /** The click that follows a swipe, or the press that only closed the tray, is not a tap on the card. */
  eatsClick(): boolean {
    return performance.now() < this.guardUntil;
  }

  /** The open tray is no longer this swipe's to close: its card is leaving from where it stands. */
  forget(): void {
    this.open = null;
  }

  /** Slides the open tray shut. */
  closeTray(): void {
    const item = this.open;
    this.open = null;
    if (item?.isConnected) this.settle(item, 0, 0);
  }

  private trayOf(item: HTMLElement): number {
    const tray = item.querySelector<HTMLElement>(":scope > .fd-tray");
    return tray?.offsetWidth || (tray?.children.length ?? 0) * BUTTON_PX;
  }

  private down(e: PointerEvent): void {
    if (e.pointerType !== "touch" || !e.isPrimary) return;
    const t = e.target as HTMLElement;
    if (t.closest(".fd-tray")) return;
    const row = t.closest<HTMLElement>(".fd-item > .fd-row[data-fd-key]");
    const item = row?.parentElement;
    if (!row || !item || item.classList.contains("is-leaving")) return;
    if (this.open && this.open !== item) this.closeTray();
    // A press on a card whose tray is open only shuts the tray; it is not a tap on the card.
    if (this.open === item) {
      this.closeTray();
      this.guardUntil = performance.now() + CLICK_GUARD_MS;
      return;
    }
    // Text being selected or typed in, and a card's own links, keep the finger.
    if (t.closest("input, textarea, [contenteditable], .fd-dcard, .fd-dlink, iframe")) return;
    this.drag = {
      id: e.pointerId, item, key: item.dataset.fdItem ?? "", x0: e.clientX, y0: e.clientY,
      base: 0, locked: false, x: 0, samples: [{ t: e.timeStamp, x: e.clientX }],
    };
  }

  private move(e: PointerEvent): void {
    const d = this.drag;
    if (!d || e.pointerId !== d.id) return;
    const dx = e.clientX - d.x0;
    const dy = e.clientY - d.y0;
    if (!d.locked) {
      // A mostly vertical drag is the column scrolling: not ours.
      if (Math.abs(dy) > LOCK_PX && Math.abs(dy) > Math.abs(dx)) {
        this.drag = null;
        return;
      }
      if (Math.abs(dx) < LOCK_PX || Math.abs(dx) < Math.abs(dy)) return;
      d.locked = true;
      d.item.classList.remove("is-settling");
      d.item.classList.add("is-swiping", "is-swipe-on");
      try { (d.item.firstElementChild as HTMLElement | null)?.setPointerCapture?.(d.id); } catch { /* a pointer that is already gone */ }
    }
    d.x = rubberBand(d.base + dx, this.trayOf(d.item), d.item.offsetWidth);
    d.item.style.setProperty("--fd-sx", `${d.x}px`);
    d.samples.push({ t: e.timeStamp, x: e.clientX });
    while (d.samples.length > 2 && e.timeStamp - d.samples[0]!.t > WINDOW_MS) d.samples.shift();
  }

  private end(e: PointerEvent, cancelled: boolean): void {
    const d = this.drag;
    if (!d || e.pointerId !== d.id) return;
    this.drag = null;
    if (!d.locked) return;
    d.item.classList.remove("is-swiping");
    this.guardUntil = performance.now() + CLICK_GUARD_MS;
    const first = d.samples[0]!;
    const last = d.samples[d.samples.length - 1]!;
    const dt = last.t - first.t;
    // A cancel (the browser took the gesture for a scroll) has no velocity to hand on.
    const v = cancelled || dt <= 0 ? 0 : (last.x - first.x) / dt;
    const tray = this.trayOf(d.item);
    const rest = restOf(d.x, v, tray, d.item.offsetWidth, this.host.canDismiss(d.key));
    if (rest === "dismiss") {
      d.item.classList.remove("is-swipe-on");
      this.host.dismiss(d.key);
      return;
    }
    if (rest === "open") this.open = d.item;
    this.settle(d.item, rest === "open" ? -tray : 0, v);
  }

  /** Slides the row to `to`, taking as long as the release's own speed suggests. */
  private settle(item: HTMLElement, to: number, velocity: number): void {
    const from = parseFloat(item.style.getPropertyValue("--fd-sx")) || 0;
    const ms = Math.min(SETTLE_MAX_MS, Math.max(SETTLE_MIN_MS, Math.abs(to - from) / Math.max(Math.abs(velocity), 0.35)));
    item.style.setProperty("--fd-settle", `${Math.round(ms)}ms`);
    item.classList.add("is-settling", "is-swipe-on");
    item.classList.toggle("is-swiped", to !== 0);
    item.style.setProperty("--fd-sx", `${to}px`);
    if (to !== 0) return;
    // Shut: the tray hides once the row is back over it.
    const hide = (): void => {
      if (!item.classList.contains("is-swiped") && !item.classList.contains("is-swiping")) item.classList.remove("is-swipe-on", "is-settling");
    };
    // Only the row's own slide ends the settle (a background fade bubbles a transitionend too).
    item.addEventListener("transitionend", (e) => { if (e.propertyName === "translate") hide(); }, { once: true });
    window.setTimeout(hide, ms + 60);
  }
}
