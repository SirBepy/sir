// @vitest-environment jsdom
// asserts: src/views/sessions/chat-dashboard/feed-visual-slot.ts, src/views/sessions/chat-dashboard/feed-card-anatomy.ts, src/views/sessions/chat-dashboard/feed-html.ts, src/views/sessions/chat-dashboard/feed-card.ts, src/views/sessions/chat-dashboard/feed-card-folds.ts, src/shared/chat/dashboard/dashboard-model.ts

// A Feed card's visuals (PLAN-topic-cards.md round 14, frame q4-charts.png): the slot on the right of the
// body holds a small picture of the first chart, and a tap on it opens the whole charts under the body.
// No "Look at" button. The same node survives an update, and an opened card stays opened.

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
const done = (id) => [toolUseEvent("mcp__cc_conductor__report_turn_status", { status: "done" }, id), ok(id)];
const feed = (r, events) => { for (const ev of events) r.handleEvent(ev); };

const BAR = { type: "bar", title: "Decisions per day", data: [{ label: "Nov 29", value: 120 }, { label: "Dec 2", value: 223 }, { label: "Dec 10", value: 165 }] };
const LINE = { type: "line", labels: ["Nov 29", "Dec 3", "Dec 10"], series: [{ name: "Decisions", values: [10, 700, 1442] }] };
const SPLIT = { type: "donut", data: [{ label: "Finished", value: 217 }, { label: "Answers", value: 43 }, { label: "Blockers", value: 5 }] };
const TABLE = { type: "table", columns: ["Model", "Cost"], rows: [["Opus", "$18.40"]] };

beforeEach(() => {
  document.body.innerHTML = "";
  globalThis.window.__TAURI__ = undefined;
  localStorage.clear();
  resetTransportForTests();
  setSettings({});
  setFeedApi({
    async load() { return { dismissed: {}, restored: {} }; },
    async mark() { return { dismissed: {}, restored: {} }; },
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

async function answerWith(visuals) {
  const { pane, r } = mountPane();
  feed(r, [userEvent("go"), ...send({ kind: "answer", verdict: "165 decisions today", text: "The busiest was Dec 2.", visuals }, "a1")]);
  await drawn(pane, 1);
  return { pane, r, c: card(pane, "own:answer") };
}

describe("a Feed card's visuals", () => {
  it("a card with no visuals keeps its slot empty and has no chart fold", async () => {
    const { pane, r } = mountPane();
    feed(r, [userEvent("go"), ...send({ kind: "answer", verdict: "Yes", text: "It does." }, "a1")]);
    await drawn(pane, 1);
    const c = card(pane, "own:answer");
    expect(c.querySelector(".fd-vis").childElementCount).toBe(0);
    expect(c.querySelector(".fd-visf")).toBeNull();
  });

  it("draws the first chart small in the slot on the right, with no Look at button, and keeps the whole chart shut", async () => {
    const { c } = await answerWith([BAR, LINE]);
    const slot = c.querySelector(".fd-mid > .fd-vis");
    const tap = slot.querySelector("button.fd-vis-t");
    expect(tap).not.toBeNull();
    expect(tap.getAttribute("aria-expanded")).toBe("false");
    expect(tap.getAttribute("aria-label")).toBe("2 charts and tables");
    // The bar chart's small picture: grey bars and one accent bar.
    expect(tap.querySelectorAll("rect.is-grey")).toHaveLength(2);
    expect(tap.querySelectorAll("rect.is-hi")).toHaveLength(1);
    expect(tap.querySelector(".fd-vis-n").textContent).toBe("2");
    expect(c.textContent).not.toMatch(/look at/i);
    expect(c.querySelector(".fd-visf")).not.toBeNull();
    expect(c.querySelector(".fd-visf").classList.contains("is-open")).toBe(false);
  });

  it("a tap on the slot opens the whole charts under the body and a second tap shuts them, without opening the row", async () => {
    const { c } = await answerWith([BAR, SPLIT]);
    const tap = c.querySelector(".fd-vis-t");
    tap.click();
    expect(c.querySelector(".fd-visf").classList.contains("is-open")).toBe(true);
    expect(tap.getAttribute("aria-expanded")).toBe("true");
    expect(c.querySelectorAll(".fd-visf .mv-fig")).toHaveLength(2);
    expect(c.querySelector(".fd-row").classList.contains("is-open")).toBe(false);
    tap.click();
    expect(c.querySelector(".fd-visf").classList.contains("is-open")).toBe(false);
    expect(tap.getAttribute("aria-expanded")).toBe("false");
  });

  it("a click inside an opened chart does not fold the row's text", async () => {
    const { c } = await answerWith([BAR]);
    c.querySelector(".fd-vis-t").click();
    c.querySelector(".fd-visf .mv-bar-row").click();
    expect(c.querySelector(".fd-row").classList.contains("is-open")).toBe(false);
    expect(c.querySelector(".fd-visf").classList.contains("is-open")).toBe(true);
  });

  it("draws a line as a soft fill with an end dot, a split bar as coloured parts and a table as an icon", async () => {
    const line = (await answerWith([LINE])).c;
    expect(line.querySelector(".fd-vis-t polygon.fd-vis-area")).not.toBeNull();
    expect(line.querySelector(".fd-vis-t circle.fd-vis-dot")).not.toBeNull();
    document.body.innerHTML = "";
    const split = (await answerWith([SPLIT])).c;
    expect(split.querySelectorAll(".fd-vis-t .fd-vis-split > span")).toHaveLength(3);
    document.body.innerHTML = "";
    const table = (await answerWith([TABLE])).c;
    expect(table.querySelector(".fd-vis-t .ph-table")).not.toBeNull();
  });

  it("an update to the card keeps its node and leaves its charts opened", async () => {
    const { pane, r, c } = await answerWith([BAR]);
    c.querySelector(".fd-vis-t").click();
    feed(r, [...done("s1"), ...send({ kind: "answer", verdict: "166 decisions today", text: "One more.", visuals: [BAR] }, "a2")]);
    await vi.waitFor(() => expect(card(pane, "own:answer").querySelector(".fd-verdict").textContent).toBe("166 decisions today"), { timeout: 3000 });
    expect(card(pane, "own:answer")).toBe(c);
    expect(c.querySelector(".fd-visf").classList.contains("is-open")).toBe(true);
    expect(c.querySelector(".fd-vis-t").getAttribute("aria-expanded")).toBe("true");
  });
});
