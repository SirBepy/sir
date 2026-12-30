// @vitest-environment jsdom
// asserts: src/shared/chat/dashboard/jarvis-feed.ts, src/views/sessions/chat-dashboard/jarvis-source.ts, src/views/sessions/chat-dashboard/chat-dashboard.ts, src/views/sessions/chat-dashboard/feed-card.ts

// A draft a Jarvis sub wrote in another project reaches the Jarvis Feed (Joe, 2026-12-30: "the draft is in the chat, but not in the feed").
// The drafts store is per project, and the queue names the writer's MAIN chat as the chat that shows the draft, which for a Jarvis sub
// is Jarvis itself: the queue's ask was dropped as "Jarvis already draws its own" while Jarvis's own store (jarvis-home) never lists
// a draft of zng. Fixtures are the real sub of 2026-12-30: "lenar-earnin-reply", a Jarvis sub that ran in zng.

import { describe, it, expect, beforeEach, vi } from "vitest";
import "./helpers/stop-global-stream.mjs";

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock("../src/shared/ipc.ts", () => ({ invoke: invokeMock }));

const { ChatRenderer } = await import("../src/shared/chat/chat-renderer.ts");
const { setSettings } = await import("../src/shared/state.ts");
const { ChatDashboard } = await import("../src/views/sessions/chat-dashboard/chat-dashboard.ts");
const { jarvisFaces, JarvisSource } = await import("../src/views/sessions/chat-dashboard/jarvis-source.ts");
const { state } = await import("../src/views/sessions/state.ts");
const { thinkingBarHtml } = await import("../src/views/sessions/session-thinking-bar.ts");
const { withJarvisAsks } = await import("../src/shared/chat/dashboard/jarvis-feed.ts");

const JARVIS = "jarvis-chat";
const ZNG = "zng-main";
const SUB = "sub-lenar";
const NOW = Date.now();
const draft = () => ({
  id: "d1", topic: "sc-57137 EarnIn testing notes", brief: "", receipts: [], state: "needs-you", origin_session_id: SUB, origin_label: "lenar-earnin-reply", origin_main_session_id: JARVIS,
  turn: 1, created_at: new Date(NOW - 60_000).toISOString(), updated_at: new Date(NOW - 30_000).toISOString(), seen_by_origin: true,
  variants: [{ recipient: "Lenar", handle_n: 1, current: 1, versions: [{ n: 1, body: "Yes, I'll update the text as soon as Airion sends it.", author: "ai", note: "", created_at: "" }], person: null, platform: "Slack", sent: false, target: null }],
});
/** The queue's item for it: the writer's main chat (Jarvis) is the chat, the draft's project (zng) the project. */
const queueItem = () => ({
  id: `${JARVIS}/draft:d1`, chat_id: JARVIS, project_id: "zng", kind: "draft", title: "sc-57137 EarnIn testing notes", text: "Lenar", age_ms: 30_000,
  at_ms: NOW - 30_000, source: { source: "draft", id: "d1" }, rank: 1,
});
const ask = (over = {}) => ({
  id: `${JARVIS}/draft:d1`, chatId: JARVIS, projectId: "zng", kind: "draft", title: "x", text: "Lenar", ageMs: 30_000, rank: 1, at: NOW - 30_000,
  sourceId: "d1", cwd: "C:/zng", projectName: "zng", machineId: null, openId: ZNG, storeChat: ZNG, ...over,
});
const side = (asks) => ({ asks, projects: [], faces: {}, look: "p1" });

describe("withJarvisAsks: a draft the queue gives to Jarvis", () => {
  it("is a draft card once Jarvis's own store is read and does not hold it, and names the project's chat as its store", () => {
    const drafts = (own) => withJarvisAsks([], side([ask()]), JARVIS, undefined, undefined, undefined, own).filter((c) => c.kind === "draft");
    const [card] = drafts(true);
    expect(card.draftId).toBe("d1");
    // Edits, Send and Copy go to zng's store, never Jarvis's.
    expect(card.ask.storeChat).toBe(ZNG);
    // Before the store is read nothing is guessed: a draft of Jarvis's own project would show twice.
    expect(drafts(false)).toHaveLength(0);
  });

  it("never doubles a draft that Jarvis's own store already lists", () => {
    const own = [{ key: "draft:d1|Lenar", kind: "draft", draftId: "d1", tone: "primary", verdict: "x", text: "x", at: 1, order: -1, turn: null, writer: { id: null, name: "this chat", own: true }, live: false, contextKey: null, cleared: null }];
    const out = withJarvisAsks(own, side([ask({ storeChat: undefined })]), JARVIS, undefined, undefined, undefined, true);
    expect(out.filter((c) => c.draftId === "d1")).toHaveLength(1);
  });

  it("leaves another kind of ask Jarvis holds to Jarvis's own rows", () => {
    const out = withJarvisAsks([], side([ask({ kind: "stuck" })]), JARVIS, undefined, undefined, undefined, true);
    expect(out).toHaveLength(0);
  });
});

describe("the queue's draft item as an ask", () => {
  it("names a chat of the draft's project as the store when the item's chat sits in another project", () => {
    state.sessions = [
      { session_id: JARVIS, jarvis: true, project_id: "jarvis", cwd: "C:/jarvis" },
      { session_id: ZNG, project_id: "zng", cwd: "C:/zng", name: "zng" },
      { session_id: SUB, project_id: "zng", cwd: "C:/zng", name: "lenar-earnin-reply", subchat_of: JARVIS },
    ];
    invokeMock.mockReset();
    invokeMock.mockImplementation((cmd) => (cmd === "attention_queue" ? Promise.resolve({ items: [queueItem()] }) : Promise.resolve(undefined)));
    const src = new JarvisSource(() => {});
    src.ensure();
    return vi.waitFor(() => {
      const a = src.side(state.sessions, false).asks;
      expect(a).toHaveLength(1);
      expect(a[0].storeChat).toBe(ZNG);
    }).finally(() => src.dispose());
  });

  it("names no other store for a draft in the item's own chat's project", () => {
    state.sessions = [{ session_id: ZNG, project_id: "zng", cwd: "C:/zng", name: "zng" }];
    invokeMock.mockReset();
    invokeMock.mockImplementation((cmd) => (cmd === "attention_queue" ? Promise.resolve({ items: [{ ...queueItem(), chat_id: ZNG }] }) : Promise.resolve(undefined)));
    const src = new JarvisSource(() => {});
    src.ensure();
    return vi.waitFor(() => {
      const a = src.side(state.sessions, false).asks;
      expect(a).toHaveLength(1);
      expect(a[0].storeChat).toBeUndefined();
    }).finally(() => src.dispose());
  });
});

describe("the Jarvis dashboard", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    invokeMock.mockReset();
    invokeMock.mockImplementation((cmd, args) => {
      if (cmd === "load_history_page") return Promise.resolve({ events: [], oldest_seq: 0, newest_seq: -1, has_more: false });
      if (cmd === "load_dashboard_digest") return Promise.resolve({ events: [], continues_from: null });
      if (cmd === "attention_queue") return Promise.resolve({ items: [queueItem()] });
      // The store is per project: only zng's holds the draft the Jarvis sub wrote there.
      if (cmd === "list_message_drafts") return Promise.resolve({ drafts: args.sessionId === ZNG ? [draft()] : [] });
      if (cmd === "list_channel_messages") return Promise.resolve({ messages: [] });
      if (cmd === "get_skipped_question_marks" || cmd === "list_subchat_cards" || cmd === "list_previews" || cmd === "ask_list_threads") return Promise.resolve([]);
      return Promise.resolve(undefined);
    });
    state.renderer = null;
    state.sessions = [
      { session_id: JARVIS, jarvis: true, project_id: "jarvis", cwd: "C:/jarvis" },
      { session_id: ZNG, project_id: "zng", cwd: "C:/zng", name: "zng" },
      { session_id: SUB, project_id: "zng", cwd: "C:/zng", name: "lenar-earnin-reply", subchat_of: JARVIS },
    ];
    globalThis.window.__TAURI__ = {};
    globalThis.IntersectionObserver = class { observe() {} disconnect() {} unobserve() {} };
    setSettings({});
  });

  it("draws a Jarvis sub's draft from another project as a card with Copy, edited through that project's store", async () => {
    const pane = document.createElement("div");
    pane.className = "session-pane";
    pane.innerHTML = `<div class="session-messages"></div><div class="composer-shell">${thinkingBarHtml()}<div class="session-composer"></div></div>`;
    document.body.appendChild(pane);
    const r = new ChatRenderer(pane.querySelector(".session-messages"));
    await r.attach(JARVIS);
    await r.loadFromStore();
    state.renderer = r;
    new ChatDashboard(pane, r);
    await vi.waitFor(() => expect(pane.querySelector(".fd-item .fd-dr-text")?.textContent ?? "").toContain("Airion sends it"), { timeout: 4000, interval: 20 });
    expect(invokeMock.mock.calls.some(([cmd, a]) => cmd === "list_message_drafts" && a.sessionId === ZNG)).toBe(true);
    pane.querySelector(".fd-item .fd-dr-text").click();
    await vi.waitFor(() => expect(pane.querySelector(".fd-item .fd-dr-ed [data-act='fd-dr-copy']")).not.toBeNull(), { timeout: 4000, interval: 20 });
    const body = pane.querySelector(".fd-item .fd-dr-body");
    body.textContent = "Yes, I will update it.";
    body.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    await vi.waitFor(() => {
      const write = invokeMock.mock.calls.find(([cmd]) => cmd === "set_draft_body");
      // Jarvis's own store does not hold it: the write names zng's chat.
      expect(write?.[1]).toMatchObject({ sessionId: ZNG, id: "d1" });
    }, { timeout: 4000, interval: 20 });
  });
});
