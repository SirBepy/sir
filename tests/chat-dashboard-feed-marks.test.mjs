// @vitest-environment jsdom
// asserts: src/views/sessions/chat-dashboard/feed-card-marks.ts, src/views/sessions/chat-dashboard/feed-card-clearing.ts

// pc-1860 #8: the local mark moves put a key back exactly where it was, and a read begun before a chat reset is
// dropped.

import { describe, it, expect, beforeEach } from "vitest";

const { FeedMarks } = await import("../src/views/sessions/chat-dashboard/feed-card-marks.ts");
const { setFeedApi } = await import("../src/views/sessions/chat-dashboard/feed-api.ts");

function host(sid) {
  const h = {
    sid, scheduled: 0, drawn: 0, ready: 0,
    sessionId: () => h.sid,
    legacy: () => ({ keys: [], done() {} }),
    schedule: () => { h.scheduled++; },
    draw: () => { h.drawn++; },
    resetForOtherChat: () => { h.marks.reset(); },
    becameReady: () => { h.ready++; },
    rows: new Map(), cardOfMark: new Map(), returning: new Set(),
  };
  h.marks = new FeedMarks(h);
  return h;
}

beforeEach(() => document.body.replaceChildren());

describe("FeedMarks.applyLocal", () => {
  it("puts a key that was in neither set back in neither after a failed dismiss", () => {
    const h = host("s");
    const back = h.marks.applyLocal(["a"], "dismissed");
    expect(h.marks.dismissed.has("a")).toBe(true);
    back();
    expect(h.marks.dismissed.has("a")).toBe(false);
    expect(h.marks.restored.has("a")).toBe(false);
  });

  it("puts a restored key back to dismissed, and a dismissed-then-restored one back to restored", () => {
    const h = host("s");
    h.marks.dismissed.add("a");
    const undoRestore = h.marks.applyLocal(["a"], "restored");
    expect(h.marks.restored.has("a")).toBe(true);
    undoRestore();
    expect([h.marks.dismissed.has("a"), h.marks.restored.has("a")]).toEqual([true, false]);
    h.marks.restored.add("b");
    const undoDismiss = h.marks.applyLocal(["b"], "dismissed");
    undoDismiss();
    expect([h.marks.dismissed.has("b"), h.marks.restored.has("b")]).toEqual([false, true]);
  });
});

describe("FeedMarks.ensureLoaded", () => {
  it("does not take a read begun before a switch away and back as the answer for the chat it came back to", async () => {
    const reads = [];
    setFeedApi({
      load: () => new Promise((resolve) => { reads.push(resolve); }),
    });
    const h = host("a");
    h.marks.ensureLoaded();
    expect(reads).toHaveLength(1);
    h.sid = "b";
    h.marks.ensureLoaded();
    h.sid = "a";
    h.marks.ensureLoaded();
    // The first read of "a" belongs to the view that was reset: a new one must start, and the old answer is ignored.
    expect(reads).toHaveLength(3);
    reads[0]({ dismissed: { stale: 1 }, restored: {} });
    await Promise.resolve();
    await Promise.resolve();
    expect(h.marks.dismissed.has("stale")).toBe(false);
    expect(h.marks.ready()).toBe(false);
    reads[2]({ dismissed: { fresh: 1 }, restored: {} });
    await Promise.resolve();
    await Promise.resolve();
    expect(h.marks.dismissed.has("fresh")).toBe(true);
    expect(h.marks.ready()).toBe(true);
    h.marks.dispose();
  });
});

describe("FeedMarks.sync", () => {
  it("sends the next write only after the one before it was answered, so the daemon applies a restore's two writes in order", async () => {
    const calls = [];
    const release = [];
    const gate = (name) => () => new Promise((resolve) => {
      calls.push(name);
      release.push(() => resolve({ dismissed: {}, restored: {} }));
    });
    setFeedApi({ mark: gate("mark"), unclear: gate("unclear") });
    const h = host("s");
    h.marks.restoreMarks(["a"]);
    h.marks.liftGone(["t"]);
    await Promise.resolve();
    await Promise.resolve();
    expect(calls).toEqual(["mark"]);
    release[0]();
    await new Promise((r) => setTimeout(r, 0));
    expect(calls).toEqual(["mark", "unclear"]);
    release[1]();
    h.marks.dispose();
  });

  it("goes on with the next write after one failed", async () => {
    const calls = [];
    setFeedApi({
      mark: () => { calls.push("mark"); return Promise.reject(new Error("down")); },
      unclear: () => { calls.push("unclear"); return Promise.resolve({ dismissed: {}, restored: {} }); },
    });
    const h = host("s");
    h.marks.restoreMarks(["a"]);
    h.marks.liftGone(["t"]);
    await new Promise((r) => setTimeout(r, 20));
    expect(calls).toEqual(["mark", "unclear"]);
    h.marks.dispose();
  });
});
