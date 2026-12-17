// @vitest-environment jsdom
// asserts: src/shared/chat/dashboard/tiny-model.ts
// asserts: src/views/sessions/chat-dashboard/tiny-source.ts
// asserts: src/views/sessions/chat-dashboard/feed-yesno.ts
// The tiny yes/no's Feed side (PLAN-topic-cards.md round 12): which stored prompts become cards, what a card says, and
// when an answer is sent (after its undo window, and never if it was undone).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invokeMock = vi.fn();
vi.mock("../src/shared/ipc.ts", () => ({ invoke: (...a) => invokeMock(...a) }));
const toastMock = vi.fn(() => () => {});
vi.mock("../src/shared/toast.ts", () => ({ showToast: (...a) => toastMock(...a) }));

const { tinyCandidates, tinyPromptsOf, tinyAnswerWords } = await import("../src/shared/chat/dashboard/tiny-model.ts");
const { feedStateOf } = await import("../src/shared/chat/dashboard/topic-feed.ts");
const { TinySource, TINY_UNDO_MS } = await import("../src/views/sessions/chat-dashboard/tiny-source.ts");
const { yesNoHtml, tinyButtonAnswer } = await import("../src/views/sessions/chat-dashboard/feed-yesno.ts");

const prompt = (over = {}, payload = {}) => ({
  id: "q1", event: "question-requested",
  payload: { session_id: "chat-a", tiny: true, kind: "yes_no", questions: [{ question: "Ship the migration?" }], ...payload },
  ...over,
});

describe("tinyPromptsOf", () => {
  it("keeps only tiny question prompts of the shown chat", () => {
    const list = [
      prompt(),
      prompt({ id: "q2" }, { tiny: undefined }),
      prompt({ id: "q3" }, { session_id: "chat-b" }),
      prompt({ id: "q4", event: "permission-requested" }),
    ];
    expect(tinyPromptsOf(list, "chat-a", new Map(), 5).map((p) => p.id)).toEqual(["q1"]);
  });

  it("shows a hidden sub's card in the chat its display id names, answered through the asker", () => {
    const got = tinyPromptsOf([prompt({}, { session_id: "sub-1", display_session_id: "chat-a" })], "chat-a", new Map(), 5);
    expect(got).toHaveLength(1);
    expect(got[0].asker).toBe("sub-1");
  });

  it("keeps the first-seen time so a poll does not move the card", () => {
    expect(tinyPromptsOf([prompt()], "chat-a", new Map([["q1", 3]]), 99)[0].at).toBe(3);
  });

  it("skips a prompt with no question text", () => {
    expect(tinyPromptsOf([prompt({}, { questions: [{ question: "  " }] })], "chat-a", new Map(), 5)).toEqual([]);
  });
});

describe("tinyCandidates", () => {
  const open = [{ id: "q1", asker: "chat-a", question: "Ship the migration?", at: 10 }];

  it("an open question is its own card, titled by the question and asking Joe", () => {
    const [c] = tinyCandidates({ open, answered: [] }, "chat-a");
    expect(c.key).toBe("tiny:q1");
    expect(c.verdict).toBe("Ship the migration?");
    expect(c.topicKind).toBe("yes_no");
    expect(c.asks).toBe(true);
    expect(c.tiny).toEqual({ id: "q1", asker: "chat-a" });
    const cards = feedStateOf([c], undefined);
    expect(cards.live.map((r) => r.key)).toEqual(["tiny:q1"]);
    expect(cards.live[0].tiny?.id).toBe("q1");
    expect(cards.live[0].topicKind).toBe("yes_no");
  });

  it("a long question sits under a plain title", () => {
    const long = "x".repeat(90);
    const [c] = tinyCandidates({ open: [{ ...open[0], question: long }], answered: [] }, "chat-a");
    expect(c.verdict).toBe("Yes or no?");
    expect(c.text).toBe(long);
  });

  it("an answer overrides the open prompt and no longer asks Joe", () => {
    const [c, ...rest] = tinyCandidates({ open, answered: [{ ...open[0], answer: "Yes" }] }, "chat-a");
    expect(rest).toHaveLength(0);
    expect(c.asks).toBe(false);
    expect(c.tiny?.answer).toBe("Yes");
    expect(c.text).toContain("You answered: Yes");
  });

  it("an answered card stays after the daemon dropped the prompt", () => {
    expect(tinyCandidates({ open: [], answered: [{ ...open[0], answer: "No" }] }, "chat-a")).toHaveLength(1);
  });

  it("a sub's question names a subchat as its writer", () => {
    const [c] = tinyCandidates({ open: [{ ...open[0], asker: "sub-1" }], answered: [] }, "chat-a");
    expect(c.writer.own).toBe(false);
  });

  it("yes and no read as the buttons' words, a reply as typed", () => {
    expect([tinyAnswerWords(" YES "), tinyAnswerWords("no"), tinyAnswerWords("Maybe later")]).toEqual(["Yes", "No", "Maybe later"]);
  });
});

describe("TinySource sending", () => {
  const ref = { id: "q1", asker: "chat-a" };
  beforeEach(() => {
    vi.useFakeTimers();
    invokeMock.mockReset();
    toastMock.mockClear();
    invokeMock.mockImplementation(async (m) => (m === "respond_tiny_question" ? { ok: true, delivered: true } : []));
  });
  afterEach(() => vi.useRealTimers());
  const make = (unsent = vi.fn()) => ({ unsent, src: new TinySource({ sessionId: () => "chat-a", schedule: vi.fn(), unsent }) });
  const sent = () => invokeMock.mock.calls.filter((c) => c[0] === "respond_tiny_question");

  it("holds the answer through its undo window, then sends it to the asker", async () => {
    const { src } = make();
    src.answer(ref, "Ship?", "yes");
    await vi.advanceTimersByTimeAsync(TINY_UNDO_MS - 1);
    expect(sent()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(2);
    expect(sent()).toEqual([["respond_tiny_question", { id: "q1", sessionId: "chat-a", answer: "Yes" }]]);
  });

  it("an undone answer is never sent", async () => {
    const { src } = make();
    const held = src.answer(ref, "Ship?", "yes");
    expect(held.undo()).toBe(true);
    await vi.advanceTimersByTimeAsync(TINY_UNDO_MS * 2);
    expect(sent()).toHaveLength(0);
    expect(src.side().answered).toEqual([]);
  });

  it("an answer already sent cannot be undone", async () => {
    const { src } = make();
    const held = src.answer(ref, "Ship?", "no");
    await vi.advanceTimersByTimeAsync(TINY_UNDO_MS + 1);
    expect(held.undo()).toBe(false);
    expect(src.side().answered).toHaveLength(1);
  });

  it("an old undo cannot cancel a later answer to the same question", async () => {
    const { src } = make();
    src.ensure();
    const first = src.answer(ref, "Ship?", "yes");
    expect(first.undo()).toBe(true);
    const second = src.answer(ref, "Ship?", "no");
    expect(first.undo()).toBe(false);
    await vi.advanceTimersByTimeAsync(TINY_UNDO_MS + 1);
    expect(sent()).toHaveLength(1);
    expect(sent()[0][1].answer).toBe("No");
    expect(second.undo()).toBe(false);
  });

  it("an unset chat id for a moment does not flush a held answer", async () => {
    let sid = "chat-a";
    const src = new TinySource({ sessionId: () => sid, schedule: vi.fn(), unsent: vi.fn() });
    src.ensure();
    src.answer(ref, "Ship?", "yes");
    sid = null;
    src.ensure();
    await vi.advanceTimersByTimeAsync(10);
    expect(sent()).toHaveLength(0);
  });

  it("a failed send after the chat changed does not restore a card in the wrong chat", async () => {
    invokeMock.mockImplementation(async (m) => { if (m === "respond_tiny_question") throw new Error("link"); return []; });
    let sid = "chat-a";
    const unsent = vi.fn();
    const src = new TinySource({ sessionId: () => sid, schedule: vi.fn(), unsent });
    src.ensure();
    src.answer(ref, "Ship?", "yes");
    sid = "chat-b";
    src.ensure();
    await vi.advanceTimersByTimeAsync(10);
    expect(unsent).not.toHaveBeenCalled();
  });

  it("flush sends a waiting answer now", async () => {
    const { src } = make();
    src.answer(ref, "Ship?", "a typed reply");
    src.flush();
    await vi.advanceTimersByTimeAsync(0);
    expect(sent()[0][1].answer).toBe("a typed reply");
  });

  it("a failed link brings the question back", async () => {
    invokeMock.mockImplementation(async (m) => { if (m === "respond_tiny_question") throw new Error("link"); return []; });
    const { src, unsent } = make();
    src.answer(ref, "Ship?", "yes");
    await vi.advanceTimersByTimeAsync(TINY_UNDO_MS + 1);
    expect(unsent).toHaveBeenCalledWith("q1");
    expect(src.side().answered).toEqual([]);
  });

  it("a refusal keeps the card answered and says why", async () => {
    invokeMock.mockImplementation(async (m) => (m === "respond_tiny_question" ? { ok: false, error: "already answered" } : []));
    const { src, unsent } = make();
    src.answer(ref, "Ship?", "yes");
    await vi.advanceTimersByTimeAsync(TINY_UNDO_MS + 1);
    expect(unsent).not.toHaveBeenCalled();
    expect(toastMock.mock.calls[0][0]).toContain("already answered");
  });
});

// The brain's keep-or-drop cards (daemon/brain/cards.rs): a tiny card whose buttons are its own option labels.
describe("a tiny card with buttons of its own", () => {
  const choices = ["Keep it", "Make it a rule", "Drop it"];
  const brain = (over = {}) => prompt({ id: "b1" }, { tiny_choices: choices, questions: [{ question: "Keep this note?" }], ...over });

  it("reads the daemon's choices, and a malformed list as none", () => {
    expect(tinyPromptsOf([brain()], "chat-a", new Map(), 5)[0].choices).toEqual(choices);
    for (const bad of [[], "Keep it", ["Keep it", ""], ["a", "b", "c", "d", "e"], [1, 2]]) {
      expect(tinyPromptsOf([brain({ tiny_choices: bad })], "chat-a", new Map(), 5)[0].choices).toBeUndefined();
    }
  });

  it("carries the choices to the card and keeps a long question under its own plain title", () => {
    const open = [{ id: "b1", asker: "chat-a", question: "x".repeat(90), choices, at: 1 }];
    const [c] = tinyCandidates({ open, answered: [] }, "chat-a");
    expect(c.tiny).toEqual({ id: "b1", asker: "chat-a", choices });
    expect(c.verdict).toBe("Your call");
  });

  it("draws one button per choice, the first filled, and no reply box", () => {
    const html = yesNoHtml({ tiny: { id: "b1", asker: "chat-a", choices }, reason: null, verdict: "Keep this note?" });
    const host = document.createElement("div");
    host.innerHTML = html;
    const buttons = [...host.querySelectorAll(".fd-yn-b")];
    expect(buttons.map((b) => b.textContent)).toEqual(choices);
    expect(buttons.map((b) => b.classList.contains("is-yes"))).toEqual([true, false, false]);
    expect(host.querySelector(".fd-yn-reply")).toBeNull();
    expect(tinyButtonAnswer(buttons[1])).toBe("Make it a rule");
  });

  it("a label is escaped, and a plain yes/no card draws Yes and No with no reply field of its own", () => {
    const html = yesNoHtml({ tiny: { id: "b1", asker: "chat-a", choices: ['<b>"x"</b>'] }, reason: null, verdict: "Q" });
    const host = document.createElement("div");
    host.innerHTML = html;
    expect(host.querySelector("b")).toBeNull();
    expect(host.querySelector(".fd-yn-b").textContent).toBe('<b>"x"</b>');
    const plain = document.createElement("div");
    plain.innerHTML = yesNoHtml({ tiny: { id: "q1", asker: "chat-a" }, reason: null, verdict: "Q" });
    expect([...plain.querySelectorAll(".fd-yn-b")].map((b) => tinyButtonAnswer(b))).toEqual(["yes", "no"]);
    expect(plain.querySelector(".fd-yn-reply, .fd-yn-in, .fd-yn-send")).toBeNull();
  });

  it("an answer is sent as the label, as written", async () => {
    vi.useFakeTimers();
    invokeMock.mockReset();
    invokeMock.mockImplementation(async (m) => (m === "respond_tiny_question" ? { ok: true, delivered: true } : []));
    const src = new TinySource({ sessionId: () => "chat-a", schedule: vi.fn(), unsent: vi.fn() });
    src.answer({ id: "b1", asker: "chat-a", choices }, "Keep this note?", "Make it a rule");
    await vi.advanceTimersByTimeAsync(TINY_UNDO_MS + 1);
    expect(invokeMock.mock.calls.filter((c) => c[0] === "respond_tiny_question")).toEqual([
      ["respond_tiny_question", { id: "b1", sessionId: "chat-a", answer: "Make it a rule" }],
    ]);
    vi.useRealTimers();
  });
});
