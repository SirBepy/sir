// asserts: src/shared/chat/dashboard/topic-feed.ts, src/shared/chat/dashboard/feed-model.ts, src/shared/chat/dashboard/dashboard-model.ts

// The topic model's cards as the Feed's rows (PLAN-topic-cards.md round 3): one row per topic whose
// key is the topic key, the messages' own keys kept for Joe's marks, History cards that carry every
// message they stand for, and the flag that puts the message rows back.

import { describe, it, expect, afterEach } from "vitest";

const { topicFeedState, feedStateOf, drawnState, markKeysOf, setTopicCards, topicCardsOn } = await import("../src/shared/chat/dashboard/topic-feed.ts");
const { buildFeed } = await import("../src/shared/chat/dashboard/feed-model.ts");

afterEach(() => setTopicCards(null));

const T0 = 1_700_000_000_000;
let order = 0;
const own = { id: null, name: "this chat", own: true };
const cand = (key, kind, extra = {}) => ({
  key, kind, tone: kind === "blocker" ? "danger" : "primary", verdict: `V ${key}`, text: `Text ${key}`, at: T0 + (++order) * 1000, order,
  writer: own, live: false, turn: null, cleared: null, contextKey: null, ...extra,
});
const NONE = { dismissed: new Set(), restored: new Set() };
const marks = (dismissed = []) => ({ dismissed: new Set(dismissed), restored: new Set() });

describe("topicFeedState", () => {
  it("is one row per topic, keyed by the topic, showing the newest message and holding every message's key", () => {
    const s = topicFeedState([cand("a1", "answer"), cand("a2", "answer"), cand("r1", "report")], NONE);
    expect(s.live.map((r) => r.key).sort()).toEqual(["own:answer", "own:report"]);
    const card = s.live.find((r) => r.key === "own:answer");
    expect(card.headKey).toBe("a2");
    expect(card.verdict).toBe("V a2");
    expect(card.memberKeys.sort()).toEqual(["a1", "a2"]);
    expect(card.members.map((m) => m.key)).toEqual(["a2", "a1"]);
    expect(card.reason).toBeNull();
  });

  it("keeps a sub's messages on that sub's card and a draft on its draft", () => {
    const sub = { id: "sub-1", name: "Sub", own: false };
    const s = topicFeedState([cand("s1", "report", { writer: sub }), cand("s2", "blocker", { writer: sub }), cand("d1", "draft", { draftId: "x1" })], NONE);
    expect(s.live.map((r) => r.key).sort()).toEqual(["draft:x1", "sub:sub-1"]);
    // The blocker waits for Joe, so it is the card's face even though it is not the newest... here it is both.
    expect(s.live.find((r) => r.key === "sub:sub-1").headKey).toBe("s2");
  });

  it("puts a card with every message dismissed in History, carrying all their keys, so restoring it brings them all back", () => {
    const s = topicFeedState([cand("a1", "answer"), cand("a2", "answer")], marks(["a1", "a2"]));
    expect(s.live).toEqual([]);
    expect(s.hidden).toHaveLength(1);
    expect(s.hidden[0].key).toBe("own:answer");
    expect(s.hidden[0].reason).toBe("Dismissed");
    expect(s.hidden[0].memberKeys.sort()).toEqual(["a1", "a2"]);
    expect(s.hidden[0].members).toEqual([]);
  });

  it("keeps a card standing while one of its messages is not dismissed", () => {
    const s = topicFeedState([cand("a1", "answer"), cand("a2", "answer")], marks(["a1"]));
    expect(s.live).toHaveLength(1);
    expect(s.live[0].memberKeys).toEqual(["a2"]);
    expect(s.hidden).toEqual([]);
  });

  it("never lets a card that is still being checked be cleared", () => {
    const sub = { id: "sub-1", name: "Sub", own: false };
    const s = topicFeedState([cand("h1", "other", { writer: sub, live: true })], marks(["h1"]));
    expect(s.live[0].live).toBe(true);
  });
});

describe("the flag", () => {
  it("adds the cards beside the message rows while on, and only the message rows while off", () => {
    const cands = [cand("a1", "answer"), cand("a2", "answer")];
    const on = feedStateOf(cands, NONE);
    expect(topicCardsOn()).toBe(true);
    expect(on.live.map((r) => r.key).sort()).toEqual(["a1", "a2"]);
    expect(drawnState(on).live.map((r) => r.key)).toEqual(["own:answer"]);
    setTopicCards(false);
    const off = feedStateOf(cands, NONE);
    expect(off.cards).toBeUndefined();
    expect(drawnState(off)).toBe(off);
    expect(off.live).toEqual(buildFeed(cands, NONE).live);
  });
});

describe("markKeysOf", () => {
  it("is the row's own key for a row that is no topic card", () => {
    expect(markKeysOf({ key: "k1" })).toEqual(["k1"]);
    expect(markKeysOf({ key: "own:answer", memberKeys: ["a1", "a2"] })).toEqual(["a1", "a2"]);
  });
});
