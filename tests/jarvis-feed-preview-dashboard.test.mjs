// @vitest-environment jsdom
// asserts: src/views/sessions/chat-dashboard/chat-dashboard.ts, src/views/sessions/chat-dashboard/feed-html.ts, src/views/sessions/chat-dashboard/preview-tiles.ts

// A page another project's chat pushed shows on the Jarvis Feed as a tile and opens in place (Joe, 2026-12-30: "i can see any
// projects preview inside of the jarvis/mainmain chat"). The Jarvis chat's preview list is the whole store, so the
// project's slug is found, and the tile's open names the page's id so a slug two projects pushed opens the right one.

import { describe, it, expect, beforeEach, vi } from "vitest";
import "./helpers/stop-global-stream.mjs";
import { toolUseEvent, userEvent } from "./helpers/chat-events.mjs";

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock("../src/shared/ipc.ts", () => ({ invoke: invokeMock }));

const { ChatRenderer } = await import("../src/shared/chat/chat-renderer.ts");
const { setSettings } = await import("../src/shared/state.ts");
const { sessionEvents } = await import("../src/shared/chat/event-store.ts");
const { ChatDashboard } = await import("../src/views/sessions/chat-dashboard/chat-dashboard.ts");
const { setFeedApi } = await import("../src/views/sessions/chat-dashboard/feed-api.ts");
const { PREVIEW_OPEN_EVENT } = await import("../src/shared/chat/chat-preview-card.ts");
const { state } = await import("../src/views/sessions/state.ts");
const { thinkingBarHtml } = await import("../src/views/sessions/session-thinking-bar.ts");

const JARVIS = "jarvis-chat";
const ZNG = "zng-main";
const NOW = Date.now();
const ok = (id) => ({ type: "tool_result", tool_use_id: id, output: { type: "text", text: "{\"ok\":true}" }, is_error: false, timestamp: 0 });
// The project's transcript: Joe asked, the chat pushed a page and said so in an artifact message naming its slug.
const TRANSCRIPT = [
  userEvent("show me the compare", NOW - 5000),
  toolUseEvent("mcp__cc_conductor__send_message", { kind: "artifact", verdict: "Compare page", text: "The compare page is ready.", preview: "compare" }, "send-1", NOW - 3000),
  ok("send-1"),
  toolUseEvent("mcp__cc_conductor__report_turn_status", { status: "done" }, "st-1", NOW - 2000),
  ok("st-1"),
];
const page = (id, session_id, at) => ({ id, slug: "compare", title: "Compare", source: "chat_card", session_id, version: 1, created_at: new Date(at).toISOString(), versions: [], shared: false });

beforeEach(() => {
  document.body.innerHTML = "";
  invokeMock.mockReset();
  invokeMock.mockImplementation((cmd) => {
    if (cmd === "load_history_page") return Promise.resolve({ events: [], oldest_seq: 0, newest_seq: -1, has_more: false });
    if (cmd === "load_dashboard_digest") return Promise.resolve({ events: [], continues_from: null });
    if (cmd === "attention_queue") return Promise.resolve({ items: [] });
    // Two projects pushed a page of one slug; the other project's is the newer.
    if (cmd === "list_previews") return Promise.resolve([page("pv-other", "other-main", NOW - 1000), page("pv-zng", ZNG, NOW - 3000)]);
    if (cmd === "get_preview") return Promise.resolve({ ...page("pv-zng", ZNG, NOW - 3000), html: "<p>compare</p>" });
    if (cmd === "render_preview_doc") return Promise.resolve("about:blank");
    if (cmd === "list_channel_messages") return Promise.resolve({ messages: [] });
    if (cmd === "get_skipped_question_marks" || cmd === "list_subchat_cards" || cmd === "ask_list_threads" || cmd === "list_message_drafts") return Promise.resolve([]);
    return Promise.resolve(undefined);
  });
  const load = sessionEvents.loadInitial.bind(sessionEvents);
  const events = sessionEvents.events.bind(sessionEvents);
  const subscribe = sessionEvents.subscribe.bind(sessionEvents);
  vi.spyOn(sessionEvents, "loadInitial").mockImplementation(async (id, ...rest) => (id === ZNG ? TRANSCRIPT : load(id, ...rest)));
  vi.spyOn(sessionEvents, "events").mockImplementation((id) => (id === ZNG ? TRANSCRIPT : events(id)));
  vi.spyOn(sessionEvents, "subscribe").mockImplementation((id, fn) => (id === ZNG ? () => {} : subscribe(id, fn)));
  const marks = async () => ({ dismissed: {}, restored: {}, gone: {}, seen: {}, pinned: {}, muted: {}, ticked: {}, recaps: [] });
  setFeedApi({ load: marks, mark: marks, gone: marks, unclear: marks });
  state.renderer = null;
  state.sessions = [
    { session_id: JARVIS, kind: "interactive", jarvis: true, project_id: "jarvis", cwd: "C:/jarvis" },
    // A project is listed (and its transcript read) while one of its chats is at work.
    { session_id: ZNG, kind: "interactive", project_id: "zng", cwd: "C:/zng", name: "zng", busy: true },
    { session_id: "other-main", kind: "interactive", project_id: "other", cwd: "C:/other", name: "other", busy: true },
  ];
  globalThis.window.__TAURI__ = {};
  globalThis.IntersectionObserver = class { observe() {} disconnect() {} unobserve() {} };
  setSettings({});
});

describe("the Jarvis Feed's page card of another project", () => {
  it("draws the project's own page as a tile and opens it by id, though another project pushed the same slug later", async () => {
    const pane = document.createElement("div");
    pane.className = "session-pane";
    pane.innerHTML = `<div class="session-messages"></div><div class="composer-shell">${thinkingBarHtml()}<div class="session-composer"></div></div>`;
    document.body.appendChild(pane);
    const r = new ChatRenderer(pane.querySelector(".session-messages"));
    await r.attach(JARVIS);
    await r.loadFromStore();
    state.renderer = r;
    new ChatDashboard(pane, r);
    await vi.waitFor(() => expect(pane.querySelector(".fd-item .fd-pv")).not.toBeNull(), { timeout: 4000, interval: 20 });
    // The Jarvis chat's read names no chat, so the whole store comes back (a scoped read held only its own pages).
    expect(invokeMock.mock.calls.filter(([cmd]) => cmd === "list_previews").every(([, a]) => a.sessionId === null)).toBe(true);
    const tile = pane.querySelector(".fd-item .fd-pv");
    expect(tile.dataset.id).toBe("pv-zng");
    const opened = [];
    window.addEventListener(PREVIEW_OPEN_EVENT, (e) => opened.push(e.detail));
    tile.click();
    expect(opened).toEqual([{ slug: "compare", id: "pv-zng" }]);
  });
});
