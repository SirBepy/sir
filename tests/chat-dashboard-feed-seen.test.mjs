// @vitest-environment jsdom
// asserts: src/views/sessions/chat-dashboard/feed-seen.ts, src/views/sessions/chat-dashboard/feed-card.ts, src/views/sessions/chat-dashboard/feed-html.ts, src/views/sessions/chat-dashboard/feed-api.ts, src/shared/chat/dashboard/topic-feed.ts

// Seen and fade (PLAN-topic-cards.md round 6, Joe 2026-12-11): a card is seen when Joe opened or
// tapped it, never by being on screen; a seen card draws `is-seen` (the CSS fades it), except one
// that still needs him (a question, a blocker, an only-you-can-do); a change brings it back; a re-draw
// of an unchanged card keeps its node and sends no second mark.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import "./helpers/stop-global-stream.mjs";
import { userEvent, toolUseEvent } from "./helpers/chat-events.mjs";

const { ChatRenderer } = await import("../src/shared/chat/chat-renderer.ts");
const { resetTransportForTests } = await import("../src/shared/transport.ts");
const { setSettings } = await import("../src/shared/state.ts");
const { ChatDashboard } = await import("../src/views/sessions/chat-dashboard/chat-dashboard.ts");
const { thinkingBarHtml } = await import("../src/views/sessions/session-thinking-bar.ts");
const { setAnswersApi } = await import("../src/views/sessions/chat-dashboard/answers-api.ts");
const { setFeedApi, normaliseMarks } = await import("../src/views/sessions/chat-dashboard/feed-api.ts");
const { needsSeenMark } = await import("../src/views/sessions/chat-dashboard/feed-seen.ts");
const { emptyStore } = await import("../src/shared/chat/dashboard/answers-model.ts");

Element.prototype.scrollIntoView ??= () => {};

const SEND = "mcp__cc_conductor__send_message";
const ok = (id) => ({ type: "tool_result", tool_use_id: id, output: { type: "text", text: "{}" }, is_error: false, timestamp: 0 });
const send = (input, id) => [toolUseEvent(SEND, input, id), ok(id)];
const done = (id) => [toolUseEvent("mcp__cc_conductor__report_turn_status", { status: "done" }, id), ok(id)];
const feed = (r, events) => { for (const ev of events) r.handleEvent(ev); };

let db;
beforeEach(() => {
  document.body.innerHTML = "";
  globalThis.window.__TAURI__ = undefined;
  localStorage.clear();
  resetTransportForTests();
  setSettings({});
  db = { seen: {}, marks: [], fail: false };
  const maps = () => ({ dismissed: {}, restored: {}, seen: { ...db.seen } });
  setFeedApi({
    async load() { return maps(); },
    async mark(_sid, keys, state) {
      db.marks.push({ keys, state });
      if (db.fail) throw new Error("daemon down");
      if (state === "seen") for (const k of keys) db.seen[k] = Math.max(db.seen[k] ?? 0, Date.now());
      return maps();
    },
    async context() { return { started_by: null, earlier: [], has_more: false }; },
  });
  setAnswersApi({ async load() { return { store: emptyStore(), threads: [] }; }, async mark() { return emptyStore(); }, async rewrite() { return emptyStore(); }, async prewarm() {}, async send() { throw new Error("no"); } });
});
afterEach(() => { setFeedApi(null); setAnswersApi(null); });

function mountPane() {
  const pane = document.createElement("div");
  pane.className = "session-pane";
  pane.innerHTML = `<div class="session-messages"></div><div class="composer-shell">${thinkingBarHtml()}<div class="session-composer"></div></div>`;
  document.body.appendChild(pane);
  const r = new ChatRenderer(pane.querySelector(".session-messages"));
  r.sessionId = "chat-1";
  const dash = new ChatDashboard(pane, r);
  return { pane, r, dash };
}
const items = (pane) => [...pane.querySelectorAll(".fd-list > .fd-item:not(.is-leaving)")];
const card = (pane, topic) => pane.querySelector(`.fd-item[data-fd-item="${topic}"]`);
const rowOf = (pane, topic) => card(pane, topic).querySelector(".fd-row");
const drawn = (pane, n) => vi.waitFor(() => expect(items(pane)).toHaveLength(n), { timeout: 3000 });
const seenMarks = () => db.marks.filter((m) => m.state === "seen");

describe("needsSeenMark", () => {
  it("is false for a History line, a legacy card and a card already seen after its latest change", () => {
    expect(needsSeenMark({ key: "t", at: 10, reason: "Dismissed" }, {})).toBe(false);
    expect(needsSeenMark({ key: "t", at: 10, reason: null, sources: [] }, {})).toBe(false);
    expect(needsSeenMark({ key: "t", at: 10, reason: null }, { t: 10 })).toBe(false);
    expect(needsSeenMark({ key: "t", at: 10, reason: null }, { t: 50 })).toBe(false);
  });
  it("is true for a card never seen and for one that changed since it was seen", () => {
    expect(needsSeenMark({ key: "t", at: 10, reason: null }, {})).toBe(true);
    expect(needsSeenMark({ key: "t", at: 10, reason: null }, { other: 99 })).toBe(true);
    expect(needsSeenMark({ key: "t", at: 20, reason: null }, { t: 10 })).toBe(true);
    expect(needsSeenMark({ key: "t", at: 0, reason: null }, {})).toBe(true);
  });
});

describe("normaliseMarks", () => {
  it("carries the seen map and reads a missing one as empty", () => {
    expect(normaliseMarks({ dismissed: {}, restored: {}, seen: { a: 5 } }).seen).toEqual({ a: 5 });
    expect(normaliseMarks({ dismissed: {}, restored: {} }).seen).toEqual({});
  });
});

describe("Feed seen and fade", () => {
  it("fades nothing for being on screen: a card Joe never opened stays at full strength", async () => {
    const { pane, r } = mountPane();
    feed(r, [userEvent("go"), ...send({ kind: "answer", verdict: "Yes", text: "It does." }, "a1")]);
    await drawn(pane, 1);
    await new Promise((res) => setTimeout(res, 150));
    expect(rowOf(pane, "own:answer").classList.contains("is-seen")).toBe(false);
    expect(seenMarks()).toHaveLength(0);
  });

  it("a tap on a card writes the seen mark under the topic key and fades the card, with no New dot anywhere", async () => {
    const { pane, r } = mountPane();
    feed(r, [userEvent("go"), ...send({ kind: "answer", verdict: "Yes", text: "It does." }, "a1")]);
    await drawn(pane, 1);
    rowOf(pane, "own:answer").click();
    await vi.waitFor(() => expect(rowOf(pane, "own:answer").classList.contains("is-seen")).toBe(true), { timeout: 3000 });
    expect(seenMarks()).toEqual([{ keys: ["own:answer"], state: "seen" }]);
    expect(card(pane, "own:answer").querySelector(".fd-new, .fd-dot, .fd-badge")).toBeNull();
  });

  it("never fades a blocker or an only-you-can-do, even when Joe opened it", async () => {
    const { pane, r } = mountPane();
    feed(r, [userEvent("go"), ...send({ kind: "blocker", verdict: "Stuck on auth", text: "No token." }, "b1"), ...send({ kind: "do_this", verdict: "Paste the key", text: "In settings." }, "d1")]);
    await drawn(pane, 2);
    rowOf(pane, "own:blocker").click();
    rowOf(pane, "own:do_this").click();
    await vi.waitFor(() => expect(seenMarks().length).toBeGreaterThan(0), { timeout: 3000 });
    await new Promise((res) => setTimeout(res, 100));
    expect(rowOf(pane, "own:blocker").classList.contains("is-seen")).toBe(false);
    expect(rowOf(pane, "own:do_this").classList.contains("is-seen")).toBe(false);
  });

  it("a re-draw of a seen, unchanged card keeps its node and fade and sends no second mark", async () => {
    const { pane, r } = mountPane();
    feed(r, [userEvent("go"), ...send({ kind: "answer", verdict: "Yes", text: "It does." }, "a1"), ...send({ kind: "blocker", verdict: "Stuck", text: "No token." }, "b1")]);
    await drawn(pane, 2);
    const node = card(pane, "own:answer");
    rowOf(pane, "own:answer").click();
    await vi.waitFor(() => expect(rowOf(pane, "own:answer").classList.contains("is-seen")).toBe(true), { timeout: 3000 });
    // Another topic changes: the dashboard derives again.
    feed(r, send({ kind: "do_this", verdict: "Paste the key", text: "In settings." }, "d1"));
    await drawn(pane, 3);
    expect(card(pane, "own:answer")).toBe(node);
    expect(rowOf(pane, "own:answer").classList.contains("is-seen")).toBe(true);
    rowOf(pane, "own:answer").click();
    rowOf(pane, "own:answer").click();
    expect(seenMarks()).toHaveLength(1);
  });

  it("a new message on a seen topic makes it unseen again, and opening it fades it once more", async () => {
    const { pane, r } = mountPane();
    feed(r, [userEvent("go"), ...send({ kind: "answer", verdict: "First", text: "One." }, "r1")]);
    await drawn(pane, 1);
    rowOf(pane, "own:answer").click();
    await vi.waitFor(() => expect(rowOf(pane, "own:answer").classList.contains("is-seen")).toBe(true), { timeout: 3000 });
    await new Promise((res) => setTimeout(res, 20));
    // The message is stamped after Joe's tap, as a real later message is.
    feed(r, [...done("s1"), toolUseEvent(SEND, { kind: "answer", verdict: "Second", text: "Two." }, "r2", Date.now() + 5), ok("r2")]);
    await vi.waitFor(() => expect(rowOf(pane, "own:answer").querySelector(".fd-verdict").textContent).toBe("Second"), { timeout: 3000 });
    expect(rowOf(pane, "own:answer").classList.contains("is-seen")).toBe(false);
    rowOf(pane, "own:answer").click();
    await vi.waitFor(() => expect(rowOf(pane, "own:answer").classList.contains("is-seen")).toBe(true), { timeout: 3000 });
    expect(seenMarks()).toHaveLength(2);
  });

  it("a failed write puts the card back at full strength", async () => {
    const { pane, r } = mountPane();
    db.fail = true;
    feed(r, [userEvent("go"), ...send({ kind: "answer", verdict: "Yes", text: "It does." }, "a1")]);
    await drawn(pane, 1);
    rowOf(pane, "own:answer").click();
    await vi.waitFor(() => expect(seenMarks()).toHaveLength(1), { timeout: 3000 });
    await vi.waitFor(() => expect(rowOf(pane, "own:answer").classList.contains("is-seen")).toBe(false), { timeout: 3000 });
  });
});
