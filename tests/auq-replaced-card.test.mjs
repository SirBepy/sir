// @vitest-environment jsdom
// asserts: src/shared/chat/chat-question-card.ts, src/shared/chat/chat-pagination.ts
//
// A reworded ask ("I don't get this" on a card) names the card it takes down in
// its `replaces` input. The daemon drops the old prompt, but the old card's own
// transcript row never got an answer or a Skip, so it read "open" for good: the
// Plan card listed each replaced card as a missed question, and Joe had to open
// every one just to skip it (2026-12-29, sc-57137 EarnIn: two stale lines under
// the one card he had answered).

import { describe, it, expect, beforeEach, vi } from "vitest";
import { JSDOM } from "jsdom";
import { userEvent, toolUseEvent } from "./helpers/chat-events.mjs";
import { makeInvokeRouter } from "./helpers/invoke-router.mjs";

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock("../src/shared/ipc.ts", () => ({ invoke: invokeMock }));

if (!globalThis.window) globalThis.window = {};

const { ChatRenderer } = await import("../src/shared/chat/chat-renderer.ts");

const ASK_TOOL = "mcp__cc_conductor__ask_user_question";
const ACK_TEXT = '{"acknowledged":true,"note":"the card is now waiting for their answer."}';
const REFUSED = "reply: states no finding. Nothing was shown to the user - fix the reply.";
const QUESTIONS = { questions: [{ question: "How should it behave?", header: "Behaviour" }] };
const reworded = (replaces) => ({ ...QUESTIONS, replaces });

beforeEach(() => {
  invokeMock.mockReset();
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
  globalThis.window.__TAURI__ = undefined;
});

function toolResult(id, text, isError, ts = 0) {
  return { type: "tool_result", tool_use_id: id, output: { type: "text", text }, is_error: isError, timestamp: ts };
}

function awaiting(container) {
  return [...container.querySelectorAll(".question-card-collapsible")].filter((c) => c.textContent.includes("awaiting answer")).length;
}

describe("a card a reworded ask replaces is settled", () => {
  it("live: the replaced card reads skipped and only the new card is open", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const r = new ChatRenderer(container);

    r.handleEvent(toolUseEvent(ASK_TOOL, QUESTIONS, "q1"));
    r.handleEvent(toolResult("q1", ACK_TEXT, false));
    r.handleEvent(toolUseEvent(ASK_TOOL, reworded("q1"), "q2"));
    r.handleEvent(toolResult("q2", ACK_TEXT, false));

    expect(r.messages.filter((m) => m.kind === "question" && m.text === undefined).map((m) => m.id)).toEqual(["q2"]);
    expect(awaiting(container)).toBe(1);
  });

  it("live: a chain of rewordings leaves only the last card open", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const r = new ChatRenderer(container);

    r.handleEvent(toolUseEvent(ASK_TOOL, QUESTIONS, "q1"));
    r.handleEvent(toolResult("q1", ACK_TEXT, false));
    r.handleEvent(toolUseEvent(ASK_TOOL, reworded("q1"), "q2"));
    r.handleEvent(toolResult("q2", ACK_TEXT, false));
    r.handleEvent(toolUseEvent(ASK_TOOL, reworded("q2"), "q3"));
    r.handleEvent(toolResult("q3", ACK_TEXT, false));

    expect(r.messages.filter((m) => m.kind === "question" && m.text === undefined).map((m) => m.id)).toEqual(["q3"]);
  });

  it("live: a rewording the daemon refused leaves the card it named open", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const r = new ChatRenderer(container);

    r.handleEvent(toolUseEvent(ASK_TOOL, QUESTIONS, "q1"));
    r.handleEvent(toolResult("q1", ACK_TEXT, false));
    r.handleEvent(toolUseEvent(ASK_TOOL, reworded("q1"), "q2"));
    r.handleEvent(toolResult("q2", REFUSED, true));

    expect(r.messages.filter((m) => m.kind === "question" && m.text === undefined).map((m) => m.id)).toEqual(["q1"]);
  });

  it("scrollback: a replaced card in an older page reads skipped", async () => {
    const router = makeInvokeRouter(invokeMock);
    router.queueOnce("load_history_page", { events: [userEvent("later", 2_000_000)], oldest_seq: 10, newest_seq: 12, has_more: true });
    router.queueOnce("load_history_page", {
      events: [
        userEvent("start", 1_000_000),
        toolUseEvent(ASK_TOOL, QUESTIONS, "q1", 1_000_100),
        toolResult("q1", ACK_TEXT, false, 1_000_150),
        toolUseEvent(ASK_TOOL, reworded("q1"), "q2", 1_000_200),
        toolResult("q2", ACK_TEXT, false, 1_000_250),
      ],
      oldest_seq: 1,
      newest_seq: 9,
      has_more: false,
    });

    const container = document.createElement("div");
    document.body.appendChild(container);
    const renderer = new ChatRenderer(container);
    await renderer.attach("sess-auq-replaced");
    await renderer.loadFromStore();
    await renderer.fetchOlder();

    expect(renderer.messages.filter((m) => m.kind === "question" && m.text === undefined).map((m) => m.id)).toEqual(["q2"]);
  });

  it("scrollback: a card replaced by a rewording on a newer page reads skipped", async () => {
    const router = makeInvokeRouter(invokeMock);
    router.queueOnce("load_history_page", {
      events: [
        toolUseEvent(ASK_TOOL, reworded("q1"), "q2", 2_000_200),
        toolResult("q2", ACK_TEXT, false, 2_000_250),
      ],
      oldest_seq: 10,
      newest_seq: 12,
      has_more: true,
    });
    router.queueOnce("load_history_page", {
      events: [
        userEvent("start", 1_000_000),
        toolUseEvent(ASK_TOOL, QUESTIONS, "q1", 1_000_100),
        toolResult("q1", ACK_TEXT, false, 1_000_150),
      ],
      oldest_seq: 1,
      newest_seq: 9,
      has_more: false,
    });

    const container = document.createElement("div");
    document.body.appendChild(container);
    const renderer = new ChatRenderer(container);
    await renderer.attach("sess-auq-replaced-across");
    await renderer.loadFromStore();
    await renderer.fetchOlder();

    expect(renderer.messages.filter((m) => m.kind === "question" && m.text === undefined).map((m) => m.id)).toEqual(["q2"]);
  });
});
