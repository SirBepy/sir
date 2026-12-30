// @vitest-environment jsdom
// asserts: src/shared/chat/dashboard/dashboard-feed.ts, src/shared/chat/dashboard/topic-keys.ts, src/shared/chat/chat-draft-card.ts, src/shared/chat/chat-event-handler-tools.ts, src/shared/chat/chat-pagination.ts

// One card per draft (Joe, 2026-12-18, variant T 2026-12-20): a note a chat sends in the same turn as its write_draft is a member of the draft's
// card (drawn under its Note tab), never a card of its own. The link is two numbers the daemon stamped: the `turn` of the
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
const { deriveDashboard } = await import("../src/shared/chat/dashboard/dashboard-model.ts");
const { rowHtml } = await import("../src/views/sessions/chat-dashboard/feed-html.ts");
const { drawnState } = await import("../src/shared/chat/dashboard/topic-feed.ts");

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
    /** Some other tool call in the same turn (the real case filed a todo between the draft and the note). */
    tool(name, input = {}) {
      const id = `t${++seq}`;
      r.handleEvent(toolUseEvent(name, input, id));
      r.handleEvent(result(id, { ok: true }));
      return api;
    },
    done(status = "done") {
      const s = `s${++seq}`;
      r.handleEvent(toolUseEvent(STATUS, { status }, s));
      r.handleEvent(result(s, { ok: true }));
      return api;
    },
    cands(extra = {}) {
      // `joinDraftNotes: true` is what the Feed really draws (JOIN_DRAFT_NOTES); a case passes `false` to see the unjoined shape.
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

describe("the Feed as shipped joins a note and its draft into one card (variant T is on)", () => {
  it("is on in the product: no override is needed to join", () => {
    const c = chat().note("answer", 4).draft("dr1", 4).done();
    const { feed } = c.topics({ joinDraftNotes: undefined });
    expect(feed.map((x) => x.key)).toEqual(["draft:dr1"]);
  });

  it("the switch off still gives two cards, whichever came first", () => {
    for (const c of [chat().note("answer", 4).draft("dr1", 4).done(), chat().draft("dr1", 4).note("answer", 4).done()]) {
      const off = { joinDraftNotes: false };
      expect(NOTE(c.cands(off)).joinsDraft).toBeUndefined();
      expect(c.topics(off).feed.map((x) => x.key).sort()).toEqual(["draft:dr1", "own:answer"]);
    }
  });
});

describe("a note and a draft of the same turn are one card (the join itself, switched on)", () => {
  it("folds the note into the draft's card as its one joined note, the draft leading", () => {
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

// Joe, 2026-12-27: "why is this 2 separated cards". The main chat wrote a draft to Dane, filed a todo, then sent a report
// whose `your_move` was "send Dane the draft", all in turn 119, ending on a "working" status. A report that lists a move of
// Joe's was `needsJoe`, and that kept it out of the join. It is plain news now (Joe, 2026-12-30: a report is never a Needs you
// row), so the draft is the one card that waits on him and the report is its Note tab.
describe("a report that still lists a move of Joe's joins its draft too", () => {
  const waiting = (c) => c
    .draft("dr1", 119)
    .tool("mcp__cc_conductor__file_todo", { title: "Review the repo" })
    .note("report", 119, { verdict: "Waiting on Dane's invite", text: "Draft to Dane is in Drafts.", your_move: ["Send Dane the draft; tell Claude when he has added SirBepy"] })
    .done("working");
  const copiedStore = { drafts: [{ id: "dr1", topic: "Reply to Tena", brief: "", receipts: [], variants: [{ recipient: "Tena", handle_n: 1, versions: [{ n: 1, author: "ai", body: "Hi Tena", note: "", at: "x" }], current: 1, sent: true }], state: "copied", origin_session_id: "main", origin_label: "x", turn: 119, created_at: "2026-12-18T00:00:00Z", updated_at: "2026-12-18T00:00:00Z", seen_by_origin: true }], ids: ["dr1"], sessionId: "main" };

  it("is one card, the draft leading and still waiting on Joe", () => {
    const c = waiting(chat());
    const note = NOTE(c.cands());
    expect(note.needsJoe, "a report is never a Needs you row").toBeFalsy();
    expect(note.kind, "the fixture is a report that lists a move of Joe's").toBe("report");
    expect(note.joinsDraft).toBe("dr1");
    const { feed } = c.topics({ joinDraftNotes: undefined });
    expect(feed.map((x) => x.key)).toEqual(["draft:dr1"]);
    expect(feed[0].head.kind, "the newer report never displaces the draft").toBe("draft");
    expect(feed[0].needsJoe).toBe(true);
  });

  it("clears with its draft: a copied draft takes the report's note with it, since the report no longer waits on Joe", () => {
    const { feed, history } = waiting(chat()).topics({ draftStore: copiedStore });
    expect(feed).toHaveLength(0);
    expect(history).toHaveLength(1);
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

// A sub's answer is a stored card of this chat's log (`CardEntry`), not a row of this transcript; the daemon stamps its `turn`
// and the sub's draft carries the same one (`MessageDraft.turn`, `origin_session_id` = the sub).
describe("a sub's answer and the draft that sub wrote in the same turn are one card", () => {
  const T0 = Date.parse("2026-12-18T00:00:00Z");
  const answer = (extra = {}) => ({ id: "answer-1", ts: T0 + 60_000, parent_id: "main", kind: "answer", sub_id: "sub-1", sub_name: "worker", verdict: "Draft ready", text: "The reply for Tena is ready.", turn: 4, ...extra });
  const draft = (extra = {}) => ({ id: "dr9", topic: "Reply to Tena", brief: "", receipts: [], variants: [{ recipient: "Tena", handle_n: 1, versions: [{ n: 1, author: "ai", body: "Hi Tena", note: "", at: "x" }], current: 1, sent: false }], state: "needs_you", origin_session_id: "sub-1", origin_label: "worker", origin_main_session_id: "main", turn: 4, created_at: "2026-12-18T00:00:00Z", updated_at: "2026-12-18T00:00:00Z", seen_by_origin: true, ...extra });
  const feed = (card, d, extra = {}) => {
    const c = chat();
    if (card) c.r.subCardPool.push(card);
    const draftStore = { drafts: d ? [d] : [], ids: [], sessionId: "main" };
    return { c, ...c.topics({ draftStore, now: T0 + 120_000, ...extra }), cands: c.cands({ draftStore, now: T0 + 120_000, ...extra }) };
  };

  it("folds the sub's answer into the draft's card, the draft leading", () => {
    const { feed: f, cands } = feed(answer(), draft());
    expect(cands.find((x) => x.kind === "answer").joinsDraft).toBe("dr9");
    expect(f.map((x) => x.key)).toEqual(["draft:dr9"]);
    expect(f[0].head.kind).toBe("draft");
    expect(f[0].members).toHaveLength(2);
  });

  it("keeps two cards when the turn numbers differ, the sub differs, or the draft carries no turn", () => {
    for (const [card, d] of [[answer({ turn: 3 }), draft()], [answer({ sub_id: "sub-2" }), draft()], [answer(), draft({ turn: undefined })]]) {
      const { feed: f, cands } = feed(card, d);
      expect(cands.find((x) => x.kind === "answer").joinsDraft).toBeUndefined();
      expect(f).toHaveLength(2);
      expect(f.map((x) => x.key)).toContain("draft:dr9");
    }
  });

  // A finish card ("Yes, reply; draft ready") has no turn: the daemon stamps one on a sub's send_message cards only (Joe, 2026-12-30).
  it("folds a finish card without a turn into the draft its sub wrote just before it", () => {
    const { feed: f, cands } = feed(answer({ turn: undefined, kind: "finish", id: "finish-1", question: "Reply to Tena?" }), draft());
    expect(cands.find((x) => x.kind === "answer").joinsDraft).toBe("dr9");
    expect(f.map((x) => x.key)).toEqual(["draft:dr9"]);
    expect(f[0].members).toHaveLength(2);
  });

  it("keeps a turnless finish card apart from another sub's draft, a draft written after it, and one from long before", () => {
    const finish = (extra = {}) => answer({ turn: undefined, kind: "finish", id: "finish-1", question: "Reply to Tena?", ...extra });
    for (const [card, d] of [
      [finish({ sub_id: "sub-2" }), draft()],
      [finish({ ts: T0 - 10 * 60_000 }), draft()],
      [finish({ ts: T0 + 3 * 3_600_000 }), draft()],
    ]) {
      const { feed: f, cands } = feed(card, d, { now: T0 + 4 * 3_600_000 });
      expect(cands.find((x) => x.kind === "answer").joinsDraft).toBeUndefined();
      expect(f).toHaveLength(2);
    }
  });

  it("a later round's finish never stacks on the draft an earlier finish of that sub already announced", () => {
    const f1 = answer({ turn: undefined, kind: "finish", id: "finish-1", question: "Reply to Tena?" });
    const f2 = answer({ turn: undefined, kind: "finish", id: "finish-2", question: "Reply again?", ts: T0 + 600_000 });
    const c = chat();
    c.r.subCardPool.push(f1, f2);
    const draftStore = { drafts: [draft()], ids: [], sessionId: "main" };
    const joined = c.cands({ draftStore, now: T0 + 700_000 }).filter((x) => x.joinsDraft);
    expect(joined.map((x) => x.key)).toEqual(["finish-1"]);
  });

  it("a turn number a sub's daemon reused after a restart never joins a draft written long before", () => {
    const { cands } = feed(answer({ ts: T0 + 3 * 3_600_000 }), draft(), { now: T0 + 4 * 3_600_000 });
    expect(cands.find((x) => x.kind === "answer").joinsDraft).toBeUndefined();
  });

  it("the answer leaves with its draft: a copied draft takes the card to History whole", () => {
    const sent = draft({ state: "copied", variants: [{ ...draft().variants[0], sent: true }] });
    const { feed: f, history } = feed(answer(), sent);
    expect(f).toHaveLength(0);
    expect(history.map((x) => x.key)).toEqual(["draft:dr9"]);
  });

  it("a held reply (still in a question card) never hides behind a draft", () => {
    const { cands } = feed(answer({ in_card: "q1" }), draft());
    expect(cands.find((x) => x.kind === "answer").joinsDraft).toBeUndefined();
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

describe("the card's markup: Draft and Note tabs", () => {
  const ctx = (extra = {}) => ({ open: new Set(), ctx: new Map(), ctxOpen: new Set(), details: new Set(), previews: [], sessionId: "main", now: 0, inline: false, ...extra });
  /** The Feed's live draft row, drawn by the real rowHtml, parsed. */
  function drawn(c, extra = {}) {
    const d = deriveDashboard({ messages: c.r.messages, plans: c.r.dashPlans, subCards: c.r.subCardPool, sessionId: "main" });
    const feed = [...d.left, ...d.right].find((z) => z.id === "feed").state;
    const row = drawnState(feed).live.find((x) => x.kind === "draft");
    const root = document.createElement("div");
    root.innerHTML = rowHtml(row, ctx(extra));
    return root;
  }
  const pressed = (root) => [...root.querySelectorAll(".fd-ctabs .fd-tab")].map((b) => `${b.textContent}:${b.getAttribute("aria-pressed")}`);

  it("a joined note draws a Draft tab (pressed) and a Note tab with an unread dot, the note in its own pane", () => {
    const root = drawn(chat().note("answer", 4).draft("dr1", 4).done());
    expect(pressed(root)).toEqual(["Draft:true", "Note:false"]);
    expect(root.querySelectorAll(".fd-ctab-dot")).toHaveLength(1);
    expect(root.querySelector(".fd-cnote").textContent).toContain("The draft for Tena is ready.");
    expect(root.querySelector(".fd-row").hasAttribute("data-ctab")).toBe(false);
    // the fold this replaces is gone, and so is the earlier-from-this-turn count the note would repeat
    expect(root.querySelector(".fd-upd")).toBeNull();
    expect(root.querySelector(".fd-earlier")).toBeNull();
    // the draft keeps its own parts
    expect(root.querySelector(".fd-dr-text, .fd-dr-for, .fd-dr-acts")).not.toBeNull();
  });

  it("a same-turn report that lists a move of Joe's draws under the draft card's Note tab", () => {
    const c = chat().draft("dr1", 119).tool("mcp__cc_conductor__file_todo", { title: "Review the repo" })
      .note("report", 119, { verdict: "Waiting on Dane's invite", text: "Draft to Dane is in Drafts.", your_move: ["Send Dane the draft"] }).done("working");
    const root = drawn(c);
    expect(pressed(root)).toEqual(["Draft:true", "Note:false"]);
    expect(root.querySelector(".fd-cnote").textContent).toContain("Draft to Dane is in Drafts.");
  });

  it("the Note tab pressed is the card's state, and a note Joe opened has no dot", () => {
    const root = drawn(chat().note("answer", 4).draft("dr1", 4).done(), { noteTab: new Set(["draft:dr1"]), noteRead: new Set(["draft:dr1"]) });
    expect(pressed(root)).toEqual(["Draft:false", "Note:true"]);
    expect(root.querySelector(".fd-row").getAttribute("data-ctab")).toBe("note");
    expect(root.querySelectorAll(".fd-ctab-dot")).toHaveLength(0);
  });

  it("a draft with no same-turn note, and an old draft with no turn stamp, draw no tabs", () => {
    for (const c of [chat().draft("dr1", 4).done(), chat().note("answer", undefined).draft("dr1", undefined).done()]) {
      const root = drawn(c);
      expect(root.querySelector(".fd-ctabs")).toBeNull();
      expect(root.querySelector(".fd-cnote")).toBeNull();
    }
  });
});
