// @vitest-environment jsdom
// asserts: src/views/sessions/chats-by-project-model.ts, src/views/sessions/chat-dashboard/jarvis-source.ts, src/views/sessions/chat-dashboard/projects-card-pops.ts, src/views/sessions/chat-dashboard/subs-source.ts

// Jarvis is the one main chat, so every sub's `subchat_of` is Jarvis, and the project lists grouped them under Jarvis's
// own folder: on 2026-12-28 Joe saw claude_conductor's subs under "jarvis-home" ("Why the fuck isn't it in Claude
// Conductor? Where it should be?"). A Jarvis sub lists under the project it runs in (a group's member repo under its
// group), and Jarvis's home folder is no project row at all.

import { describe, it, expect, beforeEach } from "vitest";
import { adoptSubchatsOn } from "../src/views/sessions/permission-modal/gating.ts";
import { chatsByProject } from "../src/views/sessions/chats-by-project-model.ts";
import { jarvisProjects } from "../src/views/sessions/chat-dashboard/jarvis-source.ts";
import { planState } from "../src/views/sessions/chat-dashboard/projects-card-pops.ts";
import { projectChatItems } from "../src/views/sessions/chat-dashboard/subs-source.ts";
import { setProjectMainChatsForTest } from "../src/views/sessions/project-main-chats.ts";
import { setCachedRepoGroups } from "../src/shared/repo-groups.ts";

const CC = "C:/Users/joe/Projects/claude_conductor";
const HOME = "C:/Users/joe/AppData/Roaming/sir/jarvis-home";
const chat = (id, over = {}) => ({
  session_id: id, name: id, kind: "interactive", project_id: "p-cc", cwd: CC, busy: false,
  started_at: "2026-12-28T10:00:00Z", ...over,
});
const jarvis = () => chat("jarvis", { jarvis: true, project_id: "p-jarvis", cwd: HOME, busy: true });
const jsub = (id, over = {}) => chat(id, { subchat_of: "jarvis", ...over });

beforeEach(() => {
  adoptSubchatsOn("jarvis");
  setProjectMainChatsForTest([
    { id: "p-jarvis", path: HOME, name: "jarvis-home", mainChatId: "jarvis" },
    { id: "p-cc", path: CC, name: "claude_conductor", mainChatId: null },
    { id: "p-zng", path: "C:/work/zng-app", name: "zng-app", mainChatId: null },
    { id: "p-zapi", path: "C:/work/zirtue-api", name: "zirtue-api", mainChatId: null },
  ]);
  setCachedRepoGroups([{ id: "g-z", name: "Zirtue", repos: ["p-zng", "p-zapi"], home_repo_id: "p-zng", defaults: {}, created_at: "" }]);
});

const sessions = () => [
  jarvis(),
  // A sub runs in its own worktree: its folder is not the project's, its project id is.
  jsub("cc-a", { name: "Sidebar fix", busy: true, cwd: `${CC}/.claude/worktrees/sub-1/tree` }),
  jsub("cc-b", { name: "Dashboard fix", awaiting: "question" }),
  jsub("z-api", { name: "API change", busy: true, project_id: "p-zapi", cwd: "C:/work/zirtue-api" }),
  jsub("z-app", { name: "App change", busy: true, project_id: "p-zng", cwd: "C:/work/zng-app" }),
];

describe("Jarvis's subs list under the project they run in", () => {
  it("chatsByProject puts them under their own project or group, and never draws Jarvis's home folder", () => {
    const list = chatsByProject(sessions(), new Set());
    const shape = list.map((p) => [p.name, p.projectId, p.cwd, p.chats.map((c) => c.id).sort()]).sort();
    expect(shape).toEqual([
      ["Zirtue", "p-zng", "C:/work/zng-app", ["z-api", "z-app"]],
      ["claude_conductor", "p-cc", CC, ["cc-a", "cc-b"]],
    ]);
    expect(list.every((p) => p.chats.every((c) => c.isSub))).toBe(true);
    expect(list.find((p) => p.name === "claude_conductor").chats.find((c) => c.id === "cc-b").state).toBe("asking");
  });

  // The project list may not know the repo (not loaded yet, a phone that cannot read it), so the chat's own folder
  // stands in, less its worktree; a path whose `.Claude\Worktrees` casing differs must resolve the same way.
  it("a sub's worktree folder maps back to its repo whatever the casing, when the project list lacks the repo", () => {
    setProjectMainChatsForTest([]);
    const lower = chatsByProject([jsub("w1", { project_id: "p-x", cwd: "C:/work/unknown/.claude/worktrees/s/tree", busy: true })], new Set());
    const upper = chatsByProject([jsub("w2", { project_id: "p-x", cwd: "C:\\work\\unknown\\.Claude\\Worktrees\\s\\tree", busy: true })], new Set());
    expect(lower.map((p) => p.cwd)).toEqual(["C:/work/unknown"]);
    expect(upper.map((p) => p.cwd)).toEqual(["C:\\work\\unknown"]);
  });

  it("the Jarvis screen's rows carry the project's id, so a group's row stands for the group", () => {
    const rows = jarvisProjects(sessions());
    expect(rows.map((p) => [p.name, p.projectId]).sort()).toEqual([["Zirtue", "p-zng"], ["claude_conductor", "p-cc"]]);
  });

  it("a finished, unseen Jarvis sub and today's done count land on its project, not on Jarvis's", () => {
    const now = Date.parse("2026-12-28T15:00:00Z");
    const list = [...sessions(), jsub("cc-done", { name: "Done job", subchat_finished: true, progress: { state_since: "2026-12-28T14:00:00Z" } })];
    const rows = jarvisProjects(list, now);
    const cc = rows.find((p) => p.projectId === "p-cc");
    expect(cc.chats.map((c) => [c.id, c.state])).toContainEqual(["cc-done", "finished"]);
    expect(cc.doneRecent).toBe(1);
    expect(rows.find((p) => p.projectId === "p-zng").doneRecent).toBe(0);
    // The row's Plan panel lists the project's own done job and no other project's.
    const st = planState(cc, list, now);
    const ids = [...st.rows, ...(st.done ?? [])].flatMap((r) => r.chats.map((c) => c.id)).sort();
    expect(ids).toEqual(["cc-a", "cc-b", "cc-done"]);
  });

  // Joe, 2026-12-31: the done count covered only since local midnight; it covers the past 48 hours, on the row and in
  // the row's Plan list alike.
  it("the done count and the Plan list cover the past 48 hours, not since midnight", () => {
    const now = Date.parse("2026-12-28T15:00:00Z");
    const hoursAgo = (h) => new Date(now - h * 3_600_000).toISOString();
    const fin = (id, h) => jsub(id, { name: id, subchat_finished: true, progress: { state_since: hoursAgo(h) } });
    // Live subs keep the project's row on the card; the finished ones only add to its done count.
    const list = [...sessions(), fin("t-recent", 40), fin("t-old", 50)];
    const cc = jarvisProjects(list, now).find((p) => p.projectId === "p-cc");
    expect(cc.doneRecent).toBe(1);
    const st = planState(cc, list, now);
    const ids = [...st.rows, ...(st.done ?? [])].flatMap((r) => r.chats.map((c) => c.id));
    expect(ids).toContain("t-recent");
    expect(ids).not.toContain("t-old");
  });

  it("a project that still has its own main chat takes Jarvis's subs in its row and on its Plan card", () => {
    adoptSubchatsOn("cc-main");
    setProjectMainChatsForTest([
      { id: "p-jarvis", path: HOME, name: "jarvis-home", mainChatId: "jarvis" },
      { id: "p-cc", path: CC, name: "claude_conductor", mainChatId: "cc-main" },
    ]);
    const list = [...sessions(), chat("cc-main"), chat("own-sub", { subchat_of: "cc-main", busy: true })];
    const row = chatsByProject(list, new Set()).find((p) => p.key === "cc-main");
    expect(row.chats.map((c) => c.id).sort()).toEqual(["cc-a", "cc-b", "own-sub"]);
    // The main chat's own subs come through its sub list; the Plan card adds Jarvis's.
    expect(projectChatItems("cc-main", list, new Set()).map((i) => [i.id, i.kind]).sort()).toEqual([["cc-a", "working"], ["cc-b", "asking"]]);
  });
});
