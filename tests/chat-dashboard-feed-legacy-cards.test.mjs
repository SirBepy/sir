// @vitest-environment jsdom
// asserts: src/views/sessions/chat-dashboard/feed-card.ts, src/views/sessions/chat-dashboard/feed-html.ts, src/views/sessions/chat-dashboard/feed-api.ts, src/shared/chat/dashboard/feed-model.ts

// LEGACY: the Recap & dismiss that wrote merged cards is deleted (round 15), but an old chat's file still
// holds them under the daemon's `recaps` mark. They keep drawing as Feed cards with their messages fold, a
// dismissed one is a History line, and nothing in the Feed offers to start a recap or retry one.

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
const { buildFeed } = await import("../src/shared/chat/dashboard/feed-model.ts");
const { emptyStore } = await import("../src/shared/chat/dashboard/answers-model.ts");

Element.prototype.scrollIntoView ??= () => {};

const SEND = "mcp__cc_conductor__send_message";
const ok = (id) => ({ type: "tool_result", tool_use_id: id, output: { type: "text", text: "{}" }, is_error: false, timestamp: 0 });
const send = (input, id) => [toolUseEvent(SEND, input, id), ok(id)];

const WRITER = { id: null, name: "this chat", own: true };
const legacy = (over = {}) => ({
  key: "recap:old", at: 5000, title: "The token may still be live", line: "Rotate it today.", urgent: true, settled: false, covers: ["m1", "m2"],
  sources: [
    { key: "m1", kind: "blocker", tone: "danger", verdict: "Stuck on auth", text: "No token.", at: 1000, writer: WRITER },
    { key: "m2", kind: "do_this", tone: "warning", verdict: "Paste the key", text: "In settings.", at: 2000, writer: WRITER },
  ],
  ...over,
});

let db;
const maps = () => ({ dismissed: { ...db.dismissed }, restored: {}, recaps: db.cards.map((c) => structuredClone(c)) });
beforeEach(() => {
  document.body.innerHTML = `<div id="toastStack"></div>`;
  globalThis.window.__TAURI__ = undefined;
  localStorage.clear();
  resetTransportForTests();
  setSettings({});
  db = { dismissed: {}, cards: [legacy()], marks: [] };
  setFeedApi({
    async load() { return maps(); },
    async mark(_sid, keys, state) {
      db.marks.push({ keys: [...keys].sort(), state });
      for (const k of keys) { if (state === "dismissed") db.dismissed[k] = 1; else delete db.dismissed[k]; }
      return maps();
    },
    async context() { return { started_by: null, earlier: [], has_more: false }; },
  });
  setAnswersApi({ async load() { return { store: emptyStore(), threads: [] }; }, async mark() { return emptyStore(); }, async rewrite() { return emptyStore(); }, async prewarm() {}, async send() { throw new Error("no"); } });
});
const panes = [];
afterEach(() => {
  for (const dash of panes.splice(0)) dash.dispose?.();
  setFeedApi(null);
  setAnswersApi(null);
});

function mountPane() {
  const pane = document.createElement("div");
  pane.className = "session-pane";
  pane.innerHTML = `<div class="session-messages"></div><div class="composer-shell">${thinkingBarHtml()}<div class="session-composer"></div></div>`;
  document.body.appendChild(pane);
  const r = new ChatRenderer(pane.querySelector(".session-messages"));
  r.sessionId = "chat-1";
  panes.push(new ChatDashboard(pane, r));
  return { pane, r };
}
const standing = (pane) => [...pane.querySelectorAll(".fd-item:not(.is-leaving) > .fd-row[data-fd-key]")];
const verdicts = (pane) => standing(pane).map((el) => el.querySelector(".fd-verdict").textContent);
const until = (fn) => vi.waitFor(fn, { timeout: 3000 });

describe("a stored legacy card", () => {
  it("is read from the wire's `recaps` mark, anything malformed dropped", () => {
    const m = normaliseMarks({ recaps: [legacy(), null, { title: "no key" }, legacy({ key: "recap:b", sources: "nope" })] });
    expect(m.recaps.map((c) => c.key)).toEqual(["recap:old", "recap:b"]);
    expect(m.recaps[0].sources.map((s) => s.key)).toEqual(["m1", "m2"]);
    expect(m.recaps[1].sources).toEqual([]);
  });

  it("is a live Feed row until dismissed, and the rows it covers are not listed again in the history", () => {
    const cards = normaliseMarks({ recaps: [legacy()] }).recaps;
    const live = buildFeed([], { dismissed: new Set(), restored: new Set(), seen: new Map(), legacy: cards });
    expect(live.live.map((r) => r.verdict)).toEqual(["The token may still be live"]);
    expect(live.live[0].sources.map((s) => s.key)).toEqual(["m1", "m2"]);
    const gone = buildFeed([], { dismissed: new Set(["recap:old", "m1", "m2"]), restored: new Set(), seen: new Map(), legacy: cards });
    expect(gone.live).toEqual([]);
    expect(gone.hidden.map((r) => [r.verdict, r.reason])).toEqual([["The token may still be live", "Dismissed"]]);
  });

  it("a settled one, once dismissed, is a History line reading Dealt with", () => {
    const cards = normaliseMarks({ recaps: [legacy({ settled: true, urgent: false })] }).recaps;
    const state = buildFeed([], { dismissed: new Set(["recap:old"]), restored: new Set(), seen: new Map(), legacy: cards });
    expect(state.hidden.map((r) => r.reason)).toEqual(["Dealt with"]);
  });
});

describe("the Feed with a stored legacy card", () => {
  async function feed() {
    const { pane, r } = mountPane();
    for (const ev of [userEvent("go"), ...send({ kind: "answer", verdict: "An unrelated answer", text: "Done." }, "z1")]) r.handleEvent(ev);
    await until(() => expect(verdicts(pane)).toContain("The token may still be live"));
    return pane;
  }

  it("draws the card with its messages fold, oldest first", async () => {
    const pane = await feed();
    const card = standing(pane).find((el) => el.querySelector(".fd-verdict").textContent === "The token may still be live");
    expect(card.dataset.tone).toBe("danger");
    const fold = card.querySelector(".fd-ctx-t");
    expect(fold).not.toBeNull();
    fold.click();
    await until(() => expect([...card.querySelectorAll(".fd-o-v")].map((e) => e.textContent)).toEqual(["Stuck on auth", "Paste the key"]));
  });

  it("offers no way to start or retry a recap", async () => {
    const pane = await feed();
    expect(pane.querySelector(".fd-run, [data-act='fd-run-again'], [data-act='fd-run-cancel']")).toBeNull();
  });

  it("dismisses on its own through the ordinary mark, and writes no card", async () => {
    const pane = await feed();
    const card = standing(pane).find((el) => el.querySelector(".fd-verdict").textContent === "The token may still be live");
    card.querySelector(".fd-x").click();
    await until(() => expect(verdicts(pane)).not.toContain("The token may still be live"));
    expect(db.marks.some((m) => m.state === "dismissed" && m.keys.includes("recap:old"))).toBe(true);
    expect(db.cards.map((c) => c.key)).toEqual(["recap:old"]);
  });
});
