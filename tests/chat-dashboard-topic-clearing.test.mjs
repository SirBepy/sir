// @vitest-environment jsdom
// asserts: src/shared/chat/dashboard/topic-clearing.ts, src/shared/chat/dashboard/topic-model.ts, src/shared/chat/dashboard/dashboard-model.ts, src/shared/chat/dashboard/topic-feed.ts, src/shared/chat/dashboard/feed-model.ts

// PLAN-topic-cards.md round 8, the rules under the clearing (frame q-clear.png): where a checklist's steps come
// from, a card whose every step is ticked is done, an opener waiting on subs clears when they finished, and the
// words History gives each way a card left. Real transcripts through ChatRenderer plus hand-built candidates.

import { describe, it, expect, beforeEach } from "vitest";
import { userEvent, toolUseEvent } from "./helpers/chat-events.mjs";

const { ChatRenderer } = await import("../src/shared/chat/chat-renderer.ts");
const { resetTransportForTests } = await import("../src/shared/transport.ts");
const { feedCandidates } = await import("../src/shared/chat/dashboard/dashboard-model.ts");
const { buildTopics } = await import("../src/shared/chat/dashboard/topic-model.ts");
const { topicFeedState } = await import("../src/shared/chat/dashboard/topic-feed.ts");
const {
  numberedSteps, stepsOfMessage, stepKey, cardSteps, allTicked, completesWith, textWithoutSteps, targetsDone, CLEAR_WORDS,
} = await import("../src/shared/chat/dashboard/topic-clearing.ts");

beforeEach(() => {
  document.body.innerHTML = "";
  globalThis.window.__TAURI__ = undefined;
  resetTransportForTests();
});

const SEND = "mcp__cc_conductor__send_message";
let seq = 0;
const ok = (id) => ({ type: "tool_result", tool_use_id: id, output: { type: "text", text: "{\"ok\":true}" }, is_error: false, timestamp: 0 });
const T0 = 1_700_000_000_000;

function chat() {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const r = new ChatRenderer(container);
  const api = {
    r,
    joe(text) { r.handleEvent(userEvent(text)); return api; },
    send(input, id = `f${++seq}`) { r.handleEvent(toolUseEvent(SEND, input, id)); r.handleEvent(ok(id)); return api; },
    cands(extra = {}) {
      const input = { messages: r.messages, plans: r.dashPlans, ...extra };
      const lastJoe = r.messages.map((m) => m.kind === "user").lastIndexOf(true);
      return feedCandidates({ input, lastJoe });
    },
  };
  return api;
}

let order = 0;
const cand = (key, kind, extra = {}) => ({
  key, kind, tone: kind === "blocker" ? "danger" : kind === "do_this" ? "warning" : "primary", verdict: key, text: key, at: T0 + (++order) * 1000, order,
  writer: { id: null, name: "this chat", own: true }, live: false, turn: null, cleared: null, contextKey: null, ...extra,
});
const subItem = (id, name, kind, extra = {}) => ({ id, name, kind, closing: false, model: "m", effort: "high", progress: "", startedAt: null, finishedAt: null, ring: { kind: "none" }, ...extra });

describe("where the steps come from", () => {
  it("reads a numbered list of two or more as steps, and a bullet list or a lone number as none", () => {
    expect(numberedSteps("Do these:\n1. Paste the key\n2) Restart the app\n3. Check the tray")).toEqual(["Paste the key", "Restart the app", "Check the tray"]);
    expect(numberedSteps("1. only one")).toEqual([]);
    expect(numberedSteps("- a\n- b\n- c")).toEqual([]);
    expect(numberedSteps("no list at all")).toEqual([]);
  });

  it("prefers the rows a sender named when there are two or more, else falls back to the text's numbered list", () => {
    expect(stepsOfMessage("1. x\n2. y", ["Paste the key", "Press Save"])).toEqual(["Paste the key", "Press Save"]);
    expect(stepsOfMessage("1. x\n2. y", ["Only one move"])).toEqual(["x", "y"]);
    expect(stepsOfMessage("nothing", ["  ", ""])).toEqual([]);
  });

  it("keys a tick by the message and the step's place, so two cards never share a tick", () => {
    expect(stepKey("m1", 0)).toBe("m1#0");
    const a = cardSteps("m1", ["x", "y"], { "m1#0": 5 });
    const b = cardSteps("m2", ["x", "y"], { "m1#0": 5 });
    expect(a.map((s) => s.ticked)).toEqual([true, false]);
    expect(b.map((s) => s.ticked)).toEqual([false, false]);
    expect(cardSteps("m1", ["only"], {})).toBeNull();
    expect(cardSteps("m1", undefined, {})).toBeNull();
  });

  it("is done only when every step is ticked, and the tick that completes it is known beforehand", () => {
    const steps = cardSteps("m", ["a", "b", "c"], { "m#0": 1, "m#1": 1 });
    expect(allTicked(steps)).toBe(false);
    expect(completesWith(steps, "m#2")).toBe(true);
    expect(completesWith(steps, "m#0")).toBe(false);
    expect(allTicked(cardSteps("m", ["a", "b"], { "m#0": 1, "m#1": 1 }))).toBe(true);
    expect(allTicked(null)).toBe(false);
  });

  it("drops the lines that are the steps from the open text, and a heading left with nothing", () => {
    const text = "Two things for you.\n\n**Your move**\n- Paste the key\n- Press Save";
    expect(textWithoutSteps(text, ["Paste the key", "Press Save"])).toBe("Two things for you.");
    expect(textWithoutSteps("Why:\n1. one\n2. two\nAfter that it works.", ["one", "two"])).toBe("Why:\nAfter that it works.");
    expect(textWithoutSteps("keep me", undefined)).toBe("keep me");
  });
});

describe("an opener waiting on subs", () => {
  const T = T0 + 5_000;
  it("is done only when every sub it names finished after it was written", () => {
    const subs = [subItem("s1", "phone-ime", "finished", { finishedAt: T + 1 }), subItem("s2", "bug5-links", "working")];
    expect(targetsDone(["phone-ime"], subs, T)).toBe(true);
    expect(targetsDone(["phone-ime", "bug5-links"], subs, T)).toBe(false);
    // Case and a longer sentence around the name still name the sub.
    expect(targetsDone(["Waiting for PHONE-IME to finish"], subs, T)).toBe(true);
  });

  it("is never done by a target no sub answers to, an undated or earlier finish, a closing sub, or no subs", () => {
    expect(targetsDone(["a CI run"], [subItem("s1", "phone-ime", "finished", { finishedAt: T + 1 })], T)).toBe(false);
    expect(targetsDone(["phone-ime"], [subItem("s1", "phone-ime", "finished", { finishedAt: null })], T)).toBe(false);
    expect(targetsDone(["phone-ime"], [subItem("s1", "phone-ime", "finished", { finishedAt: T - 1 })], T)).toBe(false);
    expect(targetsDone(["phone-ime"], [subItem("s1", "phone-ime", "finished", { finishedAt: T + 1, closing: true })], T)).toBe(false);
    expect(targetsDone(["phone-ime"], [], T)).toBe(false);
    expect(targetsDone([], [subItem("s1", "phone-ime", "finished", { finishedAt: T + 1 })], T)).toBe(false);
    // The name must stand as a whole word: a sub called "tests" is not named by "contests".
    expect(targetsDone(["the contests run"], [subItem("s1", "tests", "finished", { finishedAt: T + 1 })], T)).toBe(false);
    expect(targetsDone(["the tests run"], [subItem("s1", "tests", "finished", { finishedAt: T + 1 })], T)).toBe(true);
    // A name too short to tell apart from a word never matches.
    expect(targetsDone(["the sub"], [subItem("s1", "sub", "finished", { finishedAt: T + 1 })], T)).toBe(false);
  });

  it("clears the chat's own waiting blocker in the derive once its subs finished, and keeps it while one still works", () => {
    const c = chat().joe("go").send({ kind: "blocker", verdict: "Waiting on the writer", text: "Cannot ship until it is in.", waiting_on: ["phone-ime"] });
    const at = c.r.messages.at(-1).ts ?? 0;
    // A waiting blocker is an `update`, History by default; the clearing is tested where Joe keeps updates in the Feed.
    const waiting = (subs) => c.cands({ subs, feedKinds: { update: "feed" } }).find((x) => x.kind === "blocker");
    expect(waiting([subItem("s1", "phone-ime", "working")]).cleared).toBeNull();
    expect(waiting([subItem("s1", "phone-ime", "finished", { finishedAt: Date.now() + 60_000 })]).cleared).toBe(CLEAR_WORDS.opened);
    expect(at).toBeGreaterThanOrEqual(0);
    // A blocker on Joe himself is no opener: a finished sub never clears it.
    const stuck = chat().joe("go").send({ kind: "blocker", verdict: "Stuck", text: "No token." });
    expect(stuck.cands({ subs: [subItem("s1", "phone-ime", "finished", { finishedAt: Date.now() + 60_000 })] }).find((x) => x.kind === "blocker").cleared).toBeNull();
  });
});

describe("the checklist of a card, from real messages", () => {
  it("gives a do_this with a numbered list its steps, and a do_this with one line none", () => {
    const c = chat().joe("go")
      .send({ kind: "do_this", verdict: "Set up the key", text: "Do this in order:\n1. Open settings\n2. Paste the key\n3. Press Save" }, "d1");
    const d = c.cands().find((x) => x.key === "d1");
    expect(d.steps).toEqual(["Open settings", "Paste the key", "Press Save"]);
    const lone = chat().joe("go").send({ kind: "do_this", verdict: "Paste the key", text: "In settings." }, "d2");
    expect(lone.cands().find((x) => x.key === "d2").steps).toBeUndefined();
  });

  it("gives a sub's finish no checklist, however many moves of Joe's it lists: they are text on its card (a sub that needs him asks on a card)", () => {
    // A finish whose facts show trouble is a Feed row, never a Needs you one (dashboard-feed.ts `finishLeftLoose`).
    const finish = (id, moves) => ({
      kind: "message", text: "x", id, ts: T0, parentToolUseId: null,
      subCard: { id, ts: T0, parent_id: "main", kind: "finish", sub_id: "s1", sub_name: "writer", verdict: "Built", text: "It works.", your_move: moves, facts: { merged: false } },
    });
    const c = chat();
    c.r.messages.push(finish("f1", ["Paste the key", "Press Save"]));
    const row = c.cands().find((x) => x.key.includes("f1"));
    expect(row.steps).toBeUndefined();
    expect(row.text).toContain("Press Save");
    const one = chat();
    one.r.messages.push(finish("f2", ["Paste the key"]));
    expect(one.cands().find((x) => x.key.includes("f2")).steps).toBeUndefined();
  });
});

describe("a checklist card in the topic model", () => {
  const steps = ["Open settings", "Paste the key", "Press Save"];
  const doThis = () => cand("d1", "do_this", { steps });
  const tick = (...i) => Object.fromEntries(i.map((n) => [stepKey("d1", n), 5]));

  it("stands with its steps marked while some are unticked", () => {
    const { feed, history } = buildTopics([doThis()], { dismissed: new Set(), restored: new Set(), ticked: tick(0, 1) });
    expect(history).toHaveLength(0);
    expect(feed[0].steps.map((s) => s.ticked)).toEqual([true, true, false]);
  });

  it("is done and in History once every step is ticked, worded Done", () => {
    const { feed, history } = buildTopics([doThis()], { dismissed: new Set(), restored: new Set(), ticked: tick(0, 1, 2) });
    expect(feed).toHaveLength(0);
    expect(history).toHaveLength(1);
    expect(history[0].reason).toBe("Done");
    expect(history[0].steps).toBeNull();
  });

  it("comes back for a later message with steps of its own, and not for a tick of the old one", () => {
    const first = doThis();
    const second = cand("d2", "do_this", { steps: ["One", "Two"], at: first.at + 10_000 });
    const marks = { dismissed: new Set(), restored: new Set(), ticked: tick(0, 1, 2) };
    // The own do_this topic holds both: the old one is done, the new one stands with its own two steps.
    const t = buildTopics([first, second], marks);
    expect(t.feed).toHaveLength(1);
    expect(t.feed[0].steps.map((s) => s.text)).toEqual(["One", "Two"]);
  });

  it("never reads a card still being checked as done, and a card without steps is never done by a tick", () => {
    const live = cand("d1", "do_this", { steps, live: true });
    expect(buildTopics([live], { dismissed: new Set(), restored: new Set(), ticked: tick(0, 1, 2) }).feed).toHaveLength(1);
    const plain = cand("d3", "do_this");
    expect(buildTopics([plain], { dismissed: new Set(), restored: new Set(), ticked: { "d3#0": 1, "d3#1": 1 } }).feed).toHaveLength(1);
  });

  it("is a checklist row for the page: the steps ride on the card's row", () => {
    const state = topicFeedState([doThis()], { dismissed: new Set(), restored: new Set(), ticked: tick(0) });
    expect(state.live[0].checklist.map((s) => s.ticked)).toEqual([true, false, false]);
    expect(topicFeedState([cand("a1", "answer")], { dismissed: new Set(), restored: new Set() }).live[0].checklist).toBeUndefined();
  });
});

describe("the words History gives each way a card left", () => {
  const gone = (reason, at = 1) => ({ dismissed: new Set(), restored: new Set(), gone: { "own:answer": { reason, at } } });
  it("words an answered card Answered, an opened one Dealt with, a ticked one Done and the rest Dismissed", () => {
    const words = (reason) => buildTopics([cand("a1", "answer", { at: 0 })], gone(reason)).history[0].reason;
    expect(words("answered")).toBe("Answered");
    expect(words("opened")).toBe("Dealt with");
    expect(words("ticked")).toBe("Done");
    expect(words("dismissed")).toBe("Dismissed");
    expect(words("cleared_all")).toBe("Dismissed");
  });
});
