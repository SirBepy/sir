// asserts: src/shared/float-window/float-logic.ts
// The movable window's rules, as numbers and lists with no DOM: where a flicked window lands, when a drag
// counts as a flick, which click follows a window and which opens a new one, the one box height, and Esc.
// The expected values are written out here from docs/design/open-sub-under-row-decisions.md, never computed
// by the code under test.

import { describe, it, expect } from "vitest";

const L = await import("../src/shared/float-window/float-logic.ts");

const STAGE = { w: 840, h: 780 };
const BOX = { w: 400, h: 312 };

describe("one height in every state", () => {
  it("a window is 312 px and a phone sheet 400 px", () => {
    expect(L.WINDOW_H).toBe(312);
    expect(L.SHEET_H).toBe(400);
    expect(L.WINDOW_W).toBe(400);
  });
});

describe("one copy of the flick rule", () => {
  it("float-logic re-exports the kit pane windows' own speed rule, not a second copy", async () => {
    const K = await import("../vendor/tauri_kit/frontend/pane-windows/flick.ts");
    for (const name of ["speedOf", "pushSample", "snapIntent", "letGoSnaps", "SAMPLE_MS", "FLICK_SPEED", "SLOW_SPEED", "STILL_MS"]) {
      expect(L[name], name).toBe(K[name]);
    }
  });
});

describe("flick against slow drag", () => {
  it("reads the speed over the last 80 ms only", () => {
    const old = { t: 0, x: 0, y: 0 };
    const a = { t: 100, x: 100, y: 0 };
    const b = { t: 180, x: 164, y: 0 };
    expect(L.speedOf([a, b])).toBeCloseTo(0.8, 5);
    const kept = L.pushSample([old, a, b], { t: 190, x: 170, y: 0 });
    expect(kept.some((s) => s.t === 0)).toBe(false);
    expect(kept.length).toBeGreaterThanOrEqual(2);
  });

  it("is zero with fewer than two samples or no time between them", () => {
    expect(L.speedOf([])).toBe(0);
    expect(L.speedOf([{ t: 5, x: 0, y: 0 }])).toBe(0);
    expect(L.speedOf([{ t: 5, x: 0, y: 0 }, { t: 5, x: 50, y: 0 }])).toBe(0);
  });

  it("starts snapping at 0.8 px/ms and keeps it until it falls under 0.35", () => {
    expect(L.snapIntent(false, 0.79)).toBe(false);
    expect(L.snapIntent(false, 0.8)).toBe(true);
    expect(L.snapIntent(true, 0.5)).toBe(true);
    expect(L.snapIntent(true, 0.35)).toBe(true);
    expect(L.snapIntent(true, 0.34)).toBe(false);
    // a slow drag never starts it, however long it goes on
    expect(L.snapIntent(false, 0.5)).toBe(false);
  });

  it("holding still for 120 ms before letting go keeps the window where it is", () => {
    expect(L.letGoSnaps(true, 119)).toBe(true);
    expect(L.letGoSnaps(true, 120)).toBe(false);
    expect(L.letGoSnaps(false, 0)).toBe(false);
  });
});

describe("snap spots", () => {
  it("run down the left from the top left, one window apart, while they fit", () => {
    const s = L.columnSpots(STAGE, BOX);
    expect(s.map((p) => [p.x, p.y])).toEqual([[12, 12], [12, 332]]);
    expect(s[0].name).toBe("Top left");
  });

  it("skips a spot another window already sits on, keeping the order", () => {
    const spots = [...L.columnSpots(STAGE, BOX), { x: 428, y: 358, name: "Under the Plan card" }];
    expect(L.firstFreeSpot(spots, []).name).toBe("Top left");
    expect(L.firstFreeSpot(spots, [{ x: 12, y: 12 }]).y).toBe(332);
    expect(L.firstFreeSpot(spots, [{ x: 12, y: 12 }, { x: 12, y: 332 }]).name).toBe("Under the Plan card");
    expect(L.firstFreeSpot(spots, [{ x: 12, y: 12 }, { x: 12, y: 332 }, { x: 428, y: 358 }])).toBeNull();
  });

  it("counts a window within 60 px of a spot as sitting on it", () => {
    const spots = [{ x: 12, y: 12, name: "Top left" }];
    expect(L.freeSpots(spots, [{ x: 71, y: 12 }])).toEqual([]);
    expect(L.freeSpots(spots, [{ x: 72, y: 12 }]).length).toBe(1);
  });

  it("a flick lands on the nearest free spot", () => {
    const spots = [{ x: 12, y: 12, name: "a" }, { x: 12, y: 332, name: "b" }, { x: 428, y: 358, name: "c" }];
    expect(L.nearestSpot(spots, { x: 400, y: 330 }).name).toBe("c");
    expect(L.nearestSpot(spots, { x: 30, y: 300 }).name).toBe("b");
    expect(L.nearestSpot([], { x: 0, y: 0 })).toBeNull();
  });
});

describe("follow the line or open a new window", () => {
  const sitting = { key: "r1", loose: false };
  const moved = { key: "q1", loose: true };

  it("a window still under its line follows the next line", () => {
    expect(L.openAction([sitting], "r2", false)).toEqual({ kind: "follow", key: "r1" });
  });

  it("a window the user moved stays: the next line opens a new one", () => {
    expect(L.openAction([moved], "r2", false)).toEqual({ kind: "new" });
    expect(L.openAction([], "r2", false)).toEqual({ kind: "new" });
  });

  it("with one moved and one still under its line, the one under its line follows", () => {
    expect(L.openAction([moved, sitting], "r2", false)).toEqual({ kind: "follow", key: "r1" });
  });

  it("the same line again closes its window, wherever that window is", () => {
    expect(L.openAction([sitting], "r1", false)).toEqual({ kind: "close", key: "r1" });
    expect(L.openAction([moved, sitting], "q1", false)).toEqual({ kind: "close", key: "q1" });
  });

  it("a jump (Starts after) never follows or closes: it opens, or raises the open one", () => {
    expect(L.openAction([sitting], "r2", true)).toEqual({ kind: "new" });
    expect(L.openAction([sitting], "r1", true)).toEqual({ kind: "raise", key: "r1" });
  });
});

describe("Esc and focus", () => {
  it("closes the focused window, not the front one, and nothing when focus is on no window", () => {
    expect(L.escTarget(["a", "b", "c"], "b")).toBe("b");
    expect(L.escTarget(["a", "b", "c"], null)).toBeNull();
    expect(L.escTarget(["a"], "gone")).toBeNull();
  });

  it("after a close the window highest in the order is the front", () => {
    expect(L.frontAfterClose(["a", "b", "c"], "c")).toBe("b");
    expect(L.frontAfterClose(["a", "b", "c"], "a")).toBe("c");
    expect(L.frontAfterClose(["a"], "a")).toBeNull();
  });

  it("raising a window moves it to the end of the order", () => {
    expect(L.raised(["a", "b", "c"], "a")).toEqual(["b", "c", "a"]);
    expect(L.raised(["a", "b", "c"], "c")).toEqual(["a", "b", "c"]);
  });
});

describe("dragging inside the stage", () => {
  it("keeps the whole width in and at least the bar's height", () => {
    expect(L.clampToStage({ x: -50, y: -9 }, STAGE, BOX)).toEqual({ x: 0, y: 0 });
    expect(L.clampToStage({ x: 900, y: 900 }, STAGE, BOX)).toEqual({ x: 440, y: 740 });
    expect(L.clampToStage({ x: 100, y: 200 }, STAGE, BOX)).toEqual({ x: 100, y: 200 });
  });
});
