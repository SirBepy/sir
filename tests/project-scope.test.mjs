// asserts: src/shared/chat/dashboard/project-scope.ts
// asserts: src/shared/chat/dashboard/dashboard-model.ts
// asserts: src/shared/chat/dashboard/dashboard-feed.ts

// A project's page is the Jarvis dashboard scoped to the project (Joe, 2026-12-29: one project dashboard with the Feed, the
// running and queued work and the Plan card): only rows of the project's own chats stay in the Feed, the Plan card is drawn
// with the project's work, and the Projects and Usage cards stay off.

import { describe, it, expect } from "vitest";
import { inProject, scopeFeed, chatIdsHomedIn } from "../src/shared/chat/dashboard/project-scope.ts";
import { deriveDashboard } from "../src/shared/chat/dashboard/dashboard-model.ts";

const JARVIS = "jarvis-1";
const NOW = new Date(2026, 11, 29, 15, 0, 0).getTime();
const scope = (ids) => ({ key: "project:x", cwd: "C:/work/a", projectId: "p-a", machineId: null, name: "a", chatIds: new Set(ids) });
const cand = (key, over = {}) => ({
  key, kind: "report", tone: "success", verdict: key, text: key, at: NOW, writer: { id: null, name: "Jarvis", own: true },
  live: false, turn: null, cleared: null, contextKey: null, ...over,
});
const sub = (id) => ({ writer: { id, name: id, own: false } });
const ask = (chatId) => ({ ask: { chatId, kind: "question", cwd: "C:/work/x", projectName: "x", machineId: null, openId: chatId } });

describe("which Feed rows belong to a project", () => {
  it("keeps a sub's card, an ask and a tiny yes/no of the project's chats", () => {
    const s = scope(["sub-a", "chat-a"]);
    expect(inProject(cand("1", sub("sub-a")), s)).toBe(true);
    expect(inProject(cand("2", ask("chat-a")), s)).toBe(true);
    expect(inProject(cand("3", { tiny: { asker: "chat-a" } }), s)).toBe(true);
  });

  it("drops another project's rows and Jarvis's own cards, which name no project", () => {
    const s = scope(["sub-a"]);
    expect(inProject(cand("1", sub("sub-b")), s)).toBe(false);
    expect(inProject(cand("2", ask("chat-b")), s)).toBe(false);
    expect(inProject(cand("3"), s)).toBe(false);
  });

  it("scopeFeed leaves every row when there is no scope", () => {
    const rows = [cand("1"), cand("2", sub("sub-a"))];
    expect(scopeFeed(rows, undefined)).toEqual(rows);
    expect(scopeFeed(rows, scope(["sub-a"])).map((c) => c.key)).toEqual(["2"]);
  });

  it("chatIdsHomedIn collects the ids of the chats a project lists", () => {
    const sessions = [{ session_id: "a1", p: "a" }, { session_id: "b1", p: "b" }, { session_id: "a2", p: "a" }];
    expect([...chatIdsHomedIn(sessions, (s) => s.p === "a")].sort()).toEqual(["a1", "a2"]);
  });
});

describe("the scoped Jarvis dashboard", () => {
  const input = (over = {}) => ({
    messages: [], plans: [], now: NOW, sessionId: JARVIS, mainChat: true,
    jarvis: { asks: [], projects: [], faces: {}, look: "p1" }, ...over,
  });
  const ids = (d) => [...d.left, ...d.right].map((z) => z.id);

  it("draws the Feed and the Plan card, and neither the Projects card nor Usage", () => {
    const d = deriveDashboard(input({ projectScope: scope(["sub-a"]) }));
    expect(ids(d)).toContain("feed");
    expect(ids(d)).toContain("plan");
    expect(ids(d)).not.toContain("jarvisProjects");
    expect(ids(d)).not.toContain("usage");
  });

  it("draws no Plan card on the unscoped Jarvis chat", () => {
    const d = deriveDashboard(input({ mainChat: false }));
    expect(ids(d)).not.toContain("plan");
    expect(ids(d)).toContain("jarvisProjects");
  });
});
