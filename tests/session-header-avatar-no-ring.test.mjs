// asserts: src/views/sessions/session-avatar.css
// The chat header's icon wears no ring, disc or border: the status is the icon's own colour
// (Joe, 2026-12-29). One stylesheet serves desktop and phone, so reading its rules covers both.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const css = readFileSync("src/views/sessions/session-avatar.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const rules = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].map((m) => ({ sel: m[1].trim(), body: m[2] }))
  .filter((r) => r.sel.includes(".session-header-avatar") && !r.sel.includes("-wrap"));

describe("the header avatar's status", () => {
  it("draws no border, disc or box-shadow ring on any rule", () => {
    expect(rules.length).toBeGreaterThan(5);
    for (const r of rules) {
      expect(r.body, r.sel).not.toMatch(/(^|[;\s])border(-color)?\s*:/);
      expect(r.body, r.sel).not.toMatch(/box-shadow|border-radius|background\s*:/);
    }
  });

  // pc-2058: a box-shadow animation costs ~60 style recalcs a second on the main thread while a chat
  // works (measured with CDP RecalcStyleCount), so the pulse may only touch opacity or transform.
  it("pulses with opacity or transform only, never box-shadow or another paint property", () => {
    const frames = [...css.matchAll(/@keyframes\s+header-char-pulse\s*\{([\s\S]*?\})\s*\}/g)];
    expect(frames).toHaveLength(1);
    const props = [...frames[0][1].matchAll(/([a-z-]+)\s*:/g)].map((m) => m[1]);
    expect(props.length).toBeGreaterThan(0);
    for (const p of props) expect(["opacity", "transform"], p).toContain(p);
    const users = css.match(/animation\s*:\s*header-char-pulse/g) ?? [];
    expect(users.length).toBeGreaterThan(0);
  });

  it.each(["st-question", "st-waiting", "st-rate-limited", "st-external", "st-done", "st-your-turn", "st-working", "st-attention"])(
    "%s tints the icon itself",
    (st) => {
      const r = rules.find((x) => x.sel.includes(`.${st}`));
      expect(r, st).toBeTruthy();
      expect(r.body).toMatch(/(^|[;\s])color\s*:/);
    },
  );
});
