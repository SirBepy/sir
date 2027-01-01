// @vitest-environment jsdom
// asserts: src/views/sessions/chat-dashboard/chat-dashboard.ts, src/views/sessions/chat-dashboard/phone-pages.ts, src/views/sessions/chat-dashboard/chat-view-pref.ts, src/shared/chat/dashboard/phone-counts.ts

// A main chat on the phone draws the dashboard as two swipe pages: the left
// column on Feed (the one it opens on) and the right column on Progress. Jarvis's
// chat has a third, Dashboard, before them (its usage dials, Joe 2026-12-31). The
// transcript is not a page: the status icon in the message box opens it as the chat
// sheet, and Android Back closes it. Any other chat keeps Messages.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import "./helpers/stop-global-stream.mjs";
import { userEvent, toolUseEvent } from "./helpers/chat-events.mjs";

const { ChatRenderer } = await import("../src/shared/chat/chat-renderer.ts");
const { resetTransportForTests } = await import("../src/shared/transport.ts");
const { setSettings } = await import("../src/shared/state.ts");
const { attachChatDashboard, chatDashboardSessionsChanged, currentChatDashboard, detachChatDashboard } = await import("../src/views/sessions/chat-dashboard/chat-dashboard.ts");
const { deriveDashboard } = await import("../src/shared/chat/dashboard/dashboard-model.ts");
const { waitsOnJoe } = await import("../src/shared/chat/dashboard/phone-counts.ts");
const { thinkingBarHtml } = await import("../src/views/sessions/session-thinking-bar.ts");
const { state } = await import("../src/views/sessions/state.ts");
const { handleBack, resetBackButtonForTests } = await import("../src/shared/back-button.ts");

const SEND = "mcp__cc_conductor__send_message";
let seq = 0;
const ok = (id) => ({ type: "tool_result", tool_use_id: id, output: { type: "text", text: "{}" }, is_error: false, timestamp: 0 });
const send = (input) => { const id = `m${++seq}`; return [toolUseEvent(SEND, input, id), ok(id)]; };
const settled = (check) => vi.waitFor(check, { timeout: 5000, interval: 5 });

const MAIN = "main-1";
const sub = { session_id: "sub-1", subchat_of: MAIN, busy: true };

beforeEach(() => {
  document.body.innerHTML = "";
  // No __TAURI__: the remote (phone) transport.
  globalThis.window.__TAURI__ = undefined;
  globalThis.window.matchMedia = (q) => ({ matches: q.includes("max-width"), media: q, addEventListener() {}, removeEventListener() {} });
  globalThis.fetch = vi.fn(async () => { throw new Error("offline"); });
  resetTransportForTests();
  setSettings({ chatView: "messages" });
  state.sessions = [{ session_id: MAIN }, sub];
});
afterEach(() => {
  detachChatDashboard();
  state.sessions = [];
});

function mountPane() {
  const pane = document.createElement("div");
  pane.className = "session-pane";
  pane.innerHTML = `<header class="session-header"></header><div class="session-statusbar-host"></div><div class="session-messages"></div><div class="next-chip-slot"></div><div class="composer-shell">${thinkingBarHtml()}<div class="session-composer"></div></div>`;
  document.body.appendChild(pane);
  const r = new ChatRenderer(pane.querySelector(".session-messages"));
  r.sessionId = MAIN;
  return { pane, r };
}

const classes = (el) => [...el.children].map((c) => c.classList[0]);
const tab = (pane, label) => [...pane.querySelectorAll(".cdp-tab")].find((t) => t.textContent.startsWith(label));

describe("phone dashboard pages", () => {
  it("puts the two columns on their own pages, opening on Feed, and the transcript in the chat sheet", () => {
    const { pane, r } = mountPane();
    attachChatDashboard(pane, r);
    expect(pane.getAttribute("data-chat-view")).toBe("pages");
    // The message box stands under both pages, with the icon that opens the chat inside it.
    expect(classes(pane)).toEqual(["session-header", "session-statusbar-host", "cdp-body", "next-chip-slot", "composer-shell"]);
    expect(classes(pane.querySelector(".cdp-body"))).toEqual(["cdp-tabs", "cdp-scroller", "cs-scrim", "cs-dock"]);
    expect(pane.querySelector(".cs-panel > .session-messages")).not.toBeNull();
    expect(pane.querySelector(".composer-shell .cs-ib")).not.toBeNull();
    expect(pane.hasAttribute("data-chat-sheet")).toBe(true);
    const pages = [...pane.querySelectorAll(".cdp-col")];
    expect(pages.map((p) => p.querySelector(".cdash-col").classList[1])).toEqual(["cdash-dash", "cdash-left", "cdash-right"]);
    expect(pages.map((p) => p.dataset.page)).toEqual(["0", "1", "2"]);
    expect(pane.querySelectorAll(".cdp-tab")).toHaveLength(3);
    expect(tab(pane, "Chat")).toBeUndefined();
    expect(tab(pane, "Feed").getAttribute("aria-selected")).toBe("true");
    expect(tab(pane, "Needs you")).toBeUndefined();
    // A project's main chat has the Dashboard page too, with nothing on it yet.
    expect(tab(pane, "Dashboard")).not.toBeUndefined();
    expect(pane.querySelector('.cdp-page[data-key="dashboard"] .cdash-dash').children).toHaveLength(0);
    expect(pane.querySelector('[data-zone="usage"]')).toBeNull();
  });

  it("puts the usage card on Jarvis's Dashboard page, and still opens on Feed", () => {
    state.sessions = [{ session_id: MAIN, jarvis: true }, sub];
    const { pane, r } = mountPane();
    attachChatDashboard(pane, r);
    expect([...pane.querySelectorAll(".cdp-tab")].map((t) => t.dataset.key)).toEqual(["dashboard", "feed", "progress"]);
    expect([...pane.querySelectorAll(".cdp-tab")].map((t) => t.firstChild.textContent)).toEqual(["Dashboard", "Feed", "Progress"]);
    const pages = [...pane.querySelectorAll(".cdp-col")];
    expect(pages.map((p) => p.dataset.key)).toEqual(["dashboard", "feed", "progress"]);
    expect(pages.map((p) => p.dataset.page)).toEqual(["0", "1", "2"]);
    expect(pages[0].querySelector(".cdash-dash")).not.toBeNull();
    expect(pages[0].querySelector('[data-zone="usage"]')).not.toBeNull();
    expect(tab(pane, "Feed").getAttribute("aria-selected")).toBe("true");
  });

  it("draws the usage card on the Dashboard page when the chat list only later names the open chat Jarvis", async () => {
    const { pane, r } = mountPane();
    attachChatDashboard(pane, r);
    expect(pane.querySelector('[data-zone="usage"]')).toBeNull();
    state.sessions = [{ session_id: MAIN, jarvis: true }, sub];
    chatDashboardSessionsChanged();
    await settled(() => expect(pane.querySelector('.cdp-page[data-key="dashboard"] [data-zone="usage"]')).not.toBeNull());
    expect(pane.querySelectorAll(".cdp-body")).toHaveLength(1);
    expect(tab(pane, "Feed").getAttribute("aria-selected")).toBe("true");
  });

  it("opens the chat sheet from the status icon and closes it on Android Back, leaving the pages as they were", () => {
    resetBackButtonForTests();
    const { pane, r } = mountPane();
    attachChatDashboard(pane, r);
    tab(pane, "Progress").click();
    const dock = pane.querySelector(".cs-dock");
    const icon = pane.querySelector(".composer-shell .cs-ib");
    expect(dock.hasAttribute("data-open")).toBe(false);
    icon.click();
    expect(dock.hasAttribute("data-open")).toBe(true);
    expect(pane.hasAttribute("data-sheet-open")).toBe(true);
    expect(icon.getAttribute("aria-expanded")).toBe("true");
    handleBack();
    expect(dock.hasAttribute("data-open")).toBe(false);
    expect(pane.hasAttribute("data-sheet-open")).toBe(false);
    expect(icon.getAttribute("aria-expanded")).toBe("false");
    expect(tab(pane, "Progress").getAttribute("aria-selected")).toBe("true");
    // A second Back, with nothing open, does nothing to the sheet.
    handleBack();
    expect(dock.hasAttribute("data-open")).toBe(false);
    // The icon toggles it too, and the scrim over the pages closes it.
    icon.click();
    expect(dock.hasAttribute("data-open")).toBe(true);
    pane.querySelector(".cs-scrim").click();
    expect(dock.hasAttribute("data-open")).toBe(false);
  });

  it("selects the tab Joe taps and keeps that page across a redraw", async () => {
    const { pane, r } = mountPane();
    attachChatDashboard(pane, r);
    tab(pane, "Progress").click();
    for (const ev of [userEvent("hi"), ...send({ kind: "blocker", verdict: "Stuck", text: "no token" })]) r.handleEvent(ev);
    await settled(() => expect(pane.querySelector(".cdash-left .fd-row")).not.toBeNull());
    expect(tab(pane, "Progress").getAttribute("aria-selected")).toBe("true");
  });

  it("counts what waits on Joe on Feed and the working subs on Progress, and shows no zero", async () => {
    const { pane, r } = mountPane();
    attachChatDashboard(pane, r);
    const needs = () => tab(pane, "Feed").querySelector(".cdp-count");
    expect(needs().hidden).toBe(true);
    for (const ev of [userEvent("hi"), ...send({ kind: "answer", verdict: "Yes", text: "it works" })]) r.handleEvent(ev);
    await settled(() => expect(pane.querySelector(".cdash-left .fd-row")).not.toBeNull());
    expect(needs().hidden).toBe(true);
    for (const ev of [userEvent("and now?"), ...send({ kind: "blocker", verdict: "Stuck", text: "no token" })]) r.handleEvent(ev);
    await settled(() => expect(needs().textContent).toBe("1"));
    await settled(() => expect(tab(pane, "Progress").querySelector(".cdp-count").textContent).toBe("1"));
  });

  it("draws the pages only once the chat is known to be a main chat", () => {
    state.sessions = [{ session_id: MAIN }];
    const { pane, r } = mountPane();
    const before = pane.innerHTML;
    expect(attachChatDashboard(pane, r)).toBeNull();
    expect(pane.innerHTML).toBe(before);
    state.sessions = [{ session_id: MAIN }, sub];
    chatDashboardSessionsChanged();
    expect(pane.getAttribute("data-chat-view")).toBe("pages");
  });

  it("gives the pane its rows back when it stops being phone-sized", () => {
    const { pane, r } = mountPane();
    const before = classes(pane);
    attachChatDashboard(pane, r);
    globalThis.window.matchMedia = (q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} });
    chatDashboardSessionsChanged();
    expect(classes(pane)).toEqual(before);
    expect(pane.hasAttribute("data-chat-view")).toBe(false);
    expect(pane.hasAttribute("data-chat-sheet")).toBe(false);
    expect(pane.querySelector(".cs-ib")).toBeNull();
  });

  it("leaves nothing of itself on a pane that is rebuilt for the next chat", async () => {
    const { pane, r } = mountPane();
    attachChatDashboard(pane, r);
    pane.innerHTML = `<div class="session-messages"></div>`;
    await settled(() => expect(pane.hasAttribute("data-chat-view")).toBe(false));
    expect(pane.style.getPropertyValue("--cdp-bar-h")).toBe("");
    expect(currentChatDashboard()).toBeNull();
    expect(classes(pane)).toEqual(["session-messages"]);
  });

  it("keeps the message box focused when it appears or leaves while Joe is typing", () => {
    const { pane, r } = mountPane();
    const box = document.createElement("textarea");
    pane.querySelector(".session-composer").appendChild(box);
    box.focus();
    attachChatDashboard(pane, r);
    expect(document.activeElement).toBe(box);
    detachChatDashboard();
    expect(document.activeElement).toBe(box);
  });

  it("clears room on the columns for a permission card standing on the message box under every page", () => {
    let resized;
    globalThis.ResizeObserver = class { constructor(cb) { resized = cb; } observe() {} disconnect() {} };
    const { pane, r } = mountPane();
    const host = document.createElement("div");
    host.id = "prompt-card-host";
    host.className = "prompt-card-host--composer";
    host.innerHTML = `<div class="prompt-card"></div>`;
    Object.defineProperty(host.firstChild, "offsetHeight", { value: 120 });
    pane.querySelector(".session-composer").appendChild(host);
    attachChatDashboard(pane, r);
    resized();
    expect(pane.style.getPropertyValue("--cdp-bar-h")).toBe("128px");
    expect(host.closest(".cdp-scroller")).toBeNull();
    delete globalThis.ResizeObserver;
  });
});

describe("the Needs you number", () => {
  const rows = (events) => {
    const r = new ChatRenderer(document.createElement("div"));
    for (const ev of events) r.handleEvent(ev);
    return r.messages;
  };

  it("leaves out answers, reports and dismissed rows, and counts the open question", () => {
    const messages = rows([
      userEvent("one"), ...send({ kind: "answer", verdict: "Yes", text: "ok" }),
      userEvent("two"), ...send({ kind: "report", verdict: "Done", text: "built" }),
      userEvent("three"), ...send({ kind: "do_this", verdict: "Log in", text: "open the page" }),
    ]);
    const input = { messages, plans: [], busy: false };
    expect(waitsOnJoe(deriveDashboard(input), input)).toBe(1);
    const doThis = deriveDashboard(input).left.find((z) => z.id === "feed").state.live.find((row) => row.kind === "do_this");
    const dismissed = { ...input, feed: { dismissed: new Set([doThis.key]), restored: new Set() } };
    expect(waitsOnJoe(deriveDashboard(dismissed), dismissed)).toBe(0);
    const asking = { ...input, openCard: { id: "q1", questions: ["Which one?"] } };
    expect(waitsOnJoe(deriveDashboard(asking), asking)).toBe(2);
  });

  it("counts no Feed row while the chat's dismissed state is still being read, so a cleared card never shows as a number", () => {
    const messages = rows([userEvent("three"), ...send({ kind: "do_this", verdict: "Log in", text: "open the page" })]);
    const input = { messages, plans: [], busy: false };
    expect(waitsOnJoe(deriveDashboard(input), input, false)).toBe(0);
    expect(waitsOnJoe(deriveDashboard(input), input, true)).toBe(1);
    // An open question is not a Feed row: it counts at once.
    const asking = { ...input, openCard: { id: "q1", questions: ["Which one?"] } };
    expect(waitsOnJoe(deriveDashboard(asking), asking, false)).toBe(1);
  });
});
