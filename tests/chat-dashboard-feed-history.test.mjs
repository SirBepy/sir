// @vitest-environment jsdom
// asserts: src/views/sessions/chat-dashboard/feed-history.ts, src/views/sessions/chat-dashboard/feed-tabs.ts, src/views/sessions/chat-dashboard/feed-html.ts, src/views/sessions/chat-dashboard/feed-card.ts

// The History tab's lines (round 5): one line per cleared topic, read open in place, put back by the
// arrow, paged, and each tab keeps its own place in the column. FeedHistory is driven directly with
// hand-made rows; the tab switch is driven through a real dashboard in chat-dashboard-feed-card.test.mjs.

import { describe, it, expect, beforeEach, vi } from "vitest";

const { FeedHistory, historyItems } = await import("../src/views/sessions/chat-dashboard/feed-history.ts");
const { TabScroll, tabsHtml, syncTabs } = await import("../src/views/sessions/chat-dashboard/feed-tabs.ts");
const { HISTORY_PAGE } = await import("../src/shared/chat/dashboard/history-lines.ts");

const NOW = Date.UTC(2026, 11, 11, 12);
const row = (key, extra = {}) => ({
  key, kind: "answer", tone: "primary", verdict: `Title ${key}`, text: "Some **words**.", at: NOW - 1000, writer: { id: null, name: "Chat", own: true },
  live: false, turn: null, cleared: null, contextKey: key, order: 0, earlier: 0, reason: "Dismissed", memberKeys: [key], members: [], topicKind: "answer", ...extra,
});

let host;
let restored;
let history;
beforeEach(() => {
  document.body.innerHTML = "";
  host = document.createElement("div");
  host.className = "fd-hist";
  document.body.appendChild(host);
  restored = [];
  history = new FeedHistory(host, { restore: (k) => restored.push(k), decorate() {}, sessionId: () => "chat-1" });
  window.matchMedia = (q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} });
});

const lines = () => [...host.querySelectorAll(".fd-hl")];
const titles = () => lines().map((l) => l.querySelector(".fd-hl-t").textContent);

describe("History lines", () => {
  it("draws one line per topic with its kind's mark, title and time, and the reason only as a tooltip", () => {
    history.update([row("a", { reason: "Read", topicKind: "done" }), row("b")], true, NOW);
    expect(titles()).toEqual(["Title a", "Title b"]);
    const a = lines()[0];
    expect(a.title).toBe("Read");
    expect(a.dataset.topicKind).toBe("done");
    expect(a.querySelector(".fd-hl-mark .ph-check-circle")).not.toBeNull();
    expect(a.querySelector(".fd-hl-at").textContent).not.toBe("");
    // No status word and no card chrome on the line.
    expect(a.querySelector(".fd-hl-top").textContent).not.toMatch(/Read|Dismissed/);
    expect(a.querySelector(".fd-reason, .fd-verdict, .fd-row")).toBeNull();
    expect(a.dataset.chatMenuId).toBe("chat-1");
  });

  it("reads a line open in place and folds it again, keeping the node", () => {
    history.update([row("a")], true, NOW);
    const line = lines()[0];
    expect(line.getAttribute("aria-expanded")).toBe("false");
    expect(line.querySelector(".fd-hl-in").textContent).toBe("");
    line.click();
    expect(lines()[0]).toBe(line);
    expect(line.classList.contains("is-open")).toBe(true);
    expect(line.getAttribute("aria-expanded")).toBe("true");
    expect(line.querySelector(".fd-hl-text strong").textContent).toBe("words");
    line.click();
    expect(line.classList.contains("is-open")).toBe(false);
  });

  it("leaves no focusable body in a line that was folded, and hands focus on when a focused line is put back", async () => {
    history.update([row("a"), row("b")], true, NOW);
    const [a, b] = lines();
    a.click();
    expect(a.querySelector(".fd-hl-back")).not.toBeNull();
    a.click();
    await vi.waitFor(() => expect(a.querySelector(".fd-hl-in").childElementCount).toBe(0), { timeout: 2000 });
    a.querySelector(".fd-hl-undo").focus();
    a.querySelector(".fd-hl-undo").click();
    expect(restored).toEqual(["a"]);
    expect(document.activeElement).toBe(b);
  });

  it("keeps an open line, its node and its body through a re-derive", () => {
    history.update([row("a"), row("b")], true, NOW);
    const a = lines()[0];
    a.click();
    history.update([row("a"), row("b"), row("c", { at: NOW - 5 })], true, NOW);
    expect(lines().find((l) => l.dataset.hl === "a")).toBe(a);
    expect(a.classList.contains("is-open")).toBe(true);
    expect(a.querySelector(".fd-hl-text")).not.toBeNull();
  });

  it("puts a topic back with the arrow, or with the open line's button, without opening the line", () => {
    history.update([row("a"), row("b")], true, NOW);
    lines()[0].querySelector(".fd-hl-undo").click();
    expect(restored).toEqual(["a"]);
    expect(lines()[0].classList.contains("is-open")).toBe(false);
    lines()[1].click();
    lines()[1].querySelector(".fd-hl-back").click();
    expect(restored).toEqual(["a", "b"]);
  });

  it("reads a legacy card's messages when its line is opened", () => {
    const src = (key, verdict, text) => ({ key, kind: "answer", tone: "primary", verdict, text, at: NOW, writer: { id: null, name: "Chat", own: true } });
    history.update([row("legacy-1", { kind: "report", topicKind: "note", reason: "Dealt with", verdict: "Bridge copy settled", text: "You picked it.", sources: [src("x", "First", "One."), src("y", "Second", "Two.")] })], true, NOW);
    const line = lines()[0];
    expect(line.title).toBe("Dealt with");
    expect(line.querySelector(".fd-hl-mark")).not.toBeNull();
    line.click();
    expect([...line.querySelectorAll(".fd-hl-sv")].map((e) => e.textContent)).toEqual(["First", "Second"]);
  });

  it("colours an answered line teal and a pinned one pink by marks, never by a word", () => {
    history.update([row("a", { reason: "Answered" }), row("b", { pinned: true }), row("c", { reason: "Read" })], true, NOW);
    expect(lines().map((l) => l.dataset.mark)).toEqual(["answered", "pinned", "quiet"]);
  });

  it("shows a page, adds the next with Show more and keeps the nodes already drawn", () => {
    const many = Array.from({ length: HISTORY_PAGE + 7 }, (_, i) => row(`k${i}`, { at: NOW - i * 1000, order: i }));
    history.update(many, true, NOW);
    expect(lines()).toHaveLength(HISTORY_PAGE);
    const first = lines()[0];
    const more = host.querySelector('[data-act="hl-more"]');
    expect(more.textContent).toBe("Show 7 more");
    more.click();
    expect(lines()).toHaveLength(HISTORY_PAGE + 7);
    expect(lines()[0]).toBe(first);
    // The button closes up where it stands (it leaves the DOM when its exit ends).
    expect(host.querySelector('.fd-item:not(.is-leaving) [data-act="hl-more"]')).toBeNull();
  });

  it("draws ten lines first and loads ten more as a scroll brings the end of the list into reach, until none are left", () => {
    expect(HISTORY_PAGE).toBe(10);
    vi.useFakeTimers();
    // Where the "Show more" row stands in the window; the column is the window here (no scrolling ancestor).
    let buttonTop = 5000;
    const rect = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function () {
      const top = this.dataset?.act === "hl-more" ? buttonTop : 0;
      return { top, bottom: top, left: 0, right: 0, width: 0, height: 0, x: 0, y: top, toJSON() {} };
    });
    try {
      const many = Array.from({ length: 25 }, (_, i) => row(`k${i}`, { at: NOW - i * 1000, order: i }));
      history.update(many, true, NOW);
      expect(lines()).toHaveLength(10);
      // A scroll while the row is far below changes nothing.
      document.dispatchEvent(new Event("scroll"));
      expect(lines()).toHaveLength(10);
      const first = lines()[0];
      // The row is already in reach when drawn (a tall column): no page loads on its own, the button is the way.
      buttonTop = window.innerHeight;
      expect(lines()).toHaveLength(10);
      expect(host.querySelector('[data-act="hl-more"]').textContent).toBe("Show 10 more");
      document.dispatchEvent(new Event("scroll"));
      expect(lines()).toHaveLength(20);
      expect(lines()[0]).toBe(first);
      // While the new lines grow in, their height says nothing about where the end is: scrolls wait, even through
      // the derive a load brings with it.
      document.dispatchEvent(new Event("scroll"));
      expect(lines()).toHaveLength(20);
      history.update(many, true, NOW);
      document.dispatchEvent(new Event("scroll"));
      expect(lines()).toHaveLength(20);
      // Once settled, a button still in reach loads the next page by itself, and the end is a quiet line.
      vi.advanceTimersByTime(400);
      expect(lines()).toHaveLength(25);
      expect(host.querySelector('.fd-item:not(.is-leaving) [data-act="hl-more"]')).toBeNull();
      expect(host.querySelector(".fd-hl-hint")).not.toBeNull();
      // No listener is left once nothing more is to load.
      document.dispatchEvent(new Event("scroll"));
      vi.advanceTimersByTime(400);
      expect(lines()).toHaveLength(25);
    } finally {
      rect.mockRestore();
      vi.useRealTimers();
    }
  });

  it("stops listening to the scroll once it is disposed", () => {
    vi.useFakeTimers();
    const rect = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function () {
      const top = this.dataset?.act === "hl-more" ? 0 : 0;
      return { top, bottom: top, left: 0, right: 0, width: 0, height: 0, x: 0, y: top, toJSON() {} };
    });
    try {
      history.update(Array.from({ length: 25 }, (_, i) => row(`k${i}`, { at: NOW - i * 1000, order: i })), true, NOW);
      history.dispose();
      document.dispatchEvent(new Event("scroll"));
      expect(lines()).toHaveLength(10);
    } finally {
      rect.mockRestore();
      vi.useRealTimers();
    }
  });

  it("keeps the button as a way on whatever the column does", () => {
    const many = Array.from({ length: 12 }, (_, i) => row(`k${i}`, { at: NOW - i * 1000, order: i }));
    history.update(many, true, NOW);
    expect(lines()).toHaveLength(10);
    expect(host.querySelector('[data-act="hl-more"]').textContent).toBe("Show 2 more");
  });

  it("groups lines under day dividers only when they span days, and says so when empty", () => {
    history.update([], true, NOW);
    expect(host.textContent).toContain("Nothing cleared yet.");
    history.update([row("a"), row("b", { at: NOW - 3 * 86_400_000 })], true, NOW);
    expect([...host.querySelectorAll(".fd-day")].map((d) => d.textContent)).toHaveLength(2);
    const one = historyItems([row("a")], new Set(), 1, NOW, null);
    expect(one.some((i) => i.key.startsWith("day:"))).toBe(false);
  });

  it("drops a cleared line at once while the tab is hidden, and arrows move between lines", async () => {
    history.update([row("a"), row("b")], false, NOW);
    history.update([row("b")], false, NOW);
    expect(titles()).toEqual(["Title b"]);
    history.update([row("a", { at: NOW }), row("b")], true, NOW);
    lines()[0].focus();
    lines()[0].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(lines()[1]);
    lines()[1].dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(lines()[1].classList.contains("is-open")).toBe(true));
  });

  it("forgets everything of the last chat on reset", () => {
    history.update([row("a")], true, NOW);
    lines()[0].click();
    history.reset();
    expect(lines()).toHaveLength(0);
    history.update([row("a")], true, NOW);
    expect(lines()[0].classList.contains("is-open")).toBe(false);
  });
});

describe("Feed tabs", () => {
  it("draws two tabs, presses one, and moves the press in place", () => {
    const wrap = document.createElement("div");
    wrap.innerHTML = tabsHtml("feed");
    const [feed, hist] = [...wrap.querySelectorAll(".fd-tab")];
    expect([feed.textContent, hist.textContent]).toEqual(["Feed", "History"]);
    expect([feed.getAttribute("aria-pressed"), hist.getAttribute("aria-pressed")]).toEqual(["true", "false"]);
    syncTabs(wrap, "history");
    expect(wrap.querySelectorAll(".fd-tab")[1]).toBe(hist);
    expect([feed.getAttribute("aria-pressed"), hist.getAttribute("aria-pressed")]).toEqual(["false", "true"]);
  });

  it("gives each tab its own place in the column, and leaves a tab never visited where the column is", () => {
    const col = document.createElement("div");
    const memory = new TabScroll();
    col.scrollTop = 120;
    memory.save("feed", col);
    col.scrollTop = 0;
    memory.restore("history", col);
    expect(col.scrollTop).toBe(0);
    col.scrollTop = 40;
    memory.save("history", col);
    memory.restore("feed", col);
    expect(col.scrollTop).toBe(120);
    memory.restore("history", col);
    expect(col.scrollTop).toBe(40);
    memory.reset();
    col.scrollTop = 7;
    memory.restore("feed", col);
    expect(col.scrollTop).toBe(7);
  });
});
