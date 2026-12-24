// @vitest-environment jsdom
// asserts: src/views/sessions/permission-modal/question-clarify.ts, src/views/sessions/permission-modal/question-ui-render.ts, src/views/sessions/permission-modal/question-submit.ts
//
// The clarify column on a question card (docs/design/question-clarify-chat, variant E): a header
// control opens a chat column beside the card; Joe's line goes to the chat that asked, which
// answers by asking again with the card reworded. The column says when that chat is gone.

import { describe, it, expect, vi, beforeEach } from "vitest";

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock("../src/shared/ipc.ts", () => ({ invoke: invokeMock }));
vi.mock("tauri-plugin-clipboard-api", () => ({
  hasFiles: vi.fn().mockResolvedValue(false),
  readFiles: vi.fn().mockResolvedValue([]),
}));

const { renderQuestionUI } = await import("../src/views/sessions/permission-modal/question-ui.ts");

const Q = { question: "Take lane 2?", options: [{ label: "A" }, { label: "B" }] };

function card(extra = {}) {
  const opts = {
    id: "c1",
    sessionId: "asker",
    questions: [Q],
    cancelLabel: "Skip",
    submitLabel: "Submit",
    submitIcon: "ph-check",
    onCancel: vi.fn(),
    onSubmit: vi.fn(),
    clarify: { promptId: "c1", sessionId: "asker", cwd: "/proj", thread: [], reworded: false },
    ...extra,
  };
  renderQuestionUI(opts);
  return opts;
}

const $ = (sel) => document.querySelector(sel);
const flush = () => new Promise((r) => setTimeout(r, 0));
const callsTo = (name) => invokeMock.mock.calls.filter((c) => c[0] === name);

/** What the daemon answers a look or a line with (daemon/methods/clarify_question.rs). */
function daemon({ thread = [], gone = false, message } = {}) {
  invokeMock.mockImplementation(async (name, args) => {
    if (name !== "clarify_question") return [];
    return { ok: true, gone, thread: args.text ? [...thread, { from: "joe", text: args.text }] : thread, ...(args.text && !gone ? { message: message ?? `About your open question card c1: ${args.text}` } : {}) };
  });
}

async function typeAndSend(text) {
  const ta = $(".prompt-clarify .composer-textarea");
  ta.value = text;
  ta.dispatchEvent(new Event("input", { bubbles: true }));
  $(".prompt-clarify .composer-send").click();
  await flush();
  await flush();
}

beforeEach(() => {
  document.body.innerHTML = "";
  localStorage.clear();
  invokeMock.mockReset();
  invokeMock.mockResolvedValue([]);
  window.matchMedia = (q) => ({ matches: q.includes("reduce"), media: q, addEventListener() {}, removeEventListener() {} });
});

describe("the control", () => {
  it("sits in the header of a card a chat waits on, and opens a column that stays shut until pressed", () => {
    daemon();
    card();
    const btn = $('.prompt-card__header [data-act="clarify"]');
    expect(btn).not.toBeNull();
    expect($(".prompt-card").classList.contains("prompt-card--clarify")).toBe(false);
    btn.click();
    expect($(".prompt-card").classList.contains("prompt-card--clarify")).toBe(true);
    expect($(".prompt-clarify .pcl-title").textContent).toBe("Ask about this");
    expect($(".prompt-clarify .pcl-sub").textContent).toBe("Claude, in the chat that asked");
    expect(btn.getAttribute("aria-expanded")).toBe("true");
    $(".pcl-close").click();
    expect($(".prompt-card").classList.contains("prompt-card--clarify")).toBe(false);
  });

  it("is absent from a card nothing is waiting on (a daemon card has no model to ask)", () => {
    card({ clarify: undefined });
    expect($('[data-act="clarify"]')).toBeNull();
    expect($(".prompt-clarify")).toBeNull();
  });

  it("reads the daemon's thread when it opens, so a line sent from another window shows up", async () => {
    daemon({ thread: [{ from: "joe", text: "what is a lane?" }, { from: "claude", text: "A lane is **one branch** of work." }] });
    card();
    $('[data-act="clarify"]').click();
    await flush();
    expect(callsTo("clarify_question")[0][1]).toEqual({ id: "c1", sessionId: "asker" });
    expect($(".pcl-msg--joe").textContent).toBe("what is a lane?");
    expect($(".pcl-msg--claude strong").textContent).toBe("one branch");
  });
});

describe("a line sent from the column", () => {
  it("is kept on the card by the daemon, then sent to the asking chat as the message the daemon framed", async () => {
    daemon();
    card();
    $('[data-act="clarify"]').click();
    await flush();
    await typeAndSend("what is a lane?");
    expect(callsTo("clarify_question")[1][1]).toEqual({ id: "c1", sessionId: "asker", text: "what is a lane?" });
    const sent = callsTo("send_message");
    expect(sent).toHaveLength(1);
    expect(sent[0][1]).toEqual({
      sessionId: "asker",
      cwd: "/proj",
      blocks: [{ type: "text", text: "About your open question card c1: what is a lane?" }],
    });
    expect($(".pcl-msg--joe").textContent).toBe("what is a lane?");
    expect($(".pcl-line--working").textContent).toContain("Claude is replying");
  });

  it("stops saying Claude is replying when the asker never answers, and when its answer lands in the thread", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      daemon();
      card();
      $('[data-act="clarify"]').click();
      await vi.advanceTimersByTimeAsync(0);
      const ta = $(".prompt-clarify .composer-textarea");
      ta.value = "what is a lane?";
      ta.dispatchEvent(new Event("input", { bubbles: true }));
      $(".prompt-clarify .composer-send").click();
      await vi.advanceTimersByTimeAsync(0);
      expect($(".pcl-line--working")).not.toBeNull();
      await vi.advanceTimersByTimeAsync(2 * 60_000 + 1);
      expect($(".pcl-line--working")).toBeNull();
      expect($(".pcl-msg--joe").textContent).toBe("what is a lane?");
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops saying Claude is replying as soon as a look finds a line past Joe's own", async () => {
    daemon();
    card();
    $('[data-act="clarify"]').click();
    await flush();
    await typeAndSend("what is a lane?");
    expect($(".pcl-line--working")).not.toBeNull();
    // The asker answered from another path: the next look finds its line in the thread.
    daemon({ thread: [{ from: "joe", text: "what is a lane?" }, { from: "claude", text: "One branch of work." }] });
    $(".pcl-close").click();
    $('[data-act="clarify"]').click();
    await flush();
    expect($(".pcl-line--working")).toBeNull();
    expect($(".pcl-msg--claude").textContent.trim()).toBe("One branch of work.");
  });

  it("is never sent when the chat that asked is gone: the column says so and the field is off", async () => {
    daemon({ gone: true });
    card();
    $('[data-act="clarify"]').click();
    await flush();
    expect($(".prompt-clarify .composer-textarea").placeholder).toBe("The chat that asked has finished, so it cannot reply.");
    expect($(".prompt-clarify .composer-textarea").disabled).toBe(true);
    expect(callsTo("send_message")).toHaveLength(0);
    expect($(".pcl-line--working")).toBeNull();
  });

  it("keeps the thread and shows the gone line when the asker ended between the look and the send", async () => {
    daemon({ thread: [{ from: "joe", text: "earlier line" }] });
    card();
    $('[data-act="clarify"]').click();
    await flush();
    daemon({ thread: [{ from: "joe", text: "earlier line" }], gone: true });
    const ta = $(".prompt-clarify .composer-textarea");
    ta.value = "second line";
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    $(".prompt-clarify .composer-send").click();
    await flush();
    await flush();
    expect(callsTo("send_message")).toHaveLength(0);
    expect($(".prompt-clarify .composer-textarea").placeholder).toContain("has finished");
    expect($$all(".pcl-msg--joe")).toContain("earlier line");
  });
});

describe("a look in flight when a line goes out", () => {
  it("never erases the line: the older answer is dropped", async () => {
    let releaseLook;
    invokeMock.mockImplementation((name, args) => {
      if (name !== "clarify_question") return Promise.resolve([]);
      if (args.text) return Promise.resolve({ ok: true, gone: false, thread: [{ from: "joe", text: args.text }], message: "About your open question card c1: x" });
      return new Promise((res) => { releaseLook = () => res({ ok: true, gone: false, thread: [] }); });
    });
    card();
    $('[data-act="clarify"]').click();
    await flush();
    await typeAndSend("what is a lane?");
    releaseLook();
    await flush();
    expect($$all(".pcl-msg--joe")).toEqual(["what is a lane?"]);
    expect($(".pcl-line--working")).not.toBeNull();
  });
});

function $$all(sel) {
  return [...document.querySelectorAll(sel)].map((e) => e.textContent.trim());
}

describe("a reworded card", () => {
  it("opens the column again with the thread and a quiet line saying the question changed", async () => {
    daemon({ thread: [{ from: "joe", text: "what is a lane?" }, { from: "claude", text: "A lane is one branch of work." }] });
    card();
    $('[data-act="clarify"]').click();
    await flush();
    // The asker's new card replaces the old one: the old host is torn down, the new one is drawn.
    document.body.innerHTML = "";
    card({
      id: "c2",
      questions: [{ question: "Take the second branch of work (lane 2)?", options: [{ label: "A" }, { label: "B" }] }],
      clarify: {
        promptId: "c2",
        sessionId: "asker",
        cwd: "/proj",
        reworded: true,
        thread: [{ from: "joe", text: "what is a lane?" }, { from: "claude", text: "A lane is one branch of work." }],
      },
    });
    await flush();
    expect($(".prompt-card").classList.contains("prompt-card--clarify")).toBe(true);
    expect($$all(".pcl-msg")).toEqual(["what is a lane?", "A lane is one branch of work."]);
    expect($(".pcl-line--note").textContent).toContain("Claude reworded the question");
    expect($(".pcl-line--working")).toBeNull();
  });

  it("stays shut when the column was never opened on the card it replaced", () => {
    daemon();
    card({ id: "n1", sessionId: "other-chat", clarify: { promptId: "n1", sessionId: "other-chat", cwd: null, thread: [], reworded: false } });
    document.body.innerHTML = "";
    card({ id: "n2", sessionId: "other-chat", clarify: { promptId: "n2", sessionId: "other-chat", cwd: null, reworded: true, thread: [{ from: "claude", text: "x" }] } });
    expect($(".prompt-card").classList.contains("prompt-card--clarify")).toBe(false);
    expect($(".pcl-line--note")).not.toBeNull();
  });
});

describe("a pick on the card", () => {
  it("rebuilds the card without losing the column, its thread or what is half typed in it", async () => {
    daemon({ thread: [{ from: "claude", text: "hello" }] });
    card({ questions: [Q, { question: "Second?", options: [{ label: "C" }, { label: "D" }] }] });
    $('[data-act="clarify"]').click();
    await flush();
    const ta = $(".prompt-clarify .composer-textarea");
    ta.value = "half a thou";
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    $('.prompt-panel[data-panel="0"] input[data-label="A"]').click();
    expect($(".prompt-card").classList.contains("prompt-card--clarify")).toBe(true);
    expect($(".prompt-clarify .composer-textarea")).toBe(ta);
    expect(ta.value).toBe("half a thou");
    expect($(".pcl-msg--claude").textContent.trim()).toBe("hello");
  });
});
