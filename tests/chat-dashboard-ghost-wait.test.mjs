// @vitest-environment jsdom
// asserts: src/views/sessions/chat-dashboard/question-liveness.ts, src/views/sessions/chat-dashboard/question-answered.ts, src/views/sessions/chat-dashboard/chat-dashboard.ts, src/shared/chat/dashboard/dashboard-model.ts
//
// pc-1962 (Joe, 2026-12-10): "Waiting on your answer · asked 04:55 pm" and a red chat, but no
// card to open; a refresh cleared both. The question was answered six seconds after it was
// asked, while the turn still ran, so its answer reached Claude through the CLI's own queue.
// The transcript row stayed "open" though every show path refuses to bring the card back
// (answered-gate.ts). The dashboard must ask the same question: a card a click would refuse is
// never "waiting on you".

import { describe, it, expect, beforeEach } from "vitest";
import "./helpers/stop-global-stream.mjs";
import { userEvent, toolUseEvent } from "./helpers/chat-events.mjs";

const { ChatRenderer } = await import("../src/shared/chat/chat-renderer.ts");
const { resetTransportForTests } = await import("../src/shared/transport.ts");
const { deriveDashboard } = await import("../src/shared/chat/dashboard/dashboard-model.ts");
const { QuestionLiveness } = await import("../src/views/sessions/chat-dashboard/question-liveness.ts");
const { cardAlreadyAnswered } = await import("../src/views/sessions/chat-dashboard/question-answered.ts");
const { markPendingPromptAnswered, unsettleQuestion } = await import("../src/views/sessions/permission-modal/gating.ts");
const { sessionEvents } = await import("../src/shared/chat/event-store.ts");
const { auqAnswerSentinel, AUQ_SKIPPED_TEXT } = await import("../src/shared/chat/chat-transforms.ts");
const { idleLine } = await import("../src/views/sessions/chat-dashboard/plan-card.ts");

const ASK = "mcp__cc_conductor__ask_user_question";
const ACK = '{"acknowledged":true,"note":"the card is now waiting for their answer."}';

beforeEach(() => {
  document.body.innerHTML = "";
  globalThis.window.__TAURI__ = undefined;
  resetTransportForTests();
});

/** A chat whose newest row is an ask Claude made, as its stream delivers it: the call, then the receipt. */
function chatWithAsk(id) {
  const r = new ChatRenderer(document.body.appendChild(document.createElement("div")));
  r.handleEvent(userEvent("go"));
  r.handleEvent(toolUseEvent(ASK, { questions: [{ question: "Fix them?", options: [{ label: "Yes" }] }] }, id));
  r.handleEvent({ type: "tool_result", tool_use_id: id, output: { type: "text", text: ACK }, is_error: false, timestamp: 0 });
  return r;
}

function liveness(over = {}) {
  return new QuestionLiveness({ sessionId: () => null, mirrored: () => false, settle: async () => {}, changed: () => {}, onScreenId: () => null, ...over });
}

const statusOf = (rows) => {
  const d = deriveDashboard({ messages: rows, plans: [] });
  return [...d.left, ...d.right].find((z) => z.id === "plan").state.status;
};

describe("a card whose answer already left this window is not waiting on Joe", () => {
  it("reads an answered card as skipped, so the banner says idle", () => {
    const r = chatWithAsk("q1");
    expect(r.messages.some((m) => m.kind === "question" && m.text === undefined)).toBe(true);
    const rows = liveness({ answered: (id) => id === "q1" }).apply(r.messages, AUQ_SKIPPED_TEXT);
    const status = statusOf(rows);
    expect(status.kind).toBe("idle");
    expect(idleLine(status, null)).not.toMatch(/Waiting on your answer/);
  });

  it("still waits for a card nobody answered (pc-0897, pc-1485)", () => {
    const r = chatWithAsk("q1");
    const rows = liveness({ answered: (id) => id === "other" }).apply(r.messages, AUQ_SKIPPED_TEXT);
    expect(statusOf(rows).kind).toBe("wait");
    expect(statusOf(liveness().apply(r.messages, AUQ_SKIPPED_TEXT)).kind).toBe("wait");
  });

  it("brings the card back when the answer is taken back", () => {
    const r = chatWithAsk("q1");
    let answered = true;
    const l = liveness({ answered: () => answered });
    expect(statusOf(l.apply(r.messages, AUQ_SKIPPED_TEXT)).kind).toBe("idle");
    answered = false;
    expect(statusOf(l.apply(r.messages, AUQ_SKIPPED_TEXT)).kind).toBe("wait");
  });

  it("by default asks answered-gate's own sources: a card this window settled, then taken back", () => {
    const r = chatWithAsk("q-default");
    const l = liveness({ sessionId: () => "s-default" });
    expect(statusOf(l.apply(r.messages, AUQ_SKIPPED_TEXT)).kind).toBe("wait");
    markPendingPromptAnswered("s-default", "q-default");
    expect(statusOf(l.apply(r.messages, AUQ_SKIPPED_TEXT)).kind).toBe("idle");
    unsettleQuestion("q-default");
    expect(statusOf(l.apply(r.messages, AUQ_SKIPPED_TEXT)).kind).toBe("wait");
  });

  it("never reads the card on screen as answered", () => {
    const r = chatWithAsk("q1");
    const rows = liveness({ answered: () => true, onScreenId: () => "q1" }).apply(r.messages, AUQ_SKIPPED_TEXT);
    expect(statusOf(rows).kind).toBe("wait");
  });
});

describe("cardAlreadyAnswered uses the sources the click path does", () => {
  it("is true once this window settled the card, false after the take-back", () => {
    expect(cardAlreadyAnswered("s-ghost", "q-settled")).toBe(false);
    markPendingPromptAnswered("s-ghost", "q-settled");
    expect(cardAlreadyAnswered("s-ghost", "q-settled")).toBe(true);
    unsettleQuestion("q-settled");
    expect(cardAlreadyAnswered("s-ghost", "q-settled")).toBe(false);
  });

  it("is true when the loaded transcript carries the answer naming the card", async () => {
    const sid = "s-ghost-transcript";
    const r = new ChatRenderer(document.body.appendChild(document.createElement("div")));
    await r.attach(sid);
    expect(cardAlreadyAnswered(sid, "q-t")).toBe(false);
    sessionEvents.pushSynthetic(sid, { type: "user_message", content: [{ type: "text", text: `${auqAnswerSentinel("q-t")}User answered the question(s):\nQ: Fix them?\nA: Yes` }], timestamp: BigInt(1) });
    expect(cardAlreadyAnswered(sid, "q-t")).toBe(true);
    expect(cardAlreadyAnswered(sid, "q-other")).toBe(false);
  });
});
