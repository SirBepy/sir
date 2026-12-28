// @vitest-environment jsdom
// asserts: src/views/sessions/chat-dashboard/subs-source.ts, src/shared/chat/dashboard/dashboard-model.ts, src/views/sessions/chat-dashboard/chat-dashboard.ts

// Jarvis's Projects card counts every open chat of a project (its main chat's subs and the project's other chats,
// chats-by-project-model.ts), but the project screen (the main chat's Plan card) listed only the subs. On 2026-12-28
// claude_conductor read a red 6 on Jarvis while its screen showed "Nothing waiting for you." and yesterday's finished
// jobs: the six were chats Jarvis had started in the project, none a sub of its main chat. The Plan card now lists
// them too, the same chats the Jarvis row counts.

import { describe, it, expect, beforeEach } from "vitest";
import { adoptSubchatsOn } from "../src/views/sessions/permission-modal/gating.ts";
import { projectChatItems } from "../src/views/sessions/chat-dashboard/subs-source.ts";
import { jarvisProjects } from "../src/views/sessions/chat-dashboard/jarvis-source.ts";
import { segOf } from "../src/shared/chat/dashboard/jarvis-model.ts";
import { deriveDashboard } from "../src/shared/chat/dashboard/dashboard-model.ts";

const chat = (id, over = {}) => ({
  session_id: id, name: id, kind: "interactive", project_id: "p1", cwd: "C:/work/claude_conductor", busy: false,
  started_at: "2026-12-28T13:56:10Z", ...over,
});

// The shape of Joe's live list at the time: the main chat idle, its subs finished, six other chats of the project open.
const sessions = () => [
  chat("main"),
  chat("done-sub", { subchat_of: "main", subchat_finished: true }),
  chat("ui-changes", { name: "Joe asked for UI changes", busy: true }),
  chat("all-projects", { name: "All projects button", busy: true }),
  chat("stale-badge", { name: "Stale question badge", awaiting: "question" }),
  chat("bug", { name: "Bug from Joe", busy: true }),
  chat("card-menu", { name: "Projects card menu", awaiting: "question" }),
  chat("side-panel", { name: "About the dashboard side-panel", awaiting: "working" }),
  chat("idle-plain", { name: "Idle plain chat" }),
  chat("ended", { name: "Ended", busy: true, ended_at: "2026-12-28T12:00:00Z" }),
  chat("other-project", { name: "Elsewhere", busy: true, project_id: "p2", cwd: "C:/work/other" }),
];

const planRowsOf = (input) => deriveDashboard({ messages: [], plans: [], now: Date.parse("2026-12-28T15:00:00Z"), mainChat: true, ...input })
  .right.find((z) => z.id === "plan").state.features.rows;
const chatIdsOf = (rows) => rows.flatMap((r) => r.chats.map((c) => c.id)).sort();

beforeEach(() => adoptSubchatsOn("main"));

describe("the project screen lists the project's open chats Jarvis counts", () => {
  it("projectChatItems is the project's other open chats, as Jarvis's row lists them", () => {
    const items = projectChatItems("main", sessions(), new Set());
    expect(items.map((i) => [i.id, i.kind]).sort()).toEqual([
      ["all-projects", "working"], ["bug", "working"], ["card-menu", "asking"], ["side-panel", "working"], ["stale-badge", "asking"], ["ui-changes", "working"],
    ]);
  });

  it("the main chat's Plan card draws a line for each, and agrees with the Jarvis row's running count", () => {
    const list = sessions();
    const rows = planRowsOf({ subs: [], projectChats: projectChatItems("main", list, new Set()) });
    const ids = chatIdsOf(rows);
    expect(ids).toEqual(["all-projects", "bug", "card-menu", "side-panel", "stale-badge", "ui-changes"]);
    const row = jarvisProjects(list).find((p) => p.openId === "main");
    expect(segOf(row).run).toBe(ids.length);
  });

  it("a sub the Plan card already lists is not drawn twice", () => {
    const sub = { id: "card-menu", name: "Projects card menu", kind: "asking", closing: false, model: "", effort: "", progress: "", startedAt: null, finishedAt: null };
    const rows = planRowsOf({ subs: [sub], projectChats: projectChatItems("main", sessions(), new Set()) });
    expect(chatIdsOf(rows).filter((id) => id === "card-menu")).toHaveLength(1);
  });
});
