import { describe, it, expect } from "vitest";
import {
  loadSettingsSnapshot,
  saveSettingsSnapshot,
  settingsDiffer,
} from "../src/shared/settings-snapshot.ts";

function fakeStorage(initial = {}) {
  const m = new Map(Object.entries(initial));
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => void m.set(k, String(v)),
    removeItem: (k) => void m.delete(k),
    m,
  };
}
const KEY = "cc.settingsSnapshot";

describe("settings snapshot", () => {
  it("no snapshot key (old stored shape) means no snapshot, so the dial shows", () => {
    expect(loadSettingsSnapshot(fakeStorage({ other: "x" }))).toBeNull();
  });

  it("round-trips a saved snapshot", () => {
    const st = fakeStorage();
    saveSettingsSnapshot({ theme: "void" }, st);
    expect(loadSettingsSnapshot(st)).toEqual({ theme: "void" });
  });

  it("ignores a snapshot of another version or a broken envelope", () => {
    for (const raw of [
      "not json",
      "null",
      JSON.stringify({ settings: { a: 1 } }),
      JSON.stringify({ v: 0, settings: { a: 1 } }),
      JSON.stringify({ v: 1, settings: "str" }),
      JSON.stringify({ v: 1, settings: [1] }),
    ]) {
      expect(loadSettingsSnapshot(fakeStorage({ [KEY]: raw }))).toBeNull();
    }
  });

  it("keeps a snapshot from an older settings shape (fields missing is fine)", () => {
    const st = fakeStorage({ [KEY]: JSON.stringify({ v: 1, settings: { theme: "old" } }) });
    expect(loadSettingsSnapshot(st)).toEqual({ theme: "old" });
  });

  it("survives a storage that throws", () => {
    const bad = {
      getItem: () => { throw new Error("denied"); },
      setItem: () => { throw new Error("full"); },
      removeItem: () => {},
    };
    expect(loadSettingsSnapshot(bad)).toBeNull();
    expect(() => saveSettingsSnapshot({ a: 1 }, bad)).not.toThrow();
    expect(loadSettingsSnapshot(null)).toBeNull();
  });

  it("settingsDiffer is false for an identical answer, true otherwise", () => {
    expect(settingsDiffer({ a: 1 }, { a: 1 })).toBe(false);
    expect(settingsDiffer({ a: 1 }, { a: 2 })).toBe(true);
    expect(settingsDiffer(null, { a: 1 })).toBe(true);
  });
});
