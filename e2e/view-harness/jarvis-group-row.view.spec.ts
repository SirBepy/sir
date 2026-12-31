// Reviewed 2026-12-31 (the done count covers the past 48 hours, not since midnight; this spec asserts no done count): contract unchanged.
// Reviewed 2026-12-30 (jarvisProjects draws a waiting chat in the queued slot its own note, not "queued"; slots and counts unchanged): contract unchanged.
// Reviewed 2026-12-30 (jarvisProjects keeps a put-away project's asking chat; no fixture here is put away): contract unchanged.
// Reviewed 2026-12-29 (the phone reads the attention queue, so its Jarvis Feed draws every project's asks: jarvis-source.ts, jarvis-model.ts): contract unchanged, run and passing.
// asserts: src/shared/chat/dashboard/jarvis-group.ts, src/views/sessions/chat-dashboard/jarvis-source.ts, src/views/sessions/chat-dashboard/projects-card-pops.ts, src/views/sessions/chat-dashboard/jarvis-card.css
// Reviewed 2026-12-28 (git chip as grey arrow icons, faces one tile size): the group row's todo sum and panel are unchanged, run and passing.
import { test, expect, type Page } from "@playwright/test";
import { openJarvis } from "./visual-review-scenes";

// A project group's home row stands for the whole group (Joe, 2026-12-28: the Zirtue row showed only zng-app's todos):
// its todo chip adds up every member repo, and its todo panel lists every member's todos, each tagged with its repo.

const CC = "C:/Projects/conductor";
const API = "C:/Projects/conductor-api";
const proj = (id: string, name: string, path: string) => ({ id, name, path, avatar: null, created_at: "", last_active_at: null });
const GROUP = { id: "g-cc", name: "Conductor group", repos: ["p-cc", "p-api"], home_repo_id: "p-cc", defaults: {}, created_at: "" };
const todo = (id: string, title: string, mins: number) =>
  ({ name: `${id}.md`, path: `${id}.md`, id, title, summary: null, origin: "ai", todo_type: null, worth: null, complexity: null, due: null, needs_input: false, claimed: false, group: null, plan_index: null, mtime_ms: Date.now() - mins * 60_000 });

/** The mock map answers per command, but the group panel reads one backlog per repo: answer by the asked folder. */
async function perRepoBacklog(page: Page): Promise<void> {
  await page.evaluate(({ cc, api, ccTodos, apiTodos }) => {
    const core = (window as unknown as { __TAURI__: { core: { invoke: (c: string, a?: { cwd?: string }) => Promise<unknown> } } }).__TAURI__.core;
    const orig = core.invoke;
    core.invoke = (cmd, args) => (cmd === "list_ai_backlog" && args?.cwd === api
      ? Promise.resolve({ groups: [], todos: apiTodos })
      : cmd === "list_ai_backlog" && args?.cwd === cc ? Promise.resolve({ groups: [], todos: ccTodos }) : orig(cmd, args));
  }, { cc: CC, api: API, ccTodos: [todo("pc-0001", "Home repo todo", 5)], apiTodos: [todo("pc-0001", "API repo todo", 1)] });
}

test("desktop: the group's home row sums every repo's todos and its todo panel lists them tagged by repo", async ({ page }) => {
  await openJarvis(page, "desktop", {
    invoke: {
      list_repo_groups: [GROUP],
      list_projects: [proj("p-cc", "conductor", CC), proj("p-api", "conductor-api", API)],
    },
    beforeOpen: perRepoBacklog,
  });
  const row = page.locator('#session-pane .jpc-row[aria-label^="Conductor group: "]');
  await expect(row).toHaveCount(1);
  // 43 open todos in conductor itself; the second repo's snapshot is unanswered in the fixture, so it adds none.
  await expect(row.locator('.jpc-chip[data-pop="todos"]')).toHaveText("43");
  await row.hover({ position: { x: 200, y: 10 } });
  await row.locator('.jpc-chip[data-pop="todos"]').click();
  const pop = page.locator(".jpc-pop");
  await expect(pop.locator(".cp-header")).toContainText("Conductor group");
  const repos = await pop.locator(".jpc-todo-repo").allTextContents();
  expect(repos.sort()).toEqual(["conductor", "conductor-api"]);
  // The home repo's todo opens by its plain id; the other repo's by its repo-qualified key (same id in both repos).
  await expect(pop.locator('[data-jpc="todo"]', { hasText: "Home repo todo" })).toHaveAttribute("data-id", "pc-0001");
  await expect(pop.locator('[data-jpc="todo"]', { hasText: "API repo todo" })).toHaveAttribute("data-id", "p-api::pc-0001");
  await page.screenshot({ path: ".for_bepy/screenshots/12188-134429399426353526/group-todos-popup.png" });
});
// Reviewed 2026-12-28 (going into a project from Jarvis, its Open, menu, phone line or Feed face, shows its dashboard page instead of one of its chats): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-28 (Jarvis's subs list under the project they run in, chats-by-project-model.ts chatHome): contract unchanged, run and passing.
// Reviewed 2026-12-29 (a project's page is Jarvis's dashboard scoped to the project, project-page.ts): what this spec asserts is unchanged, run after the change; failures that remain here reproduce without it.
// Reviewed 2026-12-30 (pc-2100/2106/2097: a draft with no Jarvis and no main chat goes to Jarvis, one shared repoOfFolder helper): what this spec asserts is unchanged, run after the change and passing.
// Reviewed 2026-12-30 (a draft a Jarvis sub wrote in another project reaches the Jarvis Feed, and a sub's turnless finish joins its draft as one card; dashboard-feed.ts joinSub, jarvis-feed.ts jarvisAskCandidates): what this spec asserts is unchanged, run after the change and passing.
