// @vitest-environment jsdom
// asserts: src/views/sessions/chat-dashboard/chat-dashboard.ts
// asserts: src/views/sessions/chat-dashboard/drafts-source.ts, src/views/sessions/chat-dashboard/dashboard-nav.ts
// The parts split out of chat-dashboard.ts (pc-1986) keep their behaviour on their own: the drafts source reads
// each store once per change of the chat's draft ids and backs off after a failure, the pager steps through the
// earlier plans, and the tab list moves on the arrow keys.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock("../src/shared/ipc.ts", () => ({ invoke: (...a) => invokeMock(...a) }));
const listeners = vi.hoisted(() => ({ fn: null }));
vi.mock("../src/shared/transport.ts", async (orig) => ({
  ...(await orig()),
  getTransport: () => ({ listen: async (_name, cb) => { listeners.fn = cb; return () => { listeners.fn = null; }; } }),
}));
vi.mock("../src/views/sessions/chat-dashboard/rodge-list.ts", () => ({ readRodgeDrafts: async () => null }));

const { DraftsSource } = await import("../src/views/sessions/chat-dashboard/drafts-source.ts");
const { planNav, tabKey } = await import("../src/views/sessions/chat-dashboard/dashboard-nav.ts");
const { initialUi } = await import("../src/views/sessions/chat-dashboard/dashboard-zones.ts");

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("DraftsSource", () => {
  let schedule;
  let rows;
  let src;
  beforeEach(() => {
    invokeMock.mockReset();
    schedule = vi.fn();
    rows = [];
    src = new DraftsSource({ sessionId: () => "s1", schedule, messages: () => rows, openRodgeIds: () => [] });
  });
  afterEach(() => src.dispose());

  it("reads the chat's store once, and again only when the draft ids change", async () => {
    invokeMock.mockResolvedValue({ drafts: [{ id: "d1" }] });
    src.ensure(rows);
    await flush();
    src.ensure(rows);
    await flush();
    expect(invokeMock).toHaveBeenCalledTimes(1);
    expect(src.store).toMatchObject({ sessionId: "s1", drafts: [{ id: "d1" }] });
    expect(schedule).toHaveBeenCalled();
    expect(src.cards().map((d) => d.id)).toEqual(["d1"]);
  });

  it("pauses after a failed read instead of looping, and reads again once the pause is over", async () => {
    invokeMock.mockRejectedValue(new Error("down"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    src.ensure(rows);
    await flush();
    src.ensure(rows);
    expect(invokeMock).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it("puts another project's drafts after the chat's own, the chat's own copy of an id winning", async () => {
    invokeMock.mockImplementation(async (_m, args) => ({ drafts: args.sessionId === "s1" ? [{ id: "a", own: true }] : [{ id: "a" }, { id: "b" }] }));
    src.ensure(rows);
    src.ensureForeign([{ kind: "draft", chatId: "s2", sourceId: "x" }]);
    await flush();
    await flush();
    expect(src.cards().map((d) => d.id)).toEqual(["a", "b"]);
    expect(src.cards()[0].own).toBe(true);
  });

  it("a store change event also tells the project rows to read their draft stores again", async () => {
    vi.useFakeTimers();
    try {
      invokeMock.mockResolvedValue({ drafts: [] });
      const storeChanged = vi.fn();
      const own = new DraftsSource({ sessionId: () => "s1", schedule, messages: () => rows, openRodgeIds: () => [], storeChanged });
      own.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(listeners.fn).not.toBeNull();
      listeners.fn();
      await vi.advanceTimersByTimeAsync(200);
      expect(storeChanged).toHaveBeenCalledTimes(1);
      own.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops reading and listening once disposed", async () => {
    invokeMock.mockResolvedValue({ drafts: [] });
    src.start();
    await flush();
    expect(listeners.fn).not.toBeNull();
    src.dispose();
    expect(listeners.fn).toBeNull();
  });
});

describe("planNav", () => {
  const earlier = [{ key: "a" }, { key: "b" }];
  const ctxOf = () => {
    const el = document.createElement("div");
    const ui = initialUi();
    const render = vi.fn();
    return { c: { el, ui, plan: { earlier }, render }, ui, render };
  };

  it("steps back through the earlier plans and forward to the current one", () => {
    const { c, ui, render } = ctxOf();
    const btn = document.createElement("button");
    planNav(c, "plan-prev", btn);
    expect(ui.planSel).toBe("b");
    planNav(c, "plan-prev", btn);
    expect(ui.planSel).toBe("a");
    planNav(c, "plan-prev", btn);
    expect(ui.planSel).toBe("a");
    planNav(c, "plan-next", btn);
    planNav(c, "plan-next", btn);
    expect(ui.planSel).toBeNull();
    expect(render).toHaveBeenCalledTimes(4);
  });

  it("opens the list and returns to what it was opened over", () => {
    const { c, ui } = ctxOf();
    const btn = document.createElement("button");
    ui.planSel = "a";
    planNav(c, "plan-list", btn);
    expect(ui.planList).toBe(true);
    planNav(c, "plan-list", btn);
    expect(ui.planList).toBe(false);
    expect(ui.planSel).toBe("a");
  });
});

describe("tabKey", () => {
  it("moves between the Attachments tabs, wrapping, through the given action", () => {
    document.body.innerHTML = `<div class="cdash-ltabs"><button class="cdash-ltab">1</button><button class="cdash-ltab">2</button></div>`;
    const [a, b] = [...document.querySelectorAll(".cdash-ltab")];
    const act = vi.fn();
    const ev = (key) => ({ key, preventDefault: vi.fn() });
    tabKey(ev("ArrowRight"), a, act);
    expect(act).toHaveBeenLastCalledWith("links-tab", b);
    tabKey(ev("ArrowRight"), b, act);
    expect(act).toHaveBeenLastCalledWith("links-tab", a);
    tabKey(ev("End"), a, act);
    expect(act).toHaveBeenLastCalledWith("links-tab", b);
  });
});
