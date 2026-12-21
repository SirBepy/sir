// @vitest-environment jsdom
// asserts: src/views/sessions/permission-modal/related-preview.ts, src/views/sessions/permission-modal/question-ui-templates.ts, src/views/sessions/permission-modal/question-ui-render.ts, src/views/sessions/permission-modal/question-ui.ts, src/views/sessions/permission-modal/question-submit.ts, src/views/sessions/chat-dashboard/feed-html.ts

// A question card from a chat that has a preview shows Open preview and opens that page; with the
// "Open the related preview when a question appears" setting on it opens once per card without
// taking the keyboard from the card; a chat with no preview draws no button.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn().mockResolvedValue([]) }));
vi.mock("../src/shared/ipc.ts", () => ({ invoke: invokeMock }));
vi.mock("tauri-plugin-clipboard-api", () => ({
  hasFiles: vi.fn().mockResolvedValue(false),
  readFiles: vi.fn().mockResolvedValue([]),
}));

const { renderQuestionUI } = await import("../src/views/sessions/permission-modal/question-ui.ts");
const { AUTO_OPEN_PREVIEW_KEY, resetAutoOpenedForTests } = await import("../src/views/sessions/permission-modal/related-preview.ts");
const { PREVIEW_OPEN_EVENT } = await import("../src/shared/chat/chat-preview-card.ts");
const { setSettings } = await import("../src/shared/state.ts");
const { openPreviewRowBtnHtml } = await import("../src/views/sessions/chat-dashboard/feed-html.ts");

let opened;
// preventDefault is how sessions.ts says "heard"; the auto-open claims its card only then.
const onOpen = (e) => { opened.push(e.detail); e.preventDefault(); };

beforeEach(() => {
  document.body.innerHTML = "";
  localStorage.clear();
  setSettings({});
  resetAutoOpenedForTests();
  opened = [];
  invokeMock.mockImplementation(async (cmd, args) => {
    if (cmd === "list_previews") return [{ id: "pv", slug: "feed-board", session_id: "asker", version: 1 }];
    if (cmd === "get_preview") return { html: `<p>${args.id}</p>` };
    if (cmd === "render_preview_doc") return "http://x/feed";
    return [];
  });
  window.addEventListener(PREVIEW_OPEN_EVENT, onOpen);
});
afterEach(() => { window.removeEventListener(PREVIEW_OPEN_EVENT, onOpen); });

// The page a card shows is the one its question names (preview_slug on the question); a
// card-level slug draws nothing.
const QP = { question: "Pick one?", header: "Choice", options: [{ label: "A" }, { label: "B" }], preview_slug: "feed-board" };

function card(overrides = {}) {
  renderQuestionUI({
    id: "q1",
    sessionId: "asker",
    displayId: "main",
    questions: [{ question: "Pick one?", header: "Choice", options: [{ label: "A" }, { label: "B" }] }],
    cancelLabel: "Skip",
    submitLabel: "Submit",
    submitIcon: "ph-check",
    onCancel: vi.fn(),
    onSubmit: vi.fn(),
    ...overrides,
  });
}

describe("the question card's Open preview button", () => {
  it("is drawn with the page's slug when the card names one, and is a real button with a name", () => {
    card({ questions: [QP] });
    const btn = document.querySelector('[data-act="open-preview"]');
    expect(btn).not.toBeNull();
    expect(btn.tagName).toBe("BUTTON");
    expect(btn.dataset.slug).toBe("feed-board");
    expect(btn.getAttribute("aria-label")).toBe("Open preview");
    expect(btn.querySelector("i.ph-monitor-play")).not.toBeNull();
  });

  it("is absent when the chat has no preview", () => {
    card();
    expect(document.querySelector('[data-act="open-preview"]')).toBeNull();
  });

  it("is absent for a card-level slug: only a question's own slug draws a page", () => {
    card({ previewSlug: "feed-board" });
    expect(document.querySelector('[data-act="open-preview"]')).toBeNull();
    setSettings({ [AUTO_OPEN_PREVIEW_KEY]: true });
    card({ id: "q9", previewSlug: "feed-board" });
    expect(opened).toEqual([]);
  });

  it("opens exactly the named page on a click, as a user open, and leaves the card up", () => {
    card({ questions: [QP] });
    document.querySelector('[data-act="open-preview"]').click();
    expect(opened).toEqual([{ slug: "feed-board", background: false }]);
    expect(document.querySelector(".prompt-card")).not.toBeNull();
    expect(document.querySelector(".prompt-collapsed")).toBeNull();
  });
});

describe("the question card's own Open preview button (a card that names no page)", () => {
  const btn = () => document.querySelector('[data-act="open-chat-preview"]');

  it("shows in the header when the chat has a preview, even though no question names a page", async () => {
    card();
    await vi.waitFor(() => expect(btn()).not.toBeNull());
    expect(btn().tagName).toBe("BUTTON");
    expect(btn().getAttribute("aria-label")).toBe("Open preview");
    expect(btn().closest(".prompt-card__header")).not.toBeNull();
    expect(btn().querySelector("i.ph-monitor-play")).not.toBeNull();
  });

  it("opens the chat's preview panel on a click (no page picked), as a user open, and leaves the card up", async () => {
    card();
    await vi.waitFor(() => expect(btn()).not.toBeNull());
    btn().click();
    expect(opened).toEqual([{ slug: "", background: false, chatId: undefined }]);
    expect(document.querySelector(".prompt-card")).not.toBeNull();
    expect(document.querySelector(".prompt-collapsed")).toBeNull();
  });

  it("is absent when the chat has no preview", async () => {
    invokeMock.mockImplementation(async () => []);
    card();
    await new Promise((r) => setTimeout(r, 30));
    expect(btn()).toBeNull();
  });

  it("is absent when a question already carries its own page tile", async () => {
    card({ questions: [QP] });
    await new Promise((r) => setTimeout(r, 30));
    expect(btn()).toBeNull();
  });
});

describe("opening the related preview by itself", () => {
  it("does nothing while the setting is off (the default)", () => {
    card({ questions: [QP] });
    expect(opened).toEqual([]);
  });

  // The page is looked up among the chat's pushed pages first, so an open lands a tick later.
  const settle = () => new Promise((r) => setTimeout(r, 20));

  it("opens the page once when the setting is on, as a background open, and the keyboard stays on the card", async () => {
    setSettings({ [AUTO_OPEN_PREVIEW_KEY]: true });
    card({ questions: [QP] });
    await vi.waitFor(() => expect(opened).toEqual([{ slug: "feed-board", background: true, chatId: "main" }]));
    expect(document.activeElement?.closest(".prompt-q__opts")).not.toBeNull();
  });

  it("opens a card's page only once however often the card mounts again", async () => {
    setSettings({ [AUTO_OPEN_PREVIEW_KEY]: true });
    card({ questions: [QP] });
    await vi.waitFor(() => expect(opened).toHaveLength(1));
    document.body.innerHTML = "";
    card({ questions: [QP] });
    await settle();
    expect(opened).toHaveLength(1);
    document.body.innerHTML = "";
    card({ id: "q2", questions: [QP] });
    await vi.waitFor(() => expect(opened).toHaveLength(2));
  });

  it("does not use up a card's one open while no view was listening, so a later render still opens it", async () => {
    setSettings({ [AUTO_OPEN_PREVIEW_KEY]: true });
    window.removeEventListener(PREVIEW_OPEN_EVENT, onOpen);
    card({ questions: [QP] });
    await settle();
    expect(opened).toEqual([]);
    document.body.innerHTML = "";
    window.addEventListener(PREVIEW_OPEN_EVENT, onOpen);
    card({ questions: [QP] });
    await vi.waitFor(() => expect(opened).toEqual([{ slug: "feed-board", background: true, chatId: "main" }]));
  });

  it("opens nothing for a card with no page, and not while the chat's preview is popped out", async () => {
    setSettings({ [AUTO_OPEN_PREVIEW_KEY]: true });
    card();
    await settle();
    expect(opened).toEqual([]);
    localStorage.setItem("cc_preview_panel_popped:main", "1");
    card({ id: "q3", questions: [QP] });
    await settle();
    expect(opened).toEqual([]);
  });
});

describe("a Feed row that names a page", () => {
  const row = (over = {}) => ({ kind: "report", previewSlug: "feed-board", ...over });
  const h = { previews: [{ slug: "feed-board", title: "Feed board", id: "p1", version: 1 }] };

  it("offers Open preview carrying the slug", () => {
    const html = openPreviewRowBtnHtml(row(), h);
    expect(html).toContain('data-act="open-preview"');
    expect(html).toContain('data-slug="feed-board"');
  });

  it("offers nothing without a slug, for a page not in the list, or on a preview row that draws its own tile", () => {
    expect(openPreviewRowBtnHtml(row({ previewSlug: undefined }), h)).toBe("");
    expect(openPreviewRowBtnHtml(row(), { previews: [] })).toBe("");
    expect(openPreviewRowBtnHtml(row({ kind: "preview" }), h)).toBe("");
  });
});
