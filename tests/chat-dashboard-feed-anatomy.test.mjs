// @vitest-environment jsdom
// asserts: src/views/sessions/chat-dashboard/feed-card.ts, src/views/sessions/chat-dashboard/feed-card-anatomy.ts, src/views/sessions/chat-dashboard/feed-html.ts, src/shared/chat/dashboard/topic-feed.ts

// The card anatomy every Feed row shares (PLAN-topic-cards.md round 3, frame q-anat.png): a kind mark,
// the title, one line of body with an empty visual slot, the time, quiet actions; no status word and no
// New dot. One card per topic, the others of its messages folded under "N updates", and the card's node
// is the same node before and after an update.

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
const { setTopicCards } = await import("../src/shared/chat/dashboard/topic-feed.ts");

Element.prototype.scrollIntoView ??= () => {};

const SEND = "mcp__cc_conductor__send_message";
const ok = (id) => ({ type: "tool_result", tool_use_id: id, output: { type: "text", text: "{}" }, is_error: false, timestamp: 0 });
const send = (input, id) => [toolUseEvent(SEND, input, id), ok(id)];
// A turn ends at a report_turn_status(done): sends before it fold into one row, sends after it are another turn.
const done = (id) => [toolUseEvent("mcp__cc_conductor__report_turn_status", { status: "done" }, id), ok(id)];
const feed = (r, events) => { for (const ev of events) r.handleEvent(ev); };

let marks;
beforeEach(() => {
  document.body.innerHTML = "";
  globalThis.window.__TAURI__ = undefined;
  localStorage.clear();
  resetTransportForTests();
  setSettings({});
  marks = [];
  setFeedApi({
    async load() { return { dismissed: {}, restored: {} }; },
    async mark(_sid, keys, state) { marks.push({ keys, state }); return { dismissed: {}, restored: {} }; },
    async context() { return { started_by: null, earlier: [], has_more: false }; },
  });
  setAnswersApi({ async load() { return { store: emptyStore(), threads: [] }; }, async mark() { return emptyStore(); }, async rewrite() { return emptyStore(); }, async prewarm() {}, async send() { throw new Error("no"); } });
});
afterEach(() => { setFeedApi(null); setAnswersApi(null); setTopicCards(null); });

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
const drawn = (pane, n) => vi.waitFor(() => expect(items(pane)).toHaveLength(n), { timeout: 3000 });

describe("Feed card anatomy", () => {
  it("draws the kind mark, the title, the body, an empty visual slot and the time, with no status word and no New dot", async () => {
    const { pane, r } = mountPane();
    feed(r, [userEvent("go"), ...send({ kind: "blocker", verdict: "Stuck on auth", text: "No token." }, "b1")]);
    await drawn(pane, 1);
    const c = card(pane, "own:blocker");
    expect(c.querySelector(".fd-top > .fd-kind .ph")).not.toBeNull();
    expect(c.querySelector(".fd-kind").dataset.tone).toBe("danger");
    expect(c.querySelector(".fd-verdict").textContent).toBe("Stuck on auth");
    expect(c.querySelector(".fd-mid .fd-text").textContent).toBe("No token.");
    const slot = c.querySelector(".fd-mid .fd-vis");
    expect(slot).not.toBeNull();
    expect(slot.childElementCount).toBe(0);
    expect(c.querySelector(".fd-meta time.fd-at")).not.toBeNull();
    expect(c.querySelector(".fd-new, .fd-dot, .fd-badge, .fd-status, .fd-state")).toBeNull();
    // No status word on a standing card: no "New", "Unread", "Waiting" label anywhere in the row.
    expect(c.textContent).not.toMatch(/\b(New|Unread|Waiting|Pending)\b/);
  });

  it("keeps exactly two quiet buttons on the row, Reply and Close: Pin and Mute stay in the menu that opens on a right click", async () => {
    const { pane, r } = mountPane();
    feed(r, [userEvent("go"), ...send({ kind: "answer", verdict: "Yes", text: "It does." }, "a1")]);
    await drawn(pane, 1);
    const c = card(pane, "own:answer");
    expect(c.querySelector(".fd-acts .fd-more")).toBeNull();
    expect(Array.from(c.querySelectorAll(".fd-acts button")).map((b) => b.getAttribute("aria-label"))).toEqual(["Reply", "Close"]);
    expect(c.querySelector(".fd-acts .fd-reply").dataset.act).toBe("fd-reply");
    expect(c.querySelector(".fd-acts .fd-x").dataset.act).toBe("fd-x");
  });

  it("folds a topic's other messages under one 'N updates' line that opens and closes", async () => {
    const { pane, r } = mountPane();
    feed(r, [userEvent("go"), ...send({ kind: "answer", verdict: "First", text: "One." }, "r1")]);
    await drawn(pane, 1);
    expect(card(pane, "own:answer").querySelector(".fd-upd")).toBeNull();
    feed(r, [...done("s1"), ...send({ kind: "answer", verdict: "Second", text: "Two." }, "r2")]);
    await vi.waitFor(() => expect(card(pane, "own:answer").querySelector(".fd-upd-t")).not.toBeNull(), { timeout: 3000 });
    expect(items(pane)).toHaveLength(1);
    const c = card(pane, "own:answer");
    expect(c.querySelector(".fd-verdict").textContent).toBe("Second");
    expect(c.querySelector(".fd-upd-t").textContent).toContain("1 update");
    expect(c.querySelector(".fd-upd-in").children).toHaveLength(0);
    c.querySelector(".fd-upd-t").click();
    expect(c.querySelector(".fd-upd").classList.contains("is-open")).toBe(true);
    expect(c.querySelector(".fd-upd-t").getAttribute("aria-expanded")).toBe("true");
    expect(c.querySelector(".fd-upd-in").textContent).toContain("First");
    c.querySelector(".fd-upd-t").click();
    expect(c.querySelector(".fd-upd").classList.contains("is-open")).toBe(false);
    expect(c.querySelector(".fd-upd-t").getAttribute("aria-expanded")).toBe("false");
  });

  it("keeps the card's node when a message lands on its topic, so a hover, an open fold or a running animation is never cut", async () => {
    const { pane, r } = mountPane();
    feed(r, [userEvent("go"), ...send({ kind: "answer", verdict: "First", text: "One." }, "r1"), ...send({ kind: "do_this", verdict: "Paste the key", text: "In settings." }, "d1")]);
    await drawn(pane, 2);
    const before = card(pane, "own:answer");
    const other = card(pane, "own:do_this");
    feed(r, [...done("s1"), ...send({ kind: "answer", verdict: "Second", text: "Two." }, "r2")]);
    await vi.waitFor(() => expect(card(pane, "own:answer").querySelector(".fd-verdict").textContent).toBe("Second"), { timeout: 3000 });
    expect(card(pane, "own:answer")).toBe(before);
    expect(card(pane, "own:do_this")).toBe(other);
    // The card with news rises to the top as the same node: it is moved, never rebuilt.
    expect(items(pane).map((n) => n.dataset.fdItem)).toEqual(["own:answer", "own:do_this"]);
    // The same node again on a third message, with the fold already built.
    before.querySelector(".fd-upd-t").click();
    feed(r, [...done("s2"), ...send({ kind: "answer", verdict: "Third", text: "Three." }, "r3")]);
    await vi.waitFor(() => expect(card(pane, "own:answer").querySelector(".fd-verdict").textContent).toBe("Third"), { timeout: 3000 });
    expect(card(pane, "own:answer")).toBe(before);
    expect(before.querySelector(".fd-upd").classList.contains("is-open")).toBe(true);
    expect(before.querySelector(".fd-upd-t").textContent).toContain("2 updates");
  });

  it("dismissing a card writes a mark for every message it stands for", async () => {
    const { pane, r } = mountPane();
    feed(r, [userEvent("go"), ...send({ kind: "answer", verdict: "First", text: "One." }, "r1"), ...done("s1"), ...send({ kind: "answer", verdict: "Second", text: "Two." }, "r2")]);
    await vi.waitFor(() => expect(card(pane, "own:answer")?.querySelector(".fd-upd-t")).toBeTruthy(), { timeout: 3000 });
    card(pane, "own:answer").querySelector(".fd-x").click();
    await vi.waitFor(() => expect(marks.length).toBeGreaterThan(0), { timeout: 3000 });
    const keys = marks.filter((m) => m.state === "dismissed").flatMap((m) => m.keys).sort();
    expect(keys).toEqual(["r1", "r2"]);
    await vi.waitFor(() => expect(items(pane)).toHaveLength(0), { timeout: 3000 });
  });

  it("draws one row per message again while the topic flag is off", async () => {
    setTopicCards(false);
    const { pane, r } = mountPane();
    feed(r, [userEvent("go"), ...send({ kind: "answer", verdict: "First", text: "One." }, "r1"), ...done("s1"), ...send({ kind: "answer", verdict: "Second", text: "Two." }, "r2")]);
    await drawn(pane, 2);
    expect(pane.querySelector(".fd-upd")).toBeNull();
  });
});
