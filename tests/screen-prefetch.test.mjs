// @vitest-environment jsdom

// asserts: src/shared/screen-prefetch.ts
// The phone preloads sibling screens' code on idle and from the recorder, quietly.

import { describe, it, expect, vi, beforeEach } from "vitest";

const {
  warmSiblingScreens, installScreenPrefetch, noteRecorderOpened, prefetchAllowed,
  setPrefetchEnvForTest, setPrefetchStepsForTest,
} = await import("../src/shared/screen-prefetch.ts");
const { setViewCacheClock } = await import("../src/shared/view-cache.ts");

let idleFns;
let flags;
const env = () => ({
  online: () => flags.online,
  visible: () => flags.visible,
  saveData: () => flags.saveData,
  lowPower: () => flags.lowPower,
  pause: () => Promise.resolve(),
  idle: (fn) => idleFns.push(fn),
});

beforeEach(() => {
  delete window.__TAURI__;
  idleFns = [];
  flags = { online: true, visible: true, saveData: false, lowPower: false };
  setViewCacheClock(() => 1_000);
  setPrefetchEnvForTest(env());
});

const chunks = () => {
  const loads = { a: vi.fn(() => Promise.resolve()), b: vi.fn(() => Promise.resolve()) };
  return { loads, list: [{ id: "a", load: loads.a }, { id: "b", load: loads.b }] };
};

describe("screen prefetch", () => {
  it("runs on idle after boot, not before", async () => {
    const { loads, list } = chunks();
    const undo = installScreenPrefetch(list);
    expect(loads.a).not.toHaveBeenCalled();
    expect(idleFns).toHaveLength(1);
    idleFns[0]();
    await vi.waitFor(() => expect(loads.b).toHaveBeenCalledTimes(1));
    expect(loads.a).toHaveBeenCalledTimes(1);
    expect(loads.b).toHaveBeenCalledTimes(1);
    undo();
  });

  it("runs when the recorder opens", async () => {
    const { loads, list } = chunks();
    const undo = installScreenPrefetch(list);
    noteRecorderOpened();
    await vi.waitFor(() => expect(loads.b).toHaveBeenCalledTimes(1));
    expect(loads.a).toHaveBeenCalledTimes(1);
    undo();
  });

  it("does not load twice: chunks once, a concurrent pass is ignored", async () => {
    const { loads, list } = chunks();
    const undo = installScreenPrefetch(list);
    const first = warmSiblingScreens();
    const second = warmSiblingScreens();
    await Promise.all([first, second]);
    await warmSiblingScreens();
    expect(loads.a).toHaveBeenCalledTimes(1);
    expect(loads.b).toHaveBeenCalledTimes(1);
    undo();
  });

  it("never blocks: a step that never settles does not stop the caller from returning control", async () => {
    let release;
    const slow = { id: "chunk:slow", run: () => new Promise((r) => { release = r; }) };
    setPrefetchStepsForTest([slow]);
    let returned = false;
    const p = warmSiblingScreens().then(() => { returned = true; });
    await Promise.resolve();
    expect(returned).toBe(false); // the pass itself is async work off the caller's path
    release();
    await p;
    expect(returned).toBe(true);
  });

  it.each([
    ["offline", { online: false }],
    ["page hidden", { visible: false }],
    ["save-data on", { saveData: true }],
    ["low battery", { lowPower: true }],
  ])("does nothing when %s", async (_n, over) => {
    Object.assign(flags, over);
    const { loads, list } = chunks();
    const undo = installScreenPrefetch(list);
    expect(prefetchAllowed()).toBe(false);
    await warmSiblingScreens();
    expect(loads.a).not.toHaveBeenCalled();
    undo();
  });

  it("stops mid-pass when the link goes away", async () => {
    const order = [];
    setPrefetchStepsForTest([
      { id: "chunk:1", run: async () => { order.push(1); flags.online = false; } },
      { id: "chunk:2", run: async () => { order.push(2); } },
    ]);
    await warmSiblingScreens();
    expect(order).toEqual([1]);
  });

  it("does nothing on the desktop (not remote)", async () => {
    window.__TAURI__ = {};
    const { loads, list } = chunks();
    installScreenPrefetch(list);
    expect(idleFns).toHaveLength(0);
    await warmSiblingScreens();
    expect(loads.a).not.toHaveBeenCalled();
  });

  it("a failed step does not stop the rest", async () => {
    const ran = [];
    setPrefetchStepsForTest([
      { id: "chunk:x", run: async () => { throw new Error("net"); } },
      { id: "chunk:y", run: async () => { ran.push("y"); } },
    ]);
    await warmSiblingScreens();
    expect(ran).toEqual(["y"]);
  });
});
