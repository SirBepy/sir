// @vitest-environment jsdom
// asserts: src/shared/chat/chat-transforms.ts

// A bare file name whose extension is also a country TLD (CLAUDE.md, run.sh) is
// plain text; real URLs and ordinary domains still link.

import { describe, it, expect, vi } from "vitest";

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock("../src/shared/ipc.ts", () => ({ invoke: invokeMock }));

const { renderMarkdown } = await import("../src/shared/chat/chat-transforms.ts");

function links(markdown, breaks = false) {
  const root = document.createElement("div");
  root.innerHTML = renderMarkdown(markdown, breaks);
  return [...root.querySelectorAll("a")].map((a) => a.getAttribute("href"));
}

describe("file names are not links", () => {
  for (const breaks of [false, true]) {
    it(`leaves CLAUDE.md, README.md, src/a.md and run.sh as text (breaks=${breaks})`, () => {
      expect(links("See CLAUDE.md and README.md, src/a.md or run.sh.", breaks)).toEqual([]);
    });
    it(`still links real URLs and domains (breaks=${breaks})`, () => {
      expect(links("Open https://example.com/a and example.org now", breaks)).toEqual([
        "https://example.com/a",
        "http://example.org",
      ]);
      expect(links("https://docs.example.md/x", breaks)).toEqual(["https://docs.example.md/x"]);
    });
  }
});
