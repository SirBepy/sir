// Joe, 2026-12-29: a turn that typed text, called tools, typed more text drew the
// FIRST text twice (above and below the tool's card). The runner streams each text
// block as deltas and only the LAST block gets a finalized copy (the `result` line);
// the transcript watcher then delivers every block as a finalized message. A block
// that a later block superseded left no sig behind, so its watcher copy drew a
// second bubble after the tool cards.

import { describe, it, expect, beforeEach, vi } from "vitest";
import { JSDOM } from "jsdom";
import { assistantEvent, deltaEvent, toolUseEvent, finalEvent, userEvent, makeBus } from "./helpers/chat-events.mjs";

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock("../src/shared/ipc.ts", () => ({ invoke: invokeMock }));

if (!globalThis.window) globalThis.window = {};

const { ChatRenderer } = await import("../src/shared/chat/chat-renderer.ts");
const { sessionEvents } = await import("../src/shared/chat/event-store.ts");

beforeEach(() => {
  invokeMock.mockReset();
  const dom = new JSDOM("<!doctype html><html><body></body></html>");
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.HTMLElement = dom.window.HTMLElement;
  globalThis.Node = dom.window.Node;
  globalThis.IntersectionObserver = class { observe() {} disconnect() {} unobserve() {} };
  globalThis.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
});

const FIRST = "Yes, for what this ticket asks it is a front-end-only job, nothing in the api needs to change.";
const SECOND = "Yes, the ticket only needs front-end work: the partner handles its own signup.";

async function openChat() {
  const sid = `sess-multi-${Math.random()}`;
  const bus = makeBus();
  globalThis.window.__TAURI__ = bus;
  invokeMock.mockResolvedValue({ events: [], oldest_seq: 0, newest_seq: 0, has_more: false });
  const container = document.createElement("div");
  document.body.appendChild(container);
  const r = new ChatRenderer(container);
  await r.attach(sid);
  await r.loadFromStore();
  await sessionEvents.ensureWatchListener(sid);
  sessionEvents.pushSynthetic(sid, userEvent("is it just a link?", Date.now()));
  return { sid, bus, r };
}

const texts = (r) => r.messages.filter((m) => m.kind === "assistant").map((m) => m.content.map((b) => b.text ?? "").join(""));

describe("a turn with several text blocks draws each once", () => {
  it("the watcher's copy of an earlier streamed block adds no second bubble", async () => {
    const { sid, bus, r } = await openChat();
    const run = (ev) => bus.emit(`chat:${sid}`, ev);
    const watch = (ev) => bus.emit(`chat-watch:${sid}`, ev);

    run(deltaEvent(FIRST.slice(0, 40), 1, 1));
    run(deltaEvent(FIRST.slice(40), 1, 2));
    run(toolUseEvent("mcp__cc_conductor__write_draft", { action: "revise", id: "x", body: "b" }, "tu-1"));
    // The next text block supersedes the first one's stream.
    run(deltaEvent(SECOND, 2, 1));
    // The transcript tail delivers the first block's finalized line late.
    watch(assistantEvent(FIRST, 0));
    run(finalEvent(SECOND, 0));
    watch(assistantEvent(SECOND, 0));

    expect(texts(r)).toEqual([FIRST, SECOND]);
  });
});

describe("a typed bubble that closed early is completed in place", () => {
  const FULL = "No change since the last answer: the updated draft for Peter is still in Drafts.";

  it("the finalized text after a turn boundary replaces the partial, never sits beside it", async () => {
    const { sid, bus, r } = await openChat();
    const run = (ev) => bus.emit(`chat:${sid}`, ev);

    run(deltaEvent("No change", 1, 1));
    // The transcript's usage row for the PREVIOUS assistant line lands mid-stream
    // and closes the open bubble, as a turn end does.
    bus.emit(`chat-watch:${sid}`, {
      type: "turn_usage", input_tokens: 10, output_tokens: 2, cache_creation_input_tokens: 0, cache_read_input_tokens: 0,
      total_cost_usd: 0, duration_ms: 1, has_thinking: false, model: "m", awaiting: null, autopilot_changed: null,
    });
    run(finalEvent(FULL, 0));

    expect(texts(r)).toEqual([FULL]);
  });

  it("two separate messages with the same words stay two", async () => {
    const { sid, bus, r } = await openChat();
    const run = (ev) => bus.emit(`chat:${sid}`, ev);

    run(deltaEvent("Done.", 1, 1));
    run(toolUseEvent("Read", { file_path: "a" }, "tu-9"));
    run(deltaEvent("Done.", 2, 1));
    run(finalEvent("Done.", 0));

    expect(texts(r)).toEqual(["Done.", "Done."]);
  });
});
