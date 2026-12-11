// @vitest-environment jsdom
//
// One shared reduced-motion check replaces the inlined copies; it must be safe
// where matchMedia does not exist (jsdom).

import { describe, it, expect, afterEach } from "vitest";
import { prefersReducedMotion } from "../src/shared/reduced-motion.ts";

const original = window.matchMedia;
afterEach(() => { window.matchMedia = original; });

describe("prefersReducedMotion", () => {
  it("is false when matchMedia is absent", () => {
    window.matchMedia = undefined;
    expect(prefersReducedMotion()).toBe(false);
  });

  it("is true when the query matches", () => {
    const asked = [];
    window.matchMedia = (q) => { asked.push(q); return { matches: true }; };
    expect(prefersReducedMotion()).toBe(true);
    expect(asked).toEqual(["(prefers-reduced-motion: reduce)"]);
  });

  it("is false when the query does not match", () => {
    window.matchMedia = () => ({ matches: false });
    expect(prefersReducedMotion()).toBe(false);
  });
});
