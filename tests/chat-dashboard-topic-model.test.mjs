// @vitest-environment jsdom
// asserts: src/shared/chat/dashboard/topic-model.ts, src/shared/chat/dashboard/topic-keys.ts, src/shared/chat/dashboard/dashboard-model.ts, src/shared/chat/dashboard/feed-model.ts

// The living topic cards' pure model (PLAN-topic-cards.md round 2): one card per topic key, new info
// rewriting the card in place, a cleared card coming back only for a change that needs Joe, a mute
// that lets questions and blockers through, pins on top, and an old dismissed row key that still
// hides what it hid. Fixtures are real transcripts through ChatRenderer (the shapes the
// dashboard-model tests use) plus hand-built candidates for the edge cases no transcript makes.

import { describe, it, expect, beforeEach } from "vitest";
import { userEvent, toolUseEvent } from "./helpers/chat-events.mjs";

const { ChatRenderer } = await import("../src/shared/chat/chat-renderer.ts");
const { resetTransportForTests } = await import("../src/shared/transport.ts");
const { deriveDashboard, feedCandidates } = await import("../src/shared/chat/dashboard/dashboard-model.ts");
const { buildFeed } = await import("../src/shared/chat/dashboard/feed-model.ts");
const { buildTopics, topicKeyOfRowKey, asksJoe, breaksMute } = await import("../src/shared/chat/dashboard/topic-model.ts");
const { topicKeyOf, legacyTopicKeyOfRowKey } = await import("../src/shared/chat/dashboard/topic-keys.ts");

beforeEach(() => {
  document.body.innerHTML = "";
  globalThis.window.__TAURI__ = undefined;
  resetTransportForTests();
});

const SEND = "mcp__cc_conductor__send_message";
let seq = 0;
const ok = (id) => ({ type: "tool_result", tool_use_id: id, output: { type: "text", text: "{\"ok\":true}" }, is_error: false, timestamp: 0 });
const T0 = 1_700_000_000_000;
const STATUS = "mcp__cc_conductor__report_turn_status";

function chat() {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const r = new ChatRenderer(container);
  const api = {
    r,
    joe(text) { r.handleEvent(userEvent(text)); return api; },
    /** Closes the turn, so the next send starts a row of its own instead of folding into this one. */
    done() { const id = `s${++seq}`; r.handleEvent(toolUseEvent(STATUS, { status: "done" }, id)); r.handleEvent(ok(id)); return api; },
    send(input, id = `f${++seq}`) { r.handleEvent(toolUseEvent(SEND, input, id)); r.handleEvent(ok(id)); return api; },
    ctx(extra = {}) {
      const input = { messages: r.messages, plans: r.dashPlans, ...extra };
      const lastJoe = r.messages.map((m) => m.kind === "user").lastIndexOf(true);
      return { input, lastJoe };
    },
    cands(extra) { return feedCandidates(api.ctx(extra)); },
    topics(marks, extra) { return buildTopics(api.cands(extra), marks); },
  };
  return api;
}

const subBlocker = (id, sub_id, ts = T0, name = sub_id) => ({
  kind: "message", text: "x", id, ts, parentToolUseId: null,
  subCard: { id, ts, parent_id: "main", kind: "blocker", sub_id, sub_name: name, verdict: "Stuck", text: "x" },
});
const subItem = (id, kind, extra = {}) => ({ id, name: id, kind, closing: false, model: "m", effort: "high", progress: "", startedAt: null, finishedAt: null, ring: { kind: "none" }, ...extra });

const keysOf = (cards) => cards.map((c) => c.key);

/** A hand-built candidate: the shape deriveFeed makes, for the cases a transcript cannot reach. */
let order = 0;
const cand = (key, kind, extra = {}) => ({
  key, kind, tone: kind === "blocker" ? "danger" : "primary", verdict: key, text: key, at: T0 + (++order) * 1000, order,
  writer: { id: null, name: "this chat", own: true }, live: false, turn: null, cleared: null, contextKey: null, ...extra,
});
const sub = (id) => ({ id, name: id, own: false });

describe("topic keys", () => {
  it("keys a sub by its id, a draft by its draft id, a ticket by its id and the chat's own rows by kind", () => {
    expect(topicKeyOf(cand("a", "blocker", { writer: sub("s1") }))).toBe("sub:s1");
    expect(topicKeyOf(cand("b", "answer", { writer: sub("s1") }))).toBe("sub:s1");
    expect(topicKeyOf(cand("draft:d1|Ana", "draft", { draftId: "d1" }))).toBe("draft:d1");
    expect(topicKeyOf(cand("t", "report", { ticketId: "sc-1", writer: sub("s1") }))).toBe("ticket:sc-1");
    expect(topicKeyOf(cand("o1", "answer"))).toBe("own:answer");
    expect(topicKeyOf(cand("o2", "report"))).toBe("own:report");
    expect(topicKeyOf(cand("legacy:x", "report", { sources: [] }))).toBe("legacy:x");
  });

  it("never crashes and never returns an empty key for a row with nothing to key on", () => {
    for (const c of [{}, { key: "" }, { kind: "answer" }, { key: "k", writer: {} }, { key: "k", kind: "draft" }, { kind: "blocker", writer: { id: "", name: "", own: false }, order: 3 }]) {
      const k = topicKeyOf(c);
      expect(typeof k).toBe("string");
      expect(k).not.toBe("");
    }
    expect(buildTopics([{ ...cand("", "other"), key: "", writer: undefined }]).feed.length + 0).toBeGreaterThanOrEqual(0);
  });

  it("reads a topic out of a draft row key's own shape, and nothing out of a bare tool_use id", () => {
    expect(legacyTopicKeyOfRowKey("draft:d1|Ana")).toBe("draft:d1");
    expect(legacyTopicKeyOfRowKey("toolu_01abc")).toBeNull();
  });
});

describe("one card per topic, merged in place", () => {
  it("makes all of the chat's answers one card whose head is the latest, and keeps the card's key when another lands", () => {
    const c = chat().joe("q1").send({ kind: "answer", verdict: "One", text: "a" }, "a1");
    const first = c.topics();
    expect(keysOf(first.feed)).toEqual(["own:answer"]);
    c.done().joe("q2").send({ kind: "answer", verdict: "Two", text: "b" }, "a2");
    const second = c.topics();
    // The card is the same card: its key did not change, its content did.
    expect(keysOf(second.feed)).toEqual(["own:answer"]);
    expect(second.feed[0].verdict).toBe("Two");
    expect(second.feed[0].members.map((m) => m.key).sort()).toEqual(["a1", "a2"]);
    expect(second.feed[0].earlier).toBe(1);
    // Two sends of one open turn are one row (today's fold) and still one card.
    const folded = chat().joe("q").send({ kind: "answer", verdict: "One", text: "a" }, "f1").send({ kind: "answer", verdict: "Two", text: "b" }, "f2").topics();
    expect(folded.feed.map((x) => [x.key, x.members.length, x.earlier])).toEqual([["own:answer", 1, 1]]);
  });

  it("keeps a report and an answer as two cards, and a sub's blocker and its answer-free notes as one card of the sub", () => {
    const c = chat().joe("go").send({ kind: "answer", verdict: "A", text: "a" }, "a1").send({ kind: "report", verdict: "R", text: "r" }, "r1");
    c.r.messages.push(subBlocker("b1", "s1"));
    const t = c.topics(undefined, { subs: [subItem("s1", "stopped")] });
    expect(new Set(keysOf(t.feed))).toEqual(new Set(["own:answer", "own:report", "sub:s1"]));
  });

  it("puts a sub's second blocker on the sub's card instead of making a second card", () => {
    const c = chat().joe("go");
    c.r.messages.push(subBlocker("b1", "s1", T0), subBlocker("b2", "s1", T0 + 5000));
    const t = c.topics(undefined, { subs: [subItem("s1", "stopped")] });
    expect(keysOf(t.feed)).toEqual(["sub:s1"]);
    expect(t.feed[0].members).toHaveLength(2);
    expect(t.feed[0].kind).toBe("blocker");
  });

  it("does not bury a standing blocker under a newer plain note: the head is the newest row that needs Joe", () => {
    const t = buildTopics([
      cand("b", "blocker", { writer: sub("s1"), at: T0 }),
      cand("n", "report", { writer: sub("s1"), at: T0 + 9000 }),
    ]);
    expect(t.feed[0].head.key).toBe("b");
    expect(t.feed[0].needsJoe).toBe(true);
    expect(t.feed[0].at).toBe(T0);
  });

  it("agrees with today's Feed on what stands: the same rows live and the same rows in History", () => {
    const c = chat().joe("go")
      .send({ kind: "answer", verdict: "A", text: "a" }, "a1")
      .send({ kind: "do_this", verdict: "D", text: "d" }, "d1")
      .send({ kind: "call", verdict: "C", text: "c" }, "c1")
      .send({ kind: "report", verdict: "R", text: "r" }, "r1");
    const cands = c.cands();
    const marks = { dismissed: new Set(["a1"]), restored: new Set() };
    const old = buildFeed(cands, marks);
    const t = buildTopics(cands, marks);
    const standing = t.feed.flatMap((x) => x.members.map((m) => m.key)).sort();
    expect(standing).toEqual(old.live.map((r) => r.key).sort());
    const away = t.history.flatMap((x) => x.rows.map((m) => m.key)).sort();
    expect(away).toEqual(old.hidden.map((r) => r.key).sort());
  });

  it("builds the same cards from the dashboard's own derive input (no marks given)", () => {
    const c = chat().joe("go").send({ kind: "answer", verdict: "A", text: "a" }, "a1");
    const dash = deriveDashboard(c.ctx().input);
    const feed = [...dash.left, ...dash.right].find((z) => z.id === "feed").state;
    expect(feed.live.map((r) => r.key)).toEqual(c.topics().feed.flatMap((x) => x.members.map((m) => m.key)));
  });

  it("returns nothing for no candidates", () => {
    const t = buildTopics([]);
    expect(t.feed).toEqual([]);
    expect(t.history).toEqual([]);
  });
});

describe("a cleared card comes back only for a change that needs Joe", () => {
  const cleared = (extra = {}) => ({ dismissed: new Set(), restored: new Set(), gone: { "sub:s1": { reason: "dismissed", at: T0 + 100_000 } }, ...extra });
  const old = { writer: sub("s1"), at: T0 };
  const later = (kind, extra = {}) => cand(`${kind}-later`, kind, { writer: sub("s1"), at: T0 + 200_000, ...extra });

  it("keeps a card Joe cleared in History when only plain news came after", () => {
    const t = buildTopics([cand("old", "answer", old), later("report"), later("other")], cleared());
    expect(t.feed).toEqual([]);
    expect(t.history).toHaveLength(1);
    expect(t.history[0]).toMatchObject({ key: "sub:s1", reason: "Dismissed" });
    expect(t.history[0].gone.reason).toBe("dismissed");
  });

  it("brings it back for a new blocker, an only-you-can-do, a draft ready or a new question", () => {
    for (const next of [later("blocker"), later("do_this"), later("draft", { draftId: "d9" }), later("answer", { asks: true })]) {
      const t = buildTopics([cand("old", "answer", old), next], cleared());
      const key = next.kind === "draft" ? "draft:d9" : "sub:s1";
      expect(keysOf(t.feed), next.kind).toContain(key);
    }
  });

  // 2026-12-17: Joe closed one answer of the chat's own `own:answer` card, then the chat's answer to his NEXT question
  // (written hours later) went to History and never showed (a locked kind, so it must always reach the Feed).
  it("brings it back for a new answer: an answer is a reply to something Joe asked, never plain news", () => {
    const own = { at: T0 };
    const closed = { dismissed: new Set(), restored: new Set(), gone: { "own:answer": { reason: "dismissed", at: T0 + 100_000 } } };
    const t = buildTopics([cand("a1", "answer", own), cand("a2", "answer", { at: T0 + 200_000 })], closed);
    expect(keysOf(t.feed)).toEqual(["own:answer"]);
    expect(t.feed[0].members.map((m) => m.key)).toEqual(["a2"]);
    // An answer written BEFORE the clear stays dealt with, and a sub's later answer returns its own card the same way.
    expect(buildTopics([cand("a0", "answer", { at: T0 + 50_000 })], closed).feed).toEqual([]);
    const s = buildTopics([cand("old", "answer", { writer: sub("s1"), at: T0 }), later("answer")], cleared());
    expect(keysOf(s.feed)).toEqual(["sub:s1"]);
  });

  it("shows only what came after the clear: the news Joe already dealt with does not return with it", () => {
    const t = buildTopics([cand("old", "blocker", old), later("blocker")], cleared());
    expect(t.feed[0].members.map((m) => m.key)).toEqual(["blocker-later"]);
    // The earlier blocker is still a row of the topic, for History's sake.
    expect(t.feed[0].rows.map((m) => m.key).sort()).toEqual(["blocker-later", "old"]);
  });

  it("does not bring it back for a needs-Joe row written BEFORE the clear", () => {
    const t = buildTopics([cand("b", "blocker", { writer: sub("s1"), at: T0 + 50_000 })], cleared());
    expect(t.feed).toEqual([]);
  });

  it("cannot clear a hand-off still being checked", () => {
    const t = buildTopics([cand("h", "answer", { writer: sub("s1"), live: true, at: T0 })], cleared());
    expect(keysOf(t.feed)).toEqual(["sub:s1"]);
    expect(t.feed[0].live).toBe(true);
  });

  it("returns the card on a real transcript: a sub's blocker after the clear", () => {
    const c = chat().joe("go");
    c.r.messages.push(subBlocker("b1", "s1", T0), subBlocker("b2", "s1", T0 + 300_000));
    const stuck = { subs: [subItem("s1", "stopped")] };
    const marks = { dismissed: new Set(), restored: new Set(), gone: { "sub:s1": { reason: "answered", at: (T0 + 100_000) } } };
    const t = c.topics(marks, stuck);
    // b1 predates the clear; b2 is new and a blocker, so the card is back showing it.
    expect(keysOf(t.feed)).toEqual(["sub:s1"]);
    expect(t.feed[0].members.map((m) => m.key)).toEqual(["b2"]);
  });

  it("reads History's reason from the gone mark's reason", () => {
    const reasons = { answered: "Answered", opened: "Dealt with", ticked: "Done", dismissed: "Dismissed", cleared_all: "Dismissed" };
    for (const [reason, text] of Object.entries(reasons)) {
      const t = buildTopics([cand("x", "answer", old)], cleared({ gone: { "sub:s1": { reason, at: T0 + 100_000 } } }));
      expect(t.history[0].reason, reason).toBe(text);
    }
  });
});

describe("mute", () => {
  const muted = (extra = {}) => ({ dismissed: new Set(), restored: new Set(), muted: { "sub:s1": T0 }, ...extra });

  it("hides a muted topic's plain news from the Feed and files it in History as Muted", () => {
    const t = buildTopics([cand("n", "report", { writer: sub("s1") }), cand("o", "answer", { writer: sub("s1") })], muted());
    expect(t.feed).toEqual([]);
    expect(t.history[0]).toMatchObject({ key: "sub:s1", reason: "Muted", muted: true });
  });

  it("still shows a blocker and a question of a muted topic, and nothing else of it", () => {
    for (const come of [cand("b", "blocker", { writer: sub("s1") }), cand("q", "answer", { writer: sub("s1"), asks: true })]) {
      const t = buildTopics([cand("n", "report", { writer: sub("s1") }), come], muted());
      expect(keysOf(t.feed)).toEqual(["sub:s1"]);
      expect(t.feed[0].members.map((m) => m.key)).toEqual([come.key]);
      expect(t.feed[0].muted).toBe(true);
    }
  });

  it("is a rule about two kinds only", () => {
    expect(breaksMute({ kind: "blocker" })).toBe(true);
    expect(breaksMute({ kind: "answer", asks: true })).toBe(true);
    for (const kind of ["do_this", "draft", "report", "answer", "preview", "other"]) expect(breaksMute({ kind }), kind).toBe(false);
    for (const kind of ["blocker", "do_this", "draft"]) expect(asksJoe({ kind }), kind).toBe(true);
    for (const kind of ["report", "answer", "preview", "other"]) expect(asksJoe({ kind }), kind).toBe(false);
  });

  it("leaves other topics alone", () => {
    const t = buildTopics([cand("n", "report", { writer: sub("s1") }), cand("o", "report")], muted());
    expect(keysOf(t.feed)).toEqual(["own:report"]);
  });
});

describe("pins, seen and fade", () => {
  it("sorts pinned cards first in the Feed and in History, then newest first", () => {
    const cs = [cand("old", "report", { at: T0 }), cand("new", "answer", { at: T0 + 9000 }), cand("mid", "do_this", { at: T0 + 5000 })];
    const plain = buildTopics(cs);
    expect(keysOf(plain.feed)).toEqual(["own:answer", "own:do_this", "own:report"]);
    const pinned = buildTopics(cs, { dismissed: new Set(), restored: new Set(), pinned: { "own:report": T0 } });
    expect(keysOf(pinned.feed)).toEqual(["own:report", "own:answer", "own:do_this"]);
    expect(pinned.feed[0].pinned).toBe(true);
    const hist = buildTopics(cs, { dismissed: new Set(["old", "new"]), restored: new Set(), pinned: { "own:report": T0 } });
    expect(keysOf(hist.history)).toEqual(["own:report", "own:answer"]);
  });

  it("fades a card Joe has seen, unless it still needs him, and un-fades it when it changes after", () => {
    const seen = (at) => ({ dismissed: new Set(), restored: new Set(), seen: { "own:report": at } });
    const r = cand("r", "report", { at: T0 });
    expect(buildTopics([r], seen(T0 + 1)).feed[0]).toMatchObject({ fade: true, seenAt: T0 + 1 });
    expect(buildTopics([r]).feed[0].fade).toBe(false);
    // New info after he saw it makes the card new again.
    expect(buildTopics([r, cand("r2", "report", { at: T0 + 500 })], seen(T0 + 100)).feed[0].fade).toBe(false);
    // A live blocker or an unanswered question never fades, seen or not.
    const b = cand("b", "blocker", { at: T0 });
    expect(buildTopics([b], { dismissed: new Set(), restored: new Set(), seen: { "own:blocker": T0 + 1 } }).feed[0].fade).toBe(false);
    const q = cand("q", "answer", { at: T0, asks: true, writer: sub("s1") });
    expect(buildTopics([q], { dismissed: new Set(), restored: new Set(), seen: { "sub:s1": T0 + 1 } }).feed[0]).toMatchObject({ needsJoe: true, fade: false });
  });

  it("never fades a card in History", () => {
    const t = buildTopics([cand("r", "report", { at: T0 })], { dismissed: new Set(["r"]), restored: new Set(), seen: { "own:report": T0 + 5 } });
    expect(t.history[0].fade).toBe(false);
  });
});

describe("old row keys keep their meaning", () => {
  it("hides a topic's row with an old dismissed key and shows the topic in History when nothing else stands", () => {
    const c = chat().joe("go").send({ kind: "answer", verdict: "Yes", text: "It does." }, "x1");
    const t = c.topics({ dismissed: new Set(["x1"]), restored: new Set() });
    expect(t.feed).toEqual([]);
    expect(t.history[0]).toMatchObject({ key: "own:answer", reason: "Dismissed" });
  });

  it("keeps a dismissed row hidden inside a topic that still has another standing row", () => {
    const c = chat().joe("go").send({ kind: "answer", verdict: "One", text: "a" }, "x1");
    c.done().joe("more").send({ kind: "answer", verdict: "Two", text: "b" }, "x2");
    const t = c.topics({ dismissed: new Set(["x1"]), restored: new Set() });
    expect(keysOf(t.feed)).toEqual(["own:answer"]);
    expect(t.feed[0].members.map((m) => m.key)).toEqual(["x2"]);
    expect(t.feed[0].rows.map((m) => m.key).sort()).toEqual(["x1", "x2"]);
  });

  it("maps every row key, a folded send's included, to its topic", () => {
    const c = chat().joe("go").send({ kind: "answer", verdict: "One", text: "a" }, "y1").send({ kind: "answer", verdict: "Two", text: "b" }, "y2");
    const t = c.topics();
    expect(topicKeyOfRowKey(t, "y1")).toBe("own:answer");
    expect(topicKeyOfRowKey(t, "y2")).toBe("own:answer");
    expect(topicKeyOfRowKey(t, "draft:dz|Bo")).toBe("draft:dz");
    expect(topicKeyOfRowKey(t, "unknown")).toBeNull();
  });

  it("restores a row and its topic stands again", () => {
    const c = chat().joe("go").send({ kind: "do_this", verdict: "Do", text: "it" }, "z1").joe("did");
    const away = c.topics();
    expect(away.history[0].key).toBe("own:do_this");
    const back = c.topics({ dismissed: new Set(), restored: new Set(["z1"]) });
    expect(keysOf(back.feed)).toEqual(["own:do_this"]);
  });

  it("gives a legacy card its own topic and keeps it readable", () => {
    const card = { key: "recap:1", at: T0, title: "Recap", line: "x", urgent: false, settled: false, covers: [], sources: [] };
    const t = buildTopics([], { dismissed: new Set(), restored: new Set(), legacy: [card] });
    expect(keysOf(t.feed)).toEqual(["recap:1"]);
    const away = buildTopics([], { dismissed: new Set(["recap:1"]), restored: new Set(), legacy: [card] });
    expect(keysOf(away.history)).toEqual(["recap:1"]);
  });

  it("does not auto-clear a sub's answer: it stays standing until Joe's own mark moves it", () => {
    const t = buildTopics([cand("sa", "answer", { writer: sub("s1"), cleared: null })]);
    expect(keysOf(t.feed)).toEqual(["sub:s1"]);
  });

  it("files a row born dismissed (a reply-slide copy) in History, never in the Feed", () => {
    const t = buildTopics([cand("reply:q1", "answer", { cleared: "Dismissed" })]);
    expect(t.feed).toEqual([]);
    expect(t.history[0].reason).toBe("Dismissed");
  });
});

describe("a marks object with nothing in it", () => {
  it("reads missing maps as empty, and a gone mark with no time as time zero", () => {
    expect(() => buildTopics([cand("a", "report")], { dismissed: new Set(), restored: new Set(), pinned: undefined, gone: { "own:report": {} } })).not.toThrow();
    const t = buildTopics([cand("a", "report", { at: T0 })], { dismissed: new Set(), restored: new Set(), gone: { "own:report": {} } });
    expect(t.feed).toEqual([]);
    const toString = buildTopics([cand("a", "report")], { dismissed: new Set(), restored: new Set(), pinned: {} });
    expect(toString.feed[0].pinned).toBe(false);
  });
});
