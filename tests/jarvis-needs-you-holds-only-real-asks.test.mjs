// @vitest-environment jsdom
// asserts: src/shared/chat/dashboard/dashboard-feed.ts
// asserts: src/shared/chat/dashboard/jarvis-feed.ts
// asserts: src/shared/chat/dashboard/topic-feed.ts

// Joe, 2026-12-30: "The needs you section needs to be changed because most of what I'm looking at right now doesn't need me ...
// cause fixed built but not pushed? How does that need me? Or built uncommitted, not pushed, or git chip redone on master ...
// Even some of these that do actually kind of need me, why not just ask [me on a card] the question?" The Jarvis Feed's Needs you
// section (`inAsks`) holds only an open question card or a real blocker: a sub's finish and a chat's own report, whatever "Your
// move" or "Not done" rows they list, are news. The rows below are the ones of his screenshot.

import { describe, it, expect, beforeEach } from "vitest";
import { userEvent, toolUseEvent } from "./helpers/chat-events.mjs";

const { ChatRenderer } = await import("../src/shared/chat/chat-renderer.ts");
const { resetTransportForTests } = await import("../src/shared/transport.ts");
const { subCardEvent } = await import("../src/shared/chat/subchat-cards.ts");
const { feedCandidates } = await import("../src/shared/chat/dashboard/dashboard-feed.ts");
const { projectFeedCandidates, askCandidate } = await import("../src/shared/chat/dashboard/jarvis-feed.ts");
const { topicFeedState } = await import("../src/shared/chat/dashboard/topic-feed.ts");

beforeEach(() => {
  document.body.innerHTML = "";
  globalThis.window.__TAURI__ = undefined;
  resetTransportForTests();
});

const T0 = 1796040697134;
const NOW = T0 + 3_600_000;
const JARVIS = "jarvis";
const NONE = { dismissed: new Set(), restored: new Set() };
const finish = (id, over) => ({
  id, ts: T0, parent_id: "main", kind: "finish", sub_id: `sub-${id}`, sub_name: `job-${id}`, round: 1, model: "opus", effort: "high",
  tone: "neutral", text: "Done.", points: [], done: ["a"], not_done: [], waiting_on: [], your_move: [], facts: { merged: true, uncommitted: 0 }, ...over,
});
const ok = (id) => ({ type: "tool_result", tool_use_id: id, output: { type: "text", text: "{\"ok\":true}" }, is_error: false, timestamp: 0 });

/** A project's own Feed rows, derived as its main chat derives them, from the screenshot's finishes and reports. */
function projectRows(cards, reports = []) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const r = new ChatRenderer(container);
  r.handleEvent(userEvent("go"));
  for (const c of cards) r.handleEvent(subCardEvent(c));
  for (const rep of reports) {
    r.handleEvent(toolUseEvent("mcp__cc_conductor__send_message", { kind: "report", ...rep }, rep.id, T0));
    r.handleEvent(ok(rep.id));
    r.handleEvent(toolUseEvent("mcp__cc_conductor__report_turn_status", { status: "done" }, `st-${rep.id}`, T0 + 1));
    r.handleEvent(ok(`st-${rep.id}`));
  }
  const input = { messages: r.messages, plans: r.dashPlans, subCards: r.subCardPool, subs: [], now: NOW, sessionId: "main" };
  const lastJoe = r.messages.map((m) => m.kind === "user").lastIndexOf(true);
  return feedCandidates({ input, lastJoe });
}

const asksOf = (rows, asks = []) => {
  const feed = { chatId: "main", cwd: "C:/p", name: "proj", machineId: null, openId: "main", rows };
  return topicFeedState([...projectFeedCandidates([feed], JARVIS), ...asks], { ...NONE, asksFirst: true }).live.filter((r) => r.inAsks);
};

describe("the Jarvis Feed's Needs you section", () => {
  const SHOT = [
    finish("cause", { verdict: "Cause fixed, built, not pushed", text: "Commit e8176e0 in hubbub only.", not_done: ["Game repos untouched", "Not pushed"], your_move: ["Push when ready"] }),
    finish("back", { verdict: "Built and committed, not pushed", text: "Tests added.", not_done: ["Not pushed"] }),
    finish("chip", { verdict: "Git chip redone, on master", text: "Your pick A is built.", tone: "good", your_move: ["Look at it after the release"] }),
    finish("todos", { verdict: "All 3 todos done, committed", text: "3 specs fail, likely pre-existing.", not_done: ["Two specs red on HEAD"], facts: { merged: true, uncommitted: 0, test: { state: "failed" } } }),
    finish("tap", { verdict: "Tap Race removed for good", text: "Committed 3358716.", your_move: ["Archive the repo"] }),
    finish("unmerged", { verdict: "Built, not merged", text: "The merge did not land.", your_move: ["Resolve the conflict"], facts: { merged: false } }),
  ];
  const REPORTS = [
    { id: "r1", verdict: "Ported, PDF copy to Desktop denied", text: "Stamped icons look is in cv/build_cv.py.", your_move: ["Copy cv/out/cv-dark.pdf to Desktop"], not_done: ["Desktop PDF not replaced"] },
    { id: "r2", verdict: "Landing fixes under way", text: "Claude sent your landing-page feedback to the sub.", your_move: ["Say good to push the site"] },
  ];

  it("holds none of the finishes or reports of the screenshot", () => {
    expect(asksOf(projectRows(SHOT, REPORTS)).map((r) => r.verdict)).toEqual([]);
  });

  it("still holds a sub's blocker on Joe, its only-you-can-do card and an open question", () => {
    const stuck = finish("stuck", { kind: "blocker", tone: "bad", verdict: "Stuck on auth", text: "Needs a token.", waiting_on: ["Joe"] });
    const doThis = finish("paste", { kind: "do_this", verdict: "Paste the key", text: "In settings." });
    const question = askCandidate({ id: "q1", chatId: "main", kind: "question", cwd: "C:/p", projectName: "proj", machineId: null, openId: "main", sourceId: "p1", title: "Which layout?", text: "A or B", at: T0, rank: 1 });
    const held = asksOf(projectRows([...SHOT, stuck, doThis], REPORTS), [question]).map((r) => r.verdict).sort();
    expect(held).toEqual(["Paste the key", "Stuck on auth", "Which layout?"]);
  });

  it("keeps the trouble finishes in the Feed as plain rows, never under Needs you", () => {
    const rows = topicFeedState(projectFeedCandidates([{ chatId: "main", cwd: "C:/p", name: "proj", machineId: null, openId: "main", rows: projectRows(SHOT, []) }], JARVIS), { ...NONE, asksFirst: true }).live;
    expect(rows.map((r) => r.verdict).sort()).toEqual(["All 3 todos done, committed", "Built, not merged"]);
    expect(rows.every((r) => !r.inAsks && r.topicKind === "loose")).toBe(true);
  });
});
