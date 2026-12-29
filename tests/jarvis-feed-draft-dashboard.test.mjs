// @vitest-environment jsdom
// asserts: src/views/sessions/chat-dashboard/chat-dashboard.ts, src/views/sessions/chat-dashboard/feed-card.ts

// A draft another project's chat wrote shows on the Jarvis Feed as a real draft card (Joe, 2026-12-29: he had to open the
// project to copy it). The drafts store is per project, so the Jarvis dashboard reads the writing chat's store, never only
// its own, and the card's buttons exist because that read landed.

import { describe, it, expect, beforeEach, vi } from "vitest";
import "./helpers/stop-global-stream.mjs";

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock("../src/shared/ipc.ts", () => ({ invoke: invokeMock }));

const { ChatRenderer } = await import("../src/shared/chat/chat-renderer.ts");
const { setSettings } = await import("../src/shared/state.ts");
const { ChatDashboard } = await import("../src/views/sessions/chat-dashboard/chat-dashboard.ts");
const { state } = await import("../src/views/sessions/state.ts");
const { thinkingBarHtml } = await import("../src/views/sessions/session-thinking-bar.ts");

const JARVIS = "jarvis-chat";
const ZNG = "zng-main";
const draft = {
  id: "d1", topic: "Reply to Lenar", brief: "", receipts: [], state: "needs-you", origin_session_id: ZNG, origin_label: "",
  created_at: "", updated_at: new Date().toISOString(), seen_by_origin: true,
  variants: [{ recipient: "Lenar", handle_n: 1, current: 1, versions: [{ n: 1, body: "Zirtue is fixed.", author: "ai", note: "", created_at: "" }], person: null, platform: "Slack", sent: false, target: null }],
};
const queueItem = {
  id: `${ZNG}/draft:d1`, chat_id: ZNG, project_id: "zng", kind: "draft", title: "Reply to Lenar", text: "Lenar", age_ms: 1000,
  at_ms: Date.now() - 1000, source: { source: "draft", id: "d1" }, rank: 1,
};

beforeEach(() => {
  document.body.innerHTML = "";
  invokeMock.mockReset();
  invokeMock.mockImplementation((cmd, args) => {
    if (cmd === "load_history_page") return Promise.resolve({ events: [], oldest_seq: 0, newest_seq: -1, has_more: false });
    if (cmd === "load_dashboard_digest") return Promise.resolve({ events: [], continues_from: null });
    if (cmd === "attention_queue") return Promise.resolve({ items: [queueItem] });
    // The store is per project: only the writing chat's holds the draft.
    if (cmd === "list_message_drafts") return Promise.resolve({ drafts: args.sessionId === ZNG ? [draft] : [] });
    if (cmd === "list_channel_messages") return Promise.resolve({ messages: [] });
    if (cmd === "get_skipped_question_marks" || cmd === "list_subchat_cards" || cmd === "list_previews" || cmd === "ask_list_threads") return Promise.resolve([]);
    return Promise.resolve(undefined);
  });
  state.renderer = null;
  state.sessions = [
    { session_id: JARVIS, jarvis: true, project_id: "jarvis", cwd: "C:/jarvis" },
    { session_id: ZNG, project_id: "zng", cwd: "C:/zng", name: "zng" },
  ];
  globalThis.window.__TAURI__ = {};
  globalThis.IntersectionObserver = class { observe() {} disconnect() {} unobserve() {} };
  setSettings({});
});

describe("the Jarvis Feed's draft card of another project", () => {
  it("reads the writing chat's drafts store and draws the card's own buttons", async () => {
    const pane = document.createElement("div");
    pane.className = "session-pane";
    pane.innerHTML = `<div class="session-messages"></div><div class="composer-shell">${thinkingBarHtml()}<div class="session-composer"></div></div>`;
    document.body.appendChild(pane);
    const r = new ChatRenderer(pane.querySelector(".session-messages"));
    await r.attach(JARVIS);
    await r.loadFromStore();
    state.renderer = r;
    new ChatDashboard(pane, r);
    // Closed, the card reads the draft's wording (found in the writing chat's store); the words are the way in.
    await vi.waitFor(() => expect(pane.querySelector(".fd-item .fd-dr-text")?.textContent).toContain("Zirtue is fixed."), { timeout: 4000, interval: 20 });
    expect(invokeMock.mock.calls.some(([cmd, a]) => cmd === "list_message_drafts" && a.sessionId === ZNG)).toBe(true);
    pane.querySelector(".fd-item .fd-dr-text").click();
    await vi.waitFor(() => expect(pane.querySelector(".fd-item .fd-dr-ed [data-act='fd-dr-copy']")).not.toBeNull(), { timeout: 4000, interval: 20 });
    // An edit typed here is saved into the writing chat's store, not the Jarvis chat's.
    const body = pane.querySelector(".fd-item .fd-dr-body");
    body.textContent = "Zirtue is fixed, thanks.";
    body.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    await vi.waitFor(() => {
      const write = invokeMock.mock.calls.find(([cmd]) => cmd === "set_draft_body");
      expect(write?.[1]).toMatchObject({ sessionId: ZNG, id: "d1", body: "Zirtue is fixed, thanks." });
    }, { timeout: 4000, interval: 20 });
  });
});
