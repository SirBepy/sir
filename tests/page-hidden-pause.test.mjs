// @vitest-environment jsdom
// A hidden page pauses every CSS animation: src/shared/page-hidden.ts keeps the root's `page-hidden` class in
// step with document.visibilityState, and motion.css pauses every animation under it. The working spinner
// turns with transform only (status-icon.css), so the compositor runs it without a style recalc per frame.

import { describe, it, expect, afterEach, beforeAll } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { installPageHiddenPause, PAGE_HIDDEN_CLASS } from "../src/shared/page-hidden.ts";

const read = (p) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), "utf8");

function setVisibility(v) {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => v });
  document.dispatchEvent(new Event("visibilitychange"));
}

let dispose = null;
afterEach(() => {
  dispose?.();
  dispose = null;
  setVisibility("visible");
});

describe("page-hidden pause", () => {
  it("sets the root class while hidden and clears it when visible again", () => {
    setVisibility("visible");
    dispose = installPageHiddenPause();
    const root = document.documentElement;
    expect(root.classList.contains(PAGE_HIDDEN_CLASS)).toBe(false);
    setVisibility("hidden");
    expect(root.classList.contains(PAGE_HIDDEN_CLASS)).toBe(true);
    setVisibility("visible");
    expect(root.classList.contains(PAGE_HIDDEN_CLASS)).toBe(false);
  });

  it("starts hidden when installed on a hidden page, and the disposer stops following", () => {
    setVisibility("hidden");
    dispose = installPageHiddenPause();
    const root = document.documentElement;
    expect(root.classList.contains(PAGE_HIDDEN_CLASS)).toBe(true);
    dispose();
    dispose = null;
    expect(root.classList.contains(PAGE_HIDDEN_CLASS)).toBe(false);
    setVisibility("hidden");
    expect(root.classList.contains(PAGE_HIDDEN_CLASS)).toBe(false);
  });

  it("motion.css pauses every animation, pseudo-elements included, under the class", () => {
    const css = read("../src/styles/motion.css").replace(/\s+/g, " ");
    expect(css).toContain(
      `html.${PAGE_HIDDEN_CLASS} *, html.${PAGE_HIDDEN_CLASS} *::before, html.${PAGE_HIDDEN_CLASS} *::after { animation-play-state: paused !important; }`,
    );
  });

  it("main.ts installs it", () => {
    expect(read("../src/main.ts")).toMatch(/^installPageHiddenPause\(\);$/m);
  });
});

describe("working spinner", () => {
  const css = read("../src/views/sessions/chat-dashboard/status-icon.css");

  it("animates transform only, never a mask or a registered property", () => {
    const kf = css.match(/@keyframes cs-turn \{([\s\S]*?)\n\}/)?.[1] ?? "";
    expect(kf).toMatch(/transform: rotate\(360deg\)/);
    expect(kf).not.toMatch(/--|mask/);
    expect(css).not.toMatch(/@property/);
    // A pseudo-element turning inside a turning parent runs on the main thread in Chromium.
    expect(css).not.toMatch(/::(after|before)\s*\{[^}]*cs-turn/);
    for (const f of [
      "../src/views/sessions/chat-dashboard/status-icon.css",
      "../src/views/sessions/chat-dashboard/chat-sheet.css",
      "../src/views/sessions/chat-dashboard/sub-pane.css",
    ]) {
      expect(read(f), f).not.toMatch(/var\(--cs-a\)/);
    }
  });

  // status-icon.ts pulls in the thinking bar's module graph, which only settles when entered through the
  // sheet (as chat-sheet.test.mjs does); a one-time transform paid here, not in the test.
  let setLight;
  beforeAll(async () => {
    await import("../src/views/sessions/chat-dashboard/chat-sheet.ts");
    ({ setLight } = await import("../src/views/sessions/chat-dashboard/status-icon.ts"));
  }, 60000);

  it("setLight keeps one light child and only swaps its glyph", () => {
    const icon = document.createElement("i");
    setLight(icon, "");
    expect(icon.children.length).toBe(0);
    setLight(icon, "a");
    const light = icon.querySelector(":scope > .cs-light");
    // The copy is a real element (a ::after copy kept the turn on the main thread).
    const copy = light.querySelector(":scope > .cs-light-g");
    expect(light.dataset.g).toBe("a");
    expect(copy.textContent).toBe("a");
    setLight(icon, "b");
    expect(icon.querySelectorAll(".cs-light").length).toBe(1);
    expect(icon.querySelector(".cs-light")).toBe(light);
    expect(light.querySelector(".cs-light-g")).toBe(copy);
    expect(light.dataset.g).toBe("b");
    expect(copy.textContent).toBe("b");
    setLight(icon, "");
    expect(light.dataset.g).toBe("");
  });
});
