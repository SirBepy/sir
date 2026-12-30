// @vitest-environment jsdom
// asserts: src/shared/chat/dashboard/topic-keys.ts, src/shared/chat/dashboard/topic-model.ts, src/shared/chat/dashboard/dashboard-feed.ts, src/shared/chat/dashboard/phone-counts.ts

// One card per job: a job's sub finishes and the chat's own report of the same ticket are ONE topic card, a sub's newer
// finish replaces its older one, a report that only restates what the Plan card shows is History's, and the marks an
// older build stored under a sub's id or the chat's own kind still hold. Fixtures are real transcripts through ChatRenderer.

import { describe, it, expect, beforeEach } from "vitest";
import { userEvent, toolUseEvent } from "./helpers/chat-events.mjs";

const { ChatRenderer } = await import("../src/shared/chat/chat-renderer.ts");
const { resetTransportForTests } = await import("../src/shared/transport.ts");
const { deriveDashboard, feedCandidates } = await import("../src/shared/chat/dashboard/dashboard-model.ts");
const { subCardEvent } = await import("../src/shared/chat/subchat-cards.ts");
const { buildTopics } = await import("../src/shared/chat/dashboard/topic-model.ts");
const { topicKeyOf, legacyTopicKeyOf, ticketIdIn } = await import("../src/shared/chat/dashboard/topic-keys.ts");
const { FINISH_CLEAN } = await import("../src/shared/chat/dashboard/dashboard-feed.ts");

beforeEach(() => {
  document.body.innerHTML = "";
  globalThis.window.__TAURI__ = undefined;
  resetTransportForTests();
});

const SEND = "mcp__cc_conductor__send_message";
const STATUS = "mcp__cc_conductor__report_turn_status";
let seq = 0;
const ok = (id) => ({ type: "tool_result", tool_use_id: id, output: { type: "text", text: "{\"ok\":true}" }, is_error: false, timestamp: 0 });
const T0 = 1_700_000_000_000;

const finishCard = (id, sub, name, over = {}) => ({
  id, ts: T0 + (++seq) * 1000, parent_id: "main", kind: "finish", sub_id: sub, sub_name: name, round: 1,
  model: "opus", effort: "high", verdict: "Built, not pushed", tone: "good", text: "Done.",
  points: [], done: ["a"], not_done: [], waiting_on: [], your_move: [], ...over,
});

function chat() {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const r = new ChatRenderer(container);
  r.handleEvent(userEvent("go"));
  const api = {
    r,
    sub(card) { r.handleEvent(subCardEvent(card)); return api; },
    report(input, id = `r${++seq}`) {
      r.handleEvent(toolUseEvent(SEND, { kind: "report", ...input }, id));
      r.handleEvent(ok(id));
      const s = `s${++seq}`;
      r.handleEvent(toolUseEvent(STATUS, { status: "done" }, s));
      r.handleEvent(ok(s));
      return api;
    },
    ctx(extra = {}) {
      const input = { messages: r.messages, plans: r.dashPlans, subCards: r.subCardPool, ...extra };
      return { input, lastJoe: r.messages.map((m) => m.kind === "user").lastIndexOf(true) };
    },
    cands(extra) { return feedCandidates(api.ctx(extra)); },
    topics(marks, extra) { return buildTopics(api.cands(extra), marks); },
    feed(extra) {
      const z = deriveDashboard({ messages: r.messages, plans: r.dashPlans, subCards: r.subCardPool, ...extra });
      const hit = [...z.left, ...z.right].find((x) => x.id === "feed");
      return hit ? hit.state : null;
    },
  };
  return api;
}

const subItem = (id, name, kind = "finished") => ({ id, name, kind, closing: false, model: "m", effort: "high", progress: "", startedAt: null, finishedAt: T0, ring: { kind: "none" } });
const NO_MARKS = { dismissed: new Set(), restored: new Set() };

describe("the job a row belongs to", () => {
  it("reads one ticket or todo id from a text, and none when it names several or none", () => {
    expect(ticketIdIn("Fix sc-57021 now")).toBe("sc-57021");
    expect(ticketIdIn("do pc-1969 (see pc-1969)")).toBe("pc-1969");
    expect(ticketIdIn("sc-57021 and sc-57057")).toBeNull();
    // A word and a number is no ticket: a sub's feature name and an encoding must not fold anything.
    expect(ticketIdIn("batch2-look-1969-rodge UTF-8")).toBeNull();
  });

  it("keys a sub by the ticket in its name, else by the words before a colon, else by its own id", () => {
    const row = (id, name) => ({ key: `k-${id}`, kind: "report", writer: { id, name, own: false } });
    expect(topicKeyOf(row("a1", "sc-57021 filed and fixed"))).toBe("ticket:sc-57021");
    expect(topicKeyOf(row("a2", "Do todo pc-1969"))).toBe("ticket:pc-1969");
    expect(topicKeyOf(row("a3", "Feed cards: sub icon"))).toBe("job:feed-cards");
    expect(topicKeyOf(row("a4", "feed-auto-merge-design"))).toBe("sub:a4");
    // The key an older build stored marks under never reads the job.
    expect(legacyTopicKeyOf(row("a1", "sc-57021 filed and fixed"))).toBe("sub:a1");
  });

  it("keys the chat's own report by the one ticket it names, and every other own row by its kind as before", () => {
    const own = { id: null, name: "this chat", own: true };
    expect(topicKeyOf({ key: "r1", kind: "report", writer: own, verdict: "sc-57021 fixed", text: "" })).toBe("ticket:sc-57021");
    expect(topicKeyOf({ key: "r2", kind: "report", writer: own, verdict: "Two tickets", text: "sc-57021 and sc-57057" })).toBe("own:report");
    expect(topicKeyOf({ key: "b1", kind: "blocker", writer: own, verdict: "sc-57021 stuck", text: "" })).toBe("own:blocker");
  });
});

describe("a job is one card", () => {
  it("folds two subs of one ticket and the chat's report of it into one card, newest on top", () => {
    const c = chat();
    c.sub(finishCard("f1", "sub-a", "sc-57021 filed", { your_move: ["Look"], facts: { merged: false } }));
    c.sub(finishCard("f2", "sub-b", "sc-57021 fixed", { your_move: ["Check it"], facts: { uncommitted: 1 } }));
    c.report({ verdict: "sc-57021 committed", text: "Committed on a branch.", not_done: ["Push"] });
    const { feed } = c.topics(NO_MARKS);
    expect(feed.map((x) => x.key)).toEqual(["ticket:sc-57021"]);
    expect(feed[0].members.length).toBe(3);
  });

  it("keeps two different tickets as two cards", () => {
    const c = chat();
    c.sub(finishCard("f1", "sub-a", "sc-57021 fixed", { your_move: ["Look"], facts: { merged: false } }));
    c.sub(finishCard("f2", "sub-b", "sc-57057 fixed", { your_move: ["Look"], facts: { merged: false } }));
    expect(c.topics(NO_MARKS).feed.map((x) => x.key).sort()).toEqual(["ticket:sc-57021", "ticket:sc-57057"]);
  });
});

describe("a sub's newer finish replaces its older one", () => {
  it("clears an older red finish that names a move of Joe's once the same sub finishes again", () => {
    const c = chat();
    c.sub(finishCard("red", "sub-a", "job-a", { your_move: ["Resolve the conflict"], facts: { merged: false } }));
    expect(c.cands().find((x) => x.key === "red").cleared).toBeNull();
    c.sub(finishCard("clean", "sub-a", "job-a", { verdict: "Landed", facts: { merged: true, uncommitted: 0 }, your_move: ["x"] }));
    expect(c.cands().find((x) => x.key === "red").cleared).toBe("Replaced");
    const { feed, history } = c.topics(NO_MARKS);
    expect(feed.flatMap((x) => x.members.map((m) => m.key))).not.toContain("red");
    expect(history.flatMap((x) => x.rows.map((m) => m.key))).toContain("red");
  });

  it("leaves a finish of another sub standing", () => {
    const c = chat();
    c.sub(finishCard("red", "sub-a", "job-a", { your_move: ["Resolve it"], facts: { merged: false } }));
    c.sub(finishCard("other", "sub-b", "job-b", { verdict: "Landed", not_done: ["x"] }));
    expect(c.cands().find((x) => x.key === "red").cleared).toBeNull();
  });
});

describe("a report that only restates the Plan card", () => {
  const plain = { verdict: "sc-57021 fixed", text: "Fixed and merged." };
  const reportOf = (c, extra) => c.cands(extra).find((x) => x.kind === "report");

  it("goes to History when the one sub of that ticket has finished", () => {
    const c = chat().report(plain);
    const subs = [subItem("sub-a", "sc-57021 fixed")];
    expect(reportOf(c, { subs }).cleared).toBe(FINISH_CLEAN);
    expect(c.feed({ subs }).cards.live).toEqual([]);
  });

  it("stays a card while a sub of that ticket still works, or when no sub of it is known", () => {
    const c = chat().report(plain);
    expect(reportOf(c, { subs: [subItem("sub-a", "sc-57021 fixed", "working")] }).cleared).toBeNull();
    expect(reportOf(c, { subs: [] }).cleared).toBeNull();
  });

  it("stays a card when it lands in a client's branch, asks something of Joe or leaves work", () => {
    const subs = [subItem("sub-a", "sc-57021 fixed")];
    for (const input of [
      { verdict: "sc-57021 pushed", text: "Pushed to develop." },
      { verdict: "sc-57021 fixed", text: "Both to Testing." },
      { verdict: "sc-57021 fixed", text: "Done.", your_move: ["Open the page"] },
      { verdict: "sc-57021 fixed", text: "Done.", not_done: ["The phone check"] },
    ]) {
      expect(reportOf(chat().report(input), { subs }).cleared).toBeNull();
    }
  });
});

describe("marks stored before cards folded by job", () => {
  const oldFinish = (c) => c.sub(finishCard("old", "sub-a", "sc-57021 fixed", { your_move: ["Look"], facts: { merged: false } }));

  it("keeps hiding what a mark under the sub's own id hid, and shows the same job's newer ask", () => {
    const c = chat();
    oldFinish(c);
    const at = c.cands().find((x) => x.key === "old").at;
    const marks = { ...NO_MARKS, gone: { "sub:sub-a": { reason: "dismissed", at: at + 1 } } };
    expect(c.topics(marks).feed).toEqual([]);
    const hist = c.topics(marks).history;
    expect(hist.map((x) => x.key)).toEqual(["ticket:sc-57021"]);
    expect(hist[0].reason).toBe("Dismissed");
    // A later finish never reopens it (it waits on nobody), but a blocker of the job on Joe is a change he must see.
    c.sub(finishCard("newer", "sub-a", "sc-57021 fixed", { your_move: ["Look again"], facts: { merged: false } }));
    expect(c.topics(marks).feed).toEqual([]);
    c.sub(finishCard("stuck", "sub-a", "sc-57021 fixed", { kind: "blocker", tone: "bad", verdict: "Stuck", text: "Needs a call.", waiting_on: ["Joe"] }));
    expect(c.topics(marks).feed.flatMap((x) => x.members.map((m) => m.key))).toEqual(["stuck"]);
  });

  it("keeps a per-message dismissal hiding the row it hid", () => {
    const c = chat();
    oldFinish(c);
    expect(c.topics({ dismissed: new Set(["old"]), restored: new Set() }).feed).toEqual([]);
  });

  it("honours an old pin and an old mute stored under the sub's id", () => {
    const c = chat();
    oldFinish(c);
    expect(c.topics({ ...NO_MARKS, pinned: { "sub:sub-a": 1 } }).feed[0].pinned).toBe(true);
    expect(c.topics({ ...NO_MARKS, muted: { "sub:sub-a": 1 } }).feed).toEqual([]);
  });

  it("keeps an old Clear all of the chat's own reports holding a report now keyed by its ticket, and no other kind's", () => {
    const c = chat().report({ verdict: "sc-57021 fixed", text: "Fixed." });
    const at = c.cands().find((x) => x.kind === "report").at;
    const cleared = (kind) => ({ ...NO_MARKS, gone: { [`own:${kind}`]: { reason: "cleared_all", at: at + 5, batch: "b1" } } });
    expect(c.topics(cleared("report")).feed).toEqual([]);
    expect(c.topics(cleared("blocker")).feed.map((x) => x.key)).toEqual(["ticket:sc-57021"]);
  });
});

describe("the phone's Needs you number", () => {
  it("counts a job's rows once, as the one card they are", async () => {
    const { waitsOnJoe } = await import("../src/shared/chat/dashboard/phone-counts.ts");
    const c = chat();
    // Only a blocker or a do_this waits on Joe: a finish, even one with trouble in its facts, is not counted.
    const stuck = { kind: "blocker", tone: "bad", verdict: "Stuck", text: "Needs a call.", waiting_on: ["Joe"] };
    c.sub(finishCard("f1", "sub-a", "sc-57021 filed", stuck));
    c.sub(finishCard("f2", "sub-b", "sc-57021 fixed", stuck));
    c.sub(finishCard("f3", "sub-c", "sc-57057 copy", stuck));
    c.sub(finishCard("f4", "sub-d", "sc-57099 built", { your_move: ["Look"], facts: { merged: false } }));
    const input = { messages: c.r.messages, plans: c.r.dashPlans, subCards: c.r.subCardPool };
    expect(waitsOnJoe(deriveDashboard(input), input)).toBe(2);
  });
});
