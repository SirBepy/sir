// @vitest-environment jsdom
// asserts: src/views/sessions/permission-modal/auq-draft-sync.ts, src/views/sessions/permission-modal/question-ui.ts
//
// The phone mounts a question on its own copy and adopts the PC's draft when it lands. A tap made
// before that must not push the phone's answers alone over the PC's earlier ones (pc-1949 item 6).

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { invokeMock, getSessionDrafts } = vi.hoisted(() => ({ invokeMock: vi.fn(), getSessionDrafts: vi.fn() }));
vi.mock("../src/shared/ipc.ts", () => ({ invoke: invokeMock }));
vi.mock("tauri-plugin-clipboard-api", () => ({
  hasFiles: vi.fn().mockResolvedValue(false),
  readFiles: vi.fn().mockResolvedValue([]),
}));
vi.mock("../src/shared/chat/session-draft-sync.ts", () => ({
  getSessionDrafts: (...a) => getSessionDrafts(...a),
  setAuqDraft: vi.fn().mockResolvedValue({ updated_at: "t" }),
  clearAuqDraft: vi.fn().mockResolvedValue({ cleared: true }),
}));

globalThis.ResizeObserver ??= class {
  observe() {}
  disconnect() {}
};
window.matchMedia = (q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} });

const { renderQuestionUI } = await import("../src/views/sessions/permission-modal/question-ui.ts");
const { dismissQuestionCard } = await import("../src/views/sessions/permission-modal/question-state.ts");
const sync = await import("../src/views/sessions/permission-modal/auq-draft-sync.ts");
const { serializeQuestionDraft } = await import("../src/views/sessions/permission-modal/draft-persistence.ts");

const q = (name) => ({ question: `${name}?`, header: name, options: [{ label: "A" }, { label: "B" }] });
const draft = (selections) => ({ freeText: new Map(), selections: new Map(selections), activeTab: 0, additionalMessage: "", attachments: [], notes: new Map() });

beforeEach(() => {
  invokeMock.mockReset().mockResolvedValue([]);
  getSessionDrafts.mockReset();
  sync.resetAuqSyncForTests();
  document.body.innerHTML = "";
});
afterEach(() => dismissQuestionCard());

describe("the PC's draft landing after a tap on the phone's copy", () => {
  it("is handed over even while the tap's push is queued", async () => {
    getSessionDrafts.mockResolvedValue({
      composer: null, held: [], held_updated_at: null,
      auq: { prompt_id: "p1", payload: serializeQuestionDraft(draft([[1, "A"]])), updated_at: "2026-12-15T10:00:00Z" },
    });
    sync.scheduleAuqPush("s1", "p1", draft([[0, "B"]]));
    const late = await sync.lateAuqDraft("s1", "p1", "2026-12-15T09:00:00Z");
    expect(late?.selections.get(1)).toBe("A");
    sync.cancelAuqPush();
  });

  it("is pushed back together with the tap, not left for the tap's own push to overwrite", async () => {
    let land;
    const onDraftChange = vi.fn();
    renderQuestionUI({
      id: "card-late", questions: [q("First"), q("Second")], cancelLabel: "Skip", submitLabel: "Submit", submitIcon: "ph-check",
      supportsExtras: true, onCancel: vi.fn(), onSubmit: vi.fn(), onDraftChange,
      lateDraft: () => new Promise((r) => { land = r; }),
    });
    // The first question is ticked before the PC's draft arrives.
    document.querySelector('.prompt-panel.is-active .prompt-opt > input[data-label="B"]').click();
    expect(onDraftChange).toHaveBeenCalled();
    onDraftChange.mockClear();

    land(draft([[1, "A"]]));
    await Promise.resolve();
    await Promise.resolve();

    expect(onDraftChange).toHaveBeenCalled();
    const pushed = onDraftChange.mock.calls.at(-1)[0];
    expect(pushed.selections.get(0)).toBe("B");
    expect(pushed.selections.get(1)).toBe("A");
  });

  it("keeps an extra message typed on the phone before the PC's draft landed", async () => {
    let land;
    const onDraftChange = vi.fn();
    renderQuestionUI({
      id: "card-extra", questions: [q("First"), q("Second")], cancelLabel: "Skip", submitLabel: "Submit", submitIcon: "ph-check",
      supportsExtras: true, onCancel: vi.fn(), onSubmit: vi.fn(), onDraftChange,
      lateDraft: () => new Promise((r) => { land = r; }),
    });
    // The extra field lives on the review step: answer both questions, then page forward.
    document.querySelector('.prompt-panel[data-panel="0"] input[data-label="B"]').click();
    document.querySelector('.prompt-panel[data-panel="1"] input[data-label="B"]').click();
    for (let n = 0; n < 3 && !document.querySelector(".prompt-extra-input"); n++) document.querySelector('[data-act="primary"]').click();
    const extra = document.querySelector(".prompt-extra-input");
    extra.value = "typed on the phone";
    extra.dispatchEvent(new Event("input", { bubbles: true }));
    extra.blur();
    onDraftChange.mockClear();

    land(draft([[0, "A"]]));
    await Promise.resolve();
    await Promise.resolve();

    expect(onDraftChange.mock.calls.at(-1)[0].additionalMessage).toBe("typed on the phone");
  });

  it("does not take the PC's answer over a question the tap already answered", async () => {
    let land;
    const onDraftChange = vi.fn();
    renderQuestionUI({
      id: "card-same", questions: [q("First"), q("Second")], cancelLabel: "Skip", submitLabel: "Submit", submitIcon: "ph-check",
      supportsExtras: true, onCancel: vi.fn(), onSubmit: vi.fn(), onDraftChange,
      lateDraft: () => new Promise((r) => { land = r; }),
    });
    document.querySelector('.prompt-panel.is-active .prompt-opt > input[data-label="B"]').click();
    onDraftChange.mockClear();

    land(draft([[0, "A"], [1, "A"]]));
    await Promise.resolve();
    await Promise.resolve();

    const pushed = onDraftChange.mock.calls.at(-1)[0];
    expect(pushed.selections.get(0)).toBe("B");
    expect(pushed.selections.get(1)).toBe("A");
  });
});
