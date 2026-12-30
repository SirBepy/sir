// @vitest-environment jsdom
// asserts: src/shared/chat/dashboard/topic-feed.ts
// asserts: src/shared/chat/dashboard/jarvis-feed.ts
// asserts: src/shared/chat/dashboard/dashboard-feed.ts
// asserts: src/shared/chat/chat-message-kinds.ts
// asserts: src/views/sessions/chat-dashboard/feed-html.ts
// asserts: src/views/sessions/chat-dashboard/feed-pins.ts
// asserts: src/views/sessions/chat-dashboard/feed-clear-all.ts

// The Jarvis Feed's order and its project tags (Joe, 2026-12-29: "I see ... a message from the 27th of December from the hubbub ...
// then the hubbub's response from today ... why does it not have the hubbub icon ... This whole feed really needs fixing"):
//  - the cards that wait on Joe sort above the news by need, so their days are not in time order: they stand under one "Needs you"
//    header and the day headers below run strictly newest first, each label once (a repeated label shared one list key and left a
//    header standing with nothing under it);
//  - a message of Jarvis's own that names the project it is about (`send_message`'s `project`) wears that project's icon.

import { describe, it, expect } from "vitest";
import { toolUseEvent, userEvent } from "./helpers/chat-events.mjs";

const { topicFeedState } = await import("../src/shared/chat/dashboard/topic-feed.ts");
const { listItems } = await import("../src/views/sessions/chat-dashboard/feed-html.ts");
const { daysShown, ASKS_KEY } = await import("../src/views/sessions/chat-dashboard/feed-pins.ts");
const { clearableByDay } = await import("../src/views/sessions/chat-dashboard/feed-clear-all.ts");
const { dayLabel } = await import("../src/shared/chat/dashboard/feed-model.ts");
const { withJarvisAsks, projectOfTag } = await import("../src/shared/chat/dashboard/jarvis-feed.ts");
const { parseMessageCard } = await import("../src/shared/chat/chat-message-kinds.ts");
const { ChatRenderer } = await import("../src/shared/chat/chat-renderer.ts");
const { feedCandidates } = await import("../src/shared/chat/dashboard/dashboard-feed.ts");

const NOW = new Date(2026, 11, 29, 18, 40, 0).getTime();
const at = (daysAgo, hour = 10) => new Date(2026, 11, 29 - daysAgo, hour, 0, 0).getTime();
const NONE = { dismissed: new Set(), restored: new Set() };
const own = { id: null, name: "Jarvis", own: true };
// Each helper has its own id, so each card is a topic of its own (a chat's own answers all share one).
const proj = (name) => ({ id: `chat-${name}`, name, own: false });
let order = 0;
const cand = (key, kind, when, extra = {}) => ({
  key, kind, tone: kind === "do_this" ? "warning" : "primary", verdict: `V ${key}`, text: `T ${key}`, at: when, order: ++order,
  writer: own, live: false, turn: null, cleared: null, contextKey: null, ...extra,
});
const h = { now: NOW, open: new Set(), updOpen: new Set(), visOpen: new Set(), ctxOpen: new Set(), ctx: new Map(), details: new Set(), inline: false, sessionId: "j", task: () => null, previews: [] };
const headers = (items) => items.filter((i) => i.key.startsWith("day:")).map((i) => i.key.slice(4));

describe("the Jarvis Feed's order", () => {
  // The screenshot's shape: two cards that wait on Joe from two different days, then the news, newest first.
  const feed = () => topicFeedState([
    cand("ask-y", "do_this", at(1, 15), { writer: proj("claude_conductor"), asks: true }),
    cand("ask-old", "do_this", at(2, 5), { writer: proj("hubbub"), asks: true }),
    cand("news-today", "answer", at(0, 18), { writer: proj("zng") }),
    cand("news-y", "answer", at(1, 9), { writer: proj("rodge") }),
  ], { ...NONE, asksFirst: true }).live;

  it("marks the cards that wait on Joe as the asks section, and no other", () => {
    const rows = feed();
    expect(rows.filter((r) => r.inAsks).map((r) => r.headKey).sort()).toEqual(["ask-old", "ask-y"]);
    expect(rows.slice(0, 2).every((r) => r.inAsks)).toBe(true);
  });

  it("puts the asks under one header and the news under day headers in strict time order, each label once (red before: Yesterday, 27 Dec, Today, Yesterday)", () => {
    const rows = feed();
    expect(daysShown(rows, NOW)).toBe(true);
    const items = listItems(rows, h, daysShown(rows, NOW));
    expect(headers(items)).toEqual(["Needs you", "Today", "Yesterday"]);
    const keys = items.map((i) => i.key);
    expect(new Set(keys).size).toBe(keys.length);
    // Every card stands under the header of its own section: the asks first, then Today's news, then Yesterday's.
    expect(keys[0]).toBe(ASKS_KEY);
    expect(keys.indexOf("day:Today")).toBe(3);
    expect(keys.indexOf("day:Yesterday")).toBe(5);
    expect(keys).toHaveLength(7);
  });

  it("draws a day header once even when its cards come apart in the list", () => {
    const rows = [
      { ...cand("a", "answer", at(1, 12)), earlier: 0, reason: null },
      { ...cand("b", "answer", at(3, 12)), earlier: 0, reason: null },
      { ...cand("c", "answer", at(1, 8)), earlier: 0, reason: null },
    ];
    const keys = listItems(rows, h, true).map((i) => i.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(headers(listItems(rows, h, true))).toEqual(["Yesterday", dayLabel(at(3), NOW)]);
  });

  it("draws no Needs you header when only asks stand, and keeps a day's Clear to the cards under that day", () => {
    const only = feed().filter((r) => r.inAsks);
    expect(headers(listItems(only, h, daysShown(only, NOW)))).toEqual([]);
    const rows = feed();
    const days = clearableByDay(rows, NOW);
    expect([...days.keys()]).toEqual(["Today", "Yesterday"]);
    expect([...days.values()].flat().some((r) => r.inAsks)).toBe(false);
  });

  it("is untouched off the Jarvis chat: a chat's own asks stay in time order under day headers", () => {
    const rows = topicFeedState([cand("ask", "do_this", at(1, 15)), cand("news", "answer", at(0, 18))], NONE).live;
    expect(rows.some((r) => r.inAsks)).toBe(false);
    expect(headers(listItems(rows, h, daysShown(rows, NOW)))).toEqual(["Today", "Yesterday"]);
  });
});

describe("a message's project tag", () => {
  it("is read off send_message's input, for any kind, trimmed and bounded", () => {
    expect(parseMessageCard({ kind: "answer", verdict: "No", project: "  hubbub " }).project).toBe("hubbub");
    expect(parseMessageCard({ kind: "ack", project: "hubbub" }).project).toBe("hubbub");
    expect(parseMessageCard({ kind: "answer", verdict: "No" }).project).toBeUndefined();
    expect(parseMessageCard({ kind: "answer", verdict: "No", project: "   " }).project).toBeUndefined();
    expect(parseMessageCard({ kind: "answer", verdict: "No", project: "x".repeat(121) }).project).toBeUndefined();
    expect(parseMessageCard({ kind: "answer", verdict: "No", project: 7 }).project).toBeUndefined();
  });

  const send = (id, input) => [
    userEvent("is hubbub worth it?", 1_000),
    toolUseEvent("mcp__cc_conductor__send_message", input, id, 2_000),
    { type: "tool_result", tool_use_id: id, output: { type: "text", text: "{\"ok\":true}" }, is_error: false, timestamp: 0 },
  ];
  const candsOf = (events) => {
    const r = new ChatRenderer(document.createElement("div"));
    for (const ev of events) r.handleEvent(ev);
    return feedCandidates({ input: { messages: r.messages, plans: [], sessionId: "jarvis", now: 10_000, busy: false }, lastJoe: 0 });
  };

  it("rides on the Feed row the message becomes", () => {
    const tagged = candsOf(send("s1", { kind: "answer", verdict: "Not worth it now", text: "No.", project: "hubbub" }));
    expect(tagged.map((c) => c.projectTag)).toEqual(["hubbub"]);
    const plain = candsOf(send("s2", { kind: "answer", verdict: "Not worth it now", text: "No." }));
    expect(plain.map((c) => c.projectTag)).toEqual([undefined]);
  });

  const side = {
    asks: [], faces: {}, look: "p1",
    projects: [
      { key: "m-hub", projectId: "p1", name: "hubbub", cwd: "C:/Users/tecno/Desktop/Projects/hubbub", machineId: null, openId: "m-hub", chats: [] },
      { key: "m-zng", projectId: "p2", name: "ZNG App", cwd: "C:\\work\\zng_app\\", machineId: null, openId: "m-zng", chats: [] },
    ],
  };
  const face = (p) => ({ cwd: p.cwd, projectName: p.name, machineId: null, openId: p.openId });

  it("gives Jarvis's own answer the named project's face, by name, folder or folder name, in any case", () => {
    for (const tag of ["hubbub", "HubBub ", "c:/users/tecno/desktop/projects/hubbub", "C:\\Users\\tecno\\Desktop\\Projects\\hubbub\\"]) {
      expect(projectOfTag(tag, side), tag).toEqual(face(side.projects[0]));
    }
    expect(projectOfTag("zng app", side)).toEqual(face(side.projects[1]));
    expect(projectOfTag("zng_app", side)).toEqual(face(side.projects[1]));
  });

  it("draws no face for a tag that names no project, or two (never a wrong one)", () => {
    expect(projectOfTag("nope", side)).toBeNull();
    expect(projectOfTag("  ", side)).toBeNull();
    const twins = { ...side, projects: [...side.projects, { ...side.projects[0], key: "m-hub2", openId: "m-hub2", cwd: "D:/other/hubbub" }] };
    expect(projectOfTag("hubbub", twins)).toBeNull();
  });

  it("is what withJarvisAsks does to a tagged row of Jarvis's own, and only to one that names a listed project", () => {
    const [tagged, untagged, stray] = withJarvisAsks([
      cand("t", "answer", at(0, 18), { projectTag: "hubbub" }), cand("u", "answer", at(0, 17)), cand("s", "answer", at(0, 16), { projectTag: "nope" }),
    ], side, "jarvis");
    expect(tagged.project).toEqual(face(side.projects[0]));
    expect(untagged.project).toBeUndefined();
    expect(stray.project).toBeUndefined();
    // The tag adds a face only: Reply and the writer stay Jarvis's own.
    expect(tagged.ask).toBeUndefined();
    expect(tagged.writer).toEqual(own);
  });

  // Joe, 2026-12-30: "you literally talked about Sir Piggy, so shouldn't I have had that project icon."
  describe("when the model names no project", () => {
    const withSide = {
      ...side,
      projects: [
        ...side.projects,
        { key: "m-sir", projectId: "p3", name: "Sir", cwd: "C:/Users/tecno/Desktop/Projects/sir", machineId: null, openId: "m-sir", chats: [] },
        { key: "m-piggy", projectId: "p4", name: "Sir Piggy", cwd: "C:/Users/tecno/Desktop/Projects/sir_piggy", machineId: null, openId: "m-piggy", chats: [] },
        { key: "m-cc", projectId: "p5", name: "claude_conductor", cwd: "C:/Users/tecno/Desktop/Projects/claude_conductor", machineId: null, openId: "m-cc", chats: [] },
      ],
    };
    const rowFor = (verdict, text) => withJarvisAsks([cand("m", "answer", at(0, 18), { verdict, text })], withSide, "jarvis")[0];

    it("faces the one project its words name, by name or folder, as a whole word", () => {
      expect(rowFor("Nothing real", "On Dec 29 the Sir Piggy chat said it was waiting.").project?.openId).toBe("m-piggy");
      expect(rowFor("hubbub is done", "Nothing else.").project?.openId).toBe("m-hub");
      expect(rowFor("Chat done", "The claude conductor chat has nothing to do.").project?.openId).toBe("m-cc");
    });

    it("draws no face when two projects are named, none, or only part of a word", () => {
      expect(rowFor("Both", "hubbub and claude_conductor both finished.").project).toBeUndefined();
      expect(rowFor("Plain", "Nothing about a project here.").project).toBeUndefined();
      expect(rowFor("Plain", "The hubbubs of the city.").project).toBeUndefined();
    });

    it("never overrides an explicit tag and leaves a helper chat's row to its own face", () => {
      const [tagged] = withJarvisAsks([cand("t", "answer", at(0, 18), { verdict: "About hubbub", text: "t", projectTag: "claude_conductor" })], withSide, "jarvis");
      expect(tagged.project?.openId).toBe("m-cc");
      const [helper] = withJarvisAsks([cand("h", "answer", at(0, 18), { verdict: "About hubbub", text: "t", writer: proj("zng") })], withSide, "jarvis");
      expect(helper.project).toBeUndefined();
    });
  });

  describe("the ask a project's box sends", () => {
    const tagged = (userText, input) => [
      userEvent(userText, 1_000),
      toolUseEvent("mcp__cc_conductor__send_message", input, "a1", 2_000),
      { type: "tool_result", tool_use_id: "a1", output: { type: "text", text: "{\"ok\":true}" }, is_error: false, timestamp: 0 },
    ];
    const candsOf = (events) => {
      const r = new ChatRenderer(document.createElement("div"));
      for (const ev of events) r.handleEvent(ev);
      return feedCandidates({ input: { messages: r.messages, plans: [], sessionId: "jarvis", now: 10_000, busy: false }, lastJoe: 0 });
    };

    it("gives Jarvis's answer the tag's folder as its project, unless it names one itself", () => {
      const ask = "For project Sir Piggy (C:/Users/tecno/Desktop/Projects/sir_piggy):\nwhat is left?";
      expect(candsOf(tagged(ask, { kind: "answer", verdict: "Two things", text: "Nothing named." })).map((c) => c.projectTag)).toEqual(["C:/Users/tecno/Desktop/Projects/sir_piggy"]);
      expect(candsOf(tagged(ask, { kind: "answer", verdict: "Two things", text: "x", project: "hubbub" })).map((c) => c.projectTag)).toEqual(["hubbub"]);
      expect(candsOf(tagged("what is left?", { kind: "answer", verdict: "Two things", text: "x" })).map((c) => c.projectTag)).toEqual([undefined]);
    });
  });

  it("never faces a row as the Jarvis chat itself", () => {
    const self = { ...side, projects: [{ ...side.projects[0], openId: "jarvis" }] };
    const [row] = withJarvisAsks([cand("t", "answer", at(0, 18), { projectTag: "hubbub" })], self, "jarvis");
    expect(row.project).toBeUndefined();
  });
});
