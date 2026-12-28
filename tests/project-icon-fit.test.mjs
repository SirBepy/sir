import { describe, expect, it } from "vitest";
import { MARK_RATIO, paintedBox } from "../src/shared/project-icon-fit.ts";

/** An n x n RGBA buffer whose alpha is 255 wherever `on(x, y)`. */
function buffer(n, on) {
  const b = new Uint8ClampedArray(n * n * 4);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (on(x, y)) b[(y * n + x) * 4 + 3] = 255;
  return b;
}

describe("paintedBox", () => {
  it("trims a squircle's transparent margins to its own box, and reads it as a picture", () => {
    const box = paintedBox(buffer(16, (x, y) => x >= 2 && x <= 13 && y >= 3 && y <= 12), 16);
    expect(box).toEqual({ left: 2, top: 3, width: 12, height: 10, ratio: 1 });
    expect(box.ratio).toBeGreaterThanOrEqual(MARK_RATIO);
  });

  it("reads a full circle as a picture and a sparse diagonal mark as a mark", () => {
    const circle = paintedBox(buffer(32, (x, y) => (x - 15.5) ** 2 + (y - 15.5) ** 2 <= 16 ** 2), 32);
    expect(circle.ratio).toBeGreaterThanOrEqual(MARK_RATIO);
    const mark = paintedBox(buffer(32, (x, y) => Math.abs(x - y) <= 2), 32);
    expect(mark.width).toBe(32);
    expect(mark.ratio).toBeLessThan(MARK_RATIO);
  });

  it("ignores faint antialiased fringe and answers null for an empty icon", () => {
    const faint = buffer(8, () => false);
    faint[3] = 20;
    expect(paintedBox(faint, 8)).toBeNull();
  });
});
