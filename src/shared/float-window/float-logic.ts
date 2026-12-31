// The movable window's rules with no DOM: which drag is a flick, where a flicked window lands, which click
// follows a window and which opens a new one, and which window Esc closes. float-window.ts is the DOM side.
// The numbers are Joe's: docs/design/open-sub-under-row-decisions.md (D2762 to D2766).

/** Every opened window is this high in every state; blank space is fine. */
export const WINDOW_H = 312;
export const WINDOW_W = 400;
/** The phone's bottom sheet is this high in every state. */
export const SHEET_H = 400;

// The flick rule (80 ms window, 0.8 / 0.35 px per ms, 120 ms still) lives once, in the kit's pane windows, so
// every movable window in the app snaps by the same code.
export { SAMPLE_MS, FLICK_SPEED, SLOW_SPEED, STILL_MS, speedOf, pushSample, snapIntent, letGoSnaps } from "../../../vendor/tauri_kit/frontend/pane-windows/flick";
export type { Sample } from "../../../vendor/tauri_kit/frontend/pane-windows/flick";

/** Pointer travel before a press on the bar is a drag, not a click. */
export const DRAG_SLOP = 5;
/** A window within this many px of a spot is sitting on it. */
export const TAKEN_NEAR = 60;

export interface Point { x: number; y: number }
export interface Size { w: number; h: number }
/** `line` marks the spot under the window's own line, which a flick may return to but a fresh jump never takes. */
export interface Spot extends Point { name: string; line?: boolean }

const SPOT_MARGIN = 12;
const SPOT_GAP = 8;
const STAGE_PAD = 6;

/** The spots down the left of the stage from the top left, one window apart, while a whole window still fits. */
export function columnSpots(stage: Size, box: Size): Spot[] {
  const maxY = stage.h - box.h - STAGE_PAD;
  const out: Spot[] = [];
  for (let y = SPOT_MARGIN, i = 0; y <= maxY; y += box.h + SPOT_GAP, i++) {
    out.push({ x: SPOT_MARGIN, y, name: i === 0 ? "Top left" : `Left, ${i + 1}` });
  }
  return out;
}

export function freeSpots(spots: readonly Spot[], taken: readonly Point[]): Spot[] {
  return spots.filter((s) => !taken.some((t) => Math.abs(t.x - s.x) < TAKEN_NEAR && Math.abs(t.y - s.y) < TAKEN_NEAR));
}

/** The first spot in the caller's order that no window sits on, or null when all are taken. */
export function firstFreeSpot(spots: readonly Spot[], taken: readonly Point[]): Spot | null {
  return freeSpots(spots, taken)[0] ?? null;
}

export function nearestSpot(spots: readonly Spot[], at: Point): Spot | null {
  let best: Spot | null = null;
  let bestD = Infinity;
  for (const s of spots) {
    const d = Math.hypot(s.x - at.x, s.y - at.y);
    if (d < bestD) { best = s; bestD = d; }
  }
  return best;
}

export type OpenAction =
  | { kind: "close"; key: string }
  | { kind: "follow"; key: string }
  | { kind: "raise"; key: string }
  | { kind: "new" };

/** What a click on a line does. The same line again closes its window. Else the window still sitting under
 *  its line follows the click, and a window Joe moved stays, so the click opens a new one. A `jump` (a link
 *  from inside a window, "Starts after") never follows and never closes: it opens, or raises what is open. */
export function openAction(wins: readonly { key: string; loose: boolean }[], key: string, jump: boolean): OpenAction {
  if (wins.some((w) => w.key === key)) return jump ? { kind: "raise", key } : { kind: "close", key };
  const sitting = jump ? undefined : wins.find((w) => !w.loose);
  return sitting ? { kind: "follow", key: sitting.key } : { kind: "new" };
}

/** Esc closes the window that has focus; with focus on none it closes nothing. */
export function escTarget(openKeys: readonly string[], focusedKey: string | null): string | null {
  return focusedKey !== null && openKeys.includes(focusedKey) ? focusedKey : null;
}

/** `order` runs back to front. */
export function frontAfterClose(order: readonly string[], closing: string): string | null {
  const rest = order.filter((k) => k !== closing);
  return rest[rest.length - 1] ?? null;
}

export function raised(order: readonly string[], key: string): string[] {
  return [...order.filter((k) => k !== key), key];
}

/** A dragged window stays whole in the stage's width and keeps at least its bar inside the height. */
export function clampToStage(p: Point, stage: Size, box: Size, bar = 40): Point {
  return {
    x: Math.max(0, Math.min(stage.w - box.w, p.x)),
    y: Math.max(0, Math.min(stage.h - bar, p.y)),
  };
}
