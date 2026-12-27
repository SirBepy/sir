// @vitest-environment jsdom
//
// Regression (2026-12-27): Joe answered three question cards and the chats kept
// their red question counts for minutes. A chat's count reads the window's parked
// slots (main-chat.ts askingIds, gating.ts pendingPromptSessionIds). On the desktop
// a slot clears on the Rust poll's `prompt-resolved`, which fires once, when the
// daemon drops the prompt. A slot parked again after that moment (here: a replay
// that re-parks after a chat switch mid-check) was cleared by nothing until the
// window next took focus.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { getSessionDrafts, transportCall, invokeMock } = vi.hoisted(() => ({
  getSessionDrafts: vi.fn(),
  transportCall: vi.fn(),
  invokeMock: vi.fn(),
}));
const { renderQuestionUISpy } = vi.hoisted(() => ({ renderQuestionUISpy: vi.fn() }));

vi.mock("../src/shared/chat/session-draft-sync.ts", () => ({
  getSessionDrafts: (...a) => getSessionDrafts(...a),
  setAuqDraft: vi.fn().mockResolvedValue({ updated_at: "t" }),
  clearAuqDraft: vi.fn().mockResolvedValue({ cleared: true }),
}));
vi.mock("../src/shared/transport.ts", () => ({
  isRemote: () => false,
  getTransport: () => ({ call: (...a) => transportCall(...a), listen: vi.fn() }),
}));
vi.mock("../src/shared/ipc.ts", () => ({ invoke: (...a) => invokeMock(...a) }));

import * as qs from "../src/views/sessions/permission-modal/question-state.ts";

vi.mock("../src/views/sessions/permission-modal/question-ui.ts", () => ({
  dismissQuestionCard: (...a) => qs.dismissQuestionCard(...a),
  extractQuestions: (...a) => qs.extractQuestions(...a),
  formatAnswersAsMessage: (...a) => qs.formatAnswersAsMessage(...a),
  isQuestionAnswered: (...a) => qs.isQuestionAnswered(...a),
  snapshotActiveCardDraft: (...a) => qs.snapshotActiveCardDraft(...a),
  renderQuestionUI: (opts) => renderQuestionUISpy(opts),
}));

const { DESKTOP_RECONCILE_MS, startDesktopPromptReconcile } = await import("../src/views/sessions/permission-modal/index.ts");
const { replayPendingPrompt } = await import("../src/views/sessions/permission-modal/resurface.ts");
const { setSelectedSessionId, storePendingPrompt, peekPendingPrompt, clearPendingPrompt, pendingPromptSessionIds } = await import(
  "../src/views/sessions/permission-modal/gating.ts"
);

const QUESTIONS = [{ question: "Pick one?", options: [{ label: "Yes" }, { label: "No" }] }];
// A hidden sub's card: parked under the sub, counted on its main chat.
const SUB_CARD = { id: "p-sub", session_id: "SUB", display_session_id: "MAIN", questions: QUESTIONS };

function deferred() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

async function flush() {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

beforeEach(() => {
  localStorage.clear();
  renderQuestionUISpy.mockClear();
  getSessionDrafts.mockReset().mockResolvedValue({ composer: null, auq: null, held: [], held_updated_at: null });
  transportCall.mockReset().mockResolvedValue([]);
  invokeMock.mockReset().mockResolvedValue({});
  qs.setActiveCard(null);
  clearPendingPrompt("MAIN");
  clearPendingPrompt("SUB");
  clearPendingPrompt("OTHER");
  setSelectedSessionId("MAIN");
});

afterEach(() => {
  vi.useRealTimers();
});

describe("an answered card stops counting on its chat", () => {
  it("a replay that re-parks after a chat switch drops a card the daemon no longer holds", async () => {
    storePendingPrompt("SUB", { kind: "question", payload: SUB_CARD });
    const list = deferred();
    transportCall.mockImplementation(() => list.promise);

    expect(replayPendingPrompt("MAIN")).toBe(true);
    // Joe opens another chat while the check is in flight, and the card is answered
    // on another surface: the daemon's set no longer lists it.
    setSelectedSessionId("OTHER");
    list.resolve([]);
    await flush();

    expect(peekPendingPrompt("SUB")).toBeNull();
    expect(pendingPromptSessionIds().has("MAIN")).toBe(false);
  });

  it("a replay that re-parks after a chat switch keeps a card the daemon still holds", async () => {
    storePendingPrompt("SUB", { kind: "question", payload: SUB_CARD });
    const list = deferred();
    transportCall.mockImplementation(() => list.promise);

    expect(replayPendingPrompt("MAIN")).toBe(true);
    setSelectedSessionId("OTHER");
    list.resolve([{ id: "p-sub", event: "question-requested", payload: SUB_CARD }]);
    await flush();

    expect(peekPendingPrompt("SUB")?.payload.id).toBe("p-sub");
    expect(pendingPromptSessionIds().has("MAIN")).toBe(true);
  });

  it("the desktop window drops a parked card the daemon dropped, without waiting for focus", async () => {
    vi.useFakeTimers();
    const stop = startDesktopPromptReconcile();
    try {
      // Parked by the window's own read, after the Rust poll's one `prompt-resolved`.
      storePendingPrompt("SUB", { kind: "question", payload: SUB_CARD });
      transportCall.mockResolvedValue([]);

      await vi.advanceTimersByTimeAsync(DESKTOP_RECONCILE_MS);

      expect(transportCall).toHaveBeenCalledWith("list_pending_prompts");
      expect(peekPendingPrompt("SUB")).toBeNull();
      expect(pendingPromptSessionIds().has("MAIN")).toBe(false);
    } finally {
      stop();
    }
  });

  it("the desktop re-read keeps a card the daemon still holds", async () => {
    vi.useFakeTimers();
    const stop = startDesktopPromptReconcile();
    try {
      storePendingPrompt("SUB", { kind: "question", payload: SUB_CARD });
      transportCall.mockResolvedValue([{ id: "p-sub", event: "question-requested", payload: SUB_CARD }]);

      await vi.advanceTimersByTimeAsync(DESKTOP_RECONCILE_MS);

      expect(peekPendingPrompt("SUB")?.payload.id).toBe("p-sub");
    } finally {
      stop();
    }
  });

  it("the desktop re-read leaves the card on screen to the focus read, so one missed read never wipes a half-typed answer", async () => {
    vi.useFakeTimers();
    const stop = startDesktopPromptReconcile();
    try {
      storePendingPrompt("SUB", { kind: "question", payload: SUB_CARD });
      qs.setActiveCard({ id: "p-sub" });
      transportCall.mockResolvedValue([]);

      await vi.advanceTimersByTimeAsync(DESKTOP_RECONCILE_MS);

      expect(peekPendingPrompt("SUB")?.payload.id).toBe("p-sub");
      expect(qs.getActiveCardId()).toBe("p-sub");
    } finally {
      stop();
    }
  });

  it("the desktop re-read leaves a card rebuilt from the transcript alone", async () => {
    vi.useFakeTimers();
    const stop = startDesktopPromptReconcile();
    try {
      // The daemon lost its store in a restart: the card was never in its set.
      storePendingPrompt("SUB", { kind: "question", payload: { ...SUB_CARD, from_transcript: true } });
      transportCall.mockResolvedValue([]);

      await vi.advanceTimersByTimeAsync(DESKTOP_RECONCILE_MS);

      expect(peekPendingPrompt("SUB")?.payload.id).toBe("p-sub");
    } finally {
      stop();
    }
  });
});
