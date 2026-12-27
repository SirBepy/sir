// A chat's cached events grow with every live event it receives, so a reopen
// of a busy chat once replayed all of them (1,643 events, 9.7s and 27.9s on
// 2026-12-27). An open draws only the newest page; the rest is drawn on
// scroll-up from the cache, with no history read.

import { describe, it, expect, beforeEach, vi } from "vitest";
import { JSDOM } from "jsdom";
import { userEvent, assistantEvent } from "./helpers/chat-events.mjs";
import { makeInvokeRouter } from "./helpers/invoke-router.mjs";

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock("../src/shared/ipc.ts", () => ({ invoke: invokeMock }));

let invokeRouter;

beforeEach(() => {
  invokeMock.mockReset();
  invokeRouter = makeInvokeRouter(invokeMock);
  const dom = new JSDOM("<!doctype html><html><body></body></html>");
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.HTMLElement = dom.window.HTMLElement;
  globalThis.Node = dom.window.Node;
  globalThis.IntersectionObserver = class {
    observe() {}
    disconnect() {}
    unobserve() {}
  };
  globalThis.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
  // The desktop webview: no chain cap button on the first pages.
  globalThis.window.__TAURI__ = {};
});

if (!globalThis.window) globalThis.window = {};

const { ChatRenderer } = await import("../src/shared/chat/chat-renderer.ts");
const { splitNewestPage, OPEN_WINDOW_EVENTS } = await import("../src/shared/chat/chat-open-window.ts");

/** `turns` turns of one user message and one reply: 2 events and 2 rows each. */
function turns(n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    out.push(userEvent(`q-${i}`, 1000 + i * 10));
    out.push(assistantEvent(`a-${i}`, 1000 + i * 10 + 1));
  }
  return out;
}

const pageReads = () => invokeMock.mock.calls.filter(([cmd]) => cmd === "load_history_page").length;
const texts = (r) => r.messages.map((m) => m.text ?? m.content?.[0]?.text);

describe("a reopen draws only the newest page of the cached events", () => {
  it("draws the newest page on open and on reopen, and scroll-up draws the rest from the cache", async () => {
    // 450 cached events: what a busy main chat collects while it is away.
    invokeRouter.queueOnce("load_history_page", { events: turns(225), oldest_seq: 0, newest_seq: 1, has_more: false });
    const container = document.createElement("div");
    document.body.appendChild(container);
    const renderer = new ChatRenderer(container);
    await renderer.attach("sess-open-window");
    await renderer.loadFromStore();
    expect(renderer.messages.length).toBeLessThanOrEqual(OPEN_WINDOW_EVENTS);
    expect(texts(renderer).at(-1)).toBe("a-224");

    // The reopen: a cache hit, the path that redrew every kept event.
    await renderer.attach("sess-open-window");
    await renderer.loadFromStore();
    expect(pageReads()).toBe(1);
    expect(renderer.messages.length).toBeLessThanOrEqual(OPEN_WINDOW_EVENTS);
    expect(texts(renderer)[0]).toMatch(/^q-/);
    expect(container.querySelector(".chat-top-sentinel"), "older rows are reachable").not.toBeNull();

    // Scroll-up draws the held events, oldest last, without reading a page.
    await renderer.fetchOlder();
    await renderer.fetchOlder();
    await renderer.fetchOlder();
    expect(renderer.messages.length).toBe(450);
    expect(texts(renderer)[0]).toBe("q-0");
    expect(texts(renderer).at(-1)).toBe("a-224");
    expect(pageReads()).toBe(1);
    expect(container.querySelector(".chat-top-sentinel"), "nothing older is left").toBeNull();

    // A reload of the open chat (a resync, a failed send, a late sub card) keeps
    // the rows scrolled in rather than falling back to the newest page.
    await renderer.loadFromStore();
    expect(renderer.messages.length).toBe(450);
    expect(texts(renderer)[0]).toBe("q-0");
    expect(renderer.olderHeld).toHaveLength(0);
  });

  it("reads an older page only once the held events are all drawn", async () => {
    invokeRouter.queueOnce("load_history_page", { events: turns(150), oldest_seq: 50, newest_seq: 60, has_more: true });
    invokeRouter.queueOnce("load_history_page", {
      events: [userEvent("older-q", 1), assistantEvent("older-a", 2)],
      oldest_seq: 0,
      newest_seq: 49,
      has_more: false,
    });
    const container = document.createElement("div");
    document.body.appendChild(container);
    const renderer = new ChatRenderer(container);
    await renderer.attach("sess-open-window-older");
    await renderer.loadFromStore();
    expect(renderer.messages.length).toBeLessThanOrEqual(OPEN_WINDOW_EVENTS);
    await renderer.fetchOlder();
    expect(renderer.messages.length).toBe(300);
    expect(pageReads()).toBe(1);
    await renderer.fetchOlder();
    expect(pageReads()).toBe(2);
    expect(texts(renderer).slice(0, 2)).toEqual(["older-q", "older-a"]);
  });

  it("a reload draws the same rows after the image fill read an older page ahead of the held ones", async () => {
    invokeRouter.queueOnce("load_history_page", { events: turns(150), oldest_seq: 50, newest_seq: 60, has_more: true });
    invokeRouter.queueOnce("load_history_page", {
      events: [userEvent("older-q", 1), assistantEvent("older-a", 2)],
      oldest_seq: 0,
      newest_seq: 49,
      has_more: false,
    });
    const { sessionEvents } = await import("../src/shared/chat/event-store.ts");
    const container = document.createElement("div");
    document.body.appendChild(container);
    const renderer = new ChatRenderer(container);
    await renderer.attach("sess-open-window-fill");
    await renderer.loadFromStore();
    const before = texts(renderer);
    // What startBackgroundImageFill does once it has used the held events.
    await sessionEvents.loadOlder("sess-open-window-fill");
    await renderer.loadFromStore();
    expect(texts(renderer)).toEqual(before);
    // The fill's page joins the held events, so scroll-up still draws it.
    expect(renderer.olderHeld).toHaveLength(102);
  });

  it("a reload after an empty first load still draws only the newest page", async () => {
    // No page on the first read (the transcript not written yet): the store
    // reads again on the next load.
    invokeRouter.queueOnce("load_history_page", undefined);
    invokeRouter.queueOnce("load_history_page", { events: turns(225), oldest_seq: 0, newest_seq: 1, has_more: false });
    const container = document.createElement("div");
    document.body.appendChild(container);
    const renderer = new ChatRenderer(container);
    await renderer.attach("sess-open-window-empty-first");
    await renderer.loadFromStore();
    expect(renderer.messages).toHaveLength(0);
    await renderer.loadFromStore();
    expect(pageReads()).toBe(2);
    expect(renderer.messages.length).toBeGreaterThan(0);
    expect(renderer.messages.length).toBeLessThanOrEqual(OPEN_WINDOW_EVENTS);
    expect(texts(renderer).at(-1)).toBe("a-224");
  });

  it("a reload with nothing held never draws the pages the image fill read", async () => {
    invokeRouter.queueOnce("load_history_page", { events: turns(50), oldest_seq: 50, newest_seq: 60, has_more: true });
    invokeRouter.queueOnce("load_history_page", { events: turns(300), oldest_seq: 0, newest_seq: 49, has_more: false });
    const { sessionEvents } = await import("../src/shared/chat/event-store.ts");
    const container = document.createElement("div");
    document.body.appendChild(container);
    const renderer = new ChatRenderer(container);
    await renderer.attach("sess-open-window-fill-none-held");
    await renderer.loadFromStore();
    expect(renderer.olderHeld).toHaveLength(0);
    const before = texts(renderer);
    await sessionEvents.loadOlder("sess-open-window-fill-none-held");
    await renderer.loadFromStore();
    expect(texts(renderer)).toEqual(before);
    expect(renderer.olderHeld).toHaveLength(600);
  });
});

describe("the totals a reopen shows cover every cached event", () => {
  const usage = (ts) => ({
    type: "turn_usage", input_tokens: 10, output_tokens: 2, cache_creation_input_tokens: 0, cache_read_input_tokens: 0,
    total_cost_usd: 0.5, duration_ms: 0, has_thinking: false, model: "claude-opus-5-5", timestamp: ts,
  });
  /** `n` turns of a user message, a reply and its usage line. */
  function paidTurns(n) {
    const out = [];
    for (let i = 0; i < n; i++) {
      out.push(userEvent(`q-${i}`, 1000 + i * 10));
      out.push(assistantEvent(`a-${i}`, 1000 + i * 10 + 1));
      out.push(usage(1000 + i * 10 + 2));
    }
    return out;
  }

  it("counts the cost and turns of the held events, once, across a reload", async () => {
    invokeRouter.queueOnce("load_history_page", { events: paidTurns(150), oldest_seq: 0, newest_seq: 1, has_more: false });
    const container = document.createElement("div");
    document.body.appendChild(container);
    const renderer = new ChatRenderer(container);
    await renderer.attach("sess-open-window-totals");
    await renderer.loadFromStore();
    expect(renderer.olderHeld.length).toBeGreaterThan(0);
    expect(renderer.getMeta().totalCostUsd).toBe(75);
    expect(renderer.getMeta().model).toBe("claude-opus-5-5");
    expect(renderer.cumulativeUsage.turns).toBe(150);
    expect(renderer.cumulativeUsage.output).toBe(300);
    // A reload of the same cached events (a resync, a late sub card) counts each line once.
    await renderer.loadFromStore();
    expect(renderer.getMeta().totalCostUsd).toBe(75);
    expect(renderer.cumulativeUsage.turns).toBe(150);
  });
});

describe("the bulk load's yield", () => {
  it("goes to the back of the task queue at least every 100ms, so timers run and a frame paints", async () => {
    const { yieldToMain } = await import("../src/shared/chat/chat-event-bulk-load.ts");
    const schedYield = vi.fn(() => Promise.resolve());
    const hadScheduler = "scheduler" in globalThis;
    const prevScheduler = globalThis.scheduler;
    globalThis.scheduler = { yield: schedYield };
    const timeout = vi.spyOn(globalThis, "setTimeout");
    const now = vi.spyOn(performance, "now");
    try {
      now.mockReturnValue(1e12);
      await yieldToMain();
      expect(timeout).toHaveBeenCalledTimes(1);
      now.mockReturnValue(1e12 + 50);
      await yieldToMain();
      expect(schedYield).toHaveBeenCalledTimes(1);
      expect(timeout).toHaveBeenCalledTimes(1);
      now.mockReturnValue(1e12 + 150);
      await yieldToMain();
      expect(timeout).toHaveBeenCalledTimes(2);
    } finally {
      now.mockRestore();
      timeout.mockRestore();
      if (hadScheduler) globalThis.scheduler = prevScheduler;
      else delete globalThis.scheduler;
    }
  });
});

describe("splitNewestPage", () => {
  it("keeps a short list whole", () => {
    const evs = turns(10);
    expect(splitNewestPage(evs)).toEqual({ older: [], newest: evs });
  });

  it("cuts on a turn's opening user message", () => {
    const evs = turns(150);
    const { older, newest } = splitNewestPage(evs);
    expect(older.length + newest.length).toBe(300);
    expect(newest[0].type).toBe("user_message");
    expect(newest.length).toBeLessThanOrEqual(OPEN_WINDOW_EVENTS);
  });

  it("falls back to an assistant message when no user message is near the cut", () => {
    const evs = [userEvent("q", 1)];
    for (let i = 0; i < 400; i++) evs.push(assistantEvent(`a-${i}`, 2 + i));
    const { newest } = splitNewestPage(evs);
    expect(newest.length).toBe(OPEN_WINDOW_EVENTS);
    expect(newest[0].type).toBe("assistant_message");
  });

  it("still draws at least half a page when the tail has no message to cut on", () => {
    const evs = [userEvent("q", 1)];
    for (let i = 0; i < 400; i++) evs.push({ type: "tool_use", id: `t-${i}`, tool_name: "Bash", input: {}, timestamp: 2 + i });
    evs.push(assistantEvent("done", 500));
    const { newest } = splitNewestPage(evs);
    expect(newest.length).toBeGreaterThanOrEqual(OPEN_WINDOW_EVENTS / 2);
  });
});
