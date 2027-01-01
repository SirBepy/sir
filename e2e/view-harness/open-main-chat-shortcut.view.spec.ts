// asserts: src/views/sessions/session-controls.ts, src/views/sessions/pending-flow.ts, src/views/sessions/new-main-chat.ts, src/shared/shortcuts.ts
import { test, expect, type Page } from "@playwright/test";
import { mountView, SESSIONS_BASE_INVOKE, sessionInstance } from "./harness";

// Ctrl+O is what Ctrl+N was before Jarvis became the one main chat (Joe, 2026-12-30: "it was meant to
// open up a project... a main chat of a project"): the project picker from anywhere, then the picked
// project's main chat, a new one when it has none. It must not read the project on screen.

const ALPHA = "C:/Projects/alpha";
const BETA = "C:/Projects/beta";

const MAIN = sessionInstance({ session_id: "main-1", name: "CV redesign", pid: 101, cwd: ALPHA, project_id: "p-alpha", busy: false, awaiting: "done" });

const group = (id: string, path: string, name: string) => ({
  id, path, name, parent_segment: null, avatar: { kind: "none" }, tokens_7d: 0, live: 0,
  any_automated: false, last_active_at: null, path_exists: true,
  worktrees: [], last_worktree_path: null, last_start_folder_rel: null,
});

const PROJECTS = [
  { id: "p-alpha", path: ALPHA, name: "alpha", default_model: null, default_effort: null, main_chat_id: "main-1" },
  { id: "p-beta", path: BETA, name: "beta", default_model: null, default_effort: null, main_chat_id: null },
];

async function mount(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 800 });
  await mountView(page, {
    view: "sessions",
    invoke: {
      ...SESSIONS_BASE_INVOKE,
      list_instances: [MAIN],
      get_active_sessions: [MAIN],
      list_projects: PROJECTS,
      list_subchats_on: ["main-1"],
      list_project_groups: [group("g-alpha", ALPHA, "alpha"), group("g-beta", BETA, "beta")],
      list_claude_md_scopes: [],
      list_accounts: [],
      project_last_activity_at: 0,
      count_ai_todos: 0,
      resolve_project_account: null,
      get_history: [],
      load_history_page: { events: [], oldest_seq: 0, newest_seq: 0, has_more: false },
      get_session_drafts: { composer: null, auq: null, held: [], held_updated_at: null },
      context_status: null,
      list_slash_commands: [],
      list_auto_accept: [],
    },
  });
  await page.locator(".view-sessions .sessions-layout").waitFor();
}

const pending = (page: Page) => page.evaluate(async () => {
  const p = (await import("/views/sessions/state.ts")).state.pendingNewSession;
  return p ? { path: p.projectPath, newMainChat: p.config.newMainChat === true } : null;
});

test.describe("view-harness / Ctrl+O picks a project and opens its main chat", () => {
  test("Ctrl+O opens the project picker, whichever chat or page is on screen", async ({ page }) => {
    await mount(page);
    await page.keyboard.press("Control+o");
    await expect(page.locator(".project-picker-modal")).toBeVisible();
    await expect(page.locator(".project-picker-row")).toHaveCount(2);
  });

  test("a project that has a main chat opens it", async ({ page }) => {
    await mount(page);
    await page.keyboard.press("Control+o");
    await page.locator(".project-picker-row", { hasText: "alpha" }).click();
    await expect.poll(() => page.evaluate(async () => (await import("/views/sessions/state.ts")).state.selectedId)).toBe("main-1");
    expect(await pending(page)).toBeNull();
  });

  test("a project with no main chat gets a draft of a new one in its own folder", async ({ page }) => {
    await mount(page);
    await page.keyboard.press("Control+o");
    await page.locator(".project-picker-row", { hasText: "beta" }).click();
    await expect.poll(() => pending(page)).toEqual({ path: BETA, newMainChat: true });
  });

  test("Ctrl+N has no default keys", async ({ page }) => {
    await mount(page);
    await page.keyboard.press("Control+n");
    await expect(page.locator(".project-picker-modal")).toHaveCount(0);
  });
});
// Reviewed 2026-12-30 (openChatById switches in place on Chats, a new-chat draft's header leads with the arrow to Jarvis, the phone's back leaves a project page and a draft): nothing this spec asserts changed; run after the change and it passes (changelog-assets was not run: it rewrites its pictures).
// Reviewed 2026-12-31 (the characters feature is gone: no character pick, portrait or sounds item, Characters page or phone sounds toggle): what this spec asserts is unchanged, run after the change and passing (or red on pristine HEAD too).
