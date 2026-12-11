// @vitest-environment jsdom
// asserts: src/shared/chat/dashboard/history-filter.ts, src/views/sessions/chat-dashboard/feed-history-filter.ts, src/views/sessions/chat-dashboard/feed-history.ts

// The History filter (round 5b): the predicate (kinds are alternatives, writers are alternatives, each
// status must hold) and the bar driven through a real FeedHistory.

import { describe, it, expect, beforeEach } from "vitest";

const { FeedHistory } = await import("../src/views/sessions/chat-dashboard/feed-history.ts");
const { matchesFilter, applyFilter, toggleOption, NO_FILTER } = await import("../src/shared/chat/dashboard/history-filter.ts");

const NOW = Date.UTC(2026, 11, 11, 12);
const row = (key, extra = {}) => ({
  key, kind: "answer", tone: "primary", verdict: `Title ${key}`, text: "t", at: NOW - 1000, writer: { id: null, name: "Chat", own: true },
  live: false, turn: null, cleared: null, contextKey: key, order: 0, earlier: 0, reason: "Dismissed", memberKeys: [key], members: [], topicKind: "answer", ...extra,
});
const sub = { id: "s1", name: "Sub", own: false };
const ROWS = [
  row("d", { topicKind: "draft" }),
  row("s", { topicKind: "stuck", writer: sub }),
  row("a", { reason: "Answered" }),
  row("p", { topicKind: "draft", pinned: true }),
  row("m", { muted: true }),
];
const on = (...ids) => ids.reduce(toggleOption, NO_FILTER);
const keys = (f) => applyFilter(ROWS, f).map((r) => r.key);

describe("history filter predicate", () => {
  it("passes everything with no filter", () => expect(keys(NO_FILTER)).toEqual(["d", "s", "a", "p", "m"]));
  it("kinds are alternatives", () => {
    expect(keys(on("kind:draft"))).toEqual(["d", "p"]);
    expect(keys(on("kind:draft", "kind:stuck"))).toEqual(["d", "s", "p"]);
  });
  it("answered, pinned and muted each must hold", () => {
    expect(keys(on("answered"))).toEqual(["a"]);
    expect(keys(on("pinned"))).toEqual(["p"]);
    expect(keys(on("muted"))).toEqual(["m"]);
    expect(keys(on("pinned", "answered"))).toEqual([]);
  });
  it("the writer splits the chat from its subs, and groups combine", () => {
    expect(keys(on("writer:sub"))).toEqual(["s"]);
    expect(keys(on("writer:chat", "kind:draft"))).toEqual(["d", "p"]);
    expect(keys(on("writer:sub", "kind:draft"))).toEqual([]);
  });
  it("toggling twice is off again", () => expect(toggleOption(on("muted"), "muted").size).toBe(0));
  it("a row with no topicKind is told from its kind", () => {
    expect(matchesFilter({ ...row("x"), topicKind: undefined, kind: "report" }, on("kind:done"))).toBe(true);
  });
});

describe("history filter bar", () => {
  let host;
  let history;
  beforeEach(() => {
    document.body.innerHTML = "";
    host = document.createElement("div");
    host.className = "fd-hist";
    document.body.appendChild(host);
    history = new FeedHistory(host, { restore() {}, decorate() {}, sessionId: () => "c" });
    window.matchMedia = (q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} });
    history.update(ROWS, true, NOW);
  });
  const titles = () => [...host.querySelectorAll(".fd-item:not(.is-leaving) .fd-hl-t")].map((e) => e.textContent);
  const opt = (id) => host.querySelector(`.fd-hf-opt[data-opt="${id}"]`);

  it("filtering to Draft shows only draft lines and clearing restores the list, keeping the nodes", () => {
    const first = host.querySelector('[data-hl="d"]');
    opt("kind:draft").click();
    expect(titles()).toEqual(["Title d", "Title p"]);
    expect(opt("kind:draft").getAttribute("aria-checked")).toBe("true");
    expect(host.querySelector(".fd-hf-n").textContent).toBe("1");
    host.querySelector(".fd-hf-clear").click();
    expect(titles().sort()).toEqual(["Title a", "Title d", "Title m", "Title p", "Title s"]);
    expect(host.querySelector(".fd-hf-n").hidden).toBe(true);
    expect(host.querySelector('[data-hl="d"]')).toBe(first);
  });
  it("the bar stays first and an empty match says so", () => {
    opt("pinned").click();
    opt("answered").click();
    expect(host.firstElementChild.classList.contains("fd-hf")).toBe(true);
    expect(host.querySelector(".fd-empty").textContent).toMatch(/matches/);
  });
  it("the button opens the panel and Escape folds it", () => {
    const btn = host.querySelector(".fd-hf-btn");
    btn.click();
    expect(btn.getAttribute("aria-expanded")).toBe("true");
    btn.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(btn.getAttribute("aria-expanded")).toBe("false");
  });
  it("another chat drops the filter", () => {
    opt("muted").click();
    history.reset();
    history.update(ROWS, true, NOW);
    expect(titles().length).toBe(5);
  });
});
