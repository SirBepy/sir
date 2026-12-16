// asserts: src/shared/chat/dashboard/topic-model.ts
// asserts: src/shared/chat/dashboard/dashboard-feed.ts

// Lifetime (pc-2006 round 5, Joe 2026-12-16): a card Joe saw with nothing on it that waits for him moves to History at the next
// local day change; a card that waits for him never leaves by time. `dayStart` is the local midnight the Feed is drawn after.

import { describe, it, expect } from "vitest";

const { buildTopics, SEEN_DAY_AGO } = await import("../src/shared/chat/dashboard/topic-model.ts");
const { startOfDay } = await import("../src/shared/chat/dashboard/feed-release.ts");

const day = (daysAgo, hour = 10) => new Date(2026, 11, 16 - daysAgo, hour, 0, 0).getTime();
const TODAY = startOfDay(day(0, 15));

const cand = (key, at, over = {}) => ({
  key, kind: "report", tone: "success", verdict: key, text: key, at, order: at, turn: null, live: false, contextKey: null, cleared: null,
  writer: { id: null, name: "this chat", own: true }, ...over,
});
const QUESTION = { kind: "other", asks: true, tone: "primary" };
const marks = (extra = {}) => ({ dismissed: new Set(), restored: new Set(), dayStart: TODAY, ...extra });
const feedKeys = (s) => s.feed.map((c) => c.key);
const historyOf = (s, key) => s.history.find((c) => c.key === key);

describe("the day change", () => {
  it("moves a quiet card Joe saw yesterday to History, and leaves it where it was when no day start is given", () => {
    const quiet = [cand("a", day(1, 9))];
    const seen = { "own:report": day(1, 11) };
    const moved = buildTopics(quiet, marks({ seen }));
    expect(feedKeys(moved)).toEqual([]);
    expect(historyOf(moved, "own:report")?.reason).toBe(SEEN_DAY_AGO);
    // The control: the same marks with no clock draw the card as it stood.
    const still = buildTopics(quiet, { dismissed: new Set(), restored: new Set(), seen });
    expect(feedKeys(still)).toEqual(["own:report"]);
  });

  it("keeps a card seen today, an unseen card and a card that changed after Joe saw it", () => {
    expect(feedKeys(buildTopics([cand("a", day(0, 9))], marks({ seen: { "own:report": day(0, 11) } })))).toEqual(["own:report"]);
    expect(feedKeys(buildTopics([cand("a", day(1, 9))], marks()))).toEqual(["own:report"]);
    // Seen yesterday, then a new report today: the card is new again.
    const changed = buildTopics([cand("a", day(1, 9)), cand("b", day(0, 8), { cleared: null })], marks({ seen: { "own:report": day(1, 11) } }));
    expect(feedKeys(changed)).toEqual(["own:report"]);
  });

  it("never moves a card that waits on Joe, however long ago he saw it", () => {
    const waiting = [cand("q", day(3, 9), QUESTION)];
    const s = buildTopics(waiting, marks({ seen: { "own:other": day(3, 10) } }));
    expect(feedKeys(s)).toEqual(["own:other"]);
    expect(s.feed[0].needsJoe).toBe(true);
    expect(s.feed[0].fade).toBe(false);
  });

  it("keeps a card with a needs-Joe member next to a quiet one the same way", () => {
    const both = [cand("note", day(2, 9)), cand("q", day(2, 10), { ...QUESTION, key: "q", kind: "other" })];
    const s = buildTopics(both, marks({ seen: { "own:report": day(2, 11), "own:other": day(2, 11) } }));
    expect(feedKeys(s)).toContain("own:other");
  });

  it("brings back a card Joe closed when a newer needs-Joe member arrives, and the day change does not move it", () => {
    const closed = { "own:other": { reason: "dismissed", at: day(2, 12) } };
    const old = cand("old", day(2, 9), QUESTION);
    // Closed: History, as before the day rule.
    const shut = buildTopics([old], marks({ gone: closed, dismissed: new Set(["old"]), seen: { "own:other": day(2, 13) } }));
    expect(feedKeys(shut)).toEqual([]);
    // A new question after the Close is live again, though Joe saw the card two days ago.
    const next = buildTopics([old, cand("new", day(0, 8), { ...QUESTION })], marks({ gone: closed, dismissed: new Set(["old"]), seen: { "own:other": day(2, 13) } }));
    expect(feedKeys(next)).toEqual(["own:other"]);
    expect(next.feed[0].head.key).toBe("new");
  });

  it("leaves a pinned card and a live hand-off alone", () => {
    const seen = { "own:report": day(1, 11) };
    expect(feedKeys(buildTopics([cand("a", day(1, 9))], marks({ seen, pinned: { "own:report": day(1, 12) } })))).toEqual(["own:report"]);
    expect(feedKeys(buildTopics([cand("a", day(1, 9), { live: true })], marks({ seen })))).toEqual(["own:report"]);
  });

  it("startOfDay is the local midnight", () => {
    expect(startOfDay(day(0, 23))).toBe(new Date(2026, 11, 16).getTime());
    expect(startOfDay(new Date(2026, 11, 16).getTime())).toBe(new Date(2026, 11, 16).getTime());
  });
});
