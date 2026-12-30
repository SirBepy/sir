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

  it("a project that is not put away is listed whole, as before", () => {
    const sessions = [jarvis, chat("cv-asks", "p-cv", CV, { awaiting: "question" }), chat("cv-works", "p-cv", CV, { busy: true })];
    expect(row(sessions, "cv")?.chats.map((c) => c.id).sort()).toEqual(["cv-asks", "cv-works"]);
  });
});
