// A sideways swipe between the phone's bar screens (Chats, Record, Dashboard), anywhere on the
// screen, the bottom bar included (pc-2007 round 7). The screen follows the finger with its
// neighbour sliding in beside it (router.ts beginPaging); the swipe commits when it passes 30%
// of the width or is a fling, and springs back otherwise.
//
// It is the loosest gesture on the page, so it gives way to every other one that owns a sideways
// drag: a Feed card's swipe (feed-swipe.ts), a chat card's picture track, the dashboard's pages,
// inputs, anything that scrolls sideways, and any sheet or dialog. A start
// within EDGE_PX of the screen's sides is left to Android's back gesture, and inside an open chat
// the gesture is off. The decision to give way is made at the touch's start (what is under the
// finger) and again when the drag locks (whether another handler already took it), so a
// competitor never has to know this file exists.

import { BAR_ORDER, beginPaging, shownScreen, warmScreen, type Pager } from "../router";
import { isRemote } from "./transport";
import { voiceViewAvailable } from "./mobile/voice-entry";
import { RECORDER_PLACE } from "./mobile/recorder-place";

/** Android's back gesture lives at the screen's sides: a touch that starts this close is not ours. */
export const EDGE_PX = 24;
/** The drag must travel this far sideways, and further than it travels up, before it is a swipe.
 *  Past feed-swipe.ts's own 8 px lock, so a card's swipe has always claimed its drag first. */
export const LOCK_PX = 12;
/** A release past this share of the screen's width commits. */
export const COMMIT_SHARE = 0.3;
/** A release this fast (px per ms, over the last stretch) commits however short the drag. */
export const FLING_PX_MS = 0.5;
/** A fling needs at least this much travel, so a flick of a thumb tip is not one. */
const FLING_MIN_PX = 24;
/** Speed is read over this stretch before the lift (a touch event arrives every 8 to 16 ms on a phone). */
const WINDOW_MS = 150;
/** A click this soon after a swipe is the finger lifting, not a tap. */
const CLICK_GUARD_MS = 350;

/** What is under the finger that owns a sideways drag itself. */
const OWNS_SIDEWAYS = [
  "input", "textarea", "select", "[contenteditable]:not([contenteditable='false'])", "[role='slider']",
  "[data-no-screen-swipe]",
  // The Feed card's swipe (feed-swipe.ts): Pin on one side, Dismiss on the other.
  ".fd-item",
  // A chat card's picture track (chat-card-track.ts) and the dashboard's pages.
  ".pf-track", ".cdp-scroller",
].join(",");

/** Anything drawn over the page that has its own gestures. */
const OVERLAYS = "[role='dialog'][aria-modal='true'], dialog[open], .msheet, .settings-page-host, .app-confirm-overlay";

/** A drag in progress that another handler owns (a Feed card, a picture track). */
const OTHERS_DRAGGING = ".fd-item.is-swiping, .pf-track.is-drag";

/** The screens a swipe moves between, in bar order; Record only where the app can run it and
 *  the phone offers it as a place (mobile/recorder-place.ts). */
export function swipeOrder(recorderAvailable: boolean): string[] {
  return BAR_ORDER.filter((n) => n !== "voice" || recorderAvailable);
}

function recorderReachable(): boolean {
  return RECORDER_PLACE && voiceViewAvailable();
}

/** The screen a finger moving `dir` (-1 left, 1 right) brings in from `view`, or null at an end. */
export function neighbourOf(view: string, dir: 1 | -1, order: string[]): string | null {
  const at = order.indexOf(view);
  if (at < 0) return null;
  return order[at - dir] ?? null;
}

/** Whether a release commits: past COMMIT_SHARE of the width toward the neighbour, or a fling that way.
 *  `dx` is the finger's travel (negative leftwards), `v` its velocity in px per ms. */
export function commits(dx: number, v: number, dir: 1 | -1, width: number): boolean {
  const toward = dx * dir;
  if (toward <= 0) return false;
  if (toward >= width * COMMIT_SHARE) return true;
  return toward >= FLING_MIN_PX && v * dir >= FLING_PX_MS;
}

/** Whether `el` or an ancestor scrolls sideways (a code block, a chip row). */
function scrollsSideways(el: Element | null): boolean {
  for (let n = el; n && n !== document.documentElement; n = n.parentElement) {
    if (n.scrollWidth <= n.clientWidth + 1) continue;
    const ox = getComputedStyle(n).overflowX;
    if (ox === "auto" || ox === "scroll") return true;
  }
  return false;
}

/** The page's width in CSS px (the layout viewport, which a sideways overflow would stretch). */
function pageWidth(): number {
  return document.documentElement.clientWidth || window.innerWidth;
}

function inOpenChat(): boolean {
  return document.querySelector(".view-sessions")?.getAttribute("data-mobile-pane") === "chat";
}

/** Whether a touch starting at `x` on `target` may begin a screen swipe. */
function mayStart(target: Element | null, x: number): boolean {
  if (!isRemote()) return false;
  const here = shownScreen();
  if (!here || !swipeOrder(recorderReachable()).includes(here)) return false;
  if (here === "sessions" && inOpenChat()) return false;
  if (x < EDGE_PX || x > pageWidth() - EDGE_PX) return false;
  if (document.querySelector(OVERLAYS)) return false;
  // The last swipe is still settling into place.
  if (document.querySelector(".view-slot.is-paging")) return false;
  if (target?.closest(OWNS_SIDEWAYS)) return false;
  return !scrollsSideways(target);
}

interface Gesture {
  x0: number;
  y0: number;
  locked: boolean;
  dir: 1 | -1;
  to: string | null;
  /** The screen on show when the drag locked. */
  from: string | null;
  pager: Pager | null;
  /** The neighbour's mount, when this drag had to start it. */
  ready: Promise<void> | null;
  samples: { t: number; x: number }[];
  dx: number;
}

/** Installs the swipe on the document; returns the remover. Phone only: a desktop or a pop-out has no bar. */
export function installPhoneSwipe(): () => void {
  if (!isRemote()) return () => {};
  let g: Gesture | null = null;
  let guardUntil = 0;

  const onStart = (e: TouchEvent): void => {
    // A second finger landing mid-drag lets the first swipe go (springs back), so nothing stays half drawn.
    if (g?.locked) finish(true, e.timeStamp);
    g = null;
    const t = e.touches[0];
    if (e.touches.length !== 1 || !t) return;
    if (!mayStart(e.target instanceof Element ? e.target : null, t.clientX)) return;
    g = { x0: t.clientX, y0: t.clientY, locked: false, dir: 1, to: null, from: null, pager: null, ready: null, samples: [{ t: e.timeStamp, x: t.clientX }], dx: 0 };
  };

  const onMove = (e: TouchEvent): void => {
    const cur = g;
    const t = e.touches[0];
    if (!cur || !t) return;
    if (e.touches.length !== 1) { finish(true, e.timeStamp); return; }
    const dx = t.clientX - cur.x0;
    const dy = t.clientY - cur.y0;
    if (!cur.locked) {
      // A mostly vertical drag is a scroll: not ours.
      if (Math.abs(dy) > LOCK_PX && Math.abs(dy) > Math.abs(dx)) { g = null; return; }
      if (Math.abs(dx) < LOCK_PX || Math.abs(dx) < Math.abs(dy)) return;
      // Another handler already took this drag.
      if (e.defaultPrevented || document.querySelector(OTHERS_DRAGGING)) { g = null; return; }
      const here = shownScreen();
      cur.from = here;
      cur.dir = dx > 0 ? 1 : -1;
      cur.to = here ? neighbourOf(here, cur.dir, swipeOrder(recorderReachable())) : null;
      // Nothing to bring in from this side: the page keeps the drag.
      if (!cur.to) { g = null; return; }
      cur.locked = true;
      // A neighbour not mounted yet starts mounting now and slides in once it can.
      cur.ready = warmScreen(cur.to);
    }
    if (e.cancelable) e.preventDefault();
    cur.dx = dx;
    cur.pager ??= beginPaging(cur.to!);
    cur.pager?.move(dx);
    cur.samples.push({ t: e.timeStamp, x: t.clientX });
    while (cur.samples.length > 1 && e.timeStamp - cur.samples[0]!.t > WINDOW_MS) cur.samples.shift();
  };

  const finish = (cancelled: boolean, at: number): void => {
    const cur = g;
    g = null;
    if (!cur?.locked) return;
    guardUntil = performance.now() + CLICK_GUARD_MS;
    // Speed is read over the last stretch before the lift: a finger that stopped and then lifted has
    // no samples in it, and is not a fling.
    const recent = cur.samples.filter((s) => at - s.t <= WINDOW_MS);
    const first = recent[0];
    const last = recent[recent.length - 1];
    const dt = first && last ? last.t - first.t : 0;
    const v = cancelled || !first || !last || dt <= 0 ? 0 : (last.x - first.x) / dt;
    const commit = !cancelled && commits(cur.dx, v, cur.dir, pageWidth());
    const pager = cur.pager;
    if (pager) {
      void pager.settle(commit);
    } else if (commit && cur.ready && cur.to) {
      // A quick flick landed before the neighbour had mounted (its first visit): it comes in once it has.
      const to = cur.to;
      const from = cur.from;
      void cur.ready.then(() => {
        // A bar tap or another swipe in the meantime has moved the page on: this flick is stale.
        if (shownScreen() !== from) return;
        const late = beginPaging(to);
        late?.move(cur.dx);
        return late?.settle(true);
      });
    }
  };
  // The click that follows a swipe is the finger lifting, not a tap on whatever it ended over.
  const onClick = (e: MouseEvent): void => {
    if (performance.now() >= guardUntil) return;
    e.stopPropagation();
    e.preventDefault();
  };

  const onEnd = (e: TouchEvent): void => finish(false, e.timeStamp);
  const onCancel = (e: TouchEvent): void => finish(true, e.timeStamp);

  document.addEventListener("touchstart", onStart, { passive: true });
  document.addEventListener("touchmove", onMove, { passive: false });
  document.addEventListener("touchend", onEnd, { passive: true });
  document.addEventListener("touchcancel", onCancel, { passive: true });
  document.addEventListener("click", onClick, true);
  return () => {
    document.removeEventListener("touchstart", onStart);
    document.removeEventListener("touchmove", onMove);
    document.removeEventListener("touchend", onEnd);
    document.removeEventListener("touchcancel", onCancel);
    document.removeEventListener("click", onClick, true);
  };
}
