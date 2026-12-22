// @vitest-environment jsdom
// asserts: src/shared/chat/dashboard/feed-contract.ts
// asserts: src/shared/chat/dashboard/dashboard-feed.ts
// asserts: src/shared/chat/dashboard/topic-model.ts

// The Feed contract (pc-2006): sixteen kinds (finish_notes and report added with the Feed kind icons), eight locked to the Feed. One named case per kind: classify maps a sample to it,
// its default placement, each choice Joe may make, and that a locked kind ignores a stored History or Hidden. Then the two bugs
// the contract fixed: a report cleared by Joe answering some OTHER card (B3), and a do_this dropped while an older question was
// open (B4).

import { describe, it, expect, beforeEach } from "vitest";
import { userEvent, toolUseEvent } from "./helpers/chat-events.mjs";

const { classify, placement, applyPlacement, LOCKED, FEED_KINDS, choicesOf, FINISH_CLEAN } = await import("../src/shared/chat/dashboard/feed-contract.ts");
const { asksJoe, breaksMute } = await import("../src/shared/chat/dashboard/topic-model.ts");
const { ChatRenderer } = await import("../src/shared/chat/chat-renderer.ts");
const { resetTransportForTests } = await import("../src/shared/transport.ts");
const { deriveDashboard } = await import("../src/shared/chat/dashboard/dashboard-model.ts");
const { drawnState } = await import("../src/shared/chat/dashboard/topic-feed.ts");

const row = (kind, tone, extra = {}) => ({ kind, tone, ...extra });

// kind: [a sample that classifies to it, its default placement]
const SAMPLES = {
  question: [row("other", "primary", { asks: true }), "feed"],
  answer: [row("answer", "primary"), "feed"],
  do_this: [row("do_this", "warning"), "feed"],
  draft: [row("draft", "primary"), "feed"],
  reminder: [row("other", "primary", { topicKind: "reminder" }), "feed"],
  problem: [row("blocker", "danger"), "feed"],
  release_failed: [row("other", "danger", { feedKind: "release_failed" }), "feed"],
  app_problem: [row("other", "danger", { feedKind: "app_problem" }), "feed"],
  sub_clean: [row("other", "border", { cleared: FINISH_CLEAN }), "history"],
  release_shipped: [row("other", "success", { feedKind: "release_shipped" }), "feed"],
  finish_notes: [row("other", "border", { feedKind: "finish_notes" }), "history"],
  report: [row("report", "success"), "feed"],
  update: [row("other", "primary"), "history"],
  page: [row("preview", "primary"), "feed"],
  self_fixed: [row("other", "border", { feedKind: "self_fixed" }), "history"],
  voice_filed: [row("other", "primary", { feedKind: "voice_filed" }), "history"],
};

describe("the sixteen kinds", () => {
  it("are the sixteen in the table, eight of them locked", () => {
    expect([...FEED_KINDS].sort()).toEqual(Object.keys(SAMPLES).sort());
    expect(FEED_KINDS).toHaveLength(16);
    expect([...LOCKED].sort()).toEqual(["answer", "app_problem", "do_this", "draft", "problem", "question", "release_failed", "reminder"]);
  });

  for (const kind of Object.keys(SAMPLES)) {
    it(`${kind}: is told from its sample, defaults, takes its choices, and a locked one ignores History and Hidden`, () => {
      const [sample, fallback] = SAMPLES[kind];
      expect(classify(sample)).toBe(kind);
      expect(placement(kind)).toBe(fallback);
      expect(placement(kind, {})).toBe(fallback);
      expect(placement(kind, { [kind]: "nonsense" })).toBe(fallback);
      for (const choice of ["feed", "history", "hidden"]) {
        const got = placement(kind, { [kind]: choice });
        if (LOCKED.has(kind)) expect(got).toBe("feed");
        else if (choicesOf(kind).includes(choice)) expect(got).toBe(choice);
        else expect(got).toBe(fallback);
      }
      // A locked kind waits on an act of Joe's (it brings a closed card back and never fades), except an answer and a
      // reminder, which only inform him; a quiet kind never does.
      expect(asksJoe(sample)).toBe(LOCKED.has(kind) && kind !== "answer" && kind !== "reminder");
    });
  }

  it("keep a clean sub finish out of the Feed whatever is stored, and a waiting blocker quiet", () => {
    expect(placement("sub_clean", { sub_clean: "feed" })).toBe("history");
    expect(classify(row("blocker", "border"))).toBe("update");
    expect(asksJoe(row("blocker", "border"))).toBe(false);
    expect(classify(row("report", "success", { needsJoe: true }))).toBe("problem");
  });

  it("keep a blocker waiting on a sub or ticket in the Feed until Joe picks a place for updates", () => {
    const cand = (extra = {}) => ({ ...row("blocker", "border"), cleared: null, ...extra });
    const live = (c, ...maps) => applyPlacement([c], ...maps).map((r) => r.cleared);
    expect(live(cand(), {})).toEqual([null]);
    expect(live(cand(), { update: "history" })).toEqual(["Set to History"]);
    expect(live(cand(), { update: "history" }, { update: "feed" })).toEqual([null]);
    expect(applyPlacement([cand()], { update: "hidden" })).toEqual([]);
    // A plain note is still History's by default.
    expect(live({ ...row("other", "primary"), cleared: null }, {})).toEqual(["Set to History"]);
  });

  it("break a mute for a question and a problem only", () => {
    expect(breaksMute(row("other", "primary", { asks: true }))).toBe(true);
    expect(breaksMute(row("blocker", "danger"))).toBe(true);
    expect(breaksMute(row("do_this", "warning"))).toBe(false);
    expect(breaksMute(row("draft", "primary"))).toBe(false);
    expect(breaksMute(row("blocker", "border"))).toBe(false);
  });

  it("break a mute for a failed release and an app problem too (found by the invariant test: a muted topic hid them)", () => {
    expect(breaksMute(row("other", "danger", { feedKind: "release_failed" }))).toBe(true);
    expect(breaksMute(row("other", "danger", { feedKind: "app_problem" }))).toBe(true);
  });
});

// ---- the two bugs -------------------------------------------------------------------------------------------------------

const ASK = "mcp__cc_conductor__ask_user_question";
const SEND = "mcp__cc_conductor__send_message";
const STATUS = "mcp__cc_conductor__report_turn_status";
const ok = (id, text = "{\"ok\":true}") => ({ type: "tool_result", tool_use_id: id, output: { type: "text", text }, is_error: false, timestamp: 0 });

beforeEach(() => {
  document.body.innerHTML = "";
  globalThis.window.__TAURI__ = undefined;
  resetTransportForTests();
});

function renderer() {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const r = new ChatRenderer(container);
  r.handleEvent(userEvent("go", 1796040697000));
  return r;
}

function send(r, kind, id, input = {}) {
  r.handleEvent(toolUseEvent(SEND, { kind, verdict: "V", text: "Plain words.", ...input }, id, 1796040697134));
  r.handleEvent(ok(id));
  r.handleEvent(toolUseEvent(STATUS, { status: "done" }, `st-${id}`, 1796040697135));
  r.handleEvent(ok(`st-${id}`));
}

const liveKeys = (r) => {
  const zones = deriveDashboard({ messages: r.messages, plans: r.dashPlans, subCards: r.subCardPool, now: 1796040697134 + 60_000 });
  const zone = [...zones.left, ...zones.right].find((z) => z.id === "feed");
  const f = zone ? drawnState(zone.state) : null;
  return (f ? f.live : []).flatMap((x) => x.memberKeys ?? [x.key]);
};

describe("B3: a report is cleared by Joe typing after it, never by answering another card", () => {
  it("stays a live row when Joe only answered a question card after it", () => {
    const r = renderer();
    send(r, "report", "r1");
    r.handleEvent(toolUseEvent(ASK, { questions: [{ question: "Retry?" }] }, "q1", 1796040697200));
    r.handleEvent(userEvent("<auq-answer id=\"q1\"/>User answered the question(s):\nQ: Retry?\nA: A", 1796040697300));
    expect(r.messages.some((m) => m.kind === "question" && m.text !== undefined)).toBe(true);
    expect(liveKeys(r)).toContain("r1");
  });

  it("is cleared once Joe types after it", () => {
    const r = renderer();
    send(r, "report", "r1");
    r.handleEvent(userEvent("thanks", 1796040697500));
    expect(liveKeys(r)).not.toContain("r1");
  });
});

describe("B4: a do_this is never dropped while an older question is open", () => {
  it("is a live row beside the open question card", () => {
    const r = renderer();
    r.handleEvent(toolUseEvent(ASK, { questions: [{ question: "Merge?" }] }, "q1", 1796040697050));
    expect(r.messages.some((m) => m.kind === "question" && m.text === undefined)).toBe(true);
    send(r, "do_this", "d1", { text: "Open the app and look at it." });
    expect(liveKeys(r)).toContain("d1");
  });
});
