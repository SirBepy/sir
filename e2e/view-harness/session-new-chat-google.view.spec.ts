// asserts: src/views/sessions/model-effort-data.ts, src/views/sessions/model-effort-popover.ts, src/views/sessions/effort-popover.ts, src/views/sessions/model-effort-keys.ts, src/views/sessions/session-statusbar-model-effort.ts, src/views/sessions/subchats-gate.ts, src/shared/effort-presets.ts
import { test, expect, type Page } from "@playwright/test";
import { capture, mountView, mountViewPhone, SESSIONS_BASE_INVOKE, sessionInstance } from "./harness";

// A new chat on a Google (Harness) account opens on the account's default model, lists
// ONLY the models and efforts the account reported (never the Claude families or our
// five-step ladder), and cannot use subchats (a sub cannot start under it yet).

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
  await page.locator(".view-sessions .view-header").waitFor();
  await page.keyboard.press("Control+n");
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

  test("Use subchats is off and disabled with a plain hint", async ({ page }) => {
    await openDraft(page);
    const host = page.locator("#session-pane .draft-subchats, #session-pane .draft-subchats-card").first();
    const input = host.locator("input");
    await expect(input).toBeDisabled();
    await expect(input).not.toBeChecked();
    await expect(host).toHaveAttribute("title", /not available on a Google account/);
  });
});

test.describe("view-harness / live Google chat on a phone", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 800 } });

  test("the phone's model popup offers the account's models and efforts", async ({ page }) => {
    const chat = sessionInstance({ session_id: "g", name: "Gemini chat", pid: 101, model: "fake-neon-high", effort: "deep", cwd: "C:/repo", project_id: "proj1", account_id: "acct-google" });
    await mountViewPhone(page, { view: "sessions", invoke: baseInvoke({ list_instances: [chat], get_active_sessions: [chat], list_session_characters: {}, get_project_icon: null, get_project_tech: null }) });
    await page.locator('#sessions-list li[data-session-id="g"]').first().tap();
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
});
