// @vitest-environment jsdom
// asserts: src/views/sessions/chat-dashboard/feed-card.ts, src/views/sessions/chat-dashboard/feed-html.ts, src/views/sessions/chat-dashboard/feed-api.ts, src/views/sessions/chat-dashboard/chat-dashboard.ts, src/views/sessions/chat-dashboard/dashboard-zones.ts

// The Feed zone in a real dashboard (docs/chat-dashboard-feed-spec.md): colour-edged rows, dismiss by
// the x, Delete, Ctrl+Z, the History tab, the Context fold and the one-time upload of the
// old Waiting removals, against a fake daemon.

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
const feed = (r, events) => { for (const ev of events) r.handleEvent(ev); };

/** A daemon in memory: the marks it holds per chat, and what it was asked. */
function fakeDaemon() {
  const db = { dismissed: {}, restored: {}, seen: {}, gone: {}, marks: [], goneCalls: [], contexts: [], failMark: false };
  const maps = () => ({ dismissed: { ...db.dismissed }, restored: { ...db.restored }, seen: { ...db.seen }, gone: JSON.parse(JSON.stringify(db.gone)) });
  db.feedApi = {
    async load() { return maps(); },
    async mark(_sid, keys, state) {
      db.marks.push({ keys, state });
      if (db.failMark) throw new Error("daemon down");
      if (state === "seen") { for (const k of keys) db.seen[k] = Math.max(db.seen[k] ?? 0, Date.now()); return maps(); }
      for (const k of keys) {
        if (state === "dismissed") { db.dismissed[k] = Date.now(); delete db.restored[k]; }
        else { db.restored[k] = Date.now(); delete db.dismissed[k]; }
      }
      return maps();
    },
    // A Close also marks its topic gone, so a later plain update does not draw the card again.
    async gone(_sid, keys, reason) {
      db.goneCalls.push({ keys: [...keys], reason });
      if (db.failMark || db.failGone) throw new Error("daemon down");
      for (const k of keys) db.gone[k] = { reason, at: Date.now(), batch: null };
      return maps();
    },
    async unclear(_sid, keys) {
      for (const k of keys) delete db.gone[k];
      return maps();
    },
    async context(sid, key, before, limit) {
      db.contexts.push({ sid, key, before, limit });
      const all = [
        { role: "user", text: "can you check the bridge?", at_ms: 1000, brief: false },
        { role: "user", text: "and the tunnel too?", at_ms: 1500, brief: false },
      ];
      return { started_by: before === 0 ? { role: "user", text: "why is it slow?", at_ms: 2000, brief: false } : null, earlier: all.slice(Math.max(0, all.length - before - limit), all.length - before), has_more: before + limit < all.length };
    },
  };
  return db;
}

let db;
beforeEach(() => {
  document.body.innerHTML = "";
  globalThis.window.__TAURI__ = undefined;
  localStorage.clear();
  resetTransportForTests();
  setSettings({});
  db = fakeDaemon();
  setFeedApi(db.feedApi);
  setAnswersApi({ async load() { return { store: emptyStore(), threads: [] }; }, async mark() { return emptyStore(); }, async rewrite() { return emptyStore(); }, async prewarm() {}, async send() { throw new Error("no"); } });
});
afterEach(() => { setFeedApi(null); setAnswersApi(null); });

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
const rows = (pane) => [...pane.querySelectorAll(".fd-row:not(.is-leaving)")];
const row = (pane, key) => pane.querySelector(`.fd-row[data-fd-key="${key}"]`);
const live = (pane) => rows(pane).filter((r) => !r.closest(".is-leaving"));

function threeRows(r) {
  feed(r, [
    userEvent("go"),
    ...send({ kind: "answer", verdict: "It copies Shortcut's shape", text: "Same interface, **bold**." }, "a1"),
    ...send({ kind: "do_this", verdict: "Paste the key", text: "In settings." }, "d1"),
    ...send({ kind: "blocker", verdict: "Stuck on auth", text: "No token." }, "b1"),
  ]);
}
const drawn = (pane, n = 3) => vi.waitFor(() => expect(rows(pane)).toHaveLength(n), { timeout: 3000 });

describe("Feed card", () => {
  it("draws a colour-edged row per message with the verdict on top and the text clamped until clicked", async () => {
    const { pane, r } = mountPane();
    threeRows(r);
    await drawn(pane);
    expect(row(pane, "a1").dataset.tone).toBe("primary");
    expect(row(pane, "d1").dataset.tone).toBe("warning");
    expect(row(pane, "b1").dataset.tone).toBe("danger");
    expect(row(pane, "a1").querySelector(".fd-verdict").textContent).toBe("It copies Shortcut's shape");
    // Closed: plain text, markdown marks dropped; open: the whole message as markdown.
    expect(row(pane, "a1").classList.contains("is-open")).toBe(false);
    expect(row(pane, "a1").querySelector(".fd-text").textContent).toBe("Same interface, bold.");
    row(pane, "a1").click();
    expect(row(pane, "a1").classList.contains("is-open")).toBe(true);
    expect(row(pane, "a1").querySelector(".fd-text strong").textContent).toBe("bold");
    row(pane, "a1").click();
    expect(row(pane, "a1").classList.contains("is-open")).toBe(false);
    // The right-click menu hangs on the row, naming the chat that wrote it.
    expect(row(pane, "a1").dataset.chatMenuId).toBe("chat-1");
    // A row draws no chat name, kind label or avatar.
    expect(row(pane, "a1").querySelector(".sx-face, .ax-by, .mc-kind")).toBeNull();
  });

  it("keeps an open row open when the dashboard derives again", async () => {
    const { pane, r } = mountPane();
    threeRows(r);
    await drawn(pane);
    row(pane, "a1").click();
    feed(r, send({ kind: "report", verdict: "Another", text: "More." }, "d2"));
    await drawn(pane, 4);
    expect(row(pane, "a1").classList.contains("is-open")).toBe(true);
  });

  it("dismisses with the x: the row leaves at once, the daemon keeps the mark", async () => {
    const { pane, r } = mountPane();
    threeRows(r);
    await drawn(pane);
    row(pane, "d1").querySelector(".fd-x").click();
    await vi.waitFor(() => expect(row(pane, "d1")).toBeNull(), { timeout: 3000 });
    expect(db.marks).toEqual([{ keys: ["d1"], state: "dismissed" }]);
    expect(Object.keys(db.dismissed)).toEqual(["d1"]);
    expect(rows(pane)).toHaveLength(2);
  });

  it("dismisses the focused row on Delete and brings it back on Ctrl+Z", async () => {
    const { pane, r } = mountPane();
    threeRows(r);
    await drawn(pane);
    const el = row(pane, "d1");
    el.focus();
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(row(pane, "d1")).toBeNull(), { timeout: 3000 });
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(row(pane, "d1")).not.toBeNull(), { timeout: 3000 });
    expect(db.marks.map((m) => m.state)).toEqual(["dismissed", "restored"]);
  });

  it("leaves Ctrl+Z to a text field that holds text", async () => {
    const { pane, r } = mountPane();
    threeRows(r);
    await drawn(pane);
    row(pane, "d1").querySelector(".fd-x").click();
    await vi.waitFor(() => expect(row(pane, "d1")).toBeNull(), { timeout: 3000 });
    const box = document.createElement("textarea");
    box.value = "half a message";
    document.body.appendChild(box);
    box.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true }));
    await new Promise((res) => setTimeout(res, 30));
    expect(db.marks.map((m) => m.state)).toEqual(["dismissed"]);
  });

  it("files a dismissed row as one line in History with its reason as the tooltip, and the arrow brings it back", async () => {
    const { pane, r } = mountPane();
    threeRows(r);
    await drawn(pane);
    expect(pane.querySelectorAll(".fd-hl")).toHaveLength(0);
    row(pane, "a1").querySelector(".fd-x").click();
    await vi.waitFor(() => expect(pane.querySelectorAll(".fd-hl")).toHaveLength(1), { timeout: 3000 });
    // The line is in the History pane, which stays hidden until its tab is pressed.
    expect(pane.querySelector(".fd-hist").hidden).toBe(true);
    pane.querySelector('.fd-tab[data-tab="history"]').click();
    expect(pane.querySelector(".fd-hist").hidden).toBe(false);
    expect(pane.querySelector(".fd-list").hidden).toBe(true);
    const line = pane.querySelector(".fd-hl");
    expect(line.title).toBe("Dismissed");
    expect(line.querySelector(".fd-hl-mark")).not.toBeNull();
    // A line draws no status word: the title and the time only.
    expect(line.querySelector(".fd-hl-top").textContent.trim()).toContain("It copies Shortcut's shape");
    expect(line.querySelector(".fd-reason")).toBeNull();
    line.querySelector(".fd-hl-undo").click();
    await vi.waitFor(() => expect(pane.querySelectorAll(".fd-hl")).toHaveLength(0), { timeout: 3000 });
    expect(db.marks.at(-1)).toEqual({ keys: ["a1"], state: "restored" });
    pane.querySelector('.fd-tab[data-tab="feed"]').click();
    expect(row(pane, "a1")).not.toBeNull();
  });

  it("puts a row back and says so when the daemon cannot save the dismiss", async () => {
    const { pane, r } = mountPane();
    threeRows(r);
    await drawn(pane);
    db.failMark = true;
    row(pane, "d1").querySelector(".fd-x").click();
    await vi.waitFor(() => expect(row(pane, "d1")).not.toBeNull(), { timeout: 3000 });
    expect(Object.keys(db.dismissed)).toEqual([]);
  });

  it("takes the dismissed mark back at the daemon when only the topic's gone write fails", async () => {
    const { pane, r } = mountPane();
    threeRows(r);
    await drawn(pane);
    db.failGone = true;
    row(pane, "d1").querySelector(".fd-x").click();
    await vi.waitFor(() => expect(row(pane, "d1")).not.toBeNull(), { timeout: 3000 });
    // The row is back on screen, so the daemon must not keep it hidden for the next load.
    await vi.waitFor(() => expect(db.marks.at(-1)).toEqual({ keys: ["d1"], state: "restored" }), { timeout: 3000 });
    expect(Object.keys(db.dismissed)).toEqual([]);
    expect(db.gone).toEqual({});
  });

  it("reads the Context fold lazily, steps back 2 at a time and ends on the link to the writer", async () => {
    const { pane, r } = mountPane();
    threeRows(r);
    await drawn(pane);
    row(pane, "a1").click();
    expect(db.contexts).toEqual([]);
    row(pane, "a1").querySelector(".fd-ctx-t").click();
    await vi.waitFor(() => expect(row(pane, "a1").querySelectorAll(".fd-q")).toHaveLength(3), { timeout: 3000 });
    expect(db.contexts).toEqual([{ sid: "chat-1", key: "a1", before: 0, limit: 2 }]);
    const quotes = [...row(pane, "a1").querySelectorAll(".fd-q")].map((q) => q.textContent);
    expect(quotes.some((t) => t.includes("why is it slow?"))).toBe(true);
    expect(row(pane, "a1").querySelector(".fd-from").textContent).toBe("From this chat");
    // Only Joe's words are in the fold: never a "Claude" quote.
    expect([...row(pane, "a1").querySelectorAll(".fd-q")].some((q) => q.textContent.includes("Claude"))).toBe(false);
    // A second click folds it again without another read.
    row(pane, "a1").querySelector(".fd-ctx-t").click();
    expect(row(pane, "a1").querySelector(".fd-ctx").classList.contains("is-open")).toBe(false);
    expect(db.contexts).toHaveLength(1);
  });

  it("draws no fold at all on a row whose context turns out empty", async () => {
    db.feedApi.context = async () => ({ started_by: null, earlier: [], has_more: false });
    const { pane, r } = mountPane();
    threeRows(r);
    await drawn(pane);
    row(pane, "a1").click();
    expect(row(pane, "a1").querySelector(".fd-ctx")).not.toBeNull();
    row(pane, "a1").querySelector(".fd-ctx-t").click();
    await vi.waitFor(() => expect(row(pane, "a1").querySelector(".fd-ctx")).toBeNull(), { timeout: 3000 });
    // The other rows still hold theirs.
    expect(row(pane, "d1").querySelector(".fd-ctx")).not.toBeNull();
  });

  it("keeps every Feed row's node across a round trip to History", async () => {
    const { pane, r } = mountPane();
    threeRows(r);
    await drawn(pane);
    const before = ["a1", "b1", "d1"].map((k) => row(pane, k));
    pane.querySelector('.fd-tab[data-tab="history"]').click();
    expect(pane.querySelector('.fd-tab[data-tab="history"]').getAttribute("aria-pressed")).toBe("true");
    pane.querySelector('.fd-tab[data-tab="feed"]').click();
    expect(["a1", "b1", "d1"].map((k) => row(pane, k))).toEqual(before);
    expect(before.every((el) => el.isConnected)).toBe(true);
  });

  it("keeps a mark made while an older one is still unanswered, whatever order the replies land in", async () => {
    const { pane, r } = mountPane();
    threeRows(r);
    await drawn(pane);
    const real = db.feedApi.mark;
    let first = true;
    db.feedApi.mark = async (sid, keys, state) => {
      const slow = first;
      first = false;
      const maps = await real(sid, keys, state);
      // The first reply (daemon state after one mark) lands after the second one's.
      if (slow) await new Promise((res) => setTimeout(res, 80));
      return maps;
    };
    row(pane, "a1").querySelector(".fd-x").click();
    row(pane, "d1").querySelector(".fd-x").click();
    await new Promise((res) => setTimeout(res, 160));
    expect(live(pane).map((el) => el.dataset.fdKey)).toEqual(["b1"]);
  });

  it("does not read the marks again on every derive after a failed read", async () => {
    let loads = 0;
    db.feedApi.load = async () => { loads++; throw new Error("daemon down"); };
    const { pane, r } = mountPane();
    threeRows(r);
    await drawn(pane);
    feed(r, send({ kind: "report", verdict: "Another", text: "More." }, "d2"));
    await drawn(pane, 4);
    // A third message on a topic that is already a card rewrites that card: the derive runs, the card stays one.
    feed(r, send({ kind: "report", verdict: "And another", text: "More." }, "d3"));
    await vi.waitFor(() => expect(row(pane, "d3")).not.toBeNull(), { timeout: 3000 });
    expect(rows(pane)).toHaveLength(4);
    expect(loads).toBe(1);
  });

  it("shows nothing of the last chat after the dashboard switches to another", async () => {
    const { pane, r } = mountPane("chat-1");
    threeRows(r);
    await drawn(pane);
    row(pane, "b1").querySelector(".fd-x").click();
    await vi.waitFor(() => expect(row(pane, "b1")).toBeNull(), { timeout: 3000 });
    row(pane, "a1").click();
    expect(row(pane, "a1").classList.contains("is-open")).toBe(true);
    db.feedApi.load = async () => ({ dismissed: {}, restored: {} });
    r.sessionId = "chat-2";
    // Any event makes the dashboard derive again: b1 is back only because chat-2 has no marks.
    feed(r, [toolUseEvent("Bash", { command: "ls" }, "t1")]);
    await vi.waitFor(() => expect(row(pane, "b1")).not.toBeNull(), { timeout: 3000 });
    expect(row(pane, "a1").classList.contains("is-open")).toBe(false);
    // The other chat starts on the Feed tab with no History lines of the last one.
    expect(pane.querySelector('.fd-tab[data-tab="feed"]').getAttribute("aria-pressed")).toBe("true");
    expect(pane.querySelectorAll(".fd-hl")).toHaveLength(0);
  });

  it("reads the Context fold again when it is opened after a failed read", async () => {
    const { pane, r } = mountPane();
    threeRows(r);
    await drawn(pane);
    const real = db.feedApi.context;
    db.feedApi.context = async () => { throw new Error("daemon down"); };
    row(pane, "a1").click();
    row(pane, "a1").querySelector(".fd-ctx-t").click();
    await vi.waitFor(() => expect(row(pane, "a1").querySelector(".fd-ctx-note")?.textContent).toContain("Could not read"), { timeout: 3000 });
    db.feedApi.context = real;
    row(pane, "a1").querySelector(".fd-ctx-t").click();
    row(pane, "a1").querySelector(".fd-ctx-t").click();
    await vi.waitFor(() => expect(row(pane, "a1").querySelectorAll(".fd-q")).toHaveLength(3), { timeout: 3000 });
  });

  it("takes back the undo entry of a dismiss the daemon refused", async () => {
    const { pane, r } = mountPane();
    threeRows(r);
    await drawn(pane);
    row(pane, "a1").querySelector(".fd-x").click();
    await vi.waitFor(() => expect(row(pane, "a1")).toBeNull(), { timeout: 3000 });
    db.failMark = true;
    row(pane, "d1").querySelector(".fd-x").click();
    // The refusal puts the row back (a leaving row is still in the DOM, so count the ones not leaving).
    await vi.waitFor(() => expect(db.marks).toHaveLength(2), { timeout: 3000 });
    // The row's `dismissed` and `gone` writes settle together: let both refusals land before the row's return is read.
    await vi.waitFor(() => expect(db.goneCalls).toHaveLength(2), { timeout: 3000 });
    await new Promise((done) => setTimeout(done, 20));
    await vi.waitFor(() => expect(rows(pane).map((el) => el.dataset.fdKey)).toContain("d1"), { timeout: 3000 });
    db.failMark = false;
    // Ctrl+Z undoes the dismiss that did happen (a1), not the one that never did.
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(row(pane, "a1")).not.toBeNull(), { timeout: 3000 });
    expect(db.marks.at(-1)).toEqual({ keys: ["a1"], state: "restored" });
  });

  it("keeps a closed card closed: Close marks the topic gone, so the answer Joe closed never comes back, but a NEW answer does", async () => {
    const { pane, r } = mountPane();
    threeRows(r);
    await drawn(pane);
    row(pane, "a1").querySelector(".fd-x").click();
    await vi.waitFor(() => expect(row(pane, "a1")).toBeNull(), { timeout: 3000 });
    expect(db.goneCalls).toEqual([{ keys: ["own:answer"], reason: "dismissed" }]);
    // A newer answer is a reply to something Joe asked after the Close (2026-12-17: it went to History and he never saw it).
    await new Promise((done) => setTimeout(done, 5));
    feed(r, [toolUseEvent(SEND, { kind: "answer", verdict: "One more answer", text: "Later." }, "a2", Date.now() + 5000), ok("a2")]);
    await vi.waitFor(() => expect(row(pane, "a2")).not.toBeNull(), { timeout: 3000 });
    expect(row(pane, "a1")).toBeNull();
    expect(rows(pane).map((el) => el.dataset.fdKey).sort()).toEqual(["a2", "b1", "d1"]);
  });

  it("opens a closed card again only for an update that needs Joe", async () => {
    const { pane, r } = mountPane();
    threeRows(r);
    await drawn(pane);
    row(pane, "d1").querySelector(".fd-x").click();
    await vi.waitFor(() => expect(row(pane, "d1")).toBeNull(), { timeout: 3000 });
    await new Promise((done) => setTimeout(done, 5));
    // Written after the Close, as a real message is (the fixtures' own events carry no time).
    feed(r, [toolUseEvent(SEND, { kind: "do_this", verdict: "Paste the other key", text: "In the vault." }, "d2", Date.now() + 5000), ok("d2")]);
    await vi.waitFor(() => expect(row(pane, "d2")).not.toBeNull(), { timeout: 3000 });
  });

  it("lifts the gone mark with Ctrl+Z, so the undone card is not held by it", async () => {
    const { pane, r } = mountPane();
    threeRows(r);
    await drawn(pane);
    row(pane, "a1").querySelector(".fd-x").click();
    await vi.waitFor(() => expect(row(pane, "a1")).toBeNull(), { timeout: 3000 });
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(row(pane, "a1")).not.toBeNull(), { timeout: 3000 });
    expect(db.gone).toEqual({});
  });

  it("leaves Ctrl+Z alone while the chat shows Messages", async () => {
    const { pane, r } = mountPane();
    threeRows(r);
    await drawn(pane);
    row(pane, "d1").querySelector(".fd-x").click();
    await vi.waitFor(() => expect(row(pane, "d1")).toBeNull(), { timeout: 3000 });
    pane.setAttribute("data-chat-view", "messages");
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true }));
    await new Promise((res) => setTimeout(res, 30));
    expect(db.marks.map((m) => m.state)).toEqual(["dismissed"]);
  });

  it("uploads the old Waiting removals once per chat, through feed_mark", async () => {
    localStorage.setItem("cc.dashWaitingDismissed", JSON.stringify({ "chat-1": { at: 1, keys: ["b1"] } }));
    const { pane, r } = mountPane();
    threeRows(r);
    await vi.waitFor(() => expect(db.marks).toEqual([{ keys: ["b1"], state: "dismissed" }]), { timeout: 3000 });
    await vi.waitFor(() => expect(row(pane, "b1")).toBeNull(), { timeout: 3000 });
    document.body.innerHTML = "";
    const again = mountPane();
    threeRows(again.r);
    await new Promise((res) => setTimeout(res, 50));
    expect(db.marks).toHaveLength(1);
  });
  describe("before the dismissed state is known", () => {
    /** Every row key that ever entered the feed list, whatever it did afterwards. */
    function watchRows(pane) {
      const seen = new Set();
      const note = (n) => {
        if (n.nodeType !== 1) return;
        for (const el of [n, ...n.querySelectorAll("[data-fd-key]")]) if (el.dataset?.fdKey) seen.add(el.dataset.fdKey);
      };
      // The pane, not the list: the list is built when the dashboard first derives.
      new MutationObserver((recs) => recs.forEach((m) => m.addedNodes.forEach(note))).observe(pane, { childList: true, subtree: true });
      return seen;
    }
    const gate = () => { let open; const p = new Promise((res) => { open = res; }); return { p, open }; };

    it("draws no row and no empty text until the read answers, never draws a dismissed row, then animates the rest in", async () => {
      db.dismissed = { b1: 1 };
      const g = gate();
      db.feedApi.load = async () => { await g.p; return { dismissed: { ...db.dismissed }, restored: {} }; };
      const { pane, r } = mountPane();
      const seen = watchRows(pane);
      threeRows(r);
      await new Promise((res) => setTimeout(res, 120));
      expect(pane.querySelectorAll(".fd-list .fd-item")).toHaveLength(0);
      expect(pane.querySelector(".fd-empty")).toBeNull();
      expect(pane.querySelector(".cdash-feed").classList.contains("is-loading")).toBe(true);
      g.open();
      await drawn(pane, 2);
      expect(pane.querySelector(".cdash-feed").classList.contains("is-loading")).toBe(false);
      expect([...seen].sort()).toEqual(["a1", "d1"]);
      expect(rows(pane).every((el) => el.closest(".fd-item").classList.contains("is-new"))).toBe(true);
      expect(rows(pane).map((el) => el.closest(".fd-item").style.getPropertyValue("--fd-i"))).toEqual(["0", "1"]);
    });

    it("draws no cleared row however slow the read is, then only the rest (a slow daemon used to show every cleared row after 1.5 s)", async () => {
      db.dismissed = { b1: 1 };
      db.feedApi.load = async () => {
        await new Promise((res) => setTimeout(res, 1800));
        return { dismissed: { ...db.dismissed }, restored: {} };
      };
      const { pane, r } = mountPane();
      const seen = watchRows(pane);
      threeRows(r);
      await new Promise((res) => setTimeout(res, 1700));
      expect(seen.size).toBe(0);
      expect(pane.querySelectorAll(".fd-list .fd-item")).toHaveLength(0);
      expect(pane.querySelector(".cdash-feed").classList.contains("is-loading")).toBe(true);
      await drawn(pane, 2);
      expect([...seen].sort()).toEqual(["a1", "d1"]);
    });

    it("draws a chat it knew from the marks it knew at once, with the read still out, and a cleared row never shows in any frame", async () => {
      db.dismissed = { b1: 1 };
      const { pane, r } = mountPane("chat-1");
      threeRows(r);
      await drawn(pane, 2);
      // Another project in between: its read is slow, so its Feed waits.
      const g = gate();
      db.feedApi.load = async (sid) => { await g.p; return sid === "chat-1" ? { dismissed: { ...db.dismissed }, restored: {} } : { dismissed: {}, restored: {} }; };
      r.sessionId = "chat-2";
      feed(r, [toolUseEvent("Bash", { command: "ls" }, "t1")]);
      await vi.waitFor(() => expect(pane.querySelector(".cdash-feed").classList.contains("is-loading")).toBe(true), { timeout: 3000 });
      expect(rows(pane)).toHaveLength(0);
      // Back to the first one: from here on every node that ever enters the Feed is recorded.
      const seen = watchRows(pane);
      r.sessionId = "chat-1";
      feed(r, [toolUseEvent("Bash", { command: "pwd" }, "t2")]);
      await drawn(pane, 2);
      expect(pane.querySelector(".cdash-feed").classList.contains("is-loading")).toBe(false);
      g.open();
      await new Promise((res) => setTimeout(res, 80));
      expect([...seen].sort()).toEqual(["a1", "d1"]);
      expect(rows(pane)).toHaveLength(2);
    });

    it("draws the rows at once when the read fails", async () => {
      db.feedApi.load = async () => { throw new Error("daemon down"); };
      const { pane, r } = mountPane();
      threeRows(r);
      await drawn(pane, 3);
    });

    it("reads the next chat at once when the last chat's read just failed", async () => {
      const asked = [];
      db.feedApi.load = async (sid) => {
        asked.push(sid);
        if (sid === "chat-1") throw new Error("link dropped");
        return { dismissed: {}, restored: {} };
      };
      const { pane, r } = mountPane();
      threeRows(r);
      await drawn(pane, 3);
      r.sessionId = "chat-2";
      feed(r, send({ kind: "do_this", verdict: "Another", text: "More." }, "d2"));
      await vi.waitFor(() => {
        expect(asked).toContain("chat-2");
        expect(row(pane, "d2")).not.toBeNull();
        expect(pane.querySelector(".cdash-feed").classList.contains("is-loading")).toBe(false);
      }, { timeout: 3000 });
    });

    it("remembers a mark whose reply lands after Joe switched chats, so coming back never draws the row he just cleared", async () => {
      const { pane, r } = mountPane("chat-1");
      threeRows(r);
      await drawn(pane, 3);
      // The dismiss is out when Joe goes to another chat; its reply arrives there.
      const g = gate();
      const mark = db.feedApi.mark;
      db.feedApi.mark = async (...a) => { await g.p; return mark(...a); };
      row(pane, "b1").querySelector(".fd-x").click();
      db.feedApi.load = () => new Promise(() => {});
      r.sessionId = "chat-2";
      feed(r, [toolUseEvent("Bash", { command: "ls" }, "t1")]);
      await vi.waitFor(() => expect(rows(pane)).toHaveLength(0), { timeout: 3000 });
      g.open();
      await new Promise((res) => setTimeout(res, 60));
      // Back in chat-1 with a read that never answers: only the remembered marks can draw, and b1 is among them.
      db.feedApi.load = () => new Promise(() => {});
      const seen = watchRows(pane);
      r.sessionId = "chat-1";
      feed(r, [toolUseEvent("Bash", { command: "pwd" }, "t2")]);
      await drawn(pane, 2);
      expect([...seen].sort()).toEqual(["a1", "d1"]);
    });

    it("never draws a row the old Waiting removals hid, even while their upload is unanswered", async () => {
      localStorage.setItem("cc.dashWaitingDismissed", JSON.stringify({ "chat-1": { at: 1, keys: ["b1"] } }));
      const g = gate();
      const mark = db.feedApi.mark;
      db.feedApi.mark = async (...a) => { await g.p; return mark(...a); };
      const { pane, r } = mountPane();
      const seen = watchRows(pane);
      threeRows(r);
      await drawn(pane, 2);
      expect([...seen].sort()).toEqual(["a1", "d1"]);
      g.open();
      await new Promise((res) => setTimeout(res, 60));
      expect([...seen].sort()).toEqual(["a1", "d1"]);
    });
  });
});
