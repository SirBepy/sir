// @vitest-environment jsdom

// Joe, 2026-12-29: a project chat was red on Jarvis's home, but its question never showed there, only a one-line Feed
// row. The Jarvis window now offers every chat's open question, permission and secret card (gating.ts `isJarvisChat`):
// the card mounts on the Jarvis window, the asker picker lists every asker, a Feed row brings its card up, and the answer
// still goes to the asking chat. Any other window keeps showing only its own cards.

import { describe, it, expect, vi, beforeEach } from "vitest";

const { invokeMock, transportCall } = vi.hoisted(() => ({
  invokeMock: vi.fn((cmd) => {
    if (cmd === "get_session_drafts") return Promise.resolve({ composer: null, auq: null, held: [], held_updated_at: null });
    return Promise.resolve(true);
  }),
  transportCall: vi.fn(),
}));
vi.mock("../src/shared/ipc.ts", () => ({ invoke: (...a) => invokeMock(...a) }));
vi.mock("../src/shared/transport.ts", () => ({
  getTransport: () => ({ call: (...a) => transportCall(...a), listen: vi.fn() }),
  isRemote: () => false,
}));
vi.mock("../src/shared/chat/session-draft-sync.ts", () => ({
  getSessionDrafts: vi.fn().mockResolvedValue({ composer: null, auq: null, held: [], held_updated_at: null }),
  setAuqDraft: vi.fn().mockResolvedValue({ updated_at: "t" }),
  clearAuqDraft: vi.fn().mockResolvedValue({ cleared: true }),
}));

const { renderCalls } = vi.hoisted(() => ({ renderCalls: [] }));
import * as qs from "../src/views/sessions/permission-modal/question-state.ts";
vi.mock("../src/views/sessions/permission-modal/question-ui.ts", () => ({
  extractQuestions: (...a) => qs.extractQuestions(...a),
  formatAnswersAsMessage: (...a) => qs.formatAnswersAsMessage(...a),
  dismissQuestionCard: (...a) => qs.dismissQuestionCard(...a),
  snapshotActiveCardDraft: (...a) => qs.snapshotActiveCardDraft(...a),
  isQuestionAnswered: (...a) => qs.isQuestionAnswered(...a),
  confirmQuestionRendered: (id, sessionId) => invokeMock("confirm_question_rendered", { id, sessionId }),
  renderQuestionUI: (opts) => {
    renderCalls.push(opts);
    qs.setActiveCard({
      id: opts.id, sessionId: opts.sessionId, displayId: opts.displayId,
      teardown: () => qs.setActiveCard(null), getDraft: () => ({}), expand: () => false,
    });
  },
}));
vi.mock("../src/views/sessions/permission-modal/permission-card.ts", () => ({
  showPermissionCard: () => {},
  showQuestionReplay: () => {},
}));

const idx = await import("../src/views/sessions/permission-modal/index.ts");
const gating = await import("../src/views/sessions/permission-modal/gating.ts");
const askers = await import("../src/views/sessions/permission-modal/askers.ts");
const { state } = await import("../src/views/sessions/state.ts");
const { askCandidate } = await import("../src/shared/chat/dashboard/jarvis-feed.ts");

let n = 0;
const fresh = (p) => `${p}-${++n}`;
const qn = () => [{ question: "Which backlog?", options: [{ label: "A" }, { label: "B" }] }];
const ask = (session, id, extra = {}) => ({ id, session_id: session, seq: ++n, questions: qn(), ...extra });
const flush = () => new Promise((r) => setTimeout(r, 0));
const sent = (cmd) => invokeMock.mock.calls.filter((c) => c[0] === cmd).map((c) => c[1]);

function chats(jarvis, ...others) {
  state.sessions = [{ session_id: jarvis, name: "Jarvis", jarvis: true }, ...others.map((id) => ({ session_id: id, name: `name-${id}` }))];
}

beforeEach(() => {
  document.body.innerHTML = "";
  renderCalls.length = 0;
  invokeMock.mockClear();
  transportCall.mockReset().mockResolvedValue([]);
  qs.setActiveCard(null);
  for (const id of gating.pendingPromptSessionIds()) gating.clearPendingPrompt(id);
  for (const id of gating.pendingPromptAskerIds()) gating.takePendingPrompt(id);
  gating.setSelectedSessionId(null);
  state.sessions = [];
  window.__TAURI__ = {};
});

describe("the Jarvis window shows another chat's card", () => {
  it("a project chat's question mounts on the Jarvis window, shown there, answered to the asking chat", async () => {
    const jv = fresh("jarvis"); const proj = fresh("proj"); const qid = fresh("q");
    chats(jv, proj);
    gating.setSelectedSessionId(jv);

    idx.handleQuestionRequested(ask(proj, qid, { display_session_id: proj }));
    await flush();

    expect(renderCalls).toHaveLength(1);
    expect(renderCalls[0].sessionId).toBe(proj);
    expect(renderCalls[0].displayId).toBe(jv);

    await renderCalls[0].onSubmit({ "Which backlog?": "A" }, { attachments: [] });
    expect(sent("respond_question").map((c) => c.sessionId)).toEqual([proj]);
  });

  it("the same question on a non-Jarvis window only parks (red against no Jarvis rule)", async () => {
    const other = fresh("other"); const proj = fresh("proj");
    state.sessions = [{ session_id: other, name: "o" }, { session_id: proj, name: "p" }];
    gating.setSelectedSessionId(other);

    idx.handleQuestionRequested(ask(proj, fresh("q"), { display_session_id: proj }));
    await flush();

    expect(renderCalls).toHaveLength(0);
    expect(gating.isForSelectedSession(proj)).toBe(false);
    expect(gating.peekPendingPrompt(proj)).not.toBeNull();
  });

  it("two chats asking are both in the Jarvis picker; the second waits behind the first on screen", async () => {
    const jv = fresh("jarvis"); const a = fresh("a"); const b = fresh("b");
    chats(jv, a, b);
    gating.setSelectedSessionId(jv);

    idx.handleQuestionRequested(ask(a, fresh("qa")));
    await flush();
    idx.handleQuestionRequested(ask(b, fresh("qb"), { display_session_id: a }));
    await flush();

    expect(renderCalls).toHaveLength(1);
    const chips = askers.askerChips(jv, a);
    expect(chips.map((c) => c.askerId).sort()).toEqual([a, b].sort());
    expect(chips.find((c) => c.active).askerId).toBe(a);
  });

  it("a card parked before Jarvis was opened comes up when the Jarvis window is replayed", async () => {
    const jv = fresh("jarvis"); const proj = fresh("proj"); const qid = fresh("q");
    chats(jv, proj);
    gating.setSelectedSessionId(proj);
    const q = ask(proj, qid, { display_session_id: proj });
    idx.handleQuestionRequested(q);
    await flush();
    qs.dismissQuestionCard();
    renderCalls.length = 0;
    // A parked card is shown only if the daemon still lists it.
    transportCall.mockResolvedValue([{ id: qid, event: "question-requested", durable: true, payload: q }]);

    gating.setSelectedSessionId(jv);
    expect(idx.replayPendingPrompt(jv)).toBe(true);
    await flush();

    expect(renderCalls.map((c) => c.id)).toEqual([qid]);
  });

  it("a reload on the Jarvis window re-parks every chat's open card from the daemon", async () => {
    const jv = fresh("jarvis"); const a = fresh("a"); const b = fresh("b");
    chats(jv, a, b);
    gating.setSelectedSessionId(jv);
    const qa = ask(a, fresh("qa"), { display_session_id: a });
    const qb = ask(b, fresh("qb"), { display_session_id: b });
    transportCall.mockResolvedValue([
      { id: qa.id, event: "question-requested", durable: true, payload: qa },
      { id: qb.id, event: "question-requested", durable: true, payload: qb },
    ]);

    await idx.rehydratePendingPrompts(jv);

    expect(gating.peekPendingPrompt(a)?.payload.id).toBe(qa.id);
    expect(gating.peekPendingPrompt(b)?.payload.id).toBe(qb.id);
  });
});

describe("a Feed row brings its card up on the Jarvis window", () => {
  it("steps the card on screen aside and shows the row's, answered to its own chat", async () => {
    const jv = fresh("jarvis"); const a = fresh("a"); const b = fresh("b"); const qb = fresh("qb");
    chats(jv, a, b);
    gating.setSelectedSessionId(jv);
    idx.handleQuestionRequested(ask(a, fresh("qa")));
    await flush();
    idx.handleQuestionRequested(ask(b, qb, { display_session_id: b }));
    await flush();
    renderCalls.length = 0;

    expect(idx.bringUpPrompt(qb)).toBe(true);
    await flush();

    expect(renderCalls.map((c) => c.sessionId)).toEqual([b]);
  });

  it("does nothing off the Jarvis window, so the row opens the chat as before", async () => {
    const other = fresh("other"); const proj = fresh("proj"); const qid = fresh("q");
    state.sessions = [{ session_id: other, name: "o" }, { session_id: proj, name: "p" }];
    gating.setSelectedSessionId(other);
    idx.handleQuestionRequested(ask(proj, qid));
    await flush();

    expect(idx.bringUpPrompt(qid)).toBe(false);
  });

  it("the queue's question carries its prompt id on the row, a draft does not", () => {
    const base = { id: "c/prompt:p1", chatId: "c", projectId: "p", title: "t", text: "", ageMs: 0, rank: 1, at: 1, cwd: "", projectName: "P", machineId: null, openId: "c" };
    expect(askCandidate({ ...base, kind: "question", sourceId: "p1" }).ask.promptId).toBe("p1");
    expect(askCandidate({ ...base, kind: "draft", sourceId: "d1" }).ask.promptId).toBeUndefined();
  });
});
