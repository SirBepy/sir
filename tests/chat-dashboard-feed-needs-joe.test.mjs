// @vitest-environment jsdom
// asserts: src/shared/chat/dashboard/dashboard-feed.ts
// asserts: src/shared/chat/dashboard/topic-model.ts
// asserts: src/views/sessions/chat-dashboard/subs-source.ts

// An item that needs Joe is never invisible (Joe, 2026-12-16: "this is an actually important thing that I actually wish I did
// see ... it was already in the history, but I never even saw it in the feed"). Causes pinned here:
//   1. `subNoteRow` sent every finish with clean facts to History, including one that lists work it did not do.
//   2. A sub whose turn died (an API error) draws nothing at all: no finish card, no blocker.
//   3. A topic Joe closed came back only for a blocker, do_this or draft, never for a finish or report that names trouble.
//   4. A blocker whose `waiting_on` names Joe read as the quiet waiting kind.
// Joe, 2026-12-30: "most of what I'm looking at right now doesn't need me" - so a finish and a report are never a Needs you row
// (needsJoe, the hand icon): what waits on him is a question card, a blocker or a do_this. A finish whose facts show trouble is
// still a live Feed row, drawn with the warning triangle.

import { describe, it, expect, beforeEach } from "vitest";
import { userEvent, toolUseEvent } from "./helpers/chat-events.mjs";

const { ChatRenderer } = await import("../src/shared/chat/chat-renderer.ts");
const { resetTransportForTests } = await import("../src/shared/transport.ts");
const { deriveDashboard } = await import("../src/shared/chat/dashboard/dashboard-model.ts");
const { subCardEvent } = await import("../src/shared/chat/subchat-cards.ts");
const { FINISH_CLEAN, STOPPED_SETTLE_MS, STOPPED_WINDOW_MS } = await import("../src/shared/chat/dashboard/dashboard-feed.ts");
const { drawnState } = await import("../src/shared/chat/dashboard/topic-feed.ts");
const { collectSubItems } = await import("../src/views/sessions/chat-dashboard/subs-source.ts");

beforeEach(() => {
  document.body.innerHTML = "";
  globalThis.window.__TAURI__ = undefined;
  resetTransportForTests();
});

const NOW = 1796040697134 + 3_600_000;
const card = (id, over = {}) => ({
  id, ts: 1796040697134, parent_id: "main", kind: "finish", sub_id: `sub-${id}`, sub_name: `job-${id}`, round: 1,
  model: "opus", effort: "high", verdict: "Built, not pushed", tone: "good", text: "Done.",
  points: [], done: ["a"], not_done: [], waiting_on: [], your_move: [], ...over,
});
const sub = (id, over = {}) => ({
  id, name: `job-${id}`, kind: "stopped", closing: false, model: "opus", effort: "high", progress: "stopped without finishing",
  startedAt: null, finishedAt: null, idleSince: NOW - 10 * 60_000, ...over,
});

function feedWith({ cards = [], subs, marks, reports = [] }) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const r = new ChatRenderer(container);
  r.handleEvent(userEvent("go"));
  for (const c of cards) r.handleEvent(subCardEvent(c));
  for (const rep of reports) {
    const ok = (id) => ({ type: "tool_result", tool_use_id: id, output: { type: "text", text: "{\"ok\":true}" }, is_error: false, timestamp: 0 });
    r.handleEvent(toolUseEvent("mcp__cc_conductor__send_message", { kind: "report", ...rep }, rep.id, 1796040697134));
    r.handleEvent(ok(rep.id));
    r.handleEvent(toolUseEvent("mcp__cc_conductor__report_turn_status", { status: "done" }, `st-${rep.id}`, 1796040697135));
    r.handleEvent(ok(`st-${rep.id}`));
  }
  const zones = deriveDashboard({ messages: r.messages, plans: r.dashPlans, subCards: r.subCardPool, feed: marks, subs, now: NOW });
  const zone = [...zones.left, ...zones.right].find((z) => z.id === "feed");
  return zone ? drawnState(zone.state) : null;
}
const liveCards = (f) => (f ? f.live : []);
const liveKeys = (f) => liveCards(f).flatMap((x) => x.memberKeys ?? [x.key]);
const histOf = (f, id) => (f ? f.hidden.find((x) => (x.memberKeys ?? [x.key]).includes(id)) : undefined);
const marks = (o = {}) => ({ dismissed: new Set(o.dismissed ?? []), restored: new Set(), gone: o.gone ?? {} });

describe("a finish that lists work left undone", () => {
  it("is History's whatever it lists: work left (finish_notes) or a move of Joe's, with or without both, when its facts are clean", () => {
    const both = card("both", { not_done: ["Push to develop"], your_move: ["Say if it ships"], facts: { merged: true, uncommitted: 0 } });
    const left = card("left", { not_done: ["Push to develop"], facts: { merged: true, uncommitted: 0 } });
    const move = card("move", { your_move: ["Open the app and look"], facts: { merged: true, uncommitted: 0 } });
    const f = feedWith({ cards: [both, left, move] });
    expect(liveKeys(f)).toEqual([]);
    expect(histOf(f, "move")?.reason).toBe(FINISH_CLEAN);
    expect(histOf(f, "left")?.reason).toBe("Set to History");
    expect(histOf(f, "left")?.feedKind).toBe("finish_notes");
    expect(histOf(f, "both")?.feedKind).toBe("finish_notes");
  });

  it("reads the old stored shape with no facts the same way", () => {
    const old = card("old", { not_done: ["The phone check"], your_move: ["Look"] });
    expect("facts" in old).toBe(false);
    expect(liveKeys(feedWith({ cards: [old] }))).toEqual([]);
    expect(liveKeys(feedWith({ cards: [card("nul", { not_done: ["x"], your_move: ["y"], facts: null })] }))).toEqual([]);
    expect(liveKeys(feedWith({ cards: [card("oldleft", { not_done: ["The phone check"] })] }))).toEqual([]);
  });

  it("is a live Feed row, but never a Needs you one, for a refused merge, a red run or uncommitted files even when the sub listed nothing", () => {
    for (const facts of [{ merged: false }, { test: { state: "failed" } }, { uncommitted: 2 }]) {
      const f = feedWith({ cards: [card("t", { facts, your_move: ["Look"], not_done: ["Push"] })] });
      expect(liveKeys(f)).toEqual(["t"]);
      expect(liveCards(f)[0]).toMatchObject({ topicKind: "loose", tone: "warning", feedKind: "report" });
      expect(liveCards(f)[0].needsJoe).toBeFalsy();
    }
    expect(liveKeys(feedWith({ cards: [card("ok", { facts: { merged: true, uncommitted: 0, test: { state: "passed" } } })] }))).toEqual([]);
  });

  it("stays quiet when a newer finish of the same sub replaced it, and when Joe dismissed it", () => {
    const first = card("a1", { sub_id: "same", not_done: ["Push"] });
    const second = card("a2", { sub_id: "same", ts: 1796040697134 + 1000 });
    const f = feedWith({ cards: [first, second] });
    expect(liveKeys(f)).toEqual([]);
    expect(histOf(f, "a1")).toBeDefined();
    expect(liveKeys(feedWith({ cards: [card("d", { not_done: ["x"] })], marks: marks({ dismissed: ["d"] }) }))).toEqual([]);
  });
});

describe("a sub that died or sits idle without finishing", () => {
  it("raises a Feed card that waits on Joe, not a History line", () => {
    const f = feedWith({ subs: [sub("gate")] });
    expect(liveCards(f)).toHaveLength(1);
    const row = liveCards(f)[0];
    expect(row.kind).toBe("blocker");
    expect(row.tone).toBe("danger");
    expect(row.topicKind).toBe("stuck");
    expect(row.writer.id).toBe("gate");
    expect(f.hidden).toHaveLength(0);
  });

  it("waits for the stop to settle and ignores one that is old business or undated", () => {
    const at = (ms) => feedWith({ subs: [sub("s", { idleSince: NOW - ms })] });
    expect(liveCards(at(STOPPED_SETTLE_MS - 1000))).toHaveLength(0);
    expect(liveCards(at(STOPPED_SETTLE_MS + 1000))).toHaveLength(1);
    expect(liveCards(at(STOPPED_WINDOW_MS + 1000))).toHaveLength(0);
    expect(liveCards(feedWith({ subs: [sub("s", { idleSince: null })] }))).toHaveLength(0);
    expect(liveCards(feedWith({ subs: [sub("s", { idleSince: undefined })] }))).toHaveLength(0);
  });

  it("draws nothing for a sub that runs, waits, is paused, is finished or is closing", () => {
    for (const over of [{ kind: "working" }, { kind: "waiting" }, { kind: "paused" }, { kind: "finished" }, { kind: "limited" }, { closing: true }]) {
      expect(liveCards(feedWith({ subs: [sub("s", over)] }))).toHaveLength(0);
    }
  });

  it("is not doubled by the sub's own blocker or answer sent as it stopped", () => {
    const blocker = card("b", { kind: "blocker", sub_id: "s", tone: "bad", verdict: "Stuck", ts: NOW - 10 * 60_000 + 5000 });
    const f = feedWith({ cards: [blocker], subs: [sub("s")] });
    expect(liveKeys(f)).toEqual(["b"]);
  });

  it("draws no Stopped card for a sub that answered long before it idled, but still for one with an old blocker", () => {
    const answer = card("a", { kind: "answer", sub_id: "s", verdict: "Done", ts: NOW - 60 * 60_000 });
    expect(liveCards(feedWith({ cards: [answer], subs: [sub("s")] })).filter((c) => c.kind === "blocker" && c.topicKind === "stuck")).toHaveLength(0);
    const old = card("b", { kind: "blocker", sub_id: "s", tone: "bad", verdict: "Stuck", ts: NOW - 60 * 60_000 });
    expect(liveCards(feedWith({ cards: [old], subs: [sub("s")] })).filter((c) => c.topicKind === "stuck")).toHaveLength(1);
  });

  it("lets Joe dismiss it, and a second stop of the same sub is a new card", () => {
    const s1 = sub("g");
    const key = `stopped:g@${s1.idleSince}`;
    expect(liveCards(feedWith({ subs: [s1], marks: marks({ dismissed: [key] }) }))).toHaveLength(0);
    const again = sub("g", { idleSince: NOW - 5 * 60_000 });
    expect(liveCards(feedWith({ subs: [again], marks: marks({ dismissed: [key] }) }))).toHaveLength(1);
  });

  it("reads the stop's time off the instance row (collectSubItems)", () => {
    const iso = new Date(NOW - 10 * 60_000).toISOString();
    const base = { session_id: "main", subchat_of: null, busy: false };
    const inst = { session_id: "gate", subchat_of: "main", busy: false, subchat_finished: false, model: "opus", effort: "high", progress: { state_since: iso } };
    const items = collectSubItems("main", [base, inst], new Map());
    expect(items[0].kind).toBe("stopped");
    expect(items[0].idleSince).toBe(Date.parse(iso));
  });
});

describe("a topic Joe closed", () => {
  // Close writes the per-message dismissed marks and the topic's gone mark; job sub names carry the ticket id.
  const gone = { "ticket:sc-57021": { reason: "dismissed", at: 1796040697134 - 1000 } };
  const old = card("old", { sub_id: "w1", sub_name: "sc-57021 build", ts: 1796040697134 - 5000, your_move: ["look"] });
  const newer = (id, over) => card(id, { sub_id: "w1", sub_name: "sc-57021 build", ts: 1796040697134, ...over });

  it("stays closed for a finish, even one that lists work left undone, a refused merge, a red run or uncommitted files: none waits on him", () => {
    for (const over of [{ not_done: ["Push"], your_move: ["Say yes"] }, { facts: { merged: false } }, { facts: { test: { state: "failed" } } }, { facts: { uncommitted: 3 } }]) {
      const f = feedWith({ cards: [old, newer("n", over)], marks: marks({ dismissed: ["old"], gone }) });
      expect(liveKeys(f)).not.toContain("n");
    }
  });

  it("reopens for a sub that stopped, a blocker and a do_this", () => {
    expect(liveCards(feedWith({ subs: [sub("w1", { name: "sc-57021 build" })], marks: marks({ gone: { "ticket:sc-57021": { reason: "dismissed", at: 1 } } }) }))).toHaveLength(1);
    for (const kind of ["blocker", "do_this"]) {
      const f = feedWith({ cards: [newer("n", { kind, tone: "bad" })], marks: marks({ gone }) });
      expect(liveKeys(f)).toContain("n");
    }
  });

  it("stays closed for a clean finish, even one that names a move of Joe's", () => {
    for (const over of [{}, { your_move: ["Look"] }, { facts: { merged: true, uncommitted: 0 } }]) {
      const f = feedWith({ cards: [old, newer("n", over)], marks: marks({ dismissed: ["old"], gone }) });
      expect(liveKeys(f)).toEqual([]);
    }
  });

  it("stays closed for the chat's own report even when it lists a move or work left", () => {
    const goneOwn = { "own:report": { reason: "dismissed", at: 1 } };
    const withMove = { id: "r1", text: "x", verdict: "Built", done: ["a"], your_move: ["Merge it"] };
    const withLeft = { id: "r2", text: "x", verdict: "Built", not_done: ["Tests"] };
    const plain = { id: "r3", text: "x", verdict: "Built", done: ["a"] };
    expect(liveKeys(feedWith({ reports: [withMove], marks: marks({ gone: goneOwn }) }))).not.toContain("r1");
    expect(liveKeys(feedWith({ reports: [withLeft], marks: marks({ gone: goneOwn }) }))).not.toContain("r2");
    expect(liveKeys(feedWith({ reports: [plain], marks: marks({ gone: goneOwn }) }))).not.toContain("r3");
  });

  it("draws the chat's own report that lists work left as a plain done card with no hand and no Needs you, not the green one", () => {
    const withLeft = { id: "r2", text: "x", verdict: "Tests failed", tone: "bad", not_done: ["Fix the red specs"] };
    const plain = { id: "r3", text: "x", verdict: "Built", done: ["a"] };
    const left = liveCards(feedWith({ reports: [withLeft] })).find((x) => (x.memberKeys ?? [x.key]).includes("r2"));
    expect([left.topicKind, left.tone]).toEqual(["done", "border"]);
    expect(left.needsJoe).toBeFalsy();
    const done = liveCards(feedWith({ reports: [plain] })).find((x) => (x.memberKeys ?? [x.key]).includes("r3"));
    expect([done.topicKind, done.tone]).toEqual(["done", "success"]);
  });

  it("never fades a card that needs him once he has seen it", () => {
    const left = card("left", { kind: "blocker", tone: "bad", verdict: "Stuck", text: "Needs a decision", waiting_on: ["Joe"] });
    const f = feedWith({ cards: [left], marks: { ...marks(), seen: { "sub:sub-left": NOW } } });
    expect(liveCards(f)[0].faded).toBeFalsy();
  });
});

describe("a blocker whose waiting_on names Joe", () => {
  it("is his to read (stuck, danger), while a wait on a sub stays the quiet waiting kind, an update that sits in History", () => {
    const joe = card("j", { kind: "blocker", tone: "bad", verdict: "Needs approval", waiting_on: ["Joe's approval"] });
    const you = card("y", { kind: "blocker", tone: "bad", verdict: "Needs you", waiting_on: ["a sub", "you to merge"] });
    const subWait = card("s", { kind: "blocker", tone: "bad", verdict: "Waiting", waiting_on: ["header"] });
    const f = feedWith({ cards: [joe, you, subWait] });
    const by = (id) => liveCards(f).find((x) => (x.memberKeys ?? [x.key]).includes(id));
    expect(by("j").topicKind).toBe("stuck");
    expect(by("y").topicKind).toBe("stuck");
    // Joe, 2026-12-22: a blocker waiting on a sub or ticket stays a Feed card until he picks a place for updates.
    expect(by("s").topicKind).toBe("waiting");
    expect(histOf(f, "s")).toBeUndefined();
  });
});

describe("an item that arrives after the baseline pass", () => {
  it("is live: marks are by id, so only a card with a mark is read", () => {
    const seen = card("seen", { facts: { merged: false }, your_move: ["a"] });
    const fresh = card("fresh", { facts: { merged: false }, your_move: ["b"], ts: 1796040697134 + 500 });
    const f = feedWith({ cards: [seen, fresh], marks: marks({ dismissed: ["seen"] }) });
    expect(liveKeys(f)).toEqual(["fresh"]);
    expect(histOf(f, "seen")?.reason).toBe("Dismissed");
  });
});
