// @vitest-environment jsdom
// asserts: src/shared/chat/dashboard/tiny-model.ts, src/shared/chat/dashboard/jarvis-feed.ts, src/views/sessions/chat-dashboard/tiny-source.ts
// asserts: src/views/sessions/chat-dashboard/feed-yesno.ts, src/views/sessions/chat-dashboard/feed-card-clearing.ts

// Another project's question card, answered by a button on its Jarvis Feed card (Joe, 2026-12-29: do everything from the Jarvis
// home screen; pc-2104). A question whose answer is one of a few plain options draws them as buttons; the answer goes to the
// asking chat the way that chat's own question card sends it. Every other question keeps Reply, which brings its card up.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invokeMock = vi.fn();
vi.mock("../src/shared/ipc.ts", () => ({ invoke: (...a) => invokeMock(...a) }));
const toastMock = vi.fn(() => () => {});
vi.mock("../src/shared/toast.ts", () => ({ showToast: (...a) => toastMock(...a) }));

// The window's prompt gate and submit path pull in the whole sessions view: only what the source calls is faked.
const answeredMock = vi.fn();
vi.mock("../src/views/sessions/permission-modal/gating.ts", () => ({
  markPendingPromptAnswered: (...a) => answeredMock(...a), resolveCwdForSession: () => "C:/zng",
}));
vi.mock("../src/views/sessions/permission-modal/question-submit.ts", () => ({ holdWhileBusy: async () => false }));

const { askPicksOf } = await import("../src/shared/chat/dashboard/tiny-model.ts");
const { askCandidate, jarvisAskCandidates } = await import("../src/shared/chat/dashboard/jarvis-feed.ts");
const { feedStateOf } = await import("../src/shared/chat/dashboard/topic-feed.ts");
const { TinySource, TINY_UNDO_MS } = await import("../src/views/sessions/chat-dashboard/tiny-source.ts");
const { askPickHtml } = await import("../src/views/sessions/chat-dashboard/feed-yesno.ts");
const { FeedClearing } = await import("../src/views/sessions/chat-dashboard/feed-card-clearing.ts");
const { PromptClosedError } = await import("../src/shared/prompt-closed-error.ts");

const QUESTION = "Which header colour?";
const prompt = (over = {}, payload = {}, q = {}) => ({
  id: "q1", event: "question-requested",
  payload: { session_id: "zng-chat", questions: [{ question: QUESTION, options: [{ label: "Teal" }, { label: "Navy", description: "darker" }], ...q }], ...payload },
  ...over,
});
const ask = (over = {}) => ({
  id: "zng-chat/q:q1", chatId: "zng-chat", projectId: "zng", kind: "question", title: "A question", text: QUESTION, ageMs: 1, rank: 1,
  at: 1_000_500, sourceId: "q1", cwd: "C:/zng", projectName: "zng", machineId: null, openId: "zng-main", ...over,
});

describe("which question cards a button can answer", () => {
  it("keeps one single-pick question with plain options, and names the asker (a sub's own id)", () => {
    expect(askPicksOf([prompt({}, { session_id: "sub-1", display_session_id: "zng-chat" })])).toEqual([
      { id: "q1", asker: "sub-1", question: QUESTION, labels: ["Teal", "Navy"] },
    ]);
  });

  it("leaves everything the real card is needed for", () => {
    const left = [
      prompt({}, { tiny: true }),
      prompt({}, { daemon_card: true }),
      prompt({}, { broker_card: { kind: "import" } }),
      prompt({}, { final_stamp: { facts: {} } }),
      prompt({}, { quiet: true }),
      prompt({}, { questions: [{ question: "a", options: [{ label: "x" }] }, { question: "b", options: [{ label: "y" }] }] }),
      prompt({}, {}, { multiSelect: true }),
      prompt({}, {}, { ordered: true }),
      prompt({}, {}, { preview_slug: "a-page" }),
      prompt({}, {}, { options: [{ label: "Teal", preview: "<img>" }] }),
      prompt({}, {}, { options: [] }),
      prompt({}, {}, { options: [{ label: "a" }, { label: "b" }, { label: "c" }, { label: "d" }, { label: "e" }, { label: "f" }] }),
      prompt({}, {}, { options: [{ label: "  " }] }),
      prompt({}, { session_id: "" }),
      prompt({ event: "permission-requested" }),
    ];
    for (const p of left) expect(askPicksOf([p])).toEqual([]);
    expect(askPicksOf("not a list")).toEqual([]);
  });
});

describe("the ask card carries the buttons", () => {
  const picks = askPicksOf([prompt()]);

  it("a question the snapshot knows is a card with its options; any other ask is not", () => {
    const byId = new Map(picks.map((p) => [p.id, p]));
    expect(askCandidate(ask(), byId).ask.pick).toEqual(picks[0]);
    expect(askCandidate(ask(), new Map()).ask.pick).toBeUndefined();
    expect(askCandidate(ask(), undefined).ask.pick).toBeUndefined();
    expect(askCandidate(ask({ kind: "permission" }), byId).ask.pick).toBeUndefined();
    expect(askCandidate(ask({ sourceId: "" }), byId).ask.pick).toBeUndefined();
  });

  it("the Jarvis Feed's derive hands the picks to its asks", () => {
    const side = { asks: [ask()], projects: [], faces: {}, look: "p1" };
    const [c] = jarvisAskCandidates(side, "jarvis-1", picks);
    expect(c.ask.pick.labels).toEqual(["Teal", "Navy"]);
    expect(jarvisAskCandidates(side, "jarvis-1")[0].ask.pick).toBeUndefined();
  });

  it("draws one button per option, escaped, each naming its label; none once answered or when there is nothing to pick", () => {
    const [row] = feedStateOf([askCandidate(ask(), new Map([["q1", { ...picks[0], labels: ['<b>"x"</b>', "Navy"] }]]))], undefined).live;
    const host = document.createElement("div");
    host.innerHTML = askPickHtml(row);
    expect(host.querySelector("b")).toBeNull();
    const buttons = [...host.querySelectorAll('button[data-act="fd-ask"]')];
    expect(buttons.map((b) => b.dataset.choice)).toEqual(['<b>"x"</b>', "Navy"]);
    expect(askPickHtml({ ...row, reason: "Dismissed" })).toBe("");
    expect(askPickHtml({ ...row, ask: { ...row.ask, pick: undefined } })).toBe("");
  });
});

describe("TinySource sends a button's answer to the asking chat", () => {
  const pick = { id: "q1", asker: "sub-1", question: QUESTION, labels: ["Teal", "Navy"] };
  beforeEach(() => {
    vi.useFakeTimers();
    invokeMock.mockReset();
    toastMock.mockClear();
    invokeMock.mockImplementation(async (m) => (m === "respond_question" ? false : m === "list_pending_prompts" ? [] : undefined));
  });
  afterEach(() => vi.useRealTimers());
  const make = (unsent = vi.fn()) => ({ unsent, src: new TinySource({ sessionId: () => "jarvis-1", everyChat: () => true, schedule: vi.fn(), unsent }) });
  const calls = (m) => invokeMock.mock.calls.filter((c) => c[0] === m);

  it("reads the picks of a snapshot only on the Jarvis chat", () => {
    const list = [prompt()];
    const jarvis = new TinySource({ sessionId: () => "jarvis-1", everyChat: () => true, schedule: vi.fn(), unsent: vi.fn() });
    jarvis.ensure();
    // The source's own read is async: drive its snapshot path directly.
    jarvis["apply"](list);
    expect(jarvis.side().picks.map((p) => p.id)).toEqual(["q1"]);
    jarvis.dispose();
    const plain = new TinySource({ sessionId: () => "chat-a", schedule: vi.fn(), unsent: vi.fn() });
    plain.ensure();
    plain["apply"](list);
    expect(plain.side().picks).toEqual([]);
    plain.dispose();
  });

  it("holds the answer through its undo window, then answers as the question card does and sends the answer message", async () => {
    const { src } = make();
    src.answerPick(pick, "Navy");
    await vi.advanceTimersByTimeAsync(TINY_UNDO_MS - 1);
    expect(calls("respond_question")).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(2);
    expect(calls("respond_question")).toEqual([
      ["respond_question", { id: "q1", sessionId: "sub-1", answers: { [QUESTION]: "Navy" }, skipped: false, requireOpen: true }],
    ]);
    // The answer message is built from modules the source loads on demand, which takes real time on a first load.
    vi.useRealTimers();
    await vi.waitFor(() => expect(calls("send_message")).toHaveLength(1), { timeout: 25_000 });
    const sent = calls("send_message");
    expect(sent[0][1].sessionId).toBe("sub-1");
    expect(sent[0][1].blocks[0].text).toContain('<auq-answer id="q1"/>');
    expect(sent[0][1].blocks[0].text).toContain("Navy");
    // The window's own card, if up, must not come back from an older snapshot.
    expect(answeredMock).toHaveBeenCalledWith("sub-1", "q1");
    src.dispose();
  }, 30_000);

  it("a failure marking the window's own card answered still sends the answer and does not bring the card back", async () => {
    answeredMock.mockImplementationOnce(() => { throw new Error("gating"); });
    const unsent = vi.fn();
    const { src } = make(unsent);
    src.answerPick(pick, "Navy");
    await vi.advanceTimersByTimeAsync(TINY_UNDO_MS + 1);
    vi.useRealTimers();
    await vi.waitFor(() => expect(calls("send_message")).toHaveLength(1), { timeout: 25_000 });
    expect(unsent).not.toHaveBeenCalled();
    src.dispose();
  }, 30_000);

  it("an answer the model already has in-band sends no second message", async () => {
    invokeMock.mockImplementation(async (m) => (m === "respond_question" ? true : []));
    const { src } = make();
    src.answerPick(pick, "Teal");
    await vi.advanceTimersByTimeAsync(TINY_UNDO_MS + 1);
    expect(calls("respond_question")).toHaveLength(1);
    expect(calls("send_message")).toHaveLength(0);
    src.dispose();
  });

  it("an answered ask stays out of the Feed (the queue still lists it) until the answer is undone or fails to send", async () => {
    const schedule = vi.fn();
    const src = new TinySource({ sessionId: () => "jarvis-1", everyChat: () => true, schedule, unsent: vi.fn() });
    const queue = { asks: [{ id: "cc3/q1", chatId: "cc3", projectId: "p", kind: "question", title: "t", text: "", ageMs: 0, rank: 1, at: 1, sourceId: "q1", cwd: "C:/p", projectName: "p", openId: "p" }] };
    const shown = () => jarvisAskCandidates(queue, "jarvis-1", src.side().picks, src.side().hidden).map((c) => c.key);
    expect(shown()).toEqual(["ask:cc3/q1"]);
    const held = src.answerPick(pick, "Teal");
    expect(src.side().hidden).toEqual(["q1"]);
    expect(shown()).toEqual([]);
    // The derive runs again for the card's coming and going.
    expect(schedule).toHaveBeenCalled();
    expect(held.undo()).toBe(true);
    expect(shown()).toEqual(["ask:cc3/q1"]);

    invokeMock.mockImplementation(async (m) => { if (m === "respond_question") throw new Error("link"); return []; });
    src.answerPick(pick, "Teal");
    expect(shown()).toEqual([]);
    await vi.advanceTimersByTimeAsync(TINY_UNDO_MS + 1);
    expect(shown()).toEqual(["ask:cc3/q1"]);
    src.dispose();
  });

  it("an undone answer is never sent, and one already sent cannot be undone", async () => {
    const { src } = make();
    expect(src.answerPick(pick, "Teal").undo()).toBe(true);
    await vi.advanceTimersByTimeAsync(TINY_UNDO_MS * 2);
    expect(calls("respond_question")).toHaveLength(0);
    const held = src.answerPick(pick, "Navy");
    await vi.advanceTimersByTimeAsync(TINY_UNDO_MS + 1);
    expect(held.undo()).toBe(false);
    src.dispose();
  });

  it("an answer that fails to send after a chat switch leaves the ask visible again when Jarvis is shown", async () => {
    invokeMock.mockImplementation(async (m) => { if (m === "respond_question") throw new Error("link"); return []; });
    let shownChat = "jarvis-1";
    const src = new TinySource({ sessionId: () => shownChat, everyChat: () => true, schedule: vi.fn(), unsent: vi.fn() });
    src.ensure();
    src.answerPick(pick, "Teal");
    expect(src.side().hidden).toEqual(["q1"]);
    // Showing another chat sends what waited; the send fails while that other chat is on screen.
    shownChat = "chat-b";
    src.ensure();
    await vi.advanceTimersByTimeAsync(1);
    expect(toastMock.mock.calls.at(-1)[0]).toContain("still waiting in its chat");
    expect(src.side().hidden).toEqual([]);
    src.dispose();
  });

  it("a failed link brings the card back; a question closed elsewhere does not", async () => {
    invokeMock.mockImplementation(async (m) => { if (m === "respond_question") throw new Error("link"); return []; });
    const { src, unsent } = make();
    src.answerPick(pick, "Teal");
    await vi.advanceTimersByTimeAsync(TINY_UNDO_MS + 1);
    expect(unsent).toHaveBeenCalledWith("q1");
    expect(calls("send_message")).toHaveLength(0);
    src.dispose();

    invokeMock.mockImplementation(async (m) => { if (m === "respond_question") throw new PromptClosedError(); return []; });
    const closed = make();
    closed.src.answerPick(pick, "Teal");
    await vi.advanceTimersByTimeAsync(TINY_UNDO_MS + 1);
    expect(closed.unsent).not.toHaveBeenCalled();
    expect(toastMock.mock.calls.at(-1)[0]).toContain("already closed");
    closed.src.dispose();
  });
});

describe("pressing a button on the card", () => {
  const picks = askPicksOf([prompt()]);
  const setup = () => {
    const [row] = feedStateOf([askCandidate(ask(), new Map(picks.map((p) => [p.id, p])))], undefined).live;
    const held = { undo: vi.fn(() => true) };
    const tiny = { answer: vi.fn(), answerPick: vi.fn(() => held) };
    const m = { gone: {}, disposed: false, applyLocal: vi.fn(() => () => {}), sync: vi.fn(async () => true), restoreMarks: vi.fn() };
    const leave = vi.fn();
    const clearing = new FeedClearing({
      deps: { sessionId: () => "jarvis-1", tiny }, rows: new Map([[row.key, row]]), returning: new Set(), item: () => null, leave, shown: () => [],
    }, m);
    return { row, tiny, held, clearing, leave };
  };

  it("answers with the label, and the card leaves as an answered card does", () => {
    const { row, tiny, clearing, leave } = setup();
    clearing.answerPick(row.key, "Navy");
    expect(tiny.answerPick).toHaveBeenCalledWith(picks[0], "Navy");
    expect(leave).toHaveBeenCalledTimes(1);
    // The card is not drawn while its answer is held, so a failed send finds its key here.
    expect(clearing.pickKey("q1")).toBe(row.key);
  });

  it("a label the card does not carry answers nothing", () => {
    const { row, tiny, clearing, leave } = setup();
    clearing.answerPick(row.key, "Magenta");
    clearing.answerPick("no-such-card", "Teal");
    expect(tiny.answerPick).not.toHaveBeenCalled();
    expect(leave).not.toHaveBeenCalled();
  });
});
