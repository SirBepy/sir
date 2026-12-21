// The repo group "Zirtue" the group git popover specs open: a home repo with two commits to
// push and two uncommitted files, a repo that is ahead and behind, and one with nothing to do.
import type { Page } from "@playwright/test";
import { SESSIONS_BASE_INVOKE, sessionInstance } from "./harness";

const APP = "C:/Projects/zng-app";
const API = "C:/Projects/zng-api";
const ADMIN = "C:/Projects/zng-admin";

export const GROUP_MAIN = sessionInstance({ session_id: "main-1", name: "Group work", pid: 101, cwd: APP, project_id: "p-app", awaiting: "done" });

const PROJECTS = [
  { id: "p-app", path: APP, name: "zng-app", default_model: null, default_effort: null, main_chat_id: "main-1" },
  { id: "p-api", path: API, name: "zng-api", default_model: null, default_effort: null, main_chat_id: null },
  { id: "p-admin", path: ADMIN, name: "zng-admin", default_model: null, default_effort: null, main_chat_id: null },
];
export const GROUP = {
  id: "g1", name: "Zirtue", repos: ["p-app", "p-api", "p-admin"], home_repo_id: "p-app", created_at: 1760000000,
  defaults: { preferred_account_id: null, tracker: null, mcp_servers: [], broker_services: null },
};

const GIT: Record<string, unknown> = {
  [APP]: { branch: "develop", repo: "zng-app", ahead: 2, behind: 0, sha: "a", insertions: null, deletions: null },
  [API]: { branch: "main", repo: "zng-api", ahead: 1, behind: 1, sha: "b", insertions: null, deletions: null },
  [ADMIN]: { branch: "main", repo: "zng-admin", ahead: 0, behind: 0, sha: "c", insertions: null, deletions: null },
};
const DIRTY: Record<string, string[]> = { [APP]: ["a.ts", "b.ts"], [API]: [], [ADMIN]: [] };
const SHORT: Record<string, string> = { [APP]: "app", [API]: "api", [ADMIN]: "admin" };

function historyOf(cwd: string): unknown {
  const n = SHORT[cwd] ?? "repo";
  const now = Math.floor(Date.now() / 1000);
  return {
    entries: [
      { short_sha: `${n}0a1b`, message: `${n}: tighten the retry window on a flaky link`, pushed: n !== "app", timestamp: now - 3600 },
      { short_sha: `${n}0c2d`, message: `${n}: rename the session cache`, pushed: true, timestamp: now - 86400 },
      { short_sha: `${n}0e3f`, message: `${n}: drop the old import path`, pushed: true, timestamp: now - 3 * 86400 },
    ],
    has_more: false,
    has_upstream: true,
  };
}

type Params = Record<string, unknown> | undefined;
const cwdOf = (p: Params): string => String(p?.cwd);

/** The answers a spec's page needs to draw the group's main chat with its git chip. The phone's
 *  transport answers per call; the phone reads the groups from `get_settings`, so they ride there too.
 *  A desktop page's mock is plain data, so it calls `answerPerRepo` after mounting. */
export const GROUP_INVOKE = {
  ...SESSIONS_BASE_INVOKE,
  list_instances: [GROUP_MAIN],
  get_active_sessions: [GROUP_MAIN],
  list_subchats_on: ["main-1"],
  get_settings: { theme: "void", repo_groups: [GROUP] },
  list_projects: PROJECTS,
  list_repo_groups: [GROUP],
  get_git_info: (p: Params) => GIT[cwdOf(p)] ?? null,
  get_git_dirty: (p: Params) => DIRTY[cwdOf(p)] ?? [],
  get_commit_history: (p: Params) => historyOf(cwdOf(p)),
  load_history_page: { events: [], oldest_seq: 0, newest_seq: 0, has_more: false },
};

/** Desktop: wraps the page's mocked `invoke` so git, dirty files and commit history answer per repo folder. */
export async function answerPerRepo(page: Page): Promise<void> {
  const data = {
    git: GIT,
    dirty: DIRTY,
    history: Object.fromEntries(Object.keys(SHORT).map((cwd) => [cwd, historyOf(cwd)])),
  };
  await page.evaluate((d) => {
    const core = (window as unknown as { __TAURI__: { core: { invoke: (c: string, a?: Record<string, unknown>) => Promise<unknown> } } }).__TAURI__.core;
    const base = core.invoke;
    core.invoke = (cmd, args) => {
      const cwd = String(args?.cwd);
      if (cmd === "get_git_info") return Promise.resolve(d.git[cwd as keyof typeof d.git] ?? null);
      if (cmd === "get_git_dirty") return Promise.resolve(d.dirty[cwd as keyof typeof d.dirty] ?? []);
      if (cmd === "get_commit_history") return Promise.resolve(d.history[cwd] ?? null);
      return base(cmd, args);
    };
  }, data);
}
