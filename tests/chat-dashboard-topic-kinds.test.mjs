// @vitest-environment jsdom
// asserts: src/shared/chat/dashboard/topic-kind.ts, src/shared/chat/dashboard/topic-model.ts, src/shared/chat/dashboard/topic-feed.ts, src/views/sessions/chat-dashboard/feed-card-anatomy.ts, src/views/sessions/chat-dashboard/feed-html.ts

// The kinds of a Feed card (PLAN-topic-cards.md round 4, grown to 19 with the Feed kind icons): each source the Feed has today maps to
// one kind, a stuck card is never a done one, a card that waits on someone else is quiet news and not
// a thing Joe must act on, and no "progress with steps" kind exists.

import { describe, it, expect } from "vitest";

const { topicKindOf, TOPIC_KINDS } = await import("../src/shared/chat/dashboard/topic-kind.ts");
const { buildTopics, asksJoe, breaksMute } = await import("../src/shared/chat/dashboard/topic-model.ts");
const { topicFeedState } = await import("../src/shared/chat/dashboard/topic-feed.ts");
const { kindMarkHtml, kindWord } = await import("../src/views/sessions/chat-dashboard/feed-card-anatomy.ts");

const T0 = 1_700_000_000_000;
let order = 0;
const own = { id: null, name: "this chat", own: true };
const sub = { id: "sub-1", name: "Sub", own: false };
const cand = (key, kind, tone, extra = {}) => ({
  key, kind, tone, verdict: `V ${key}`, text: `Text ${key}`, at: T0 + (++order) * 1000, order,
  writer: own, live: false, turn: null, cleared: null, contextKey: null, ...extra,
});
const NONE = { dismissed: new Set(), restored: new Set() };

describe("topicKindOf", () => {
  it("maps every source the Feed has to its kind", () => {
    expect(topicKindOf({ kind: "draft", tone: "primary" })).toBe("draft");
    expect(topicKindOf({ kind: "do_this", tone: "warning" })).toBe("only_you");
    expect(topicKindOf({ kind: "preview", tone: "primary" })).toBe("look");
    expect(topicKindOf({ kind: "blocker", tone: "danger" })).toBe("stuck");
    expect(topicKindOf({ kind: "report", tone: "success" })).toBe("done");
    expect(topicKindOf({ kind: "answer", tone: "primary" })).toBe("answer");
    expect(topicKindOf({ kind: "blocker", tone: "border" })).toBe("waiting");
    expect(topicKindOf({ kind: "other", tone: "border", asks: true })).toBe("question");
    expect(topicKindOf({ kind: "other", tone: "border", topicKind: "reminder" })).toBe("reminder");
    expect(topicKindOf({ kind: "other", tone: "border", topicKind: "yes_no" })).toBe("yes_no");
  });

  it("draws a report that still waits on Joe as an only-you card, never the done check", () => {
    expect(topicKindOf({ kind: "report", tone: "warning", needsJoe: true })).toBe("only_you");
    expect(topicKindOf({ kind: "report", tone: "success", needsJoe: false })).toBe("done");
  });

  it("never draws a stuck blocker as done, and has no progress kind", () => {
    expect(topicKindOf({ kind: "blocker", tone: "danger" })).not.toBe("done");
    expect(TOPIC_KINDS).toHaveLength(19);
    expect(TOPIC_KINDS.join(" ")).not.toMatch(/progress|steps/);
  });

  it("falls back to a plain note for an unnamed message and never throws", () => {
    expect(topicKindOf({ kind: "other", tone: "border" })).toBe("note");
    expect(topicKindOf({ kind: "nonsense", tone: "border" })).toBe("note");
  });
});

describe("a waiting card is news", () => {
  const waiting = cand("w1", "blocker", "border", { writer: sub });
  it("does not ask Joe and does not break a mute, while a stuck blocker does both", () => {
    expect(asksJoe(waiting)).toBe(false);
    expect(breaksMute(waiting)).toBe(false);
    expect(asksJoe(cand("b1", "blocker", "danger"))).toBe(true);
    expect(breaksMute(cand("b1", "blocker", "danger"))).toBe(true);
  });

  it("fades once seen, where a stuck card never does", () => {
    const marks = { ...NONE, seen: { "sub:sub-1": T0 + 99_000_000 } };
    const w = buildTopics([waiting], marks).feed[0];
    expect(w.topicKind).toBe("waiting");
    expect(w.fade).toBe(true);
    const s = buildTopics([cand("b2", "blocker", "danger", { writer: sub })], marks).feed[0];
    expect(s.topicKind).toBe("stuck");
    expect(s.fade).toBe(false);
  });
});

describe("the topic card carries its kind to the row", () => {
  it("is the kind of the card's face, so a stuck blocker is never buried under a done report of the same sub", () => {
    const s = topicFeedState([cand("r1", "report", "success", { writer: sub }), cand("b1", "blocker", "danger", { writer: sub })], NONE);
    expect(s.live).toHaveLength(1);
    expect(s.live[0].topicKind).toBe("stuck");
    expect(s.live[0].kind).toBe("blocker");
  });
});

describe("the kind mark", () => {
  it("has an icon and plain words for every drawn kind, none of them a status word", () => {
    for (const k of TOPIC_KINDS) {
      expect(kindMarkHtml(k, "border")).toMatch(/class="ph ph-[a-z-]+"/);
      expect(kindWord(k)).toBeTruthy();
      expect(kindWord(k)).not.toMatch(/\b(unread|pending|new)\b/i);
    }
    // Every kind has its own icon (Feed kind icons design, 2026-12-21), so no two marks read alike.
    expect(new Set(TOPIC_KINDS.map((k) => kindMarkHtml(k, "border"))).size).toBe(19);
  });
});
