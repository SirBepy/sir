// Reviewed 2026-12-25 (Settings redesign S2: every account wears the icon and colour stored on it): the mocks store what the daemon stamps on a new account of each kind (harness.rs, api_credit.rs), since a stored look now wins over the provider table; what this spec asserts is unchanged.
// asserts: src/shared/account-chip.ts, src/shared/change-account-modal.ts, src/shared/provider-meta.ts
import { test, expect, type Locator, type Page } from "@playwright/test";
import { capture, mountView, SESSIONS_BASE_INVOKE } from "./harness";

// A Google (Harness) account is not a Claude plan: the Change account picker lists it
// under "Other providers" with its own badge and no 5h/7d dial (account-chip.ts
// isPlanAccount), and never as a plan to switch to.

const PERSONAL = {
  id: "acct-personal", label: "Personal", colour: "#8b5cf6", icon: "user", config_dir: "", chrome_profile_dir: "",
  email: "joe@example.com", org_uuid: "org-1", subscription_tier: "claude_max", created_at: "2026-01-01T00:00:00Z",
  fleet_eligible: false, kind: "subscription",
};
const GOOGLE = {
  id: "acct-google", label: "Google", colour: "#4285f4", icon: "google-logo", config_dir: "", chrome_profile_dir: "",
  email: "", org_uuid: "", subscription_tier: "", created_at: "2026-12-19T00:00:00Z", fleet_eligible: false, kind: "harness",
  harness: {
    provider: "google",
    models: [{ id: "fake-neon-high", label: "Fake Neon", efforts: ["low", "high"] }],
    default_model: "fake-neon-high",
  },
};
const PROJECT = {
  id: "proj1", path: "C:/repo", name: "repo", parent_segment: null,
  avatar: { kind: "none" }, tokens_7d: 0, live: 0,
  any_automated: false, last_active_at: null, path_exists: true,
  worktrees: [], last_worktree_path: null, last_start_folder_rel: null,
};

async function openPicker(page: Page): Promise<Locator> {
  await mountView(page, {
    view: "sessions",
    invoke: {
      ...SESSIONS_BASE_INVOKE,
      list_instances: [], get_active_sessions: [],
      list_project_groups: [PROJECT], list_projects: [], list_accounts: [PERSONAL, GOOGLE],
      resolve_project_account: null, project_last_activity_at: 0, count_ai_todos: 0,
      list_claude_md_scopes: [{ rel_path: "", label: "Repo root", nested: false }],
      get_settings: { theme: "void", default_account_id: "acct-personal" },
      get_history: [],
      load_history_page: { events: [], oldest_seq: 0, newest_seq: 0, has_more: false },
    },
  });
  await page.locator(".view-sessions .sessions-layout").waitFor();
  await page.evaluate(async () => (await import("/views/sessions/session-controls.ts")).triggerNewSessionGlobal()); // New chat has no default keys
  await page.locator(".project-picker-row").click();
  await page.locator("#session-pane .session-composer .composer-textarea").waitFor();
  await page.locator("#session-pane .sb-account-btn").click();
  const card = page.locator(".cam-modal-card");
  await expect(card).toBeVisible();
  return card;
}

test.describe("view-harness / account chip: a Google account is not a Claude plan", () => {
  test("the picker lists it under Other providers with its badge and no usage dial", async ({ page }) => {
    const card = await openPicker(page);
    await expect(card.locator(".cam-group-label")).toHaveText(["Subscriptions", "Other providers"]);
    const google = card.locator('[data-acc-id="acct-google"]');
    await expect(google.locator(".cam-row-name")).toHaveText("Google");
    await expect(google.locator(".account-icon-badge .ph-google-logo")).toHaveCount(1);
    await expect(google.locator(".oc-dial")).toHaveCount(0);
    await expect(card.locator('[data-acc-id="acct-personal"] .oc-dial')).toHaveCount(1);
    await capture(card, "google-account-picker");
  });
});
// Round C3 (Codex UI): the provider split of harness accounts was re-run against this spec, contract unchanged.
// Reviewed 2026-12-29 (a project's page is Jarvis's dashboard scoped to the project, project-page.ts): what this spec asserts is unchanged, run after the change; failures that remain here reproduce without it.
// Reviewed 2026-12-30 (openChatById switches in place on Chats, a new-chat draft's header leads with the arrow to Jarvis, the phone's back leaves a project page and a draft): nothing this spec asserts changed; run after the change and it passes (changelog-assets was not run: it rewrites its pictures).
// Reviewed 2026-12-31 (the characters feature is gone: no character pick, portrait or sounds item, Characters page or phone sounds toggle): what this spec asserts is unchanged, run after the change and passing (or red on pristine HEAD too).
