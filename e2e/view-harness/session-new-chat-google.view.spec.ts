// Reviewed 2027-01-01 (old Dashboard screen, Skills list, token tracker UI and Usage card chart button removed; router default is Chats, harness default route is a blank view): what this spec asserts is unchanged, run after it and passing except the cases red on untouched HEAD (feed-blockers, chat-dashboard, feed-rodge, continue-plan doors).
// asserts: src/views/sessions/model-effort-data.ts, src/views/sessions/model-effort-popover.ts, src/views/sessions/effort-popover.ts, src/views/sessions/model-effort-keys.ts, src/views/sessions/session-statusbar-model-effort.ts, src/views/sessions/subchats-gate.ts, src/shared/effort-presets.ts
// Reviewed 2026-12-28 (Ctrl+N and the project page's "+ New main chat" open a main chat of the project's own, a draft flagged newMainChat that never routes to Jarvis): nothing this spec asserts changed; run after the change and it passes.
import { test, expect, type Page } from "@playwright/test";
import { capture, mountView, mountViewPhone, SESSIONS_BASE_INVOKE, sessionInstance, openChat } from "./harness";

// A new chat on a Google (Harness) account opens on the account's default model, lists
// ONLY the models and efforts the account reported (never the Claude families or our
// five-step ladder), and may use subchats (G6a: a Google chat can be a main chat; its model and
// effort are kept as picked, since Claude's "raise to high" is not on its list).

const GOOGLE = {
  id: "acct-google", label: "Google", colour: "#4285f4", icon: "user", config_dir: "", chrome_profile_dir: "",
  email: "", org_uuid: "", subscription_tier: "", created_at: "2026-12-19T00:00:00Z", fleet_eligible: false, kind: "harness",
  harness: {
    provider: "google",
    models: [
      { id: "fake-hydrogen", label: "Fake Hydrogen", efforts: ["minimal", "deep"] },
      { id: "fake-neon-high", label: "Fake Neon", efforts: ["minimal", "deep"] },
    ],
    default_model: "fake-neon-high",
  },
};
const PROJECT = {
  id: "proj1", path: "C:/repo", name: "repo", parent_segment: null,
  avatar: { kind: "none" }, tokens_7d: 0, live: 0,
  any_automated: false, last_active_at: null, path_exists: true,
  worktrees: [], last_worktree_path: null, last_start_folder_rel: null,
};

const baseInvoke = (extra: Record<string, unknown> = {}) => ({
  ...SESSIONS_BASE_INVOKE,
  list_project_groups: [PROJECT], list_projects: [], list_accounts: [GOOGLE],
  resolve_project_account: null, project_last_activity_at: 0, count_ai_todos: 0,
  list_claude_md_scopes: [{ rel_path: "", label: "Repo root", nested: false }],
  get_settings: { theme: "void", default_account_id: "acct-google" },
  get_history: [],
  load_history_page: { events: [], oldest_seq: 0, newest_seq: 0, has_more: false },
  ...extra,
});

async function openDraft(page: Page): Promise<void> {
  await mountView(page, { view: "sessions", invoke: baseInvoke({ list_instances: [], get_active_sessions: [] }) });
  await page.locator(".view-sessions .sessions-layout").waitFor();
  await page.evaluate(async () => (await import("/views/sessions/session-controls.ts")).triggerNewSessionGlobal()); // New chat has no default keys
  await page.locator(".project-picker-row").click();
  await page.locator("#session-pane .session-composer .composer-textarea").waitFor();
}

test.describe("view-harness / new chat on a Google account", () => {
  test("the draft opens on the account's default model and lists only its own models and efforts", async ({ page }) => {
    await openDraft(page);
    const chip = page.locator("#session-pane .sb-model-effort-btn");
    await expect(chip).toContainText("fake-neon-high");
    await chip.click();
    const pop = page.locator(".sb-model-effort-popover");
    await expect(pop.locator('[data-me="model"] .sb-me-seg')).toHaveText(["Fake Hydrogen", "Fake Neon"]);
    await expect(pop.locator('[data-me="effort"] .sb-me-seg')).toHaveText(["minimal", "deep"]);
    // The Claude default (high) is not on the account's ladder, so the chat opens on its first effort.
    await expect(pop.locator('[data-me="effort"] .sb-me-seg.active')).toHaveText("minimal");
    await capture(page.locator("#session-pane"), "session-new-chat-google");
  });

  test("Use subchats is enabled and switchable: a Google chat can be a main chat, and its model and effort stay as picked", async ({ page }) => {
    await openDraft(page);
    const host = page.locator("#session-pane .draft-subchats, #session-pane .draft-subchats-card").first();
    const input = host.locator("input");
    await expect(input).toBeEnabled();
    await expect(host).not.toHaveAttribute("title", /Google/);
    // A new draft opens with the mode on (its project default), so switch off and on again.
    await expect(input).toBeChecked();
    await host.locator(".slider").click();
    await expect(input).not.toBeChecked();
    await host.locator(".slider").click();
    await expect(input).toBeChecked();
    // Claude's main-chat rule lifts effort to "high", which this account's models do not list.
    const chip = page.locator("#session-pane .sb-model-effort-btn");
    await expect(chip).toContainText("fake-neon-high");
    await chip.click();
    await expect(page.locator('.sb-model-effort-popover [data-me="effort"] .sb-me-seg.active')).toHaveText("minimal");
  });
});

test.describe("view-harness / live Google chat on a phone", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 800 } });

  test("the phone's model popup offers the account's models and efforts", async ({ page }) => {
    const chat = sessionInstance({ session_id: "g", name: "Gemini chat", pid: 101, model: "fake-neon-high", effort: "deep", cwd: "C:/repo", project_id: "proj1", account_id: "acct-google" });
    await mountViewPhone(page, { view: "sessions", invoke: baseInvoke({ list_instances: [chat], get_active_sessions: [chat], get_project_icon: null, get_project_tech: null }) });
    await openChat(page, "g");
    await page.locator("#session-pane .session-composer textarea").waitFor();
    await page.locator("#viewMoreBtn").tap();
    await page.locator('.msheet-chip[data-chip="model"]').tap();
    const both = page.locator(".sb-model-effort-popover");
    await expect(both).toBeInViewport();
    await expect(both.locator('[data-me="model"] .sb-me-seg')).toHaveText(["Fake Hydrogen", "Fake Neon"]);
    await expect(both.locator('[data-me="effort"] .sb-me-seg')).toHaveText(["minimal", "deep"]);
    await expect(both.locator('[data-me="effort"] .sb-me-seg.active')).toHaveText("deep");
    await capture(page, "session-new-chat-google-phone");
  });

  test("the phone's draft Use subchats switch is enabled on a Google account and turns on by touch", async ({ page }) => {
    await mountViewPhone(page, {
      view: "sessions",
      invoke: baseInvoke({
        list_instances: [], get_active_sessions: [], list_subchats_on: [],
        dashboard_list_targets: [{
          target: { kind: "group", id: "g-repo", name: "repo", repos: [{ cwd: "C:/repo", name: "repo", project_id: null }] },
          last_active_ms: 0, live_count: 0, question_count: 0, working_count: 0,
        }],
        set_composer_draft: { updated_at: "2026-12-22T00:00:00.000Z" },
        clear_composer_draft: { updated_at: "2026-12-22T00:00:00.000Z" },
        get_session_drafts: { composer: null, auq: null, held: [], held_updated_at: null },
        context_status: null, list_slash_commands: [], list_auto_accept: [],
      }),
    });
    await page.waitForFunction(() => typeof (window as unknown as { __launchDraftForTest?: unknown }).__launchDraftForTest === "function");
    await page.evaluate(() => {
      (window as unknown as { __launchDraftForTest: (p: { path: string; name: string }, c: { model: string; effort: string; accountId: string }) => void })
        .__launchDraftForTest({ path: "C:/repo", name: "repo" }, { model: "fake-neon-high", effort: "minimal", accountId: "acct-google" });
    });
    await page.locator("#session-pane .session-composer .composer-textarea").waitFor();
    const host = page.locator("#session-pane .draft-subchats, #session-pane .draft-subchats-card").first();
    const input = host.locator("input");
    await expect(input).toBeEnabled();
    await expect(host).not.toHaveAttribute("title", /Google/);
    await host.locator(".slider").tap();
    await expect(input).toBeChecked();
    await capture(page, "session-new-chat-google-subchats-phone");
  });
});
// Round C3 (Codex UI): the provider split of harness accounts was re-run against this spec, contract unchanged.
// Reviewed 2026-12-29 (a project's page is Jarvis's dashboard scoped to the project, project-page.ts): what this spec asserts is unchanged, run after the change; failures that remain here reproduce without it.
// Reviewed 2026-12-30 (openChatById switches in place on Chats, a new-chat draft's header leads with the arrow to Jarvis, the phone's back leaves a project page and a draft): nothing this spec asserts changed; run after the change and it passes (changelog-assets was not run: it rewrites its pictures).
// Reviewed 2026-12-30 (pc-2100/2106/2097: a draft with no Jarvis and no main chat goes to Jarvis, one shared repoOfFolder helper): what this spec asserts is unchanged, run after the change and passing.
