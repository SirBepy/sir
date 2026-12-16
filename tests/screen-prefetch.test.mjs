// @vitest-environment jsdom

// asserts: src/shared/screen-prefetch.ts
// asserts: src/views/dashboard/dashboard-reads.ts
// The phone preloads sibling screens' code and data on idle and from the recorder, quietly.

import { describe, it, expect, vi, beforeEach } from "vitest";

const calls = [];
vi.mock("../src/shared/api.ts", () => ({
  api: {
    listAccounts: (o) => { calls.push(["list_accounts", o]); return Promise.resolve([{ id: "a" }]); },
    getUsageMap: (o) => { calls.push(["get_usage_map", o]); return Promise.resolve({}); },
    getAuthStateMap: (o) => { calls.push(["get_auth_state_map", o]); return Promise.resolve({}); },
  },
}));

const {
  warmSiblingScreens, installScreenPrefetch, noteRecorderOpened, dataSteps, prefetchAllowed,
  setPrefetchEnvForTest, setPrefetchStepsForTest,
} = await import("../src/shared/screen-prefetch.ts");
const { setViewCacheClock, peekView } = await import("../src/shared/view-cache.ts");
const { DASH_DATA_KEY } = await import("../src/views/dashboard/dashboard-reads.ts");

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
  calls.length = 0;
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
    await vi.waitFor(() => expect(peekView(DASH_DATA_KEY)).toBeTruthy());
    expect(loads.a).toHaveBeenCalledTimes(1);
    expect(loads.b).toHaveBeenCalledTimes(1);
    undo();
  });

  it("runs when the recorder opens", async () => {
    const { loads, list } = chunks();
    const undo = installScreenPrefetch(list);
    noteRecorderOpened();
    await vi.waitFor(() => expect(peekView(DASH_DATA_KEY)).toBeTruthy());
    expect(loads.a).toHaveBeenCalledTimes(1);
    undo();
  });

  it("reads the dashboard data flagged background, so the Waiting strip never shows", async () => {
    await warmSiblingScreens();
    setPrefetchStepsForTest(dataSteps());
    await warmSiblingScreens();
    expect(calls.map((c) => c[0]).sort()).toEqual(["get_auth_state_map", "get_usage_map", "list_accounts"]);
    for (const [, opts] of calls) expect(opts).toEqual({ background: true });
  });

  it("does not fetch twice: chunks once, fresh data not re-read, a concurrent pass is ignored", async () => {
    const { loads, list } = chunks();
    const undo = installScreenPrefetch(list);
    const first = warmSiblingScreens();
    const second = warmSiblingScreens();
    await Promise.all([first, second]);
    await warmSiblingScreens();
    expect(loads.a).toHaveBeenCalledTimes(1);
    expect(loads.b).toHaveBeenCalledTimes(1);
    expect(calls.filter((c) => c[0] === "list_accounts")).toHaveLength(1);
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
    expect(calls).toHaveLength(0);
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
