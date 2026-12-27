// @vitest-environment jsdom
// asserts: src/views/sessions/chat-dashboard/feed-clear-all.ts, src/views/sessions/chat-dashboard/feed-pins.ts, src/views/sessions/chat-dashboard/feed-html.ts, src/views/sessions/chat-dashboard/feed-card-clearing.ts, src/views/sessions/chat-dashboard/feed-card.ts
// A day header's Clear (Joe, 2026-12-15: "i should be able to clear everything for a specific day"): the pure
// grouping of cards under each header, the header's markup and the Reply and Close buttons of a card.

import { describe, it, expect } from "vitest";

const { clearableByDay, clearableCards } = await import("../src/views/sessions/chat-dashboard/feed-clear-all.ts");
const { dayHeaderHtml } = await import("../src/views/sessions/chat-dashboard/feed-pins.ts");
const { rowHtml, listItems } = await import("../src/views/sessions/chat-dashboard/feed-html.ts");
const { isReplyKey } = await import("../src/views/sessions/chat-dashboard/feed-card-keys.ts");

const NOW = new Date(2026, 11, 15, 15, 0, 0).getTime();
const at = (daysAgo, hour = 10) => new Date(2026, 11, 15 - daysAgo, hour, 0, 0).getTime();
const row = (key, when, over = {}) => ({
  key, at: when, live: false, pinned: false, reason: null, kind: "answer", tone: "primary", verdict: key, text: "", muted: false,
  writer: { id: "chat-1" }, earlier: 0, ...over,
});
const keys = (rows) => (rows ?? []).map((r) => r.key);

describe("clearableCards", () => {
  it("never takes a put-aside new-chat draft's card: only its own x deletes the draft", () => {
    const rows = [row("t1", at(0)), row("parked:p1", at(0), { parkedDraft: "p1" })];
    expect(keys(clearableCards(rows))).toEqual(["t1"]);
    expect(keys(clearableByDay(rows, NOW).get("Today"))).toEqual(["t1"]);
  });
});

describe("clearableByDay", () => {
  it("groups the clearable cards under the header they sit below, and no other day's cards", () => {
    const rows = [row("t1", at(0, 14)), row("t2", at(0, 9)), row("y1", at(1)), row("o1", at(5))];
    const days = clearableByDay(rows, NOW);
    expect(keys(days.get("Today"))).toEqual(["t1", "t2"]);
    expect(keys(days.get("Yesterday"))).toEqual(["y1"]);
    expect([...days.keys()]).toHaveLength(3);
    // Clearing a day is exactly Clear all for that day's cards: together the days hold every clearable card once.
    expect([...days.values()].flat().map((r) => r.key).sort()).toEqual(keys(clearableCards(rows)).sort());
  });

  it("leaves a pinned card, a card being checked and a History line out, and a day with nothing left has no entry", () => {
    const rows = [
      row("pin", at(0), { pinned: true }), row("live", at(0, 9), { live: true }), row("gone", at(0, 8), { reason: "answered" }),
      row("y1", at(1)),
    ];
    const days = clearableByDay(rows, NOW);
    expect(days.has("Today")).toBe(false);
    expect(keys(days.get("Yesterday"))).toEqual(["y1"]);
  });

  it("puts a card with no time under the day above it, the way the list draws its headers", () => {
    const days = clearableByDay([row("t1", at(0)), row("none", 0), row("y1", at(1))], NOW);
    expect(keys(days.get("Today"))).toEqual(["t1", "none"]);
    expect(keys(days.get("Yesterday"))).toEqual(["y1"]);
  });

  it("agrees with the list: the headers listItems draws are the days the grouping names", () => {
    const rows = [row("t1", at(0)), row("y1", at(1)), row("o1", at(5)), row("o2", at(5, 8))];
    const h = { now: NOW, open: new Set(), updOpen: new Set(), visOpen: new Set(), ctxOpen: new Set(), ctx: new Map(), details: new Set(), inline: false, sessionId: "chat-1", task: () => null, previews: [] };
    const items = listItems(rows, h, true);
    const headers = items.filter((i) => i.key.startsWith("day:"));
    expect(headers.map((i) => i.key.slice(4))).toEqual([...clearableByDay(rows, NOW).keys()]);
    // Each header carries its own Clear, naming its day.
    for (const hd of headers) expect(hd.html).toContain(`data-day="${hd.key.slice(4)}"`);
  });
});

describe("day header markup", () => {
  it("draws a quiet Clear button that names its day, and none for a day with nothing to clear", () => {
    const withClear = dayHeaderHtml("Yesterday", true);
    expect(withClear).toContain('data-act="fd-day"');
    expect(withClear).toContain('data-day="Yesterday"');
    expect(withClear).toContain(">Clear</button>");
    expect(dayHeaderHtml("Yesterday")).not.toContain("<button");
    expect(dayHeaderHtml("Yesterday", false)).toContain("Yesterday");
  });
});

describe("the card's two buttons", () => {
  const h = { now: NOW, open: new Set(), updOpen: new Set(), visOpen: new Set(), ctxOpen: new Set(), ctx: new Map(), details: new Set(), inline: false, sessionId: "chat-1", task: () => null, previews: [] };
  const buttons = (html) => {
    const el = document.createElement("div");
    el.innerHTML = html;
    return [...el.querySelectorAll(".fd-acts button")].map((b) => b.getAttribute("aria-label"));
  };

  it("has Reply and Close and no other button in the hover strip; a card being checked has Reply only", () => {
    expect(buttons(rowHtml(row("a", at(0)), h))).toEqual(["Reply", "Close"]);
    expect(buttons(rowHtml(row("a", at(0), { live: true }), h))).toEqual(["Reply"]);
  });

  it("R with no Ctrl, Meta or Alt is the reply key", () => {
    expect(isReplyKey({ key: "r", ctrlKey: false, metaKey: false, altKey: false })).toBe(true);
    expect(isReplyKey({ key: "R", ctrlKey: false, metaKey: false, altKey: false })).toBe(true);
    expect(isReplyKey({ key: "r", ctrlKey: true, metaKey: false, altKey: false })).toBe(false);
    expect(isReplyKey({ key: "e", ctrlKey: false, metaKey: false, altKey: false })).toBe(false);
  });
});
