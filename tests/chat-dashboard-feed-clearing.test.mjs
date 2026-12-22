// @vitest-environment jsdom
// asserts: src/views/sessions/chat-dashboard/feed-card.ts, src/views/sessions/chat-dashboard/feed-checklist.ts, src/views/sessions/chat-dashboard/feed-html.ts, src/views/sessions/chat-dashboard/feed-api.ts

// PLAN-topic-cards.md round 8, the clearing flow (frame q-clear.png): a checklist card draws its steps, a tick
// writes `ticked`, the last tick clears the card with the reason "ticked" and Ctrl+Z takes it all back; a card
// Joe answered or opened clears with its reason. Against a fake daemon that keeps the marks.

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

Element.prototype.scrollIntoView ??= () => {};

const SEND = "mcp__cc_conductor__send_message";
const ok = (id) => ({ type: "tool_result", tool_use_id: id, output: { type: "text", text: "{}" }, is_error: false, timestamp: 0 });
const send = (input, id) => [toolUseEvent(SEND, input, id), ok(id)];

/** A daemon in memory that keeps every mark the Feed writes, like feed_mark does. */
function fakeDaemon() {
  const db = { dismissed: {}, restored: {}, ticked: {}, gone: {}, calls: [], failGone: false };
  const maps = () => ({ dismissed: { ...db.dismissed }, restored: { ...db.restored }, ticked: { ...db.ticked }, gone: JSON.parse(JSON.stringify(db.gone)) });
  db.feedApi = {
    async load() { return maps(); },
    async mark(_sid, keys, state) {
      db.calls.push({ verb: "mark", keys: [...keys], state });
      for (const k of keys) {
        if (state === "dismissed") { db.dismissed[k] = Date.now(); delete db.restored[k]; }
        else if (state === "restored") { db.restored[k] = Date.now(); delete db.dismissed[k]; }
        else if (state === "ticked") db.ticked[k] = Date.now();
        else if (state === "unticked") delete db.ticked[k];
      }
      return maps();
    },
    async gone(_sid, keys, reason) {
      db.calls.push({ verb: "gone", keys: [...keys], reason });
      if (db.failGone) throw new Error("daemon down");
      for (const k of keys) db.gone[k] = { reason, at: Date.now(), batch: null };
      return maps();
    },
    async unclear(_sid, keys, batch) {
      db.calls.push({ verb: "unclear", keys: [...keys], batch });
      for (const k of keys) delete db.gone[k];
      return maps();
    },
    async context() { return { started_by: null, earlier: [], has_more: false }; },
  };
  return db;
}

let db;
beforeEach(() => {
  document.body.innerHTML = `<div id="toastStack"></div>`;
  globalThis.window.__TAURI__ = undefined;
  localStorage.clear();
  resetTransportForTests();
  setSettings({});
  db = fakeDaemon();
  setFeedApi(db.feedApi);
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
const standing = (pane) => [...pane.querySelectorAll(".fd-list > .fd-item:not(.is-leaving) > .fd-row[data-fd-key]")];
const card = (pane, key) => pane.querySelector(`.fd-row[data-fd-key="${key}"]`);
const steps = (pane) => [...pane.querySelectorAll(".fd-step")];
const ticks = (pane) => steps(pane).map((s) => s.classList.contains("is-ticked"));
const undo = () => document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true }));
const verbs = (verb) => db.calls.filter((c) => c.verb === verb);

const LIST = "Three things, in order:\n1. Paste the key\n2. Restart the app\n3. Check the tray";

async function checklistCard() {
  const { pane, r } = mountPane();
  for (const ev of [
    userEvent("go"),
    ...send({ kind: "answer", verdict: "It copies Shortcut's shape", text: "Same interface." }, "a1"),
    ...send({ kind: "do_this", verdict: "Set up the key", text: LIST }, "d1"),
  ]) r.handleEvent(ev);
  await vi.waitFor(() => expect(standing(pane)).toHaveLength(2), { timeout: 3000 });
  return pane;
}

describe("a checklist card", () => {
  it("draws its numbered steps as checkboxes and says them once, not again in the text", async () => {
    const pane = await checklistCard();
    const boxes = steps(pane);
    expect(boxes.map((b) => b.querySelector(".fd-step-t").textContent)).toEqual(["Paste the key", "Restart the app", "Check the tray"]);
    expect(boxes.every((b) => b.getAttribute("role") === "checkbox" && b.getAttribute("aria-checked") === "false")).toBe(true);
    expect(card(pane, "d1").textContent.match(/Paste the key/g)).toHaveLength(1);
    // A card with no steps draws no list.
    expect(card(pane, "a1").querySelector(".fd-steps")).toBeNull();
  });

  it("writes a tick at once, flips it back on a second press, and keeps the card while a step is open", async () => {
    const pane = await checklistCard();
    const node = steps(pane)[0];
    node.click();
    expect(ticks(pane)).toEqual([true, false, false]);
    await vi.waitFor(() => expect(verbs("mark").filter((c) => c.state === "ticked")).toEqual([{ verb: "mark", keys: ["d1#0"], state: "ticked" }]), { timeout: 3000 });
    // The node Joe pressed is the node that stays: a re-draw does not rebuild it under the finger.
    await vi.waitFor(() => expect(Object.keys(db.ticked)).toEqual(["d1#0"]));
    expect(steps(pane)[0]).toBe(node);
    node.click();
    expect(ticks(pane)).toEqual([false, false, false]);
    await vi.waitFor(() => expect(db.ticked).toEqual({}), { timeout: 3000 });
    expect(card(pane, "d1")).not.toBeNull();
    expect(verbs("gone")).toEqual([]);
  });

  it("clears the card on the last tick with the reason ticked, shows it in History as Done, and Ctrl+Z brings it back", async () => {
    const pane = await checklistCard();
    for (const s of steps(pane)) s.click();
    await vi.waitFor(() => expect(verbs("gone")).toHaveLength(1), { timeout: 3000 });
    const [gone] = verbs("gone");
    expect(gone.reason).toBe("ticked");
    expect(verbs("mark").filter((c) => c.state === "dismissed")).toEqual([{ verb: "mark", keys: ["d1"], state: "dismissed" }]);
    await vi.waitFor(() => expect(card(pane, "d1")).toBeNull(), { timeout: 3000 });
    expect(card(pane, "a1")).not.toBeNull();
    // A finger has no Ctrl+Z: the toast takes the clear back.
    expect(document.querySelector("#toastStack .toast").textContent).toContain("Done. Click to undo.");
    pane.querySelector('.fd-tab[data-tab="history"]').click();
    await vi.waitFor(() => expect(pane.querySelectorAll(".fd-hl").length).toBeGreaterThan(0), { timeout: 3000 });
    expect([...pane.querySelectorAll(".fd-hl")].map((l) => l.title)).toContain("Done");
    pane.querySelector('.fd-tab[data-tab="feed"]').click();

    undo();
    await vi.waitFor(() => expect(card(pane, "d1")).not.toBeNull(), { timeout: 3000 });
    // One Ctrl+Z takes back the whole clear: the last tick, the dismissal and the gone mark.
    expect(verbs("unclear")).toEqual([{ verb: "unclear", keys: gone.keys, batch: null }]);
    expect(Object.keys(db.ticked).sort()).toEqual(["d1#0", "d1#1"]);
    expect(ticks(pane)).toEqual([true, true, false]);
    expect(db.gone).toEqual({});
  });

  it("restores a Done card from History with its ticks cleared, so the Feed shows it again", async () => {
    const pane = await checklistCard();
    for (const s of steps(pane)) s.click();
    await vi.waitFor(() => expect(verbs("gone")).toHaveLength(1), { timeout: 3000 });
    await vi.waitFor(() => expect(card(pane, "d1")).toBeNull(), { timeout: 3000 });
    pane.querySelector('.fd-tab[data-tab="history"]').click();
    await vi.waitFor(() => expect(pane.querySelector(".fd-hl-undo")).not.toBeNull(), { timeout: 3000 });
    pane.querySelector(".fd-hl-undo").click();
    await vi.waitFor(() => expect(db.ticked).toEqual({}), { timeout: 3000 });
    pane.querySelector('.fd-tab[data-tab="feed"]').click();
    await vi.waitFor(() => expect(standing(pane)).toHaveLength(2), { timeout: 3000 });
    expect(ticks(pane)).toEqual([false, false, false]);
  });

  it("brings the card back, unticked, when the daemon cannot save the clear", async () => {
    const pane = await checklistCard();
    db.failGone = true;
    for (const s of steps(pane)) s.click();
    await vi.waitFor(() => expect(document.querySelector("#toastStack").textContent).toContain("Could not save that"), { timeout: 3000 });
    await vi.waitFor(() => expect(standing(pane)).toHaveLength(2), { timeout: 3000 });
    await vi.waitFor(() => expect(ticks(pane)).toEqual([true, true, false]), { timeout: 3000 });
    expect(db.gone).toEqual({});
    // The dismissal that did land is taken back too, or a reload would hide the card Joe sees.
    await vi.waitFor(() => expect(db.dismissed).toEqual({}), { timeout: 3000 });
    // The reason may have landed without the dismissal: the daemon is told to lift it.
    expect(verbs("unclear")).toEqual([{ verb: "unclear", keys: ["own:do_this"], batch: null }]);
  });
});
