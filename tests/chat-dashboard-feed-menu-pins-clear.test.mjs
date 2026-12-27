// @vitest-environment jsdom
// asserts: src/views/sessions/chat-dashboard/feed-card.ts, src/views/sessions/chat-dashboard/feed-menu.ts, src/views/sessions/chat-dashboard/feed-pins.ts, src/views/sessions/chat-dashboard/feed-clear-all.ts, src/views/sessions/chat-dashboard/feed-swipe.ts, src/views/sessions/chat-dashboard/feed-html.ts, src/views/sessions/chat-dashboard/feed-api.ts

// PLAN-topic-cards.md round 7: the card menu, pins on top, Mute (the Feed only), and Clear all as one undo
// batch that Ctrl+Z and the toast bring back, against a fake daemon that keeps the marks.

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
const { setChatMenuOpener } = await import("../src/shared/chat/chat-menu-target.ts");
const { feedMenuItems, closeFeedMenu } =await import("../src/views/sessions/chat-dashboard/feed-menu.ts");
const { clearableCards, clearedText, newBatchId } = await import("../src/views/sessions/chat-dashboard/feed-clear-all.ts");
const { restOf, rubberBand, trayHtml } =await import("../src/views/sessions/chat-dashboard/feed-swipe.ts");
const { daysShown } = await import("../src/views/sessions/chat-dashboard/feed-pins.ts");

Element.prototype.scrollIntoView ??= () => {};

const SEND = "mcp__cc_conductor__send_message";
const ok = (id) => ({ type: "tool_result", tool_use_id: id, output: { type: "text", text: "{}" }, is_error: false, timestamp: 0 });
const send = (input, id) => [toolUseEvent(SEND, input, id), ok(id)];

/** A daemon in memory that keeps every mark the Feed writes, like feed_mark does. */
function fakeDaemon() {
  const db = { dismissed: {}, restored: {}, seen: {}, pinned: {}, muted: {}, gone: {}, calls: [], failClear: false };
  const maps = () => ({
    dismissed: { ...db.dismissed }, restored: { ...db.restored }, seen: { ...db.seen },
    pinned: { ...db.pinned }, muted: { ...db.muted }, gone: JSON.parse(JSON.stringify(db.gone)),
  });
  db.feedApi = {
    async load() { return maps(); },
    async mark(_sid, keys, state) {
      db.calls.push({ verb: "mark", keys: [...keys], state });
      for (const k of keys) {
        if (state === "dismissed") { db.dismissed[k] = Date.now(); delete db.restored[k]; }
        else if (state === "restored") { db.restored[k] = Date.now(); delete db.dismissed[k]; }
        else if (state === "seen") db.seen[k] = Date.now();
        else if (state === "pinned") db.pinned[k] = Date.now();
        else if (state === "unpinned") delete db.pinned[k];
        else if (state === "muted") db.muted[k] = Date.now();
        else if (state === "unmuted") delete db.muted[k];
      }
      return maps();
    },
    async gone(_sid, keys, reason) {
      db.calls.push({ verb: "gone", keys: [...keys], reason });
      for (const k of keys) db.gone[k] = { reason, at: Date.now(), batch: null };
      return maps();
    },
    async clear(_sid, keys, batch) {
      db.calls.push({ verb: "clear", keys: [...keys], batch });
      if (db.failClear) throw new Error("daemon down");
      for (const k of keys) db.gone[k] = { reason: "cleared_all", at: Date.now(), batch };
      return maps();
    },
    async unclear(_sid, keys, batch) {
      db.calls.push({ verb: "unclear", keys: [...keys], batch });
      for (const [k, g] of Object.entries(db.gone)) if (keys.includes(k) || (batch && g.batch === batch)) delete db.gone[k];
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
afterEach(() => { closeFeedMenu(); setFeedApi(null); setAnswersApi(null); });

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
const itemsOrder = (pane) => [...pane.querySelectorAll(".fd-list > .fd-item:not(.is-leaving)")].map((el) => el.dataset.fdItem);
const card = (pane, key) => pane.querySelector(`.fd-row[data-fd-key="${key}"]`);
const undo = () => document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true }));
const toasts = () => [...document.querySelectorAll("#toastStack .toast")].map((t) => t.textContent);

async function threeCards() {
  const { pane, r } = mountPane();
  for (const ev of [
    userEvent("go"),
    ...send({ kind: "answer", verdict: "It copies Shortcut's shape", text: "Same interface." }, "a1"),
    ...send({ kind: "do_this", verdict: "Paste the key", text: "In settings." }, "d1"),
    ...send({ kind: "blocker", verdict: "Stuck on auth", text: "No token." }, "b1"),
  ]) r.handleEvent(ev);
  await vi.waitFor(() => expect(standing(pane)).toHaveLength(3), { timeout: 3000 });
  return pane;
}
// A closed menu stays in the DOM for its 120ms leave, so the open one is the one not closing.
const openMenu = () => document.querySelector(".fd-menu:not(.is-closing)");
// The menu opens on a right click (or long press, or the context-menu key, which reports no spot).
const rightClick = (el, spot = { x: 40, y: 40 }) => {
  const e = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: spot.x, clientY: spot.y });
  el.dispatchEvent(e);
  return e;
};
const menuOf = (pane, key) => {
  rightClick(card(pane, key));
  return openMenu();
};
const pick = (id) => openMenu().querySelector(`.fd-menu-item[data-id="${id}"]`).click();

describe("the card menu", () => {
  it("lists Reply, Pin to top, Mute this topic and Dismiss on a right click and closes on Escape with focus back on the card", async () => {
    const pane = await threeCards();
    const menu = menuOf(pane, "a1");
    expect(menu.getAttribute("role")).toBe("menu");
    const labels = [...menu.querySelectorAll(".fd-menu-item")].map((i) => i.querySelector("span").textContent);
    // The card's own Context line opens the fold, so the menu does not repeat it.
    expect(labels).toEqual(["Reply", "Pin to top", "Mute this topic", "Dismiss"]);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(openMenu()).toBeNull();
    expect(document.activeElement).toBe(card(pane, "a1"));
  });

  it("offers no Dismiss on a card still being checked, and Unpin once pinned", () => {
    expect(feedMenuItems({ live: true, pinned: false, muted: false }).map((i) => i.id)).toEqual(["reply", "pin", "mute"]);
    expect(feedMenuItems({ live: false, pinned: true, muted: true }).map((i) => i.label)).toEqual(["Reply", "Unpin", "Unmute this topic", "Dismiss"]);
  });

  it("opening the menu is no tap on the card: it marks nothing seen and the card does not fade", async () => {
    const pane = await threeCards();
    menuOf(pane, "a1");
    closeFeedMenu();
    expect(db.calls.some((c) => c.state === "seen")).toBe(false);
    expect(card(pane, "a1").classList.contains("is-seen")).toBe(false);
    // A tap on the card body does count, so the check above can fail.
    card(pane, "a1").click();
    await vi.waitFor(() => expect(db.calls.some((c) => c.state === "seen")).toBe(true), { timeout: 3000 });
  });

  it("opens at the pointer on a right click, takes the right click from the chat menu, and leaves a link, a card body and selected text their own menu", async () => {
    const pane = await threeCards();
    const opener = vi.fn();
    setChatMenuOpener(opener);
    const e = rightClick(card(pane, "a1"), { x: 120, y: 90 });
    // The document-level chat menu never sees the click: it would open the writer chat's menu over this one.
    expect(e.defaultPrevented).toBe(true);
    expect(card(pane, "a1").closest("[data-chat-menu-id]")).not.toBeNull();
    expect(opener).not.toHaveBeenCalled();
    setChatMenuOpener(null);
    const menu = openMenu();
    expect(menu).not.toBeNull();
    expect(menu.style.left).toBe("120px");
    expect(menu.style.top).toBe("94px");
    closeFeedMenu();
    // The context-menu key reports no spot: the menu hangs under the card and the first item takes focus.
    rightClick(card(pane, "d1"), { x: 0, y: 0 });
    expect(openMenu()).not.toBeNull();
    expect(document.activeElement).toBe(openMenu().querySelector(".fd-menu-item"));
    closeFeedMenu();
    const link = document.createElement("a");
    link.href = "https://example.com";
    card(pane, "a1").appendChild(link);
    rightClick(link);
    expect(openMenu()).toBeNull();
    const body = document.createElement("div");
    body.className = "mc-root";
    body.dataset.msgId = "x";
    card(pane, "a1").appendChild(body);
    rightClick(body);
    expect(openMenu()).toBeNull();
  });

  it("the context-menu key opens it under the card with the first item focused, whatever button and spot the browser reports", async () => {
    const pane = await threeCards();
    // Chromium reports the key's contextmenu as button 0 with the element's centre in one build and -1 in another.
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "ContextMenu", bubbles: true, cancelable: true }));
    rightClick(card(pane, "d1"), { x: 105, y: 439 });
    expect(openMenu()).not.toBeNull();
    expect(document.activeElement).toBe(openMenu().querySelector(".fd-menu-item"));
  });

  it("a right click after a key-opened menu opens it again at the pointer, and a press cancels a menu key still pending", async () => {
    const pane = await threeCards();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "ContextMenu", bubbles: true, cancelable: true }));
    rightClick(card(pane, "d1"), { x: 105, y: 439 });
    // The press that starts a right click closes the keyboard menu from the same card, and the click must open it afresh.
    card(pane, "d1").dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(openMenu()).toBeNull();
    rightClick(card(pane, "d1"), { x: 70, y: 50 });
    expect(openMenu()).not.toBeNull();
    expect(openMenu().style.left).toBe("70px");
    closeFeedMenu();
    // A menu key pressed with no card focused, then a mouse press and right click: the pointer, not the key.
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "ContextMenu", bubbles: true, cancelable: true }));
    card(pane, "a1").dispatchEvent(new Event("pointerdown", { bubbles: true }));
    rightClick(card(pane, "a1"), { x: 90, y: 60 });
    expect(openMenu().style.left).toBe("90px");
  });

  it("leaves a file chip its own menu and does not stop the click for the chat view's other menus", async () => {
    const pane = await threeCards();
    const chip = document.createElement("span");
    chip.className = "file-ref";
    card(pane, "a1").appendChild(chip);
    rightClick(chip);
    expect(openMenu()).toBeNull();
    const seen = vi.fn();
    pane.addEventListener("contextmenu", seen);
    rightClick(card(pane, "d1"));
    expect(seen).toHaveBeenCalled();
    pane.removeEventListener("contextmenu", seen);
  });

  it("a second right click on another card moves the menu there, and a press on the same card is an ordinary outside press", async () => {
    const pane = await threeCards();
    menuOf(pane, "a1");
    card(pane, "d1").dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(openMenu()).toBeNull();
    rightClick(card(pane, "d1"));
    expect(openMenu()).not.toBeNull();
    // Pressing the card the menu hangs from closes it, and the right click that follows opens it again.
    card(pane, "d1").dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(openMenu()).toBeNull();
    rightClick(card(pane, "d1"));
    expect(openMenu()).not.toBeNull();
  });

  it("draws one action under each side of a card's swipe, never two on a side, and no More button", async () => {
    const pane = await threeCards();
    const tray = card(pane, "a1").parentElement.querySelector(":scope > .fd-tray");
    expect(tray.querySelectorAll(".fd-side.is-start > .fd-tray-b")).toHaveLength(1);
    expect(tray.querySelectorAll(".fd-side.is-end > .fd-tray-b")).toHaveLength(1);
    expect(tray.querySelectorAll(".fd-tray-b")).toHaveLength(2);
    expect(tray.querySelector("[data-act='fd-more']")).toBeNull();
    expect(tray.querySelector(".is-start > [data-act='fd-pin']").textContent).toBe("Pin");
    expect(tray.querySelector(".is-end > [data-act='fd-x']").textContent).toBe("Dismiss");
  });

  it("the tray's Pin pins the card and the card's tray then offers Unpin", async () => {
    const pane = await threeCards();
    const item = card(pane, "a1").parentElement;
    item.querySelector(".fd-tray [data-act='fd-pin']").click();
    await vi.waitFor(() => expect(card(pane, "a1").parentElement.querySelector(".fd-tray [data-act='fd-pin']").textContent).toBe("Unpin"));
  });

  it("closes on a scroll that moves its card, not on one elsewhere in the page, and on Tab with focus on the card", async () => {
    const pane = await threeCards();
    menuOf(pane, "a1");
    const elsewhere = document.createElement("div");
    document.body.appendChild(elsewhere);
    elsewhere.dispatchEvent(new Event("scroll"));
    expect(openMenu()).not.toBeNull();
    pane.querySelector(".fd-list").dispatchEvent(new Event("scroll"));
    expect(openMenu()).toBeNull();
    const menu = menuOf(pane, "a1");
    expect(menu).not.toBeNull();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
    expect(openMenu()).toBeNull();
    expect(document.activeElement).toBe(card(pane, "a1"));
  });

  it("dismisses from the menu like the x does", async () => {
    const pane = await threeCards();
    menuOf(pane, "d1");
    pick("dismiss");
    await vi.waitFor(() => expect(standing(pane).map((c) => c.dataset.fdKey)).not.toContain("d1"), { timeout: 3000 });
    expect(db.calls.some((c) => c.verb === "mark" && c.state === "dismissed" && c.keys.includes("d1"))).toBe(true);
  });
});

describe("pins", () => {
  it("Pin to top moves the card first, under a PINNED header, with a pink pin; Unpin puts it back", async () => {
    const pane = await threeCards();
    const before = standing(pane).map((c) => c.dataset.fdKey);
    const last = before[before.length - 1];
    menuOf(pane, last);
    pick("pin");
    await vi.waitFor(() => expect(itemsOrder(pane)[0]).toBe("day:Pinned"), { timeout: 3000 });
    expect(standing(pane)[0].dataset.fdKey).toBe(last);
    expect(standing(pane)[0].querySelector(".fd-pin")).not.toBeNull();
    expect(db.calls.find((c) => c.state === "pinned")).toBeTruthy();
    menuOf(pane, last);
    expect(openMenu().querySelector('.fd-menu-item[data-id="pin"]').textContent).toBe("Unpin");
    pick("pin");
    await vi.waitFor(() => expect(itemsOrder(pane)).not.toContain("day:Pinned"), { timeout: 3000 });
    expect(Object.keys(db.pinned)).toEqual([]);
  });

  it("labels the others with a day divider once a pinned section sits above them", () => {
    const row = (key, pinned, at) => ({ key, pinned, at });
    expect(daysShown([row("a", true, 1000), row("b", false, 1000)], 1000)).toBe(true);
    expect(daysShown([row("a", false, 1000), row("b", false, 1000)], 1000)).toBe(false);
  });
});

describe("mute", () => {
  it("takes a news-only card off the Feed and Ctrl+Z un-mutes it", async () => {
    const pane = await threeCards();
    menuOf(pane, "a1");
    pick("mute");
    await vi.waitFor(() => expect(standing(pane).map((c) => c.dataset.fdKey)).not.toContain("a1"), { timeout: 3000 });
    expect(toasts().join(" ")).toContain("Muted this topic");
    expect(Object.keys(db.muted)).toHaveLength(1);
    undo();
    await vi.waitFor(() => expect(standing(pane).map((c) => c.dataset.fdKey)).toContain("a1"), { timeout: 3000 });
    await vi.waitFor(() => expect(Object.keys(db.muted)).toHaveLength(0), { timeout: 3000 });
  });

  it("keeps a blocker on the Feed when its topic is muted, with a bell on it", async () => {
    const pane = await threeCards();
    menuOf(pane, "b1");
    pick("mute");
    await vi.waitFor(() => expect(card(pane, "b1").querySelector(".fd-muted")).not.toBeNull(), { timeout: 3000 });
    expect(standing(pane).map((c) => c.dataset.fdKey)).toContain("b1");
  });
});

describe("Clear all", () => {
  it("clears every card that is not pinned as one batch, and Ctrl+Z brings back exactly those", async () => {
    const pane = await threeCards();
    // One card Joe dismissed before, one pinned: neither belongs to the batch.
    card(pane, "d1").querySelector(".fd-x").click();
    await vi.waitFor(() => expect(standing(pane).map((c) => c.dataset.fdKey)).not.toContain("d1"), { timeout: 3000 });
    menuOf(pane, "a1");
    pick("pin");
    await vi.waitFor(() => expect(itemsOrder(pane)[0]).toBe("day:Pinned"), { timeout: 3000 });

    const all = pane.querySelector(".fd-all");
    expect(all.textContent).toBe("Clear all");
    all.click();
    await vi.waitFor(() => expect(standing(pane).map((c) => c.dataset.fdKey)).toEqual(["a1"]), { timeout: 3000 });
    // A write leaves once the one before it was answered (feed-card-marks.ts `sync`), so the call follows the redraw.
    await vi.waitFor(() => expect(db.calls.some((c) => c.verb === "clear")).toBe(true), { timeout: 3000 });
    const sent = db.calls.find((c) => c.verb === "clear");
    expect(sent.batch).toMatch(/^clear-/);
    // The d1 dismissal also marked its topic gone (reason dismissed); the batch holds only the one card it cleared.
    expect(Object.values(db.gone).filter((g) => g.reason === "cleared_all")).toHaveLength(1);
    expect(toasts().join(" ")).toContain("Cleared 1 card.");

    undo();
    await vi.waitFor(() => expect(standing(pane).map((c) => c.dataset.fdKey).sort()).toEqual(["a1", "b1"]), { timeout: 3000 });
    await vi.waitFor(() => expect(db.calls.find((c) => c.verb === "unclear")?.batch).toBe(sent.batch), { timeout: 3000 });
    // The card dismissed before the clear stays dismissed, and the pin stays.
    expect(db.dismissed.d1).toBeTruthy();
    expect(db.restored.d1).toBeUndefined();
    expect(Object.keys(db.pinned)).toHaveLength(1);
    expect(Object.values(db.gone).map((g) => g.reason)).toEqual(["dismissed"]);
  });

  it("puts the cards back and says so when the daemon cannot keep the batch", async () => {
    const pane = await threeCards();
    db.failClear = true;
    pane.querySelector(".fd-all").click();
    await vi.waitFor(() => expect(toasts().join(" ")).toContain("Could not save that. The cards are back."), { timeout: 3000 });
    await vi.waitFor(() => expect(standing(pane)).toHaveLength(3), { timeout: 3000 });
  });

  it("is dimmed with nothing to clear", async () => {
    const pane = await threeCards();
    pane.querySelector(".fd-all").click();
    await vi.waitFor(() => expect(standing(pane)).toHaveLength(0), { timeout: 3000 });
    await vi.waitFor(() => expect(pane.querySelector(".fd-all").disabled).toBe(true), { timeout: 3000 });
  });

  it("names the card count and how to undo, by pointer", () => {
    expect(clearedText(1, false)).toBe("Cleared 1 card. Click to undo, or press Ctrl+Z.");
    expect(clearedText(4, true)).toBe("Cleared 4 cards. Tap to undo.");
    expect(newBatchId(5)).not.toBe(newBatchId(5));
  });

  it("leaves a card being checked, a pinned card and a History line alone", () => {
    const row = (key, over) => ({ key, live: false, pinned: false, ...over });
    expect(clearableCards([row("a"), row("b", { live: true }), row("c", { pinned: true }), row("d", { reason: "answered" })]).map((r) => r.key)).toEqual(["a"]);
  });
});

describe("the swipe", () => {
  const both = { start: 76, end: 76 };

  it("each side opens its own action past half its button, does it past the far edge or with speed, and snaps shut otherwise", () => {
    expect(restOf(-20, 0, both, 400)).toBe("closed");
    expect(restOf(-50, 0, both, 400)).toBe("open-end");
    expect(restOf(-250, 0, both, 400)).toBe("commit-end");
    expect(restOf(20, 0, both, 400)).toBe("closed");
    expect(restOf(50, 0, both, 400)).toBe("open-start");
    expect(restOf(250, 0, both, 400)).toBe("commit-start");
    // A flick: the release's speed carries it past the edge, whichever way it goes.
    expect(restOf(-120, -1.5, both, 400)).toBe("commit-end");
    expect(restOf(120, 1.5, both, 400)).toBe("commit-start");
  });

  it("a side with no action closes however far or fast the card was dragged", () => {
    // A card still being checked has no Dismiss.
    expect(restOf(-300, -2, { start: 76, end: 0 }, 400)).toBe("closed");
    expect(restOf(300, 2, { start: 0, end: 76 }, 400)).toBe("closed");
  });

  it("gives way slowly past an action, follows the finger inside it, and only resists a side with none", () => {
    expect(rubberBand(60, both, 400)).toBe(60);
    expect(rubberBand(-60, both, 400)).toBe(-60);
    expect(rubberBand(232, both, 400)).toBeGreaterThan(76);
    expect(rubberBand(232, both, 400)).toBeLessThan(232);
    expect(rubberBand(-232, both, 400)).toBeLessThan(-76);
    expect(rubberBand(-232, both, 400)).toBeGreaterThan(-232);
    // Never further than the card's own width.
    expect(rubberBand(-5000, both, 400)).toBe(-400);
    expect(rubberBand(-50, { start: 76, end: 0 }, 400)).toBeGreaterThan(-50);
    expect(rubberBand(-50, { start: 76, end: 0 }, 400)).toBeLessThan(0);
  });

  it("the tray holds at most one button per side, and none for a side the card cannot use", () => {
    const html = (row) => { const d = document.createElement("div"); d.innerHTML = trayHtml(row); return d; };
    const full = html({ live: false, pinned: false, reason: null });
    expect(full.querySelectorAll(".fd-side.is-start .fd-tray-b")).toHaveLength(1);
    expect(full.querySelectorAll(".fd-side.is-end .fd-tray-b")).toHaveLength(1);
    expect(html({ live: false, pinned: true, reason: null }).querySelector(".is-start").textContent).toBe("Unpin");
    // Still being checked: no Dismiss. A folded legacy card: no Pin.
    expect(html({ live: true, pinned: false, reason: null }).querySelector(".is-end")).toBeNull();
    expect(html({ live: false, pinned: false, reason: null, sources: [] }).querySelector(".is-start")).toBeNull();
  });
});
