// asserts: src/shared/chat/dashboard/jarvis-feed.ts
// asserts: src/shared/chat/dashboard/dashboard-feed.ts
// asserts: src/shared/chat/dashboard/topic-model.ts
// asserts: src/shared/chat/dashboard/tiny-model.ts

// The Jarvis chat's Feed (plan.md round R5a): every project's asks from the attention queue are Feed cards, one per ask,
// sorted above the news; Jarvis's own asks are not drawn twice, nor a yes/no the Feed's tiny card already draws; a tiny
// yes/no from another project names that project; and an ask never ages out of the Feed.

import { describe, it, expect } from "vitest";
import { askCandidate, jarvisAskCandidates, withJarvisAsks, parkedDraftCandidate, PARKED_TITLE } from "../src/shared/chat/dashboard/jarvis-feed.ts";
import { buildTopics, FEED_MAX_AGE_MS } from "../src/shared/chat/dashboard/topic-model.ts";
import { deriveDashboard } from "../src/shared/chat/dashboard/dashboard-model.ts";
import { tinyCandidates, tinyPromptsOf } from "../src/shared/chat/dashboard/tiny-model.ts";

const JARVIS = "jarvis-1";
const NOW = new Date(2026, 11, 26, 15, 0, 0).getTime();
const DAY = 86_400_000;
const ask = (id, over = {}) => ({
  id: `${id}-chat/t`, chatId: `${id}-chat`, projectId: `p-${id}`, kind: "question", title: `T ${id}`, text: `x ${id}`, ageMs: 60_000,
  rank: 1, at: NOW - 60_000, sourceId: `src-${id}`, cwd: `C:/work/${id}`, projectName: id, machineId: null, openId: `${id}-main`, ...over,
});
const zoneIds = (d) => [...d.left, ...d.right].map((z) => z.id);
const side = (over = {}) => ({ asks: [], projects: [], faces: {}, look: "p1", ...over });
const feedZone = (d) => d.left.find((z) => z.id === "feed");
/** The Feed's topic cards, which is what the zone draws. */
const topicsOf = (d) => {
  const zs = feedZone(d).state;
  return zs.cards;
};

describe("an ask as a Feed card", () => {
  it("maps each kind to its card: a question, a stuck chat, an only-you and a draft all wait on Joe", () => {
    const shape = (kind) => {
      const c = askCandidate(ask("a", { kind }));
      return [c.kind, c.tone, c.topicKind];
    };
    expect(shape("question")).toEqual(["other", "primary", "question"]);
    expect(shape("permission")).toEqual(["other", "primary", "question"]);
    expect(shape("yes_no")).toEqual(["other", "warning", "yes_no"]);
    expect(shape("stuck")).toEqual(["blocker", "danger", "stuck"]);
    expect(shape("only_you")).toEqual(["do_this", "warning", "only_you"]);
    // A draft with an id is a real draft row (opened and copied in the Feed, from its own project's store).
    expect(shape("draft")).toEqual(["draft", "primary", "draft"]);
  });

  it("makes a draft ask a draft row that names its draft and its first unsent recipient, and keeps the chat it lives in", () => {
    const c = askCandidate(ask("zng", { kind: "draft", sourceId: "d-77", text: "Lenar" }));
    expect(c.kind).toBe("draft");
    expect(c.draftId).toBe("d-77");
    expect(c.draftRecipient).toBe("Lenar");
    // The card's draft store is the writing chat's: its id rides on the ask.
    expect(c.ask.chatId).toBe("zng-chat");
    expect(c.asks).toBe(true);
    // One card per draft, whatever the queue's item id.
    const t = buildTopics([c], { dismissed: new Set(), restored: new Set() });
    expect(t.feed.map((x) => x.topicKey ?? x.key)).toEqual(expect.arrayContaining([expect.stringContaining("d-77")]));
  });

  it("leaves a draft ask with no draft id a plain card: there is no store row to open", () => {
    const c = askCandidate(ask("zng", { kind: "draft", sourceId: "" }));
    expect(c.kind).toBe("other");
    expect(c.draftId).toBeUndefined();
  });

  it("is its own topic, keyed by the queue item, and names the project and the chat it waits in", () => {
    const c = askCandidate(ask("rg", { kind: "stuck", rank: 3 }));
    expect(c.key).toBe("ask:rg-chat/t");
    expect(c.asks).toBe(true);
    expect(c.writer).toEqual({ id: null, name: "rg", own: false });
    expect(c.ask).toEqual({ chatId: "rg-chat", kind: "stuck", cwd: "C:/work/rg", projectName: "rg", machineId: null, openId: "rg-main" });
    expect(c.verdict).toBe("T rg");
    expect(c.order).toBe(3);
    // Two asks of one chat are two cards: no writer id folds them into one.
    const t = buildTopics([askCandidate(ask("rg")), askCandidate(ask("rg", { id: "rg-chat/u" }))], { dismissed: new Set(), restored: new Set() });
    expect(t.feed.map((x) => x.key).sort()).toEqual(["ask:rg-chat/t", "ask:rg-chat/u"]);
  });

  it("falls back to a title for an empty one and reads an unknown kind as a question", () => {
    expect(askCandidate(ask("a", { title: "  " })).verdict).toBe("A question for you");
    expect(askCandidate(ask("a", { kind: "brand_new" })).topicKind).toBe("question");
  });
});

describe("which asks reach the Feed", () => {
  // A yes/no is always a tiny prompt, which the tiny card draws with its buttons; skipping the queue's copy even before the
  // tiny source's first read lands means no second card flashes and then turns into the tiny one.
  it("skips Jarvis's own asks (its Feed already has them) and every yes/no (the tiny card draws it)", () => {
    const s = side({ asks: [ask("a"), ask("self", { chatId: JARVIS }), ask("y", { kind: "yes_no", sourceId: "p-9" }), ask("z", { kind: "yes_no", sourceId: "" })] });
    const keys = jarvisAskCandidates(s, JARVIS).map((c) => c.key);
    expect(keys).toEqual(["ask:a-chat/t"]);
  });

  it("draws nothing while the queue is unreadable (the phone) or unread", () => {
    expect(jarvisAskCandidates(side({ asks: null }), JARVIS)).toEqual([]);
    expect(jarvisAskCandidates(undefined, JARVIS)).toEqual([]);
  });

  it("names another project's tiny yes/no after its project and leaves Jarvis's own and its subs' alone", () => {
    const tiny = {
      open: [
        { id: "p1", asker: "far-chat", question: "Ship it?", at: NOW },
        { id: "p2", asker: JARVIS, question: "Mine?", at: NOW },
        { id: "p3", asker: "jsub", question: "Sub's?", at: NOW },
      ],
      answered: [],
    };
    const faces = {
      "far-chat": { cwd: "C:/work/far", name: "far", machineId: null, openId: "far-main" },
      jsub: { cwd: "C:/work/j", name: "jarvis", machineId: null, openId: JARVIS },
    };
    const out = withJarvisAsks(tinyCandidates(tiny, JARVIS), side({ faces, asks: [ask("far", { kind: "yes_no", sourceId: "p1" })] }), JARVIS);
    const byKey = Object.fromEntries(out.map((c) => [c.key, c]));
    expect(byKey["tiny:p1"].writer.name).toBe("far");
    // The same ask ref a queue card carries, so Reply and the card face read one shape.
    expect(byKey["tiny:p1"].ask).toEqual({ chatId: "far-chat", kind: "yes_no", cwd: "C:/work/far", projectName: "far", machineId: null, openId: "far-main" });
    expect(byKey["tiny:p2"].ask).toBeUndefined();
    expect(byKey["tiny:p3"].ask).toBeUndefined();
    // The queue's copy of that yes/no is the same question: it is not a second card.
    expect(out.filter((c) => c.key.startsWith("ask:"))).toEqual([]);
  });

  it("gives a row one of Jarvis's helper chats wrote that chat's project, with no ask, and leaves Jarvis's own rows alone", () => {
    const faces = {
      "far-sub": { cwd: "C:/work/far", name: "far", machineId: null, openId: "far-main" },
      jsub: { cwd: "C:/work/j", name: "jarvis", machineId: null, openId: JARVIS },
    };
    const row = (key, writer) => ({ key, kind: "report", tone: "success", verdict: "v", text: "t", at: NOW, order: 0, live: false, turn: null, cleared: null, contextKey: null, writer });
    const out = withJarvisAsks([
      row("a", { id: "far-sub", name: "a sub", own: false }),
      row("b", { id: "jsub", name: "j sub", own: false }),
      row("c", { id: null, name: "Jarvis", own: true }),
      row("d", { id: "unknown", name: "x", own: false }),
    ], side({ faces }), JARVIS);
    const byKey = Object.fromEntries(out.map((c) => [c.key, c]));
    expect(byKey.a.project).toEqual({ cwd: "C:/work/far", projectName: "far", machineId: null, openId: "far-main" });
    expect(byKey.a.ask).toBeUndefined();
    expect(byKey.a.writer.name).toBe("a sub");
    for (const k of ["b", "c", "d"]) expect(byKey[k].project).toBeUndefined();
  });

  it("reads every chat's tiny questions only when asked to", () => {
    const list = [{ id: "q", event: "question-requested", payload: { tiny: true, session_id: "far-chat", questions: [{ question: "Ship it?" }] } }];
    expect(tinyPromptsOf(list, JARVIS, new Map(), NOW)).toEqual([]);
    expect(tinyPromptsOf(list, JARVIS, new Map(), NOW, true).map((p) => p.asker)).toEqual(["far-chat"]);
  });
});

// Since the chat heads went (3b1148491) an unsent new-chat draft that a later new chat put aside is a Jarvis Feed card
// (Joe, 2026-12-27): opening it reopens the draft, its x deletes it (feed-card.ts, pending-flow.ts).
describe("a put-aside new-chat draft", () => {
  const parked = (id, over = {}) => ({ id, projectName: "rg", text: "Fix the login\nand the logout too", at: NOW - 60_000, ...over });

  it("is its own card that waits on Joe, titled by its first line, named for its project", () => {
    const c = parkedDraftCandidate(parked("pending-1"), 0);
    expect(c.key).toBe("parked:pending-1");
    expect(c.parkedDraft).toBe("pending-1");
    expect(c.asks).toBe(true);
    expect(c.verdict).toBe("Fix the login");
    expect(c.text).toBe("and the logout too");
    expect(c.writer).toEqual({ id: null, name: "rg", own: false });
    // Never the "draft" row kind: that renderer reads the drafts store, which holds no new-chat draft.
    expect(c.kind).not.toBe("draft");
    expect(parkedDraftCandidate(parked("pending-2", { text: "  " }), 1).verdict).toBe(PARKED_TITLE);
  });

  it("reaches the Jarvis Feed, one card per draft, on the phone too", () => {
    const s = side({ asks: null, parked: [parked("pending-1"), parked("pending-2")] });
    const keys = withJarvisAsks([], s, JARVIS).map((c) => c.key);
    expect(keys).toEqual(["parked:pending-1", "parked:pending-2"]);
    const cards = topicsOf(deriveDashboard({ messages: [], plans: [], now: NOW, sessionId: JARVIS, jarvis: s }));
    expect(cards.live.map((c) => c.key).sort()).toEqual(["parked:pending-1", "parked:pending-2"]);
    expect(cards.live.map((c) => c.parkedDraft).sort()).toEqual(["pending-1", "pending-2"]);
  });
});

describe("asks sort above the news", () => {
  const news = { key: "news", kind: "report", tone: "success", verdict: "news", text: "", at: NOW, order: 9, turn: null, live: false, contextKey: null, cleared: null, writer: { id: null, name: "this chat", own: true } };
  const marks = (over = {}) => ({ dismissed: new Set(), restored: new Set(), ...over });

  it("puts a card that needs Joe first on the Jarvis Feed, newest first everywhere else", () => {
    const older = askCandidate(ask("a", { at: NOW - 3_600_000 }));
    expect(buildTopics([older, news], marks({ asksFirst: true })).feed.map((c) => c.key)).toEqual(["ask:a-chat/t", "own:report"]);
    expect(buildTopics([older, news], marks()).feed.map((c) => c.key)).toEqual(["own:report", "ask:a-chat/t"]);
  });

  it("keeps a pinned card above them all", () => {
    const pinned = buildTopics([askCandidate(ask("a")), news], marks({ asksFirst: true, pinned: { "own:report": NOW } }));
    expect(pinned.feed.map((c) => c.key)).toEqual(["own:report", "ask:a-chat/t"]);
  });
});

describe("the Jarvis chat's dashboard", () => {
  const input = (over = {}) => ({
    messages: [], plans: [], now: NOW, sessionId: JARVIS,
    jarvis: side({
      asks: [ask("rg", { at: NOW - 5 * DAY }), ask("self", { chatId: JARVIS })],
      projects: [{ key: "rg", projectId: "p-rg", name: "rg", cwd: "C:/work/rg", machineId: null, openId: "rg-main", chats: [{ id: "rg-0", name: "rg-0", isSub: true, state: "working", note: "working" }] }],
    }),
    ...over,
  });

  it("draws another project's ask as a Feed card, never ages it out and never shows Jarvis's own twice", () => {
    expect(FEED_MAX_AGE_MS).toBeLessThan(5 * DAY);
    const cards = topicsOf(deriveDashboard(input()));
    expect(cards.live.map((c) => c.key)).toEqual(["ask:rg-chat/t"]);
    expect(cards.live[0].ask.chatId).toBe("rg-chat");
  });

  it("draws no Needs you, no tiles and no Plan card, only the Feed and the Projects card", () => {
    const ids = zoneIds(deriveDashboard(input()));
    expect(ids).toContain("feed");
    expect(ids).toContain("jarvisProjects");
    for (const gone of ["jarvisNeeds", "jarvisTiles", "plan"]) expect(ids).not.toContain(gone);
  });

  // A stored `jarvisView: "b"` from an older build is ignored: no migration, and the screen is the same.
  it("ignores a stale view B in the stored shape", () => {
    const stale = input();
    stale.jarvis = { ...stale.jarvis, view: "b" };
    const ids = zoneIds(deriveDashboard(stale));
    expect(ids).toContain("jarvisProjects");
    expect(ids).not.toContain("jarvisTiles");
    expect(topicsOf(deriveDashboard(stale)).live.map((c) => c.key)).toEqual(["ask:rg-chat/t"]);
  });

  it("another chat keeps its Plan card and draws no Jarvis card", () => {
    const ids = zoneIds(deriveDashboard({ messages: [], plans: [], now: NOW, sessionId: "other" }));
    expect(ids).toContain("plan");
    expect(ids.filter((id) => id.startsWith("jarvis"))).toEqual([]);
  });
});
