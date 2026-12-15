// @vitest-environment jsdom
// asserts: src/views/sessions/chat-dashboard/chat-card.ts, src/views/sessions/chat-dashboard/chat-card-transcript.ts, src/views/sessions/transcript-watch.ts

// The chat card's reads: a failed re-read is not stored as current, a later question on the same
// step is re-read again, and the Chat view's failed attach or watch is tried again.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

vi.mock("../src/views/sessions/chat-dashboard/sub-composer.ts", () => ({
  mountSubComposer: () => ({ destroy: () => {}, refreshOfflineState: () => {}, isDraftEmpty: () => true }),
}));

if (!globalThis.CSS) globalThis.CSS = { escape: (v) => String(v).replace(/[^a-zA-Z0-9_-]/g, "\\$&") };

let calls;
let questionReads;
let ChatCard;
const cards = [];

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  document.body.innerHTML = "";
  calls = [];
  questionReads = [];
  globalThis.window.__TAURI__ = {
    core: {
      invoke: async (cmd, args) => {
        calls.push([cmd, args]);
        if (cmd === "list_chat_questions") {
          const next = questionReads.shift();
          if (next instanceof Error) throw next;
          return { questions: next ?? [] };
        }
        if (cmd === "list_session_images") return { images: [] };
        if (cmd === "load_history_page") return { events: [], oldest_seq: 0, newest_seq: 0, has_more: false };
        if (cmd === "watch_session_transcript" && globalThis.__watchFails > 0) {
          globalThis.__watchFails--;
          throw new Error("watch down");
        }
        return null;
      },
    },
    event: { listen: async () => () => {} },
  };
  (await import("../src/shared/transport.ts")).resetTransportForTests();
  ({ ChatCard } = await import("../src/views/sessions/chat-dashboard/chat-card.ts"));
});

afterEach(() => {
  for (const c of cards.splice(0)) c.dispose();
  vi.useRealTimers();
  globalThis.__watchFails = 0;
});

const item = (progress) => ({
  id: "a", name: "pc-9 a", kind: "working", closing: false, model: "claude-sonnet-5-5", effort: "high", progress,
  startedAt: "2026-12-04T10:01:00.000Z", finishedAt: null, ring: null, hover: null, steps: [{ text: "Step", status: "active" }],
});
const chatOf = (progress, state) => ({
  id: "a", name: "pc-9 a", kind: "build", state, why: "", steps: [{ text: "Step", status: "active" }],
  startedAt: 1, finishedAt: null, item: item(progress), verdict: null, gone: false,
});

function mount(instance) {
  const root = document.createElement("div");
  root.innerHTML = `<div class="pf-hd"></div><div class="pf-in"></div><div class="pf-foot"></div>`;
  document.body.appendChild(root);
  const card = new ChatCard({
    cwd: () => null, instance: () => instance, previews: () => [], openChat: () => {}, answer: () => {}, correct: () => {},
  });
  cards.push(card);
  return { card, root };
}
const qReads = () => calls.filter(([c]) => c === "list_chat_questions").length;
const OPEN = { state: "open", id: "q1", header: "", question: "Q?", options: [] };

describe("a failed re-read", () => {
  it("is not stored as the read of the new state", async () => {
    const { card, root } = mount(undefined);
    card.show(root, chatOf("p1", "working"));
    await vi.advanceTimersByTimeAsync(10);
    expect(qReads()).toBe(1);
    // The chat moves on: the re-read fails, so what is shown is still the old read.
    questionReads.push(new Error("link down"));
    card.show(root, chatOf("p2", "working"));
    await vi.advanceTimersByTimeAsync(10);
    expect(qReads()).toBe(2);
    // Past the retry gap the next draw reads again: the failure was not kept under p2's signature.
    await vi.advanceTimersByTimeAsync(6_000);
    card.show(root, chatOf("p2", "working"));
    await vi.advanceTimersByTimeAsync(10);
    expect(qReads()).toBe(3);
  });
});

describe("an asking chat that lists no open question", () => {
  it("is re-read for a later question on the same step too", async () => {
    const { card, root } = mount(undefined);
    card.show(root, chatOf("p1", "asking"));
    await vi.advanceTimersByTimeAsync(10);
    // Three re-reads, then it is left.
    await vi.advanceTimersByTimeAsync(1_500 * 4);
    expect(qReads()).toBe(4);
    // It worked on, then asked again on the same step.
    card.show(root, chatOf("p1", "working"));
    await vi.advanceTimersByTimeAsync(10);
    const before = qReads();
    card.show(root, chatOf("p1", "asking"));
    await vi.advanceTimersByTimeAsync(10);
    await vi.advanceTimersByTimeAsync(1_500 * 4);
    expect(qReads() - before).toBeGreaterThanOrEqual(3);
  });
});

describe("the Chat view's transcript", () => {
  const sess = { session_id: "a", cwd: "/p", kind: "chat" };

  it("tries a failed watch again on a later draw", async () => {
    globalThis.__watchFails = 1;
    const { CardTranscript } = await import("../src/views/sessions/chat-dashboard/chat-card-transcript.ts");
    const box = document.createElement("div");
    document.body.appendChild(box);
    const t = new CardTranscript("a", box, { cwd: undefined, busy: false, instance: () => sess, finished: () => false, answer: () => {} });
    await vi.advanceTimersByTimeAsync(50);
    const watches = () => calls.filter(([c]) => c === "watch_session_transcript").length;
    expect(watches()).toBe(1);
    await vi.advanceTimersByTimeAsync(6_000);
    t.refresh();
    await vi.advanceTimersByTimeAsync(50);
    expect(watches()).toBe(2);
    t.destroy();
  });
});
