// @vitest-environment jsdom
// asserts: src/shared/chat/dashboard/dashboard-feed.ts

// A sub's clean finish is History's, never an unread Feed card. `subNoteRow` (dashboard-feed.ts, from 0.2.171)
// turned every finish with a your_move or not_done row into a live row. Now only a finish whose facts show
// trouble stays a Feed row; a question, a blocker, a do_this and a correction are unchanged. The old stored
// finish shape has no `facts` at all.

import { describe, it, expect, beforeEach } from "vitest";
import { userEvent, toolUseEvent } from "./helpers/chat-events.mjs";

const { ChatRenderer } = await import("../src/shared/chat/chat-renderer.ts");
const { resetTransportForTests } = await import("../src/shared/transport.ts");
const { deriveDashboard } = await import("../src/shared/chat/dashboard/dashboard-model.ts");
const { subCardEvent } = await import("../src/shared/chat/subchat-cards.ts");
const { finishNeedsJoe, FINISH_CLEAN } = await import("../src/shared/chat/dashboard/dashboard-feed.ts");
const { drawnState } = await import("../src/shared/chat/dashboard/topic-feed.ts");
const { PLACED_HISTORY } = await import("../src/shared/chat/dashboard/feed-contract.ts");

beforeEach(() => {
  document.body.innerHTML = "";
  globalThis.window.__TAURI__ = undefined;
  resetTransportForTests();
});

// The derive's clock sits an hour after the cards: the Feed's two-day age rule (topic-model.ts) is not what these cases are about.
const NOW = 1796040697134 + 3_600_000;
const card = (id, over = {}) => ({
  id, ts: 1796040697134, parent_id: "main", kind: "finish", sub_id: `sub-${id}`, sub_name: `job-${id}`, round: 1,
  model: "opus", effort: "high", verdict: "Built, not pushed", tone: "good", text: "Done.",
  points: [], done: ["a"], not_done: [], waiting_on: [], your_move: [], ...over,
});

function feedWith(cards, marks) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const r = new ChatRenderer(container);
  r.handleEvent(userEvent("go"));
  for (const c of cards) r.handleEvent(subCardEvent(c));
  const zones = deriveDashboard({ messages: r.messages, plans: r.dashPlans, subCards: r.subCardPool, feed: marks, now: NOW });
  const zone = [...zones.left, ...zones.right].find((z) => z.id === "feed");
  return zone ? zone.state : null;
}

const liveKeys = (f) => (f ? drawnState(f).live.flatMap((x) => x.memberKeys ?? [x.key]) : []);
const historyOf = (f, id) => (f ? drawnState(f).hidden.find((x) => (x.memberKeys ?? [x.key]).includes(id)) : undefined);

describe("a sub's clean finish in the Feed", () => {
  it("is no unread row when it only names a move of Joe's or only lists what it left: both are History lines (a move plus work left undone is a live row, chat-dashboard-feed-needs-joe.test.mjs)", () => {
    const moves = card("f1", { your_move: ["Open the app and look"] });
    const f = feedWith([moves]);
    expect(liveKeys(f)).toEqual([]);
    expect(historyOf(f, moves.id)?.reason).toBe(FINISH_CLEAN);
    // "Built, committed, not pushed": the caveat-only finish is its own quiet kind, History by default (Joe, 2026-12-21).
    const caveat = feedWith([card("f2", { not_done: ["The phone check"] })]);
    expect(liveKeys(caveat)).toEqual([]);
    expect(historyOf(caveat, "f2")?.reason).toBe(PLACED_HISTORY);
    expect(historyOf(caveat, "f2")?.feedKind).toBe("finish_notes");
    expect(liveKeys(feedWith([card("f3", { not_done: ["Push"], your_move: ["Say if it ships"] })]))).toEqual(["f3"]);
  });

  it("puts the caveat-only finish back in the Feed when Joe's Feed settings say so, and hides it when he hides the kind", () => {
    const withKinds = (feedKinds) => {
      const container = document.createElement("div");
      document.body.appendChild(container);
      const r = new ChatRenderer(container);
      r.handleEvent(userEvent("go"));
      r.handleEvent(subCardEvent(card("f2", { not_done: ["The phone check"] })));
      const zones = deriveDashboard({ messages: r.messages, plans: r.dashPlans, subCards: r.subCardPool, feedKinds, now: NOW });
      const zone = [...zones.left, ...zones.right].find((z) => z.id === "feed");
      return zone ? drawnState(zone.state) : { live: [], hidden: [] };
    };
    expect(withKinds({ finish_notes: "feed" }).live.map((x) => x.key)).toEqual(["sub:sub-f2"]);
    const hidden = withKinds({ finish_notes: "hidden" });
    expect(hidden.live).toEqual([]);
    expect(hidden.hidden).toEqual([]);
  });

  it("reads the stored shape from before facts existed as clean, so an old move-only card never comes up unread", () => {
    const old = card("old", { your_move: ["Say who gets it"] });
    expect("facts" in old).toBe(false);
    const f = feedWith([old]);
    expect(liveKeys(f)).toEqual([]);
    expect(historyOf(f, "old")?.reason).toBe(FINISH_CLEAN);
    // A card the daemon stored with its facts null (a sub on another machine, no git) is the same.
    expect(liveKeys(feedWith([card("nul", { your_move: ["x"], facts: null })]))).toEqual([]);
  });

  it("stays a live row when its merge did not land or files were left uncommitted", () => {
    const refused = card("m", { your_move: ["Resolve the conflict"], facts: { merged: false, merged_into: "master" } });
    const dirty = card("u", { not_done: ["Commit"], facts: { uncommitted: 2 } });
    const f = feedWith([refused, dirty]);
    expect(liveKeys(f).sort()).toEqual(["m", "u"]);
    expect(finishNeedsJoe(refused)).toBe(true);
    expect(finishNeedsJoe(card("ok", { facts: { merged: true, uncommitted: 0 } }))).toBe(false);
    expect(finishNeedsJoe(card("left", { not_done: ["Push"], facts: { merged: true, uncommitted: 0 } }))).toBe(false);
    expect(finishNeedsJoe(card("both", { not_done: ["Push"], your_move: ["Say yes"], facts: { merged: true, uncommitted: 0 } }))).toBe(true);
  });

  it("stays a live row when its test run was red, and clean when it passed", () => {
    // The daemon's words for a test run (facts/judge.rs).
    const red = card("t", { not_done: ["Fix the tests"], facts: { test: { state: "failed" } } });
    const green = card("p", { your_move: ["Look"], facts: { test: { state: "passed" } } });
    expect(liveKeys(feedWith([red, green]))).toEqual(["t"]);
  });

  it("stays clean when it is merged and committed", () => {
    const c = card("g", { your_move: ["Look at it"], facts: { merged: true, uncommitted: 0 } });
    expect(liveKeys(feedWith([c]))).toEqual([]);
  });

  it("draws no row at all for a finish with no move and no leftovers", () => {
    const f = feedWith([card("plain")]);
    expect(liveKeys(f)).toEqual([]);
    expect(historyOf(f, "plain")).toBeUndefined();
  });

  it("still draws a finish that carries Joe's question, a sub's blocker and do_this; a correction is a chat note, History by default", () => {
    const ask = card("q", { question: "Which one?", your_move: ["Pick"] });
    const blocker = card("b", { kind: "blocker", tone: "bad", verdict: "Stuck", text: "Needs a decision" });
    const doThis = card("d", { kind: "do_this", verdict: "Paste it", text: "In settings." });
    const fix = card("c", { kind: "correction", verdict: "Wrong earlier", text: "It was X." });
    const f = feedWith([ask, blocker, doThis, fix]);
    const live = liveKeys(f);
    for (const id of ["q", "b", "d"]) expect(live).toContain(id);
    expect(live).not.toContain("c");
    expect(historyOf(f, "c")?.reason).toBe(PLACED_HISTORY);
  });

  it("lets Joe's dismissal of a trouble row move it to History as before", () => {
    const refused = card("m", { your_move: ["Resolve it"], facts: { merged: false } });
    const f = feedWith([refused], { dismissed: new Set(["m"]), restored: new Set() });
    expect(liveKeys(f)).toEqual([]);
    expect(historyOf(f, "m")?.reason).toBe("Dismissed");
  });
});
