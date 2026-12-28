// @vitest-environment jsdom
// asserts: src/views/sessions/chat-dashboard/open-project.ts, src/views/sessions/chat-dashboard/projects-card-pops.ts, src/views/sessions/chat-dashboard/jarvis-zones.ts, src/views/sessions/chat-dashboard/feed-face.ts, src/views/sessions/chat-dashboard/chat-dashboard.ts

// Joe, 2026-12-28: "if I go into something like the Zirtue project, the ZNG project, it opens up a specific subchat. So
// let's fix that so that we always open up the project dashboard page". Jarvis is the one main chat, so a project like
// Zirtue has no main chat of its own and its Projects card row's `openId` is one of its subs or plain chats: every way
// into a project (the Plan panel's Open, the row menu's Open project, the phone's project line, a Feed face) opened that
// chat. They go to the project's dashboard page now.

import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";

const calls = { dashboard: [], chat: [] };
vi.mock("../src/views/sessions/session-controls", () => ({
  openProjectDashboard: (cwd, projectId) => calls.dashboard.push([cwd, projectId]),
  openChatById: (id) => calls.chat.push(id),
  openChatByIdThen: async (id) => { calls.chat.push(id); },
}));

const { projectDoorOf, openProject } = await import("../src/views/sessions/chat-dashboard/open-project.ts");
const { ProjectsCardPops } = await import("../src/views/sessions/chat-dashboard/projects-card-pops.ts");
const { renderJarvisProjects } = await import("../src/views/sessions/chat-dashboard/jarvis-zones.ts");
const { faceHtml, openFace } = await import("../src/views/sessions/chat-dashboard/feed-face.ts");

// Zirtue: no main chat, so the row names one of its subs.
const zirtue = (over = {}) => ({
  key: "project::zng", projectId: "zng", name: "Zirtue", cwd: "C:/work/zng-app", machineId: null, openId: "sub-zng-1",
  chats: [{ id: "sub-zng-1", name: "Fix login", isSub: true, state: "working", note: "working" }], ...over,
});
const rowOf = (project) => ({ project, shown: project.chats, more: null, seg: { run: 1, queue: 0, done: 0, asks: 0 }, git: null, todos: null });
const settle = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  calls.dashboard = [];
  calls.chat = [];
  document.body.innerHTML = "";
});

describe("where a project opens", () => {
  it("is its dashboard page for a local project, whatever chat its row names", () => {
    expect(projectDoorOf(zirtue(), [])).toEqual({ kind: "dashboard", cwd: "C:/work/zng-app", projectId: "zng" });
  });

  it("is its chat for another machine's project, Jarvis's own row and the No project folder", () => {
    expect(projectDoorOf(zirtue({ machineId: "m1" }), [])).toEqual({ kind: "chat", id: "sub-zng-1" });
    expect(projectDoorOf(zirtue({ openId: "jarvis" }), [{ session_id: "jarvis", jarvis: true }])).toEqual({ kind: "chat", id: "jarvis" });
    expect(projectDoorOf(zirtue({ cwd: "C:/Users/joe/conductor-no-project"}), [])).toEqual({ kind: "chat", id: "sub-zng-1" });
  });

  it("opens the dashboard page through session-controls", async () => {
    openProject(zirtue());
    await settle();
    expect(calls.dashboard).toEqual([["C:/work/zng-app", "zng"]]);
    expect(calls.chat).toEqual([]);
  });
});

describe("every way into a project", () => {
  it("the Plan panel's Open opens the dashboard page, not the row's sub", async () => {
    const root = document.createElement("div");
    document.body.append(root);
    const project = zirtue();
    root.innerHTML = renderJarvisProjects({ phone: false, rows: [rowOf(project)] }, null);
    const pops = new ProjectsCardPops(root);
    pops.setRows([rowOf(project)]);
    root.querySelector(".jpc-row").click();
    const open = document.querySelector('.jpc-pop-plan [data-jpc="open"]');
    expect(open).not.toBeNull();
    open.click();
    await settle();
    await settle();
    expect(calls.dashboard).toEqual([["C:/work/zng-app", "zng"]]);
    expect(calls.chat).toEqual([]);
    pops.dispose();
  });

  it("the phone's project line is a project open carrying the project's folder", () => {
    const host = document.createElement("div");
    const project = zirtue();
    host.innerHTML = renderJarvisProjects({ phone: true, rows: [rowOf(project)] }, project.key);
    const line = host.querySelector(".jv-open .jv-line-main");
    expect(line.dataset.act).toBe("jv-project");
    expect(line.dataset.cwd).toBe("C:/work/zng-app");
    expect(line.dataset.project).toBe("zng");
    expect(line.textContent).toContain("open project");
    const src = readFileSync("src/views/sessions/chat-dashboard/chat-dashboard.ts", "utf8");
    expect(src).toMatch(/name === "jv-project"[\s\S]{0,300}openProject\(/);
  });

  it("a Feed card's face opens its project's dashboard page", async () => {
    const host = document.createElement("div");
    host.innerHTML = faceHtml({ chatId: "sub-zng-1", kind: "question", cwd: "C:/work/zng-app", projectName: "Zirtue", machineId: null, openId: "sub-zng-1" }, "side");
    openFace(host.querySelector(".fd-face"));
    await settle();
    expect(calls.dashboard).toEqual([["C:/work/zng-app", null]]);
    expect(calls.chat).toEqual([]);
  });
});
