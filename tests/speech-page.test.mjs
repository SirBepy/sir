// asserts: src/shared/speech.ts
// @vitest-environment jsdom
// The page side of spoken asks: the Stop key (Pause by default, a chosen "none" stays none) and the
// plain words of each toast.

import { describe, it, expect, beforeEach } from "vitest";
import { DEFAULT_STOP_KEY, getStopKey, noticeText, setStopKey, stopKeyMatches } from "../src/shared/speech.ts";

describe("Stop key", () => {
  beforeEach(() => { localStorage.clear(); });

  it("is Pause until Joe sets another", () => {
    expect(getStopKey()).toEqual(DEFAULT_STOP_KEY);
    expect(DEFAULT_STOP_KEY.code).toBe("Pause");
  });

  it("keeps a key he set", () => {
    setStopKey({ code: "F9", label: "F9" });
    expect(getStopKey()).toEqual({ code: "F9", label: "F9" });
  });

  it("keeps 'no stop key' as none, not as the default", () => {
    setStopKey(null);
    expect(getStopKey()).toBeNull();
  });

  it("falls back to the default on a damaged value", () => {
    localStorage.setItem("speech_stop_key", "{nope");
    expect(getStopKey()).toEqual(DEFAULT_STOP_KEY);
  });

  it("matches its own key once per press, never a held repeat or another key", () => {
    const k = { code: "Pause", label: "Pause" };
    expect(stopKeyMatches(k, { code: "Pause", repeat: false })).toBe(true);
    expect(stopKeyMatches(k, { code: "Pause", repeat: true })).toBe(false);
    expect(stopKeyMatches(k, { code: "KeyA", repeat: false })).toBe(false);
    expect(stopKeyMatches(null, { code: "Pause", repeat: false })).toBe(false);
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
