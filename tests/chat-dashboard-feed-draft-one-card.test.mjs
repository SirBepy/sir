// @vitest-environment jsdom
// asserts: src/shared/chat/dashboard/dashboard-feed.ts, src/shared/chat/dashboard/topic-keys.ts, src/shared/chat/chat-draft-card.ts, src/shared/chat/chat-event-handler-tools.ts, src/shared/chat/chat-pagination.ts

// One card per draft (Joe, 2026-12-18): a note a chat sends in the same turn as its write_draft is a member of the draft's
// card (the "1 update" fold), never a card of its own. The link is two numbers the daemon stamped: the `turn` of the
// send_message reply and the `turn` on the draft. Fixtures are real transcripts through ChatRenderer, and the OLD shape
// (no turn on either) must still draw two cards as before.

import { describe, it, expect, beforeEach } from "vitest";
import { userEvent, toolUseEvent } from "./helpers/chat-events.mjs";

const { ChatRenderer } = await import("../src/shared/chat/chat-renderer.ts");
const { resetTransportForTests } = await import("../src/shared/transport.ts");
const { feedCandidates } = await import("../src/shared/chat/dashboard/dashboard-model.ts");
const { buildTopics } = await import("../src/shared/chat/dashboard/topic-model.ts");
const { topicKeyOf } = await import("../src/shared/chat/dashboard/topic-keys.ts");
const { sendResultTurnOf, draftResultFieldsOf } = await import("../src/shared/chat/chat-draft-card.ts");

beforeEach(() => {
  document.body.innerHTML = "";
  globalThis.window.__TAURI__ = undefined;
  resetTransportForTests();
});

const SEND = "mcp__cc_conductor__send_message";
const STATUS = "mcp__cc_conductor__report_turn_status";
const WRITE = "mcp__cc_conductor__write_draft";
let seq = 0;
const result = (id, obj) => ({ type: "tool_result", tool_use_id: id, output: { type: "text", text: JSON.stringify(obj) }, is_error: false, timestamp: 0 });

function chat() {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const r = new ChatRenderer(container);
  r.handleEvent(userEvent("go"));
  const api = {
    r,
    /** A send_message and the daemon's reply; `turn` undefined is the old reply with no turn. */
    note(kind, turn, extra = {}) {
      const id = `n${++seq}`;
      r.handleEvent(toolUseEvent(SEND, { kind, verdict: "Draft ready", text: "The draft for Tena is ready.", ...extra }, id));
      r.handleEvent(result(id, turn === undefined ? { ok: true, message: 1 } : { ok: true, message: 1, turn }));
      return api;
    },
    /** A write_draft add and the daemon's reply carrying the draft with its turn. */
    draft(draftId, turn) {
      const id = `d${++seq}`;
      r.handleEvent(toolUseEvent(WRITE, { action: "add", topic: "Reply to Tena", recipient: "Tena", body: "Hi Tena" }, id));
      r.handleEvent(result(id, { ok: true, draft: { id: draftId, topic: "Reply to Tena", variants: [{ recipient: "Tena", current: 1 }], ...(turn === undefined ? {} : { turn }) } }));
      return api;
    },
    done() {
      const s = `s${++seq}`;
      r.handleEvent(toolUseEvent(STATUS, { status: "done" }, s));
      r.handleEvent(result(s, { ok: true }));
      return api;
    },
    cands(extra = {}) {
      // The join is switched off in the product (JOIN_DRAFT_NOTES); these cases run the join itself, so they turn it on.
      // Pass `joinDraftNotes: undefined` to get what the Feed really draws.
      const input = { messages: r.messages, plans: r.dashPlans, subCards: r.subCardPool, sessionId: "main", joinDraftNotes: true, ...extra };
      return feedCandidates({ input, lastJoe: r.messages.map((m) => m.kind === "user").lastIndexOf(true) });
    },
    topics(extra) { return buildTopics(api.cands(extra)); },
  };
  return api;
}

const NOTE = (cands) => cands.find((c) => c.kind === "answer" || c.kind === "report" || c.kind === "other");

describe("the turn the daemon stamps", () => {
  it("reads the turn off a send reply, and nothing off an old reply or a rejection", () => {
    const text = (o) => ({ type: "text", text: JSON.stringify(o) });
    expect(sendResultTurnOf(text({ ok: true, message: 1, turn: 7 }))).toBe(7);
    expect(sendResultTurnOf(text({ ok: true, message: 1, turn: 0 }))).toBe(0);
    expect(sendResultTurnOf(text({ ok: true, message: 1 }))).toBeUndefined();
    expect(sendResultTurnOf({ type: "text", text: "not json" })).toBeUndefined();
    expect(sendResultTurnOf(null)).toBeUndefined();
  });

  it("reads the draft's first turn off every write_draft reply, and none off an old one", () => {
    const out = (draft) => ({ type: "text", text: JSON.stringify({ ok: true, draft }) });
    const v = [{ recipient: "Tena", current: 1 }];
    expect(draftResultFieldsOf(out({ id: "d1", topic: "t", variants: v, turn: 5 }))?.draftTurn).toBe(5);
    expect(draftResultFieldsOf(out({ id: "d1", topic: "t", variants: v }))).not.toHaveProperty("draftTurn");
  });

  it("lands the turn on the transcript rows", () => {
    const c = chat().note("answer", 4).draft("dr1", 4);
    expect(c.r.messages.find((m) => m.kind === "message").sentTurn).toBe(4);
    expect(c.r.messages.find((m) => m.kind === "draft").draftTurn).toBe(4);
  });
});

describe("the Feed as shipped draws a note and its draft as two cards (variant B is off)", () => {
  const real = { joinDraftNotes: undefined };

  it("keeps the same-turn note and the draft apart, whichever came first", () => {
    for (const c of [chat().note("answer", 4).draft("dr1", 4).done(), chat().draft("dr1", 4).note("answer", 4).done()]) {
      expect(NOTE(c.cands(real)).joinsDraft).toBeUndefined();
      const { feed } = c.topics(real);
      expect(feed.map((x) => x.key).sort()).toEqual(["draft:dr1", "own:answer"]);
      expect(feed.find((x) => x.key === "draft:dr1").members).toHaveLength(1);
    }
  });
});

describe("a note and a draft of the same turn are one card (the join itself, switched on)", () => {
  it("folds the note into the draft's card as its one update, the draft leading", () => {
    const c = chat().note("answer", 4).draft("dr1", 4).done();
    const cands = c.cands();
    expect(NOTE(cands).joinsDraft).toBe("dr1");
    expect(topicKeyOf(NOTE(cands))).toBe(topicKeyOf(cands.find((x) => x.kind === "draft")));
    const { feed } = c.topics();
    expect(feed).toHaveLength(1);
    const card = feed[0];
    expect(card.key).toBe("draft:dr1");
    expect(card.head.kind).toBe("draft");
    expect(card.members).toHaveLength(2);
    expect(card.earlier).toBe(1);
  });

  it("joins whichever was written first", () => {
    const c = chat().draft("dr1", 4).note("answer", 4).done();
    const { feed } = c.topics();
    expect(feed).toHaveLength(1);
    expect(feed[0].head.kind, "the newer note never displaces the waiting draft").toBe("draft");
  });

  it("joins a report and a plain note too, not only an answer", () => {
    const c = chat().draft("dr1", 4).note("report", 4, { text: "Done." }).done();
    expect(c.topics().feed).toHaveLength(1);
  });

  it("leaves a note of another turn as its own card", () => {
    const c = chat().note("answer", 3).done().draft("dr1", 4).done();
    const { feed } = c.topics();
    expect(feed.map((x) => x.key).sort()).toEqual(["draft:dr1", "own:answer"]);
  });

  it("keeps a draft written alone as its own card", () => {
    const c = chat().draft("dr1", 4).done();
    const { feed } = c.topics();
    expect(feed.map((x) => x.key)).toEqual(["draft:dr1"]);
    expect(feed[0].members).toHaveLength(1);
  });

  it("never hides a blocker or an only-you-can-do behind a draft", () => {
    const c = chat().draft("dr1", 4).note("blocker", 4, { text: "Stuck on auth." }).note("do_this", 4, { text: "Log in.", copy: "x" }).done();
    const { feed } = c.topics();
    expect(feed.map((x) => x.key)).toContain("draft:dr1");
    expect(feed).toHaveLength(3);
  });
});

describe("old shapes keep drawing two cards", () => {
  it("a reply without a turn and a draft without one stay apart", () => {
    const c = chat().note("answer", undefined).draft("dr1", undefined).done();
    expect(NOTE(c.cands()).joinsDraft).toBeUndefined();
    expect(c.topics().feed.map((x) => x.key).sort()).toEqual(["draft:dr1", "own:answer"]);
  });

  it("a note with a turn and a draft without one stay apart", () => {
    const c = chat().note("answer", 4).draft("dr1", undefined).done();
    expect(c.topics().feed).toHaveLength(2);
  });

  it("a draft that is only in the store, with the same turn number, never takes this chat's note", () => {
    const c = chat().note("answer", 4).done();
    for (const origin of ["other", "main"]) {
      const store = { drafts: [{ id: "dr9", topic: "t", brief: "", receipts: [], variants: [{ recipient: "Tena", handle_n: 1, versions: [{ n: 1, author: "ai", body: "hi", note: "", at: "x" }], current: 1, sent: false }], state: "needs_you", origin_session_id: origin, origin_label: "x", turn: 4, created_at: "2026-12-18T00:00:00Z", updated_at: "2026-12-18T00:00:00Z", seen_by_origin: true }], ids: [], sessionId: "main" };
      expect(NOTE(c.cands({ draftStore: store })).joinsDraft, origin).toBeUndefined();
    }
  });

  it("a turn number the daemon reused after a restart does not join a new note to an old draft", () => {
    const c = chat().draft("dr1", 4).done();
    c.r.handleEvent(userEvent("again"));
    c.note("answer", 4).done();
    expect(NOTE(c.cands()).joinsDraft).toBeUndefined();
    expect(c.topics().feed.map((x) => x.key).sort()).toEqual(["draft:dr1", "own:answer"]);
  });

  it("a reminder or a tiny yes/no never joins a draft because its list index lands on a same-turn note row", () => {
    const c = chat().note("answer", 4).draft("dr1", 4).done();
    const reminders = { items: [0, 1].map((n) => ({ id: `r${n}`, state: "fired", text: "Ping", topic: "", due_ms: 0, fired_ms: 1000 + n })) };
    const tiny = { open: [0, 1].map((n) => ({ id: `t${n}`, asker: "main", question: "Keep it?", at: 2000 + n })), answered: [] };
    const joined = c.cands({ reminders, tiny }).filter((x) => x.joinsDraft);
    expect(joined.map((x) => x.key)).toHaveLength(1);
    expect(joined[0].kind).toBe("answer");
  });
});

describe("the note leaves with its draft", () => {
  it("takes the draft's cleared mark when the draft is copied, so the card goes to History whole", () => {
    const c = chat().note("answer", 4).draft("dr1", 4).done();
    const store = { drafts: [{ id: "dr1", topic: "Reply to Tena", brief: "", receipts: [], variants: [{ recipient: "Tena", handle_n: 1, versions: [{ n: 1, author: "ai", body: "Hi Tena", note: "", at: "x" }], current: 1, sent: true }], state: "copied", origin_session_id: "main", origin_label: "x", turn: 4, created_at: "2026-12-18T00:00:00Z", updated_at: "2026-12-18T00:00:00Z", seen_by_origin: true }], ids: ["dr1"], sessionId: "main" };
    const { feed, history } = c.topics({ draftStore: store });
    expect(feed).toHaveLength(0);
    expect(history.map((x) => x.key)).toEqual(["draft:dr1"]);
  });
});
