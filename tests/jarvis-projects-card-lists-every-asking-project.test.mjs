// @vitest-environment jsdom
// asserts: src/views/sessions/chat-dashboard/jarvis-source.ts, src/shared/chat/dashboard/jarvis-model.ts

// Joe, 2026-12-30: "why does this question exist, but i dont see that this project has a question". Jarvis's question
// dock offers every chat's open card, but the Projects card left out a put-away project (its main chat or the asking
// chat itself set aside), so its question had no row and no red count. A put-away project that has a chat asking Joe
// keeps a row with that chat alone; a put-away project with nothing asking stays out.

import { describe, it, expect, beforeEach } from "vitest";
import { adoptSubchatsOn } from "../src/views/sessions/permission-modal/gating.ts";
import { jarvisProjects } from "../src/views/sessions/chat-dashboard/jarvis-source.ts";
import { deriveJarvisProjects } from "../src/shared/chat/dashboard/jarvis-model.ts";
import { setProjectMainChatsForTest } from "../src/views/sessions/project-main-chats.ts";
import { setCachedRepoGroups } from "../src/shared/repo-groups.ts";

const CV = "C:/Users/joe/Projects/cv";
const CC = "C:/Users/joe/Projects/claude_conductor";
const HOME = "C:/Users/joe/AppData/Roaming/sir/jarvis-home";
const chat = (id, project, cwd, over = {}) => ({
  session_id: id, name: id, kind: "interactive", project_id: project, cwd, busy: false, started_at: "2026-12-20T10:00:00Z", ...over,
});
const jarvis = chat("jarvis", "p-jarvis", HOME, { jarvis: true, busy: true });

beforeEach(() => {
  adoptSubchatsOn("jarvis");
  setProjectMainChatsForTest([
    { id: "p-jarvis", path: HOME, name: "jarvis-home", mainChatId: "jarvis" },
    { id: "p-cc", path: CC, name: "claude_conductor", mainChatId: null },
    { id: "p-cv", path: CV, name: "cv", mainChatId: null },
  ]);
  setCachedRepoGroups([]);
});

const row = (sessions, name) => jarvisProjects(sessions).find((p) => p.name === name);

describe("every project with a chat asking Joe has a Projects card row", () => {
  it("a put-away chat that asks keeps its project's row with a red count", () => {
    const sessions = [jarvis, chat("cv-chat", "p-cv", CV, { awaiting: "question", hidden_at: "2026-12-29T10:00:00Z" })];
    const cv = row(sessions, "cv");
    expect(cv?.chats.map((c) => [c.id, c.state])).toEqual([["cv-chat", "asking"]]);
    const card = deriveJarvisProjects({ asks: [], projects: jarvisProjects(sessions) });
    expect(card.rows.map((r) => [r.project.name, r.seg.asks])).toEqual([["cv", 1]]);
  });

  it("a put-away project's other chats stay out of the row, only the asking one is listed", () => {
    const sessions = [
      jarvis,
      chat("cv-asks", "p-cv", CV, { awaiting: "question", hidden_at: "2026-12-29T10:00:00Z" }),
      chat("cv-works", "p-cv", CV, { busy: true, hidden_at: "2026-12-29T10:00:00Z" }),
    ];
    expect(row(sessions, "cv")?.chats.map((c) => c.id)).toEqual(["cv-asks"]);
  });

  it("a put-away project with nothing asking stays out", () => {
    const sessions = [jarvis, chat("cv-works", "p-cv", CV, { busy: true, hidden_at: "2026-12-29T10:00:00Z" })];
    expect(row(sessions, "cv")).toBeUndefined();
  });

  // Joe, 2026-12-30: "why in the world do i have 2 claude conductor rows in projects". A live main chat and a put-away
  // one of the same project each made an entry, so the put-away one's asking chat drew a second row.
  it("a live main chat and a put-away main chat of one project share one row that sums both", () => {
    const sessions = [
      jarvis,
      chat("cc-main", "p-cc", CC, { busy: true }),
      chat("cc-old", "p-cc", `${CC}/.claude/worktrees/old/tree`, { awaiting: "question", hidden_at: "2026-12-29T10:00:00Z" }),
    ];
    adoptSubchatsOn("cc-main");
    adoptSubchatsOn("cc-old");
    const rows = jarvisProjects(sessions).filter((p) => p.projectId === "p-cc");
    expect(rows).toHaveLength(1);
    expect(rows[0].chats.map((c) => c.id).sort()).toEqual(["cc-main", "cc-old"]);
    const card = deriveJarvisProjects({ asks: [], projects: jarvisProjects(sessions) });
    expect(card.rows).toHaveLength(1);
    expect(card.rows[0].seg.asks).toBe(1);
  });

  // Joe, 2026-12-30 (screenshot): claude_conductor and job-hunt each drew two rows (7/5/22 and 0/1/0; 1/0/0 and 0/0/3).
  // Every way a project gets a second source must still draw one row that sums them.
  describe("one row per project whatever makes its second source", () => {
    const NOW = Date.parse("2026-12-30T12:00:00Z");
    const JH = "C:/Users/joe/Projects/job-hunt";
    const done = (id, main, cwd, project) =>
      chat(id, project, cwd, { subchat_of: main, subchat_finished: true, progress: { state_since: "2026-12-30T08:00:00Z" } });
    const rowsOf = (sessions, id) => jarvisProjects(sessions, NOW).filter((p) => p.projectId === id);
    const cardRows = (sessions, id) => deriveJarvisProjects({ asks: [], projects: jarvisProjects(sessions, NOW) }).rows.filter((r) => r.project.projectId === id);

    beforeEach(() => {
      setProjectMainChatsForTest([
        { id: "p-jarvis", path: HOME, name: "jarvis-home", mainChatId: "jarvis" },
        { id: "p-cc", path: CC, name: "claude_conductor", mainChatId: null },
        { id: "p-jh", path: JH, name: "job-hunt", mainChatId: null },
      ]);
    });

    // job-hunt in the screenshot: 1/0/0 and 0/0/3. The pointed main chat works; a second main chat of the project is idle
    // and only has finished subs, which used to make a row of its own.
    it("a second main chat that only has finished subs joins the project row instead of drawing its own", () => {
      const sessions = [
        jarvis, chat("jh-a", "p-jh", JH, { busy: true }), chat("jh-b", "p-jh", `${JH}/.claude/worktrees/b/tree`, {}),
        done("jh-d1", "jh-b", `${JH}/.claude/worktrees/c/tree`, "p-jh"), done("jh-d2", "jh-b", `${JH}/.claude/worktrees/d/tree`, "p-jh"),
        done("jh-d3", "jh-b", `${JH}/.claude/worktrees/e/tree`, "p-jh"),
      ];
      adoptSubchatsOn("jh-a");
      adoptSubchatsOn("jh-b");
      setProjectMainChatsForTest([{ id: "p-jarvis", path: HOME, name: "jarvis-home", mainChatId: "jarvis" }, { id: "p-jh", path: JH, name: "job-hunt", mainChatId: "jh-a" }]);
      expect(rowsOf(sessions, "p-jh")).toHaveLength(1);
      expect(cardRows(sessions, "p-jh")[0].seg).toMatchObject({ run: 1, queue: 0, done: 3 });
    });

    // claude_conductor in the screenshot: 7/5/22 and 0/1/0, with Jarvis subs running in the same folder.
    it("a second main chat with a queued sub and a Jarvis sub that finished today share the first row's counts", () => {
      const sessions = [
        jarvis, chat("cc-a", "p-cc", CC, { busy: true }), chat("cc-b", "p-cc", `${CC}/.claude/worktrees/b/tree`, {}),
        chat("cc-b-held", "p-cc", `${CC}/.claude/worktrees/h/tree`, { subchat_of: "cc-b", progress: { waiting_for: "cc-a" } }),
        chat("cc-j-held", "p-cc", `${CC}/.claude/worktrees/j/tree`, { subchat_of: "jarvis", progress: { waiting_for: "cc-a" } }),
        done("cc-b-d", "cc-b", `${CC}/.claude/worktrees/x/tree`, "p-cc"), done("cc-j-d", "jarvis", `${CC}/.claude/worktrees/y/tree`, "p-cc"),
      ];
      adoptSubchatsOn("cc-a");
      adoptSubchatsOn("cc-b");
      setProjectMainChatsForTest([{ id: "p-jarvis", path: HOME, name: "jarvis-home", mainChatId: "jarvis" }, { id: "p-cc", path: CC, name: "claude_conductor", mainChatId: "cc-a" }]);
      expect(rowsOf(sessions, "p-cc")).toHaveLength(1);
      expect(cardRows(sessions, "p-cc")[0].seg).toMatchObject({ run: 1, queue: 2, done: 2 });
    });

    it("a live main chat, a put-away main chat that asks, and a queued Jarvis sub of one project", () => {
      const sessions = [
        jarvis, chat("cc-main", "p-cc", CC, { busy: true }),
        chat("cc-old", "p-cc", `${CC}/.claude/worktrees/old/tree`, { awaiting: "question", hidden_at: "2026-12-29T10:00:00Z" }),
        chat("cc-held", "p-cc", `${CC}/.claude/worktrees/held/tree`, { subchat_of: "jarvis", awaiting: "waiting" }),
      ];
      adoptSubchatsOn("cc-main");
      adoptSubchatsOn("cc-old");
      expect(rowsOf(sessions, "p-cc")).toHaveLength(1);
    });

    it("a put-away main chat with a queued Jarvis sub and a Jarvis sub that finished today", () => {
      const sessions = [
        jarvis, chat("cc-old", "p-cc", CC, { busy: true, hidden_at: "2026-12-29T10:00:00Z" }),
        chat("cc-held", "p-cc", `${CC}/.claude/worktrees/held/tree`, { subchat_of: "jarvis", awaiting: "waiting" }),
        done("cc-done", "jarvis", `${CC}/.claude/worktrees/done/tree`, "p-cc"),
        chat("cc-live", "p-cc", CC, { busy: true }),
      ];
      adoptSubchatsOn("cc-live");
      expect(rowsOf(sessions, "p-cc")).toHaveLength(1);
      expect(cardRows(sessions, "p-cc")).toHaveLength(1);
    });

  });

  it("a project that is not put away is listed whole, as before", () => {
    const sessions = [jarvis, chat("cv-asks", "p-cv", CV, { awaiting: "question" }), chat("cv-works", "p-cv", CV, { busy: true })];
    expect(row(sessions, "cv")?.chats.map((c) => c.id).sort()).toEqual(["cv-asks", "cv-works"]);
  });
});
