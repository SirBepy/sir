// @vitest-environment jsdom
// asserts: src/views/sessions/chats-by-project-model.ts, src/views/sessions/chat-dashboard/jarvis-source.ts, src/views/sessions/chat-dashboard/subs-source.ts

// Joe, 2026-12-29: "I keep seeing a whole lot of things queued up. Why do we keep doing that? They're queued up
// forever." The daemon held none of them: Jarvis's Projects card drew every open chat that was not running (a sub that
// stopped without finishing, a paused one, a usage-limited one) with the word "queued", and counted it in the row's
// queued chip. Only a sub the daemon holds behind another (it starts by itself) or a chat waiting on its own
// schedule is queued.

import { describe, it, expect, beforeEach } from "vitest";
import { adoptSubchatsOn } from "../src/views/sessions/permission-modal/gating.ts";
import { chatsByProject, chatSlotOf } from "../src/views/sessions/chats-by-project-model.ts";
import { jarvisProjects } from "../src/views/sessions/chat-dashboard/jarvis-source.ts";
import { projectChatItems } from "../src/views/sessions/chat-dashboard/subs-source.ts";
import { setProjectMainChatsForTest } from "../src/views/sessions/project-main-chats.ts";
import { setCachedRepoGroups } from "../src/shared/repo-groups.ts";

const CC = "C:/Users/joe/Projects/claude_conductor";
const HOME = "C:/Users/joe/AppData/Roaming/sir/jarvis-home";
const sub = (id, over = {}) => ({
  session_id: id, name: id, kind: "interactive", project_id: "p-cc", cwd: CC, busy: false, subchat_of: "jarvis",
  started_at: "2026-12-20T10:00:00Z", ...over,
});
const jarvis = { session_id: "jarvis", name: "Jarvis", kind: "interactive", jarvis: true, project_id: "p-jarvis", cwd: HOME, busy: true, started_at: "2026-12-20T09:00:00Z" };

const sessions = () => [
  jarvis,
  sub("works", { busy: true }),
  sub("held", { progress: { waiting_for: "waiting for works" } }),
  sub("stopped"),
  sub("paused", { frozen: true }),
];

beforeEach(() => {
  adoptSubchatsOn("jarvis");
  setProjectMainChatsForTest([
    { id: "p-jarvis", path: HOME, name: "jarvis-home", mainChatId: "jarvis" },
    { id: "p-cc", path: CC, name: "claude_conductor", mainChatId: null },
  ]);
  setCachedRepoGroups([]);
});

describe("queued means a chat that will start", () => {
  it("the Jarvis row counts the held sub as queued and leaves a stopped or paused one out of the queue", () => {
    const row = jarvisProjects(sessions()).find((p) => p.name === "claude_conductor");
    const byState = Object.fromEntries(row.chats.map((c) => [c.id, c.state]));
    expect(byState).toEqual({ works: "working", held: "queued" });
  });

  // pc-2108 c: a sub that said `siblings wait landing-batch2b` and a chat that reported "waiting" sit in the queued
  // slot, but the daemon holds neither behind a queue, so their line says what they wait for, not "queued".
  it("a sub waiting on a sibling and a chat that reported waiting say so instead of queued", () => {
    const all = [
      ...sessions(),
      sub("gate", { progress: { declared_wait: "landing-batch2b", declared_wait_on: "works" } }),
      { session_id: "piggy", name: "piggy", kind: "interactive", project_id: "p-cc", cwd: CC, busy: false, awaiting: "waiting", started_at: "2026-12-20T10:00:00Z" },
    ];
    const row = jarvisProjects(all).find((p) => p.name === "claude_conductor");
    const note = Object.fromEntries(row.chats.map((c) => [c.id, c.note]));
    expect(note.held).toBe("queued");
    expect(note.gate).toBe("waiting for landing-batch2b");
    expect(note.piggy).toBe("waiting");
    expect(row.chats.filter((c) => c.state === "queued").map((c) => c.id).sort()).toEqual(["gate", "held", "piggy"]);
  });

  it("the project's own list still holds every open chat, each with the state it really has", () => {
    const list = chatsByProject(sessions(), new Set()).find((p) => p.name === "claude_conductor");
    expect(list.chats.map((c) => [c.id, c.state]).sort()).toEqual([["held", "idle"], ["paused", "idle"], ["stopped", "idle"], ["works", "working"]]);
  });

  it("a chat's header icon slot is queued only for the held sub", () => {
    const all = sessions();
    const slot = (id) => chatSlotOf(all.find((s) => s.session_id === id), all);
    expect([slot("held"), slot("stopped"), slot("paused"), slot("works")]).toEqual(["queued", null, null, "working"]);
  });

  it("the project screen draws a stopped sub as stopped, a paused one as paused, a held one as queued", () => {
    const items = projectChatItems("p-cc-main", sessions(), new Set(), "project:" + ":p-cc");
    const kind = Object.fromEntries(items.map((i) => [i.id, i.kind]));
    expect(kind).toEqual({ works: "working", held: "queued", stopped: "stopped", paused: "paused" });
  });
});
