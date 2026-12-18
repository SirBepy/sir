// The movable window, one component for every window that Joe can grab by its bar: a Deep bar with an
// icon, a name and an X at the top right, tabs under it, a box of one fixed height. Several windows at once on
// a desktop (a flick snaps one silently to a free spot, a slow drag leaves it where it is let go, nothing is
// drawn while dragging), and on a phone ONE bottom sheet through the shared sheet shell, never a draggable
// window. The caller says what a key opens (`describe`), where a window sits under its line (`anchorOf`) and
// its snap spots in order (`spots`); this file owns the rest. Rules: float-logic.ts and
// docs/design/open-sub-under-row-decisions.md.

import { createSheetShell, type SheetShell } from "../../views/sessions/more-sheet/sheet-shell";
import { registerOverlayBack } from "../back-button";
import { escapeHtml } from "../escape-html";
import { prefersReducedMotion } from "../reduced-motion";
import {
  clampToStage, columnSpots, DRAG_SLOP, escTarget, firstFreeSpot, freeSpots, letGoSnaps, nearestSpot,
  openAction, pushSample, raised, snapIntent, speedOf, WINDOW_H, WINDOW_W,
  type Point, type Sample, type Size, type Spot,
} from "./float-logic";
import "./float-window.css";

export interface FloatTab {
  id: string;
  label: string;
  /** Phosphor icon name without the "ph-" prefix. */
  icon: string;
  /** Drawn quieter: the tab has nothing to show yet. */
  dim?: boolean;
}

export interface FloatContent {
  title: string;
  /** Phosphor icon name without the "ph-" prefix. */
  icon: string;
  /** Tints the icon (`data-st` on the title: working, done, queued). */
  state?: string;
  tabs?: FloatTab[];
  /** The tab the body shows. */
  tab?: string;
  /** Fills the box under the bar and tabs, which is the same height whatever it holds. */
  body: HTMLElement;
}

export interface FloatOptions {
  /** `windows` draws movable windows in `stage`; `sheet` draws the phone's one bottom sheet. */
  mode: "windows" | "sheet";
  /** A positioned element the windows live in and are measured against. Windows mode only. */
  stage?: HTMLElement;
  /** What a key shows. `tab` is the tab the window is on (null before it has one). */
  describe(key: string, tab: string | null): FloatContent;
  /** Where a window sits under the line `key` names, from the stage's padding box; null when the line is not there. */
  anchorOf?(key: string): Point | null;
  /** The snap spots in order, relative to the stage. Default: down the left from the top left. */
  spots?(stage: Size, box: Size): Spot[];
  /** Fired when the set of open windows or the front one changes. */
  onChange?(openKeys: string[], front: string | null): void;
  /** Where focus goes when a window closes (the line that opened it). */
  focusBack?(key: string): void;
}

export interface OpenHow {
  /** A link from inside a window: opens (or raises) a window of its own and leaves the others alone. */
  jump?: boolean;
}

export interface FloatWindows {
  /** A click on a line: closes its window when open, else moves the window under its line there, else opens one. */
  open(key: string, how?: OpenHow): void;
  close(key: string): void;
  closeAll(): void;
  isOpen(key: string): boolean;
  keys(): string[];
  front(): string | null;
  /** Draws a window again from `describe` (its content changed); no key redraws every window. */
  refresh(key?: string): void;
  /** Puts the windows still under their line back under it (the list scrolled or the layout moved). */
  reposition(): void;
  /** The element of an open window, for a caller that measures it. */
  elementOf(key: string): HTMLElement | null;
  destroy(): void;
}

interface Win {
  key: string;
  tab: string | null;
  /** Moved by the user: stays where it was put, and the next line opens a new window. */
  loose: boolean;
  x: number;
  y: number;
  el: HTMLElement;
  glideTimer: number;
  /** Ends the drag in progress without snapping: set only while a bar is held. */
  stopDrag: (() => void) | null;
}

const GLIDE_MS = 260;
const OUT_MS = 140;
const NEW_MS = 200;
const FLASH_MS = 500;

const icon = (name: string): string => `<i class="ph ph-${escapeHtml(name)}"></i>`;

function titleHtml(c: FloatContent, swap: boolean): string {
  const st = c.state ? ` data-st="${escapeHtml(c.state)}"` : "";
  return `<span class="fw-t${swap ? " fw-swap" : ""}"${st}>${icon(c.icon)}<span class="fw-name">${escapeHtml(c.title)}</span></span>`;
}

const closeHtml = `<button type="button" class="fw-x" data-fw="close" aria-label="Close">${icon("x")}</button>`;

function tabsHtml(c: FloatContent): string {
  if (!c.tabs?.length) return "";
  return `<div class="fw-tabs" role="tablist">${c.tabs.map((t) => {
    const on = t.id === c.tab;
    return `<button type="button" role="tab" class="fw-tab${t.dim ? " is-dim" : ""}" aria-selected="${on}" data-fw-tab="${escapeHtml(t.id)}" title="${escapeHtml(t.label)}">${icon(t.icon)}<span>${escapeHtml(t.label)}</span></button>`;
  }).join("")}</div>`;
}

/** A redraw replaces the button that had focus; without this Esc and the keyboard would fall out of the window. */
function keepFocus(root: HTMLElement, hadFocus: boolean, tab: string | null): void {
  if (!hadFocus) return;
  const next = (tab !== null ? root.querySelector<HTMLElement>(`[data-fw-tab="${CSS.escape(tab)}"]`) : null) ?? root;
  next.focus({ preventScroll: true });
}

function setBody(host: HTMLElement, body: HTMLElement, swap: boolean): void {
  host.replaceChildren(body);
  host.classList.remove("fw-swap");
  if (swap && !prefersReducedMotion()) {
    // Reflow so the animation restarts when the same host swaps twice in a row.
    void host.offsetWidth;
    host.classList.add("fw-swap");
  }
}

export function createFloatWindows(opts: FloatOptions): FloatWindows {
  return opts.mode === "sheet" ? createSheet(opts) : createWindows(opts);
}

// ---- windows ---------------------------------------------------------------------------------------------

function createWindows(opts: FloatOptions): FloatWindows {
  if (!opts.stage) throw new Error("float-window: windows mode needs a stage");
  const stage: HTMLElement = opts.stage;
  const wins = new Map<string, Win>();
  /** Back to front. */
  let order: string[] = [];
  let z = 40;
  const timers = new Set<number>();
  const later = (fn: () => void, ms: number): number => {
    const id = window.setTimeout(() => { timers.delete(id); fn(); }, ms);
    timers.add(id);
    return id;
  };

  // Windows are placed from the stage's padding box, so a border on it is neither room nor origin.
  const stageSize = (): Size => ({ w: stage.clientWidth, h: stage.clientHeight });
  const origin = (): Point => { const r = stage.getBoundingClientRect(); return { x: r.left + stage.clientLeft, y: r.top + stage.clientTop }; };
  const boxOf = (w?: Win): Size => ({ w: w?.el.offsetWidth || WINDOW_W, h: w?.el.offsetHeight || WINDOW_H });
  const changed = (): void => opts.onChange?.([...order], order[order.length - 1] ?? null);

  const raise = (w: Win): void => {
    order = raised(order, w.key);
    w.el.style.zIndex = String(++z);
  };

  function place(w: Win): void {
    let p: Point = { x: w.x, y: w.y };
    if (!w.loose) {
      const a = opts.anchorOf?.(w.key);
      // A line that scrolled out of the list leaves its window where it was.
      if (a) { p = a; w.x = a.x; w.y = a.y; }
    }
    w.el.style.left = `${p.x}px`;
    w.el.style.top = `${p.y}px`;
  }

  function glide(w: Win): void {
    if (prefersReducedMotion()) return;
    w.el.classList.add("is-glide");
    clearTimeout(w.glideTimer);
    w.glideTimer = later(() => w.el.classList.remove("is-glide"), GLIDE_MS);
  }

  const pulse = (w: Win, cls: string, ms: number): void => {
    w.el.classList.add(cls);
    later(() => w.el.classList.remove(cls), ms);
  };

  function paint(w: Win, swap: boolean): void {
    // The bar being held is about to be replaced: let go of it first.
    w.stopDrag?.();
    const hadFocus = w.el.contains(document.activeElement);
    const c = opts.describe(w.key, w.tab);
    w.tab = c.tab ?? w.tab;
    w.el.setAttribute("aria-label", c.title);
    w.el.innerHTML =
      `<div class="fw-notch"></div><div class="fw-in">` +
      `<div class="fw-bar" data-fw="bar">${titleHtml(c, swap)}${closeHtml}</div>` +
      `${tabsHtml(c)}<div class="fw-body"></div></div>`;
    setBody(w.el.querySelector<HTMLElement>(".fw-body")!, c.body, swap);
    w.el.classList.toggle("is-loose", w.loose);
    keepFocus(w.el, hadFocus, w.tab);
  }

  /** A tab change redraws the tabs and the box only: the title and bar stay still. */
  function paintTab(w: Win): void {
    const hadFocus = w.el.contains(document.activeElement);
    const c = opts.describe(w.key, w.tab);
    w.tab = c.tab ?? w.tab;
    const inner = w.el.querySelector<HTMLElement>(".fw-in")!;
    inner.querySelector(".fw-tabs")?.remove();
    inner.querySelector(".fw-bar")!.insertAdjacentHTML("afterend", tabsHtml(c));
    setBody(inner.querySelector<HTMLElement>(".fw-body")!, c.body, true);
    keepFocus(w.el, hadFocus, w.tab);
  }

  function takenPoints(except?: Win): Point[] {
    return [...wins.values()].filter((o) => o !== except && o.loose).map((o) => ({ x: o.x, y: o.y }));
  }

  function spotList(w: Win): Spot[] {
    const box = boxOf(w);
    return (opts.spots ?? columnSpots)(stageSize(), box);
  }

  /** Where a flick can land: the free spots, plus the window's own line when nothing else sits under a line. */
  function targets(w: Win): Spot[] {
    const free = freeSpots(spotList(w), takenPoints(w));
    const a = opts.anchorOf?.(w.key);
    const lineTaken = [...wins.values()].some((o) => o !== w && !o.loose);
    if (a && !lineTaken) free.push({ ...a, line: true, name: "Back under its line" });
    return free;
  }

  function freshSpot(w: Win): Point {
    const s = firstFreeSpot(spotList(w), takenPoints(w));
    // Every spot is taken: stack it a little off the last one rather than hide it.
    return s ?? { x: 24 + wins.size * 16, y: 24 + wins.size * 16 };
  }

  function create(key: string, loose: boolean): Win {
    const el = document.createElement("div");
    el.className = "fw";
    el.tabIndex = -1;
    el.setAttribute("role", "dialog");
    el.dataset.key = key;
    stage.appendChild(el);
    const w: Win = { key, tab: null, loose, x: 0, y: 0, el, glideTimer: 0, stopDrag: null };
    wins.set(key, w);
    order.push(key);
    paint(w, false);
    if (loose) { const p = freshSpot(w); w.x = p.x; w.y = p.y; }
    pulse(w, "is-new", NEW_MS);
    return w;
  }

  function close(key: string): void {
    const w = wins.get(key);
    if (!w) return;
    w.stopDrag?.();
    wins.delete(key);
    order = order.filter((k) => k !== key);
    changed();
    w.el.classList.add("is-out");
    if (prefersReducedMotion()) w.el.remove(); else later(() => w.el.remove(), OUT_MS);
    // The line that opened it takes focus back, so Esc then Enter reopens without the mouse.
    opts.focusBack?.(key);
  }

  function open(key: string, how: OpenHow = {}): void {
    const act = openAction([...wins.values()], key, !!how.jump);
    if (act.kind === "close") { close(act.key); return; }
    if (act.kind === "raise") {
      const w = wins.get(act.key)!;
      raise(w);
      pulse(w, "is-flash", FLASH_MS);
      changed();
      w.el.focus({ preventScroll: true });
      return;
    }
    let w: Win;
    if (act.kind === "follow") {
      // The window under its line moves to the new line: its key changes, the new content fades up in place.
      w = wins.get(act.key)!;
      wins.delete(act.key);
      w.key = key;
      w.el.dataset.key = key;
      wins.set(key, w);
      order = order.map((k) => (k === act.key ? key : k));
      // The new line has its own tabs: it opens on the one `describe` picks, not the old line's.
      w.tab = null;
      paint(w, true);
      pulse(w, "is-flash", FLASH_MS);
      glide(w);
    } else {
      const anchored = !how.jump && !!opts.anchorOf?.(key);
      w = create(key, !anchored);
    }
    place(w);
    raise(w);
    changed();
    w.el.focus({ preventScroll: true });
  }

  // ---- gestures ----

  function startDrag(w: Win, e: PointerEvent): void {
    const sx = e.clientX;
    const sy = e.clientY;
    let samples: Sample[] = [{ t: e.timeStamp, x: sx, y: sy }];
    let on = false;
    let snapping = false;
    let lastMove = e.timeStamp;
    let o: Point = { x: 0, y: 0 };
    let size: Size = { w: 0, h: 0 };
    let dx = 0;
    let dy = 0;
    const box = boxOf(w);

    const move = (ev: PointerEvent): void => {
      if (!on) {
        if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < DRAG_SLOP) return;
        on = true;
        o = origin();
        size = stageSize();
        const nr = w.el.getBoundingClientRect();
        dx = sx - nr.left;
        dy = sy - nr.top;
        clearTimeout(w.glideTimer);
        w.el.classList.remove("is-glide");
        w.loose = true;
        w.el.classList.add("is-drag", "is-loose");
      }
      lastMove = ev.timeStamp;
      samples = pushSample(samples, { t: ev.timeStamp, x: ev.clientX, y: ev.clientY });
      const p = clampToStage({ x: ev.clientX - o.x - dx, y: ev.clientY - o.y - dy }, size, box);
      w.x = p.x;
      w.y = p.y;
      w.el.style.left = `${p.x}px`;
      w.el.style.top = `${p.y}px`;
      snapping = snapIntent(snapping, speedOf(samples));
    };

    // Ends the gesture where the window is: used by close, a redraw, destroy and a cancelled pointer.
    const stop = (): void => {
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerup", up);
      document.removeEventListener("pointercancel", stop);
      w.stopDrag = null;
      w.el.classList.remove("is-drag");
    };

    const up = (ev: PointerEvent): void => {
      stop();
      if (!on) return;
      // Nothing is drawn while dragging: a fast flick just lands, a slow drag stays where it was let go.
      if (!letGoSnaps(snapping, ev.timeStamp - lastMove)) return;
      const t = nearestSpot(targets(w), { x: w.x, y: w.y });
      if (!t) return;
      glide(w);
      if (t.line) { w.loose = false; w.el.classList.remove("is-loose"); place(w); } else { w.x = t.x; w.y = t.y; place(w); }
    };

    w.stopDrag = stop;
    document.addEventListener("pointermove", move);
    document.addEventListener("pointerup", up);
    document.addEventListener("pointercancel", stop);
  }

  const winOfEvent = (e: Event): Win | null => {
    const el = (e.target as Element | null)?.closest<HTMLElement>(".fw");
    return el ? wins.get(el.dataset.key ?? "") ?? null : null;
  };

  const onPointerDown = (e: PointerEvent): void => {
    const w = winOfEvent(e);
    if (!w) return;
    if (order[order.length - 1] !== w.key) { raise(w); changed(); }
    const t = e.target as Element;
    // A second finger or button on a bar already held would stack a second gesture.
    if (e.button !== 0 || !e.isPrimary || w.stopDrag || !t.closest(".fw-bar") || t.closest(".fw-x")) return;
    startDrag(w, e);
  };

  const onClick = (e: MouseEvent): void => {
    const w = winOfEvent(e);
    if (!w) return;
    const t = e.target as Element;
    if (t.closest(".fw-x")) { close(w.key); return; }
    const tab = t.closest<HTMLElement>("[data-fw-tab]");
    if (tab && tab.dataset.fwTab !== w.tab) { w.tab = tab.dataset.fwTab ?? null; paintTab(w); }
  };

  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.key !== "Escape" || e.defaultPrevented) return;
    const w = winOfEvent(e);
    const key = escTarget([...wins.keys()], w?.key ?? null);
    if (key === null) return;
    e.preventDefault();
    e.stopPropagation();
    close(key);
  };

  stage.addEventListener("pointerdown", onPointerDown);
  stage.addEventListener("click", onClick);
  stage.addEventListener("keydown", onKeyDown);

  return {
    open,
    close,
    closeAll: () => { for (const k of [...wins.keys()]) close(k); },
    isOpen: (key) => wins.has(key),
    keys: () => [...order],
    front: () => order[order.length - 1] ?? null,
    refresh(key) {
      for (const w of wins.values()) if (key === undefined || w.key === key) paint(w, false);
    },
    reposition() {
      for (const w of wins.values()) {
        // A window left loose stays whole in a stage that shrank, so its bar is never out of reach.
        if (w.loose) { const p = clampToStage({ x: w.x, y: w.y }, stageSize(), boxOf(w)); w.x = p.x; w.y = p.y; }
        place(w);
      }
    },
    elementOf: (key) => wins.get(key)?.el ?? null,
    destroy() {
      stage.removeEventListener("pointerdown", onPointerDown);
      stage.removeEventListener("click", onClick);
      stage.removeEventListener("keydown", onKeyDown);
      for (const id of timers) clearTimeout(id);
      timers.clear();
      for (const w of wins.values()) { w.stopDrag?.(); w.el.remove(); }
      wins.clear();
      order = [];
    },
  };
}

// ---- the phone's one sheet -------------------------------------------------------------------------------

function createSheet(opts: FloatOptions): FloatWindows {
  let shell: SheetShell | null = null;
  let key: string | null = null;
  let tab: string | null = null;
  let unBack: (() => void) | null = null;
  let content: HTMLElement | null = null;

  const changed = (): void => opts.onChange?.(key ? [key] : [], key);

  function draw(swap: boolean): void {
    if (!shell || key === null) return;
    const panel = shell.panel;
    const hadFocus = panel.contains(document.activeElement);
    const c = opts.describe(key, tab);
    tab = c.tab ?? tab;
    panel.setAttribute("aria-label", c.title);
    // The pill and bar stay; the title, tabs and box fade up in place, so the sheet itself never moves.
    content ??= panel.querySelector<HTMLElement>(".fw-sheet-in");
    if (!content) {
      panel.insertAdjacentHTML("beforeend", `<div class="fw-sbar"><div class="fw-pill"></div><div class="fw-srow"></div></div><div class="fw-sheet-in"></div>`);
      content = panel.querySelector<HTMLElement>(".fw-sheet-in")!;
    }
    panel.querySelector(".fw-srow")!.innerHTML = `${titleHtml(c, swap)}${closeHtml}`;
    content.innerHTML = `${tabsHtml(c)}<div class="fw-body"></div>`;
    setBody(content.querySelector<HTMLElement>(".fw-body")!, c.body, swap);
    keepFocus(panel, hadFocus, tab);
  }

  function shut(): void {
    shell?.settle(false);
  }

  function create(): void {
    const s = createSheetShell({
      label: "Window",
      // Every way out (the X, the backdrop, a swipe, Back) passes here.
      onShutting: () => {
        const was = key;
        key = null;
        tab = null;
        content = null;
        shell = null;
        unBack?.();
        unBack = null;
        changed();
        if (was !== null) opts.focusBack?.(was);
      },
      holdsBackdrop: () => false,
    });
    shell = s;
    s.panel.classList.add("fw-sheet");
    // No backdrop: the list above the sheet stays in view and tappable, so another line swaps the sheet's content.
    s.root.classList.add("fw-sheet-root");
    // A list scrolled down inside the box scrolls back before the sheet drags: the shell only checks its own scrollTop.
    s.panel.addEventListener("touchstart", (e) => {
      const t = e.target as Element | null;
      for (let n = t; n && n !== s.panel; n = n.parentElement) {
        if (n instanceof HTMLElement && n.scrollTop > 0) { e.stopPropagation(); return; }
      }
    }, { capture: true, passive: true });
    s.panel.addEventListener("click", (e) => {
      const t = e.target as Element;
      if (t.closest(".fw-x")) { shut(); return; }
      const tb = t.closest<HTMLElement>("[data-fw-tab]");
      if (tb && tb.dataset.fwTab !== tab) { tab = tb.dataset.fwTab ?? null; draw(true); }
    });
    s.panel.addEventListener("keydown", (e) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      e.stopPropagation();
      shut();
    });
    unBack = registerOverlayBack(() => { shut(); return true; });
  }

  return {
    open(k) {
      // The same line again closes it; another line swaps the content without the sheet moving.
      if (key === k) { shut(); return; }
      const opening = shell === null;
      key = k;
      if (opening) {
        create();
        draw(false);
        shell!.panel.focus({ preventScroll: true });
        shell!.settle(true);
      } else {
        draw(true);
      }
      changed();
    },
    close(k) { if (key === k) shut(); },
    closeAll: shut,
    isOpen: (k) => key === k,
    keys: () => (key ? [key] : []),
    front: () => key,
    refresh(k) { if (k === undefined || k === key) draw(false); },
    reposition() {},
    elementOf: () => shell?.panel ?? null,
    destroy() {
      unBack?.();
      unBack = null;
      shell?.destroy();
      shell = null;
      key = null;
    },
  };
}
