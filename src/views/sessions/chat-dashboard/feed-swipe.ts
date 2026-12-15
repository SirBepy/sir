// The swipe on a Feed card (PLAN-topic-cards.md round 7, phone). The card slides over a static row that
// lies beneath it and holds ONE action per side, never two (Joe, 2026-12-15): a drag to the right uncovers
// Pin (Unpin) on the left edge, a drag to the left uncovers Dismiss on the right edge. A short drag that
// carries on past half the button leaves it open to tap; a long or fast one does the action straight
// away. Everything else (Reply, Mute) stays in the card's menu, a right click or a long press. It follows
// the polish bar for a drag: the card moves with the finger, rubber-bands past the edges, and a release
// hands its velocity to the settle, which snaps by where the card would come to rest. Only a touch pointer
// swipes; a mouse has the right click and the x.
//
// The row moves by the CSS variable `--fd-sx` on its item (feed-menu.css reads it as the row's
// `translate`), never by a style on the row: a re-draw patches the row's attributes in place and
// would drop it.

import { escapeHtml } from "../../../shared/escape-html";
import type { FeedRow } from "../../../shared/chat/dashboard/feed-model";
import { feedMenuOpen } from "./feed-menu";

/** The width of one action's zone: wide enough for a thumb. feed-menu.css's `--fd-zone` is the same number. */
const BUTTON_PX = 76;
/** The drag has to travel this far sideways, and further sideways than up, before it is a swipe and not a scroll. */
const LOCK_PX = 8;
/** A release that would come to rest past this share of the card's width does the action. */
const FAR = 0.55;
/** How far ahead a release's velocity is projected to find the rest position. */
const PROJECT_MS = 140;
/** Velocity is read over the last stretch of the drag. */
const WINDOW_MS = 100;
const SETTLE_MIN_MS = 140;
const SETTLE_MAX_MS = 320;
/** A click this soon after a swipe is the finger lifting, not a tap. */
const CLICK_GUARD_MS = 350;

/** `start` is the left edge, uncovered when the card moves right; `end` is the right edge, uncovered when it moves left. */
export type Side = "start" | "end";
/** How far each side's action reaches, in px: 0 where the card has no action on that side. */
export interface Reach { start: number; end: number }
export type Rest = "closed" | "open-start" | "open-end" | "commit-start" | "commit-end";

/** The row beneath a card: Pin or Unpin on the left, Dismiss on the right. A card still being checked has no
 *  Dismiss, and a legacy card (several messages folded into one) cannot be pinned. */
export function trayHtml(row: Pick<FeedRow, "live" | "pinned" | "reason" | "sources">): string {
  const canPin = !row.reason && !row.sources;
  const pin = canPin
    ? `<div class="fd-side is-start"><button type="button" class="fd-tray-b" data-act="fd-pin" tabindex="-1"><i class="ph ${row.pinned ? "ph-push-pin-slash" : "ph-push-pin"}" aria-hidden="true"></i><span>${row.pinned ? "Unpin" : "Pin"}</span></button></div>`
    : "";
  const dismiss = row.live ? "" : `<div class="fd-side is-end"><button type="button" class="fd-tray-b is-danger" data-act="fd-x" tabindex="-1"><i class="ph ph-x" aria-hidden="true"></i><span>${escapeHtml("Dismiss")}</span></button></div>`;
  return `<div class="fd-tray" aria-hidden="true">${pin}${dismiss}</div>`;
}

/** Where a drag to `x` is drawn: past the side's action the card gives way more slowly, so the edge is felt but a
 *  long swipe can still reach the far edge; a side with no action only resists. */
export function rubberBand(x: number, reach: Reach, width: number): number {
  if (x === 0) return 0;
  const sign = x > 0 ? 1 : -1;
  const to = x > 0 ? reach.start : reach.end;
  const m = Math.abs(x);
  if (to <= 0) return sign * m * 0.2;
  if (m <= to) return x;
  return sign * Math.min(width, to + (m - to) * 0.7);
}

/** Where a release comes to rest: the action done, its button left open, or closed. `velocity` is px per ms,
 *  negative leftwards. A side with no action (reach 0) always closes. */
export function restOf(x: number, velocity: number, reach: Reach, width: number): Rest {
  const projected = x + velocity * PROJECT_MS;
  const side: Side = projected > 0 ? "start" : "end";
  const to = side === "start" ? reach.start : reach.end;
  if (to <= 0) return "closed";
  const m = Math.abs(projected);
  if (m > width * FAR) return side === "start" ? "commit-start" : "commit-end";
  if (m > to * 0.5) return side === "start" ? "open-start" : "open-end";
  return "closed";
}

export interface SwipeHost {
  canDismiss(key: string): boolean;
  canPin(key: string): boolean;
  /** The card was swiped away: it leaves toward the left, where the finger took it. */
  dismiss(key: string): void;
  /** The card was swiped right all the way: it pins (or unpins) and the card settles back. */
  pin(key: string): void;
}

interface Drag {
  id: number;
  item: HTMLElement;
  key: string;
  x0: number;
  y0: number;
  reach: Reach;
  locked: boolean;
  /** Where the row is drawn when the drag locks: a press on a card still sliding back picks it up from there. */
  base: number;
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
    // A press while the menu is open only closes the menu; the tray stays for the next press.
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

  /** Slides the open card back over its action. */
  closeTray(): void {
    const item = this.open;
    this.open = null;
    if (item?.isConnected) this.settle(item, 0, 0);
  }

  /** What each side offers on this card: the action's zone, or 0 where there is none (or the host refuses it). */
  private reachOf(item: HTMLElement, key: string): Reach {
    const zone = (side: Side): number => {
      const b = item.querySelector<HTMLElement>(`:scope > .fd-tray > .fd-side.is-${side} > .fd-tray-b`);
      return b ? b.offsetWidth || BUTTON_PX : 0;
    };
    return { start: this.host.canPin(key) ? zone("start") : 0, end: this.host.canDismiss(key) ? zone("end") : 0 };
  }

  private down(e: PointerEvent): void {
    if (e.pointerType !== "touch" || !e.isPrimary) return;
    const t = e.target as HTMLElement;
    if (t.closest(".fd-tray")) return;
    const row = t.closest<HTMLElement>(".fd-item > .fd-row[data-fd-key]");
    const item = row?.parentElement;
    if (!row || !item || item.classList.contains("is-leaving")) return;
    if (this.open && this.open !== item) this.closeTray();
    // A press on a card whose action is open only shuts it; it is not a tap on the card.
    if (this.open === item) {
      this.closeTray();
      this.guardUntil = performance.now() + CLICK_GUARD_MS;
      return;
    }
    // Text being selected or typed in, and a card's own links, keep the finger.
    if (t.closest("input, textarea, [contenteditable], .fd-dcard, .fd-dlink, iframe")) return;
    const key = item.dataset.fdItem ?? "";
    this.drag = {
      id: e.pointerId, item, key, x0: e.clientX, y0: e.clientY,
      reach: this.reachOf(item, key), locked: false, base: 0, x: 0, samples: [{ t: e.timeStamp, x: e.clientX }],
    };
    // The row's own `:active` never shows on a finger (a touch sets none until a gesture tap-down, and not at all
    // under a CDP-driven touch), so the press is a class: it lasts until the finger turns it into a swipe or a scroll, or lifts.
    item.classList.add("is-pressed");
  }

  private move(e: PointerEvent): void {
    const d = this.drag;
    if (!d || e.pointerId !== d.id) return;
    const dx = e.clientX - d.x0;
    const dy = e.clientY - d.y0;
    if (!d.locked) {
      // A mostly vertical drag is the column scrolling: not ours.
      if (Math.abs(dy) > LOCK_PX && Math.abs(dy) > Math.abs(dx)) {
        d.item.classList.remove("is-pressed");
        this.drag = null;
        return;
      }
      if (Math.abs(dx) < LOCK_PX || Math.abs(dx) < Math.abs(dy)) return;
      d.locked = true;
      d.item.classList.remove("is-pressed");
      // The rendered offset, not --fd-sx: mid-slide the variable already holds the target.
      d.base = parseFloat(getComputedStyle(d.item.firstElementChild as Element).translate) || 0;
      d.item.classList.remove("is-settling");
      d.item.classList.add("is-swiping", "is-swipe-on");
      try { (d.item.firstElementChild as HTMLElement | null)?.setPointerCapture?.(d.id); } catch { /* a pointer that is already gone */ }
    }
    d.x = rubberBand(dx + d.base, d.reach, d.item.offsetWidth);
    // Only the action of the side the card is moving toward shows beneath it.
    if (d.x !== 0) d.item.dataset.fdSide = d.x > 0 ? "start" : "end";
    d.item.style.setProperty("--fd-sx", `${d.x}px`);
    d.samples.push({ t: e.timeStamp, x: e.clientX });
    while (d.samples.length > 2 && e.timeStamp - d.samples[0]!.t > WINDOW_MS) d.samples.shift();
  }

  private end(e: PointerEvent, cancelled: boolean): void {
    const d = this.drag;
    if (!d || e.pointerId !== d.id) return;
    this.drag = null;
    d.item.classList.remove("is-pressed");
    if (!d.locked) return;
    d.item.classList.remove("is-swiping");
    this.guardUntil = performance.now() + CLICK_GUARD_MS;
    const first = d.samples[0]!;
    const last = d.samples[d.samples.length - 1]!;
    const dt = last.t - first.t;
    // A cancel (the browser took the gesture for a scroll) has no velocity to hand on.
    const v = cancelled || dt <= 0 ? 0 : (last.x - first.x) / dt;
    const rest = restOf(d.x, v, d.reach, d.item.offsetWidth);
    if (rest === "commit-end") {
      d.item.classList.remove("is-swipe-on");
      this.host.dismiss(d.key);
      return;
    }
    if (rest === "commit-start") {
      // The card carries on in its place: the pin moves it in the list, and the row is back over its action by then.
      this.settle(d.item, 0, v);
      this.host.pin(d.key);
      return;
    }
    if (rest !== "closed") this.open = d.item;
    this.settle(d.item, rest === "open-start" ? d.reach.start : rest === "open-end" ? -d.reach.end : 0, v);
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
    // Shut: the action hides once the row is back over it.
    const hide = (): void => {
      if (!item.classList.contains("is-swiped") && !item.classList.contains("is-swiping")) {
        item.classList.remove("is-swipe-on", "is-settling");
        delete item.dataset.fdSide;
      }
    };
    // Only the row's own slide ends the settle (a background fade or the button's own slide bubbles a transitionend too,
    // so the listener stays until the row's arrives; the timer is the net for a slide that never reports its end).
    const onEnd = (e: TransitionEvent): void => {
      if (e.propertyName !== "translate" || e.target !== item.firstElementChild) return;
      item.removeEventListener("transitionend", onEnd);
      hide();
    };
    item.addEventListener("transitionend", onEnd);
    window.setTimeout(() => { item.removeEventListener("transitionend", onEnd); hide(); }, ms + 60);
  }
}
