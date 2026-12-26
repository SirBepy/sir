// @vitest-environment jsdom
//
// asserts: src/views/sessions/permission-modal/index.ts
// asserts: src/shared/global-stream.ts
//
// The phone's pending-prompt read (phone heat round 3). Prompts arrive as global-stream frames; the read is the safety
// net. While the stream is live it reads about every 10 s (a prompt answered elsewhere, the tiny yes/no cards), and
// at once when the stream resends its whole chat list (a lag dropped frames). While the stream is down or silent it
// keeps its 3.5 s, inside the daemon's 8 s render-confirm window. At 3.5 s always it was 17 requests a minute alone.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { calls, stream } = vi.hoisted(() => ({ calls: [], stream: { live: false, resync: [], open: [] } }));
vi.mock("../src/shared/ipc.ts", () => ({ invoke: vi.fn(async () => undefined) }));
vi.mock("../src/shared/transport.ts", () => ({
  isRemote: () => true,
  getTransport: () => ({
    listen: async () => () => {},
    call: (method) => {
      calls.push(method);
      return Promise.resolve([]);
    },
  }),
}));
vi.mock("../src/shared/global-stream.ts", async (importOriginal) => ({
  ...(await importOriginal()),
  globalStreamLive: () => stream.live,
  onGlobalStreamResync: (fn) => { stream.resync.push(fn); return () => {}; },
  onGlobalStreamOpen: (fn) => { stream.open.push(fn); return () => {}; },
}));

const { startRemotePromptPoll, PROMPT_LIVE_POLL_MS } = await import("../src/views/sessions/permission-modal/index.ts");

let visibility = "visible";
let added;
const realAdd = document.addEventListener.bind(document);
const reads = () => calls.filter((m) => m === "list_pending_prompts").length;

beforeEach(() => {
  calls.length = 0;
  stream.live = false;
  stream.resync.length = 0;
  stream.open.length = 0;
  visibility = "visible";
  added = [];
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });
  document.addEventListener = (t, fn, o) => { added.push([t, fn]); realAdd(t, fn, o); };
  window.ConductorPush = {};
  vi.useFakeTimers();
});

afterEach(() => {
  for (const [t, fn] of added) document.removeEventListener(t, fn);
  document.addEventListener = realAdd;
  delete window.ConductorPush;
  vi.useRealTimers();
});

describe("the phone's pending-prompt read", () => {
  it("reads about every 10 s while the stream is live: 6 a minute, not 17", async () => {
    stream.live = true;
    startRemotePromptPoll();
    await vi.advanceTimersByTimeAsync(0);
    calls.length = 0;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(reads()).toBeLessThanOrEqual(6);
    expect(reads()).toBeGreaterThanOrEqual(5);
    expect(PROMPT_LIVE_POLL_MS).toBeLessThanOrEqual(15_000);
  });

  it("keeps 3.5 s while the stream is down", async () => {
    startRemotePromptPoll();
    await vi.advanceTimersByTimeAsync(0);
    calls.length = 0;
    await vi.advanceTimersByTimeAsync(7_100);
    expect(reads()).toBe(2);
  });

  it("goes back to 3.5 s the moment the stream stops being live", async () => {
    stream.live = true;
    startRemotePromptPoll();
    await vi.advanceTimersByTimeAsync(11_000);
    calls.length = 0;
    stream.live = false;
    await vi.advanceTimersByTimeAsync(3_600);
    expect(reads()).toBe(1);
  });

  it("a resent chat list reads at once, and a burst of them reads once", async () => {
    stream.live = true;
    startRemotePromptPoll();
    await vi.advanceTimersByTimeAsync(4_000);
    calls.length = 0;
    for (const fn of stream.resync) fn();
    for (const fn of stream.resync) fn();
    await vi.advanceTimersByTimeAsync(0);
    expect(reads()).toBe(1);
  });

  it("reads nothing while the shell's page is hidden", async () => {
    stream.live = true;
    startRemotePromptPoll();
    await vi.advanceTimersByTimeAsync(0);
    calls.length = 0;
    visibility = "hidden";
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(reads()).toBe(0);
  });
});
