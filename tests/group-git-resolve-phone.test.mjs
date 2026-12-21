// @vitest-environment jsdom

// The phone's chat menu gets the group's git chip too: its transport has no
// `list_repo_groups` row, so the groups are read from `get_settings` (open to the phone),
// the same daemon data, and the group's repos from `list_projects`.

import { describe, it, expect, vi, beforeEach } from "vitest";

const state = { remote: true, settings: null, calls: [] };
vi.mock("../src/shared/transport.ts", () => ({ isRemote: () => state.remote }));
vi.mock("../src/shared/api.ts", () => ({
  api: {
    getSettings: vi.fn(async () => {
      state.calls.push("get_settings");
      if (state.settings === null) throw new Error("link down");
      return state.settings;
    }),
    listRepoGroups: vi.fn(async () => { state.calls.push("list_repo_groups"); return state.settings?.repo_groups ?? []; }),
    listProjects: vi.fn(async () => PROJECTS),
  },
}));

const PROJECTS = [
  { id: "p1", name: "zng-app", path: "C:\\Projects\\zng-app", main_chat_id: "main-1" },
  { id: "p2", name: "zng-api", path: "C:\\Projects\\zng-api", main_chat_id: null },
];
const GROUP = { id: "g1", name: "Zirtue", repos: ["p1", "p2"], home_repo_id: "p1", defaults: {}, created_at: "" };
const MAIN = { session_id: "main-1", project_id: "p1", kind: "interactive", cwd: "C:\\Projects\\zng-app", pid: 1 };

const { resolveGroupGit, resetGroupGitResolveForTest } = await import("../src/views/sessions/group-git-resolve.ts");
const { setCachedRepoGroups } = await import("../src/shared/repo-groups.ts");
const { setProjectMainChatsForTest } = await import("../src/views/sessions/project-main-chats.ts");
const { adoptSubchatsOn } = await import("../src/views/sessions/permission-modal/gating.ts");

beforeEach(() => {
  // The pointed main chat of p1: open, in main-chat mode, named by the project's pointer.
  adoptSubchatsOn("main-1");
  setProjectMainChatsForTest(PROJECTS.map((p) => ({ id: p.id, path: p.path, name: p.name, mainChatId: p.main_chat_id })));
  resetGroupGitResolveForTest();
  setCachedRepoGroups([]);
  state.remote = true;
  state.calls = [];
  state.settings = { repo_groups: [GROUP] };
});

describe("resolveGroupGit on the phone", () => {
  it("is the group's spec for the pointed main chat, read from the settings the phone may ask for", async () => {
    const spec = await resolveGroupGit(MAIN, [MAIN]);
    expect(spec?.name).toBe("Zirtue");
    expect(spec?.repos.map((r) => r.name)).toEqual(["zng-app", "zng-api"]);
    expect(state.calls).toEqual(["get_settings"]);
  });

  it("is null on the phone for a chat of a project in no group", async () => {
    state.settings = { repo_groups: [] };
    expect(await resolveGroupGit(MAIN, [MAIN])).toBeNull();
  });

  it("asks again at the next chat open after a failed read", async () => {
    state.settings = null;
    expect(await resolveGroupGit(MAIN, [MAIN])).toBeNull();
    state.settings = { repo_groups: [GROUP] };
    expect((await resolveGroupGit(MAIN, [MAIN]))?.name).toBe("Zirtue");
  });

  it("a settings reply with no repo_groups is a failed read, asked again at the next open", async () => {
    state.settings = { theme: "void" };
    expect(await resolveGroupGit(MAIN, [MAIN])).toBeNull();
    state.settings = { repo_groups: [GROUP] };
    expect((await resolveGroupGit(MAIN, [MAIN]))?.name).toBe("Zirtue");
    expect(state.calls).toEqual(["get_settings", "get_settings"]);
  });

  it("the desktop still reads list_repo_groups", async () => {
    state.remote = false;
    const spec = await resolveGroupGit(MAIN, [MAIN]);
    expect(spec?.name).toBe("Zirtue");
    expect(state.calls).toEqual(["list_repo_groups"]);
  });

  it("a chat on a paired machine never gets the chip", async () => {
    expect(await resolveGroupGit({ ...MAIN, machine: { id: "m", label: "Mac" } }, [MAIN])).toBeNull();
  });
});
