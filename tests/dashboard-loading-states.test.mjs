// @vitest-environment jsdom
// asserts: src/shared/chat/dashboard/dashboard-feed.ts, src/views/sessions/chat-dashboard/feed-card.ts, src/views/sessions/chat-dashboard/feed-html.ts, src/views/sessions/chat-dashboard/chat-dashboard.ts, src/shared/chat/chat-renderer.ts, src/shared/boot-splash.ts

// Joe, 2026-12-25: "let's make sure that we never really see an empty screen". The phone boot sat on the bare
// background while the main bundle came over the link, and the dashboard's Needs you sat blank while it loaded.
// A surface waiting on data stands with a loading look, and its empty state shows only once the read is done.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import "./helpers/stop-global-stream.mjs";
import { userEvent, toolUseEvent } from "./helpers/chat-events.mjs";

const { ChatRenderer } = await import("../src/shared/chat/chat-renderer.ts");
const { resetTransportForTests } = await import("../src/shared/transport.ts");
const { setSettings } = await import("../src/shared/state.ts");
const { ChatDashboard } = await import("../src/views/sessions/chat-dashboard/chat-dashboard.ts");
const { thinkingBarHtml } = await import("../src/views/sessions/session-thinking-bar.ts");
const { setAnswersApi } = await import("../src/views/sessions/chat-dashboard/answers-api.ts");
const { setFeedApi } = await import("../src/views/sessions/chat-dashboard/feed-api.ts");
const { emptyStore } = await import("../src/shared/chat/dashboard/answers-model.ts");
const { deriveDashboard } = await import("../src/shared/chat/dashboard/dashboard-model.ts");
const { dismissBootSplash, dismissBootSplashOnPaint, resetBootSplashForTest } = await import("../src/shared/boot-splash.ts");

Element.prototype.scrollIntoView ??= () => {};

const SEND = "mcp__cc_conductor__send_message";
const ok = (id) => ({ type: "tool_result", tool_use_id: id, output: { type: "text", text: "{}" }, is_error: false, timestamp: 0 });
const send = (input, id) => [toolUseEvent(SEND, input, id), ok(id)];
const play = (r, events) => { for (const ev of events) r.handleEvent(ev); };
const noMarks = () => ({ dismissed: new Set(), restored: new Set() });
const EMPTY_READ = () => ({ dismissed: {}, restored: {}, seen: {}, gone: {} });

const gate = () => { let open; const p = new Promise((res) => { open = res; }); return { p, open }; };
let marksRead;

beforeEach(() => {
  document.body.innerHTML = "";
  globalThis.window.__TAURI__ = undefined;
  localStorage.clear();
  resetTransportForTests();
  setSettings({});
  marksRead = null;
  setFeedApi({
    async load() { if (marksRead) await marksRead.p; return EMPTY_READ(); },
    async mark() { return EMPTY_READ(); },
    async gone() { return EMPTY_READ(); },
    async unclear() { return EMPTY_READ(); },
    async context() { return { started_by: null, earlier: [], has_more: false }; },
  });
  setAnswersApi({ async load() { return { store: emptyStore(), threads: [] }; }, async mark() { return emptyStore(); }, async rewrite() { return emptyStore(); }, async prewarm() {}, async send() { throw new Error("no"); } });
});
afterEach(() => { setFeedApi(null); setAnswersApi(null); vi.useRealTimers(); });

function mountPane(sessionId = "chat-1") {
  const pane = document.createElement("div");
  pane.className = "session-pane";
  pane.innerHTML = `<div class="session-messages"></div><div class="composer-shell">${thinkingBarHtml()}<div class="session-composer"></div></div>`;
  document.body.appendChild(pane);
  const r = new ChatRenderer(pane.querySelector(".session-messages"));
  r.sessionId = sessionId;
  const dash = new ChatDashboard(pane, r);
  return { pane, r, dash };
}
const feedZone = (pane) => pane.querySelector(".cdash-feed");
const rowsIn = (pane) => [...pane.querySelectorAll(".fd-list .fd-row")];

/** The Feed zone's derived data for one input, or null when the zone is absent. */
function feedOf(input) {
  const d = deriveDashboard({ messages: [], plans: [], ...input });
  const zone = [...d.left, ...d.right].find((z) => z.id === "feed");
  return zone ? zone.state : null;
}

describe("the Feed's derive: loading is not empty", () => {
  it("stands as loading while the reads are out, and is absent only once they say nothing is there", () => {
    expect(feedOf({ feedLoading: true })).toEqual({ live: [], hidden: [], loading: true });
    expect(feedOf({ feedLoading: true, feed: noMarks() })).toEqual({ live: [], hidden: [], loading: true });
    expect(feedOf({ feedLoading: false, feed: noMarks() })).toBeNull();
    expect(feedOf({})).toBeNull();
  });

  it("draws rows it already has at once, loading or not: known content beats a skeleton", () => {
    const r = new ChatRenderer(document.createElement("div"));
    play(r, [userEvent("go"), ...send({ kind: "answer", verdict: "Yes", text: "It does." }, "l1")]);
    const got = feedOf({ messages: r.messages, plans: r.dashPlans, feed: noMarks(), feedLoading: true });
    expect(got.loading).toBeFalsy();
    expect(got.live.map((row) => row.key)).toContain("l1");
  });
});

describe("the Feed card while it loads", () => {
  it("shows shimmer rows (never the bare column, never the empty text) until Joe's marks are read", async () => {
    marksRead = gate();
    const { pane, r } = mountPane();
    play(r, [userEvent("hi")]);
    await vi.waitFor(() => expect(feedZone(pane)).not.toBeNull(), { timeout: 3000 });
    expect(feedZone(pane).classList.contains("is-loading")).toBe(true);
    // Four cards' worth, as the agreed loading pictures draw (docs/design/jarvis-home/ 5 and 10).
    expect(feedZone(pane).querySelectorAll(".fd-skel .fd-skel-row")).toHaveLength(4);
    expect(pane.querySelector(".fd-empty")).toBeNull();
    expect(rowsIn(pane)).toHaveLength(0);
    // The read finds nothing for a chat with no rows: the zone goes, as an empty Feed always has.
    marksRead.open();
    await vi.waitFor(() => expect(feedZone(pane)).toBeNull(), { timeout: 3000 });
  });

  it("keeps the shimmer rows while the chat's history is still loading, then brings the rows in with their stagger", async () => {
    const { pane, r } = mountPane();
    r.historyPending = true;
    play(r, [userEvent("hi")]);
    await vi.waitFor(() => expect(feedZone(pane) && feedZone(pane).classList.contains("is-loading")).toBe(true), { timeout: 3000 });
    expect(rowsIn(pane)).toHaveLength(0);
    // The page lands: its rows replay, and the load says it is done.
    play(r, send({ kind: "answer", verdict: "It copies Shortcut's shape", text: "Same interface." }, "a1"));
    r.historyPending = false;
    if (r.onFlushed) r.onFlushed();
    await vi.waitFor(() => expect(rowsIn(pane)).toHaveLength(1), { timeout: 3000 });
    expect(feedZone(pane).classList.contains("is-loading")).toBe(false);
    expect(rowsIn(pane)[0].closest(".fd-item").classList.contains("is-new")).toBe(true);
  });
});

describe("the boot splash", () => {
  beforeEach(() => { resetBootSplashForTest(); });

  const splash = (opacity) => {
    document.body.insertAdjacentHTML("afterbegin", `<div id="boot-splash" style="opacity:${opacity}"><div class="boot-splash-ring"></div></div>`);
    return document.getElementById("boot-splash");
  };

  it("goes at once when the boot beat its fade-in, so a quick boot never shows it", () => {
    splash(0);
    dismissBootSplash();
    expect(document.getElementById("boot-splash")).toBeNull();
  });

  it("fades out from where it stands once shown, then leaves the page", () => {
    vi.useFakeTimers();
    const el = splash(1);
    dismissBootSplash();
    expect(el.classList.contains("is-gone")).toBe(true);
    expect(el.style.opacity).toBe("0");
    expect(el.isConnected).toBe(true);
    vi.advanceTimersByTime(400);
    expect(el.isConnected).toBe(false);
  });

  it("waits for a window's first element before it goes", async () => {
    splash(0);
    const root = document.createElement("div");
    document.body.appendChild(root);
    dismissBootSplashOnPaint(root);
    expect(document.getElementById("boot-splash")).not.toBeNull();
    root.appendChild(document.createElement("section"));
    await vi.waitFor(() => expect(document.getElementById("boot-splash")).toBeNull());
  });
});
