// @vitest-environment jsdom
// asserts: src/views/sessions/chat-dashboard/features-html.ts, src/views/sessions/chat-dashboard/features-card.ts, src/views/sessions/chat-dashboard/plan-card.ts
// The Plan card's one ordered list (pc-2009 R1, Joe 2026-12-16: no tabs): Running, Queued, then Done under a
// line per local day, empty sections left out, the count sentence and the empty state.

import { describe, it, expect } from "vitest";

const { listHtml, countHtml, DONE_SHOWN } = await import("../src/views/sessions/chat-dashboard/features-html.ts");

const NOW = new Date(2026, 11, 16, 0, 30, 0).getTime();
const at = (daysAgo, hour = 10, min = 0) => new Date(2026, 11, 16 - daysAgo, hour, min, 0).getTime();
const chat = (id) => ({ id, name: id, kind: "build", state: "done", why: "", steps: null, startedAt: null, finishedAt: null, item: {}, verdict: null, gone: false });
const row = (key, over = {}) => ({
  key, title: key, todoId: null, ticket: null, chats: [], inQueue: false, paused: false, gaming: false, startedAt: at(0), doneAt: null, ...over,
});
const ctx = { open: null, selOf: (r) => r.chats[0] };
const draw = (state) => {
  const host = document.createElement("div");
  host.innerHTML = listHtml(state, ctx, NOW);
  return host;
};
/** The list's section lines and feature lines in the order they are drawn: "sec:Running", "feat:key". */
const order = (host) => [...host.querySelectorAll(".pf-sec, .pf-feat")].map((el) => (el.classList.contains("pf-sec") ? `sec:${el.querySelector(".pf-sec-w").textContent}` : `feat:${el.dataset.feat}`));

describe("listHtml, one ordered list", () => {
  it("draws Running, Queued, then Done by day, each under its own line, with Full history last", () => {
    const state = {
      rows: [row("q1", { inQueue: true }), row("r1"), row("r2")],
      done: [row("d1", { doneAt: at(0, 0, 10) }), row("d2", { doneAt: at(1, 22) })],
      olderDone: true,
    };
    const host = draw(state);
    expect(order(host)).toEqual(["sec:Running", "feat:r1", "feat:r2", "sec:Queued", "feat:q1", "sec:Today", "feat:d1", "sec:Yesterday", "feat:d2"]);
    expect(host.lastElementChild.classList.contains("pf-hist")).toBe(true);
    expect(host.querySelector(".pf-tab, .pf-tabs, .pf-queue")).toBeNull();
  });

  it("leaves out a section with no lines", () => {
    expect(order(draw({ rows: [row("r1")], done: [] }))).toEqual(["sec:Running", "feat:r1"]);
    expect(order(draw({ rows: [row("q1", { inQueue: true })], done: [row("d1", { doneAt: at(0, 0, 5) })] }))).toEqual(["sec:Queued", "feat:q1", "sec:Today", "feat:d1"]);
    expect(order(draw({ rows: [], done: [row("d1", { doneAt: at(0, 0, 5) })] }))).toEqual(["sec:Today", "feat:d1"]);
  });

  it("splits Done by local day across midnight and names older days by date", () => {
    // NOW is 00:30: 23:50 the evening before is Yesterday, 00:10 is Today.
    const done = [row("a", { doneAt: at(0, 0, 10) }), row("b", { doneAt: at(1, 23, 50) }), row("c", { doneAt: at(1, 9) }), row("d", { doneAt: at(4, 12) })];
    const host = draw({ rows: [], done });
    const words = [...host.querySelectorAll(".pf-sec-w")].map((e) => e.textContent);
    expect(words.slice(0, 2)).toEqual(["Today", "Yesterday"]);
    expect(words).toHaveLength(3);
    expect(words[2]).not.toMatch(/^(Today|Yesterday)$/);
    expect(order(host).filter((s) => s.startsWith("feat:"))).toEqual(["feat:a", "feat:b", "feat:c", "feat:d"]);
  });

  it("lists at most DONE_SHOWN Done lines and shows the history way in only while more exist", () => {
    const many = Array.from({ length: DONE_SHOWN + 1 }, (_, i) => row(`d${i}`, { doneAt: at(0, 0, 20) - i }));
    const over = draw({ rows: [], done: many });
    expect(over.querySelectorAll(".pf-feat")).toHaveLength(DONE_SHOWN);
    expect(over.querySelector(".pf-hist")).not.toBeNull();
    expect(draw({ rows: [], done: many.slice(0, 3) }).querySelector(".pf-hist")).toBeNull();
  });

  it("draws the empty state, keeping Full history while older days exist", () => {
    const empty = draw({ rows: [], done: [] });
    expect(empty.querySelector(".pf-sec")).toBeNull();
    expect(empty.querySelector(".pf-empty").textContent).toContain("No chats yet");
    expect(empty.querySelector(".pf-empty .ph-circle-dashed")).not.toBeNull();
    expect(empty.querySelector(".pf-hist")).toBeNull();
    expect(draw({ rows: [], done: [], olderDone: true }).querySelector(".pf-hist")).not.toBeNull();
  });
});

describe("count sentence", () => {
  const text = (rows) => {
    const el = document.createElement("span");
    el.innerHTML = countHtml(rows);
    return el.textContent;
  };
  it("counts chats and jobs, plural", () => {
    expect(text([row("a", { chats: [chat("1"), chat("2")] }), row("b", { chats: [chat("3")] })])).toBe("3 chats in 2 jobs");
  });
  it("is singular for one chat in one job", () => {
    expect(text([row("a", { chats: [chat("1")] })])).toBe("1 chat in 1 job");
  });
  it("is carried by every section line, bolding the numbers", () => {
    const host = draw({ rows: [row("a", { chats: [chat("1"), chat("2")] })], done: [] });
    expect(host.querySelector(".pf-sec-n").innerHTML).toBe("<b>2</b> chats in <b>1</b> job");
  });
});
