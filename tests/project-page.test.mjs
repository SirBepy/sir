// @vitest-environment jsdom
// asserts: src/views/sessions/project-page.ts
// asserts: src/views/sessions/state.ts
// asserts: src/views/sessions/chat-dashboard/project-scope-source.ts
// asserts: src/views/sessions/active-session-composer.ts

// Joe, 2026-12-29: one project dashboard, with the Feed, the running work and a message box to chat from. The page is Jarvis's
// own pane scoped to the project; what is typed there goes to Jarvis tagged with the project, any other chat taking the pane
// leaves the page, and Jarvis's home leaves it too.

import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../src/views/sessions/session-controls", () => ({ selectInChats: vi.fn() }));
// A jsdom window reads as a remote one (the phone's page), which keeps the old stats page: this is the desktop's.
vi.mock("../src/shared/transport", async (orig) => ({ ...(await orig()), isRemote: () => false }));
vi.mock("../src/shared/ipc", () => ({ invoke: vi.fn(async () => ({ session_id: "jarvis-1" })) }));

const { state, setActiveSession } = await import("../src/views/sessions/state.ts");
const page = await import("../src/views/sessions/project-page.ts");
const { setProjectMainChatsForTest } = await import("../src/views/sessions/project-main-chats.ts");
const { scopeOf } = await import("../src/views/sessions/chat-dashboard/project-scope-source.ts");

const text = (t) => ({ type: "text", text: t });
const inst = (id, over = {}) => ({ session_id: id, kind: "interactive", cwd: "C:/work/a", project_id: "p-a", ...over });

beforeEach(() => {
  state.projectPage = null;
  state.sessions = [inst("jarvis-1", { jarvis: true, cwd: "C:/jarvis", project_id: "p-jarvis" })];
  setProjectMainChatsForTest([{ id: "p-a", path: "C:/work/a", name: "Alpha", mainChatId: null }]);
});

describe("a message typed on a project's page", () => {
  it("is tagged with the project, so Jarvis starts its work in that repo", async () => {
    await page.openProjectPage("C:/work/a", null);
    expect(state.projectPage).toMatchObject({ cwd: "C:/work/a", projectId: "p-a", jarvisId: "jarvis-1" });
    const sent = page.withProjectTag([text("fix the login")], "jarvis-1");
    expect(sent).toHaveLength(2);
    expect(sent[0].text).toContain("Alpha");
    expect(sent[0].text).toContain("C:/work/a");
    expect(sent[1]).toEqual(text("fix the login"));
  });

  it("goes untouched on Jarvis's own screen and in any other chat", async () => {
    const blocks = [text("hello")];
    expect(page.withProjectTag(blocks, "jarvis-1")).toBe(blocks);
    await page.openProjectPage("C:/work/a", null);
    expect(page.withProjectTag(blocks, "some-other-chat")).toBe(blocks);
  });
});

describe("leaving a project's page", () => {
  it("any other chat taking the pane leaves it, Jarvis keeps it, and an emptied pane keeps it", async () => {
    await page.openProjectPage("C:/work/a", null);
    setActiveSession("jarvis-1");
    expect(state.projectPage).not.toBeNull();
    setActiveSession(null);
    expect(state.projectPage).not.toBeNull();
    setActiveSession("sub-1");
    expect(state.projectPage).toBeNull();
  });

  it("leaveProjectPage goes back to Jarvis's home", async () => {
    await page.openProjectPage("C:/work/a", null);
    page.leaveProjectPage();
    expect(state.projectPage).toBeNull();
  });
});

describe("the project a page is scoped to", () => {
  it("holds the chats that list under it, never Jarvis", () => {
    const sessions = [
      inst("jarvis-1", { jarvis: true, cwd: "C:/work/a", project_id: "p-a" }),
      inst("sub-a", { subchat_of: "jarvis-1" }),
      inst("chat-b", { cwd: "C:/work/b", project_id: "p-b" }),
    ];
    const scope = scopeOf({ cwd: "C:/work/a", projectId: null }, sessions, new Set());
    expect(scope?.name).toBe("Alpha");
    expect([...scope.chatIds]).toEqual(["sub-a"]);
  });

  it("is none for a folder that is no configured project", () => {
    expect(scopeOf({ cwd: "C:/nowhere", projectId: null }, [], new Set())).toBeNull();
  });
});
