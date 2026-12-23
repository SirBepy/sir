// asserts: src/shared/speech.ts
// @vitest-environment jsdom
// The page side of spoken asks: the Stop key (Pause by default, a chosen "none" stays none) and the
// plain words of each toast.

import { describe, it, expect, beforeEach } from "vitest";
import { DEFAULT_STOP_KEY, getStopKey, noticeText, setStopKey, stopKeyAllowed, stopKeyMatches, stopKeyShouldFire } from "../src/shared/speech.ts";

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

describe("Stop key choice and typing", () => {
  it("refuses a lone modifier, Tab, Enter and Escape as the Stop key, accepts F9 and a letter", () => {
    for (const code of ["ShiftLeft", "ControlRight", "MetaLeft", "CapsLock", "Tab", "Enter", "Escape"]) {
      expect(stopKeyAllowed(code), code).toBe(false);
    }
    for (const code of ["F9", "Pause", "KeyQ", "Backquote"]) expect(stopKeyAllowed(code), code).toBe(true);
  });

  it("never fires from a letter key while a text box has focus, but does from Pause or a function key", () => {
    const box = document.createElement("textarea");
    const div = document.createElement("div");
    const press = (code) => ({ code, repeat: false });
    expect(stopKeyShouldFire({ code: "KeyQ", label: "Q" }, press("KeyQ"), box)).toBe(false);
    expect(stopKeyShouldFire({ code: "KeyQ", label: "Q" }, press("KeyQ"), div)).toBe(true);
    expect(stopKeyShouldFire({ code: "Pause", label: "Pause" }, press("Pause"), box)).toBe(true);
    expect(stopKeyShouldFire({ code: "F9", label: "F9" }, press("F9"), box)).toBe(true);
    expect(stopKeyShouldFire({ code: "F9", label: "F9" }, press("KeyA"), div)).toBe(false);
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
