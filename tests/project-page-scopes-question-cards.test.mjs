// @vitest-environment jsdom

// Joe, 2026-12-30: "when I am in a project, I do not want to see questions from other projects." A project's page is the Jarvis
// window narrowed to the project, and the Jarvis window offers every chat's question card (jarvis-window-offers-every-chats-
// cards.test.mjs). With a page open only the project's own chats' cards (and Jarvis's own) show; the rest stay parked and
// come up again on Jarvis's home.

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
      teardown: () => qs.setActiveCard(null), getDraft: () => ({ freeText: new Map(), selections: new Map() }), expand: () => false,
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
const pageScope = await import("../src/views/sessions/permission-modal/page-scope.ts");
const { state } = await import("../src/views/sessions/state.ts");

let n = 0;
const fresh = (p) => `${p}-${++n}`;
const qn = () => [{ question: "Which backlog?", options: [{ label: "A" }, { label: "B" }] }];
const ask = (session, id, extra = {}) => ({ id, session_id: session, seq: ++n, questions: qn(), ...extra });
const flush = () => new Promise((r) => setTimeout(r, 0));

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
  gating.setPageScopeSource(null);
  state.sessions = [];
  window.__TAURI__ = {};
});

describe("a project page shows only that project's question cards", () => {
  it("another project's question parks instead of mounting, the project's own mounts", async () => {
    const jv = fresh("jarvis"); const mine = fresh("mine"); const other = fresh("other");
    chats(jv, mine, other);
    gating.setSelectedSessionId(jv);
    gating.setPageScopeSource(() => new Set([mine]));

    idx.handleQuestionRequested(ask(other, fresh("qo"), { display_session_id: other }));
    await flush();
    expect(renderCalls).toHaveLength(0);
    expect(gating.peekPendingPrompt(other)).not.toBeNull();

    idx.handleQuestionRequested(ask(mine, fresh("qm"), { display_session_id: mine }));
    await flush();
    expect(renderCalls.map((c) => c.sessionId)).toEqual([mine]);
  });

  it("a Jarvis sub running in the project shows, though it displays on Jarvis; one in another project does not", async () => {
    const jv = fresh("jarvis"); const subHere = fresh("sub-here"); const subElse = fresh("sub-else");
    chats(jv, subHere, subElse);
    gating.setSelectedSessionId(jv);
    gating.setPageScopeSource(() => new Set([subHere]));

    expect(gating.isForSelectedPrompt(ask(subHere, fresh("q"), { display_session_id: jv }))).toBe(true);
    expect(gating.isForSelectedPrompt(ask(subElse, fresh("q"), { display_session_id: jv }))).toBe(false);
  });

  it("Jarvis's own question still shows on a project page", () => {
    const jv = fresh("jarvis"); const mine = fresh("mine");
    chats(jv, mine);
    gating.setSelectedSessionId(jv);
    gating.setPageScopeSource(() => new Set([mine]));

    expect(gating.isForSelectedPrompt(ask(jv, fresh("q")))).toBe(true);
  });

  it("the asker picker lists only the project's askers", async () => {
    const jv = fresh("jarvis"); const mine = fresh("mine"); const other = fresh("other");
    chats(jv, mine, other);
    gating.setSelectedSessionId(jv);
    gating.setPageScopeSource(() => new Set([mine]));
    gating.storePendingPrompt(mine, { kind: "question", payload: ask(mine, fresh("qm")) });
    gating.storePendingPrompt(other, { kind: "question", payload: ask(other, fresh("qo")) });

    expect(askers.orderedAskers(jv).map((a) => a.askerId)).toEqual([mine]);
  });

  it("a reload on the page re-parks only the project's open cards", async () => {
    const jv = fresh("jarvis"); const mine = fresh("mine"); const other = fresh("other");
    chats(jv, mine, other);
    gating.setSelectedSessionId(jv);
    gating.setPageScopeSource(() => new Set([mine]));
    const qm = ask(mine, fresh("qm"), { display_session_id: mine });
    const qo = ask(other, fresh("qo"), { display_session_id: other });
    transportCall.mockResolvedValue([
      { id: qm.id, event: "question-requested", durable: true, payload: qm },
      { id: qo.id, event: "question-requested", durable: true, payload: qo },
    ]);

    await idx.rehydratePendingPrompts(jv);

    expect(gating.peekPendingPrompt(mine)?.payload.id).toBe(qm.id);
    expect(gating.peekPendingPrompt(other)).toBeNull();
  });

  it("opening a page takes another project's card off the screen, keeping it parked; leaving brings it back", async () => {
    const jv = fresh("jarvis"); const mine = fresh("mine"); const other = fresh("other");
    chats(jv, mine, other);
    gating.setSelectedSessionId(jv);
    const q = ask(other, fresh("qo"), { display_session_id: other });
    idx.handleQuestionRequested(q);
    await flush();
    expect(renderCalls.map((c) => c.sessionId)).toEqual([other]);
    transportCall.mockResolvedValue([{ id: q.id, event: "question-requested", durable: true, payload: q }]);

    gating.setPageScopeSource(() => new Set([mine]));
    pageScope.reapplyPageScope();
    await flush();
    expect(qs.getActiveCardId()).toBeNull();
    expect(gating.peekPendingPrompt(other)?.payload.id).toBe(q.id);

    renderCalls.length = 0;
    gating.setPageScopeSource(() => null);
    pageScope.reapplyPageScope();
    await flush();
    expect(renderCalls.map((c) => c.id)).toEqual([q.id]);
  });

  it("a card from a chat the page learns of only later comes up once the chat list names it", async () => {
    const jv = fresh("jarvis"); const mine = fresh("mine"); const late = fresh("late-sub");
    chats(jv, mine);
    gating.setSelectedSessionId(jv);
    let scope = new Set([mine]);
    gating.setPageScopeSource(() => scope);
    pageScope.reapplyPageScopeOnSessions();
    const q = ask(late, fresh("ql"), { display_session_id: late });
    idx.handleQuestionRequested(q);
    await flush();
    expect(renderCalls).toHaveLength(0);
    expect(gating.peekPendingPrompt(late)).not.toBeNull();
    transportCall.mockResolvedValue([{ id: q.id, event: "question-requested", durable: true, payload: q }]);

    // The same list again changes nothing; the list naming the new sub brings its card up.
    pageScope.reapplyPageScopeOnSessions();
    await flush();
    expect(renderCalls).toHaveLength(0);
    chats(jv, mine, late);
    scope = new Set([mine, late]);
    pageScope.reapplyPageScopeOnSessions();
    await flush();
    expect(renderCalls.map((c) => c.id)).toEqual([q.id]);
    gating.setPageScopeSource(null);
    pageScope.reapplyPageScopeOnSessions();
  });

  it("Jarvis's home (no page) still offers every chat's card", async () => {
    const jv = fresh("jarvis"); const a = fresh("a"); const b = fresh("b");
    chats(jv, a, b);
    gating.setSelectedSessionId(jv);
    gating.setPageScopeSource(() => null);

    expect(gating.isForSelectedPrompt(ask(a, fresh("q"), { display_session_id: a }))).toBe(true);
    expect(gating.isForSelectedPrompt(ask(b, fresh("q"), { display_session_id: b }))).toBe(true);
  });

  it("a project chat's own window is not narrowed by any page", () => {
    const jv = fresh("jarvis"); const mine = fresh("mine"); const other = fresh("other");
    chats(jv, mine, other);
    gating.setSelectedSessionId(mine);
    gating.setPageScopeSource(() => new Set([other]));

    expect(gating.isForSelectedPrompt(ask(mine, fresh("q")))).toBe(true);
    expect(gating.isForSelectedPrompt(ask(other, fresh("q")))).toBe(false);
  });
});
