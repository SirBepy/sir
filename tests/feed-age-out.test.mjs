// @vitest-environment jsdom
// asserts: src/shared/chat/dashboard/topic-model.ts
// asserts: src/shared/chat/dashboard/dashboard-feed.ts

// Age (Joe, 2026-12-26: "lets automatically clear feed from 2 days ago, and that way if i still want to see it we can get it
// from the history"): a finished or informational card whose newest change is older than two days leaves the Feed for
// History, seen or not. Anything that still needs Joe never leaves by age, and nothing stored is deleted: History has it.

import { describe, it, expect, beforeEach } from "vitest";
import { userEvent, toolUseEvent } from "./helpers/chat-events.mjs";

const { buildTopics, FEED_MAX_AGE_MS, OLDER_THAN_CUTOFF } = await import("../src/shared/chat/dashboard/topic-model.ts");
const { ChatRenderer } = await import("../src/shared/chat/chat-renderer.ts");
const { resetTransportForTests } = await import("../src/shared/transport.ts");
const { deriveDashboard } = await import("../src/shared/chat/dashboard/dashboard-model.ts");
const { subCardEvent } = await import("../src/shared/chat/subchat-cards.ts");
const { drawnState } = await import("../src/shared/chat/dashboard/topic-feed.ts");

beforeEach(() => {
  document.body.innerHTML = "";
  globalThis.window.__TAURI__ = undefined;
  resetTransportForTests();
});

const DAY = 86_400_000;
const NOW = new Date(2026, 11, 26, 15, 0, 0).getTime();
const ago = (days) => NOW - days * DAY;

// ---- the topic model, as deriveFeed hands it the age line ----

const cand = (key, at, over = {}) => ({
  key, kind: "report", tone: "success", verdict: key, text: key, at, order: at, turn: null, live: false, contextKey: null, cleared: null,
  writer: { id: null, name: "this chat", own: true }, ...over,
});
const marks = (extra = {}) => ({ dismissed: new Set(), restored: new Set(), oldBefore: NOW - FEED_MAX_AGE_MS, ...extra });
const feedKeys = (s) => s.feed.map((c) => c.key);
const historyOf = (s, key) => s.history.find((c) => c.key === key);

describe("a quiet card older than two days", () => {
  it("moves to History unseen, keeps its messages there, and stays in the Feed while younger or with no age line", () => {
    const old = buildTopics([cand("a", ago(3))], marks());
    expect(feedKeys(old)).toEqual([]);
    expect(historyOf(old, "own:report")?.reason).toBe(OLDER_THAN_CUTOFF);
    expect(historyOf(old, "own:report")?.rows.map((r) => r.key)).toEqual(["a"]);
    expect(feedKeys(buildTopics([cand("a", ago(1.9))], marks()))).toEqual(["own:report"]);
    // The control: no age line (a reader with no clock) draws the card as it stands.
    expect(feedKeys(buildTopics([cand("a", ago(3))], { dismissed: new Set(), restored: new Set() }))).toEqual(["own:report"]);
  });

  it("is judged by its newest change: a topic with one fresh member stays whole", () => {
    const s = buildTopics([cand("a", ago(5)), cand("b", ago(0.5))], marks());
    expect(feedKeys(s)).toEqual(["own:report"]);
    expect(s.feed[0].members.map((m) => m.key)).toEqual(["b", "a"]);
  });

  it("ages a page, a note and a resolved blocker the same way", () => {
    const resolved = { kind: "blocker", tone: "danger", cleared: "Resolved", staysCleared: true };
    for (const over of [{ kind: "preview", tone: "primary" }, { kind: "other", tone: "primary" }, resolved]) {
      expect(feedKeys(buildTopics([cand("x", ago(4), over)], marks()))).toEqual([]);
    }
  });

  it("leaves a pinned card, one Joe restored from History and a live hand-off alone", () => {
    expect(feedKeys(buildTopics([cand("a", ago(4))], marks({ pinned: { "own:report": ago(4) } })))).toEqual(["own:report"]);
    expect(feedKeys(buildTopics([cand("a", ago(4))], marks({ restored: new Set(["a"]) })))).toEqual(["own:report"]);
    expect(feedKeys(buildTopics([cand("a", ago(4), { live: true })], marks()))).toEqual(["own:report"]);
  });
});

describe("a card that needs Joe never ages out", () => {
  const NEEDS = {
    question: { kind: "other", asks: true, tone: "primary" },
    blocker: { kind: "blocker", tone: "danger" },
    "blocker waiting on a sub": { kind: "blocker", tone: "border" },
    do_this: { kind: "do_this", tone: "warning" },
    draft: { kind: "draft", tone: "primary", draftId: "d1" },
    "work left": { kind: "report", tone: "warning", needsJoe: true },
    answer: { kind: "answer", tone: "primary" },
    reminder: { kind: "other", tone: "primary", topicKind: "reminder" },
  };
  for (const [name, over] of Object.entries(NEEDS)) {
    it(`keeps a ${name} ten days old in the Feed`, () => {
      const s = buildTopics([cand("x", ago(10), over)], marks());
      expect(s.feed).toHaveLength(1);
      expect(s.history).toHaveLength(0);
    });
  }

  it("keeps a question folded under a newer note of the same turn", () => {
    const q = cand("q", ago(9), { kind: "other", tone: "primary", asks: true, turn: "t1" });
    const note = cand("n", ago(9) + 1000, { kind: "other", tone: "primary", turn: "t1" });
    const s = buildTopics([q, note], marks());
    expect(s.feed.length).toBeGreaterThan(0);
  });

  it("keeps a whole topic when one old member needs him and the rest are quiet", () => {
    const s = buildTopics([cand("q", ago(9), NEEDS.question), cand("n", ago(8), { kind: "other", tone: "primary" })], marks());
    expect(s.feed.some((c) => c.members.some((m) => m.key === "q"))).toBe(true);
  });
});

describe("old stored shapes", () => {
  it("never ages an undated row: a time of 0 or none says nothing about its age", () => {
    expect(feedKeys(buildTopics([cand("a", 0)], marks()))).toEqual(["own:report"]);
    expect(feedKeys(buildTopics([cand("a", Number.NaN)], marks()))).toEqual(["own:report"]);
  });

  it("keeps a stored legacy recap card written urgent or over a blocker, and ages a quiet one", () => {
    const W = { id: null, name: "this chat", own: true };
    const legacy = (key, over) => ({
      key, at: ago(20), title: key, line: "x", urgent: false, settled: false, covers: [],
      sources: [{ key: `${key}-m`, kind: "report", tone: "success", verdict: "v", text: "t", at: ago(21), writer: W }], ...over,
    });
    const urgent = legacy("recap:urgent", { urgent: true });
    const blocker = legacy("recap:blocker", { sources: [{ key: "b-m", kind: "blocker", tone: "danger", verdict: "v", text: "t", at: ago(21), writer: W }] });
    const quiet = legacy("recap:quiet");
    const s = buildTopics([], marks({ legacy: [urgent, blocker, quiet] }));
    expect(feedKeys(s).sort()).toEqual(["recap:blocker", "recap:urgent"]);
    expect(historyOf(s, "recap:quiet")?.reason).toBe(OLDER_THAN_CUTOFF);
  });

  it("reads a pin stored under a sub's old topic key", () => {
    const sub = { kind: "report", tone: "success", writer: { id: "sub-1", name: "build", own: false } };
    const s = buildTopics([cand("f", ago(5), sub)], marks({ pinned: { "sub:sub-1": ago(5) } }));
    expect(s.feed).toHaveLength(1);
    expect(s.history).toHaveLength(0);
  });
});

// ---- through deriveDashboard, on stored sub cards ----

const card = (id, ts, over = {}) => ({
  id, ts, parent_id: "main", kind: "finish", sub_id: `sub-${id}`, sub_name: `job-${id}`, round: 1,
  model: "opus", effort: "high", verdict: "Built, not pushed", tone: "good", text: "Done.",
  points: [], done: ["a"], not_done: [], waiting_on: [], your_move: [], ...over,
});

function feedWith({ cards = [], reports = [] }) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const r = new ChatRenderer(container);
  r.handleEvent(userEvent("go"));
  for (const c of cards) r.handleEvent(subCardEvent(c));
  const ok = (id) => ({ type: "tool_result", tool_use_id: id, output: { type: "text", text: "{\"ok\":true}" }, is_error: false, timestamp: 0 });
  for (const rep of reports) {
    r.handleEvent(toolUseEvent("mcp__cc_conductor__send_message", { kind: "report", ...rep }, rep.id, rep.ts));
    r.handleEvent(ok(rep.id));
    r.handleEvent(toolUseEvent("mcp__cc_conductor__report_turn_status", { status: "done" }, `st-${rep.id}`, rep.ts + 1));
    r.handleEvent(ok(`st-${rep.id}`));
  }
  const zones = deriveDashboard({ messages: r.messages, plans: r.dashPlans, subCards: r.subCardPool, feed: { dismissed: new Set(), restored: new Set() }, now: NOW });
  const zone = [...zones.left, ...zones.right].find((z) => z.id === "feed");
  return drawnState(zone.state);
}
const keysOf = (rows) => rows.flatMap((x) => x.memberKeys ?? [x.key]);

describe("the Feed zone", () => {
  it("moves the chat's own report from three days ago to History and keeps today's", () => {
    const f = feedWith({ reports: [
      { id: "old", ts: ago(3), text: "x", verdict: "Built", done: ["a"] },
      { id: "new", ts: ago(0.1), text: "y", verdict: "Built", done: ["b"] },
    ] });
    expect(keysOf(f.live)).toEqual(["new"]);
    // Two reports of the chat's own share a topic; the fresh one keeps the card, so only an older-only topic leaves.
    const only = feedWith({ reports: [{ id: "old", ts: ago(3), text: "x", verdict: "Built", done: ["a"] }] });
    expect(keysOf(only.live)).toEqual([]);
    expect(only.hidden.find((x) => keysOf([x]).includes("old"))?.reason).toBe(OLDER_THAN_CUTOFF);
  });

  it("keeps a sub's blocker on Joe and its unread answer a week old, and sends a finish stored before facts existed that lists his move to History", () => {
    const blocker = card("b", ago(7), { kind: "blocker", tone: "bad", verdict: "Needs approval", waiting_on: ["Joe's approval"] });
    const answer = card("a", ago(7), { kind: "answer", verdict: "Yes" });
    const old = card("o", ago(7), { not_done: ["The phone check"], your_move: ["Look"] });
    expect("facts" in old).toBe(false);
    const f = feedWith({ cards: [blocker, answer, old] });
    expect(keysOf(f.live).sort()).toEqual(["a", "b"]);
    expect(f.hidden.some((x) => keysOf([x]).includes("o"))).toBe(true);
  });
});
