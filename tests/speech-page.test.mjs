// asserts: src/shared/speech.ts
// @vitest-environment jsdom
// The page side of spoken asks: the one fixed Stop key (Pause), the stop square that exists only
// while a line is read, and the plain words of each toast.

import { describe, it, expect, afterEach } from "vitest";
import { STOP_KEY_CODE, noticeText, setStopSquare, stopKeyMatches } from "../src/shared/speech.ts";

describe("Stop key", () => {
  it("is Pause, which types nothing", () => {
    expect(STOP_KEY_CODE).toBe("Pause");
  });

  it("matches once per press, never a held repeat or another key", () => {
    expect(stopKeyMatches({ code: "Pause", repeat: false })).toBe(true);
    expect(stopKeyMatches({ code: "Pause", repeat: true })).toBe(false);
    expect(stopKeyMatches({ code: "KeyA", repeat: false })).toBe(false);
  });
});

describe("Stop square", () => {
  afterEach(() => { document.body.innerHTML = ""; });

  it("appears once while a line is read and is gone when it ends", () => {
    setStopSquare(true);
    setStopSquare(true);
    expect(document.querySelectorAll("#speech-stop-square")).toHaveLength(1);
    expect(document.querySelector("#speech-stop-square").getAttribute("aria-label")).toBe("Stop reading");
    setStopSquare(false);
    expect(document.querySelector("#speech-stop-square")).toBeNull();
  });

  it("ending with no square present is harmless", () => {
    expect(() => setStopSquare(false)).not.toThrow();
  });
});

describe("toast words", () => {
  it("says no voice is chosen and what a click does", () => {
    expect(noticeText({ kind: "no_voice" })).toMatch(/no voice is chosen.*Click to choose/);
  });

  it("names the voice that is not set up", () => {
    expect(noticeText({ kind: "not_ready", detail: "Alba" })).toContain('"Alba"');
  });

  it("carries a failure's reason", () => {
    expect(noticeText({ kind: "failed", detail: "took too long" })).toContain("took too long");
  });

  it("never shows a setting key or a raw kind", () => {
    for (const kind of ["no_voice", "not_ready", "failed", "other"]) {
      expect(noticeText({ kind })).not.toMatch(/no_voice|not_ready|speech\./);
    }
  });
});
