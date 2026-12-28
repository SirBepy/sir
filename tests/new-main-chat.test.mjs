// @vitest-environment jsdom
//
// Ctrl+N with Jarvis as the one main chat: on a project's page or in a project's chat it opens a
// new main chat of that project's own (a group's home repo), which never routes its first message
// to Jarvis; on Jarvis it still opens the project picker.

import { describe, it, expect, vi, beforeEach } from "vitest";

const listProjects = vi.fn();
vi.mock("../src/shared/api.ts", () => ({ api: { listProjects: (...a) => listProjects(...a), listRepoGroups: async () => [] } }));
const resolveNewChatConfig = vi.fn(async () => ({ model: "opus", effort: "high", subchatsOn: true }));
vi.mock("../src/views/sessions/new-chat-config.ts", () => ({ resolveNewChatConfig: (...a) => resolveNewChatConfig(...a) }));
const startNewSession = vi.fn(async () => {});
vi.mock("../src/views/sessions/pending-flow.ts", () => ({
  startNewSession: (...a) => startNewSession(...a),
  startNewSessionWithFavorite: vi.fn(async () => {}),
  resumeDraft: vi.fn(async () => {}),
  resumeParkedDraft: vi.fn(async () => {}),
}));
vi.mock("../src/views/sessions/active-session.ts", () => ({ selectSession: vi.fn(async () => {}), dismountActivePane: vi.fn() }));
vi.mock("../src/views/sessions/session-thinking-bar.ts", () => ({ updateThinkingBar: vi.fn() }));
vi.mock("../src/shared/navigation.ts", () => ({ showView: vi.fn(), getActiveView: vi.fn(() => "sessions") }));
vi.mock("../src/views/sessions/permission-modal/index.ts", () => ({ dismissQuestionCard: vi.fn() }));

const { state } = await import("../src/views/sessions/state.ts");
const { setProjectMainChatsForTest, newMainChatHome } = await import("../src/views/sessions/project-main-chats.ts");
const { setCachedRepoGroups } = await import("../src/shared/repo-groups.ts");
const { adoptSubchatsOn } = await import("../src/views/sessions/permission-modal/gating.ts");
const { draftRouteTarget } = await import("../src/views/sessions/draft-subchats.ts");
const { newMainChatTarget } = await import("../src/views/sessions/new-main-chat.ts");
const { triggerNewSessionGlobal, setPaneRef } = await import("../src/views/sessions/session-controls.ts");

const inst = (over = {}) => ({
  session_id: "s", pid: 1, cwd: "C:/Projects/cv", project_id: "p-cv", kind: "interactive", is_remote: false,
  started_at: "2026-12-28T10:00:00Z", transcript_path: null, name: "chat", ended_at: null, end_reason: null,
  busy: false, awaiting: null, closing: false, subchat_of: null, subchat_finished: false, progress: { plan: null, state_since: null },
  ...over,
});
const JARVIS = inst({ session_id: "jv", cwd: "C:/Users/x/jarvis-home", project_id: "p-jv", jarvis: true });

beforeEach(() => {
  vi.clearAllMocks();
  setProjectMainChatsForTest([
    { id: "p-cv", path: "C:/Projects/cv", name: "cv-site", mainChatId: null },
    { id: "p-api", path: "C:/Projects/zirtue-api", name: "zirtue-api", mainChatId: null },
    { id: "p-web", path: "C:/Projects/zirtue-web", name: "zirtue-web", mainChatId: null },
    { id: "p-none", path: "C:/Users/x/Documents/ObsidianVault", name: "No project", mainChatId: null },
    { id: "p-jv", path: "C:/Users/x/jarvis-home", name: "jarvis-home", mainChatId: null },
  ]);
  setCachedRepoGroups([{ id: "g-z", name: "Zirtue", repos: ["p-web", "p-api"], home_repo_id: "p-api", defaults: {} }]);
  state.sessions = [JARVIS];
  state.selectedId = null;
  state.pendingNewSession = null;
  state.dashboardOpen = false;
  state.launchNewChatCallback = vi.fn();
  setPaneRef(document.createElement("div"));
  adoptSubchatsOn("jv");
});

describe("newMainChatHome", () => {
  it("is the project's own folder, and a group member's group home repo named by the group", () => {
    expect(newMainChatHome("c:\\projects\\CV\\", null)).toEqual({ path: "C:/Projects/cv", name: "cv-site" });
    expect(newMainChatHome("C:/Projects/zirtue-web", null)).toEqual({ path: "C:/Projects/zirtue-api", name: "Zirtue" });
  });

  it("prefers the project id, since a sub runs in a worktree folder", () => {
    expect(newMainChatHome("C:/Projects/cv/.claude/worktrees/sub-1/tree", "p-cv")?.path).toBe("C:/Projects/cv");
  });

  it("is null for the No project folder and a folder that is no project", () => {
    expect(newMainChatHome("C:/Users/x/Documents/ObsidianVault", null)).toBeNull();
    expect(newMainChatHome("C:/elsewhere", null)).toBeNull();
  });
});

describe("newMainChatTarget", () => {
  it("is the project page's project when one is open", () => {
    expect(newMainChatTarget({ cwd: "C:/Projects/zirtue-web", projectId: "p-web" })).toEqual({ path: "C:/Projects/zirtue-api", name: "Zirtue" });
  });

  it("is the open chat's project, a Jarvis sub's own project included", () => {
    state.sessions = [JARVIS, inst({ session_id: "sub", cwd: "C:/Projects/cv/.claude/worktrees/sub-1/tree", subchat_of: "jv" })];
    state.selectedId = "sub";
    expect(newMainChatTarget(null)?.path).toBe("C:/Projects/cv");
  });

  it("is null on Jarvis, a paired machine's chat and an empty pane", () => {
    expect(newMainChatTarget(null)).toBeNull();
    state.selectedId = "jv";
    expect(newMainChatTarget(null)).toBeNull();
    state.sessions = [JARVIS, inst({ session_id: "far", machine: { id: "m", label: "Laptop" } })];
    state.selectedId = "far";
    expect(newMainChatTarget(null)).toBeNull();
  });
});

describe("Ctrl+N", () => {
  it("in a project's chat opens a new main chat draft there, which does not go to Jarvis", async () => {
    state.sessions = [JARVIS, inst({ session_id: "c1" })];
    state.selectedId = "c1";
    triggerNewSessionGlobal();
    await vi.waitFor(() => expect(state.launchNewChatCallback).toHaveBeenCalled());
    const [project, config] = state.launchNewChatCallback.mock.calls[0];
    expect(project).toEqual({ path: "C:/Projects/cv", name: "cv-site" });
    expect(config).toMatchObject({ subchatsOn: true, newMainChat: true });
    expect(startNewSession).not.toHaveBeenCalled();

    // The draft it opens starts a chat of its own; an ordinary draft there goes to Jarvis.
    state.pendingNewSession = { placeholderId: "pending-1", projectPath: "C:/Projects/cv", projectName: "cv-site", config };
    expect(draftRouteTarget(config)).toBeNull();
    expect(draftRouteTarget({ model: "opus", effort: "high" })?.viaJarvis).toBe(true);
  });

  it("opens one draft for a double press, and none when another chat is picked while it loads", async () => {
    state.sessions = [JARVIS, inst({ session_id: "c1" })];
    state.selectedId = "c1";
    triggerNewSessionGlobal();
    triggerNewSessionGlobal();
    await vi.waitFor(() => expect(state.launchNewChatCallback).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 0));
    expect(state.launchNewChatCallback).toHaveBeenCalledTimes(1);

    let release;
    resolveNewChatConfig.mockImplementationOnce(() => new Promise((r) => { release = r; }));
    triggerNewSessionGlobal();
    state.selectedId = "jv";
    release({ model: "opus", effort: "high", subchatsOn: true });
    await new Promise((r) => setTimeout(r, 0));
    expect(state.launchNewChatCallback).toHaveBeenCalledTimes(1);
  });

  it("opens nothing when the project page it was pressed on is closed while it loads", async () => {
    const { startNewMainChat } = await import("../src/views/sessions/new-main-chat.ts");
    state.dashboardOpen = true;
    let release;
    resolveNewChatConfig.mockImplementationOnce(() => new Promise((r) => { release = r; }));
    const done = startNewMainChat({ path: "C:/Projects/cv", name: "cv-site" });
    state.dashboardOpen = false;
    release({ model: "opus", effort: "high", subchatsOn: true });
    await done;
    expect(state.launchNewChatCallback).not.toHaveBeenCalled();
  });

  it("on Jarvis opens the project picker as before", () => {
    state.selectedId = "jv";
    triggerNewSessionGlobal();
    expect(startNewSession).toHaveBeenCalled();
    expect(state.launchNewChatCallback).not.toHaveBeenCalled();
  });
});
