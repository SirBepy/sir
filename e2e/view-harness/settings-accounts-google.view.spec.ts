// asserts: src/views/settings/subviews/accounts/accounts.ts, src/views/settings/subviews/accounts/account-list-rows.ts, src/views/settings/subviews/accounts/add-account-modal.ts
import { test, expect, type Page } from "@playwright/test";
import { capture, invokeCalls, mountView, mountViewPhone } from "./harness";
import { pickCc } from "./cc-select-pick";

// Settings > Accounts: the Google (Antigravity) kind of the one Add account modal
// is offered only where `agy` is installed, shows the plain terms and
// client-project lines, adds at most one account, and is desktop only (the phone
// never lists or adds one).

const SUB = {
  id: "acct-sub", label: "Personal", colour: "#8b5cf6", icon: "user", config_dir: "", chrome_profile_dir: "",
  email: "joe@example.com", org_uuid: "org-1", subscription_tier: "claude_max", created_at: "2026-01-01T00:00:00Z",
  fleet_eligible: false, kind: "subscription",
};
const GOOGLE = {
  id: "acct-google", label: "Google", colour: "#4285f4", icon: "user", config_dir: "", chrome_profile_dir: "",
  email: "", org_uuid: "", subscription_tier: "", created_at: "2026-12-19T00:00:00Z", fleet_eligible: false, kind: "harness",
  harness: {
    provider: "google",
    models: [
      { id: "fake-neon-high", label: "Fake Neon", efforts: ["low", "high"] },
      { id: "fake-hydrogen", label: "Fake Hydrogen", efforts: ["low", "high"] },
    ],
    default_model: "fake-neon-high",
    tier: "fake-tier",
  },
};

const base = (accounts: unknown[], extra: Record<string, unknown> = {}) => ({
  list_accounts: accounts,
  get_settings: { theme: "void", default_account_id: "acct-sub" },
  get_auth_state_map: {},
  get_account_identity: { oauthAccount: null, tokenExpiresAt: null, refreshTokenExpiresAt: null, hasCookie: false, drift: false, driftMessage: null },
  get_terminal_identity: null,
  list_api_keys: [],
  get_api_credit_status: {},
  list_provider_usage: {},
  get_usage_map: {},
  list_auto_accept: [],
  list_subchats_on: [],
  ...extra,
});

const kindOption = (page: Page, kind: string) => page.locator(`#aam-kind option[value="${kind}"]`);

test.describe("view-harness / Settings > Accounts: Google account", () => {
  test("the Google kind is dimmed when agy is not installed", async ({ page }) => {
    await mountView(page, { view: "settings-accounts", invoke: base([SUB], { harness_agy_installed: false }) });
    await page.locator("#acc-add-btn").click();
    await expect(kindOption(page, "google")).toBeDisabled();
    await expect(kindOption(page, "google")).toContainText("install Antigravity (agy) on this PC first");
  });

  test("with agy installed the Google kind shows the terms, then adds", async ({ page }) => {
    await mountView(page, {
      view: "settings-accounts",
      invoke: base([SUB], { harness_agy_installed: true, harness_add_google: GOOGLE }),
    });
    await page.locator("#acc-add-btn").click();
    const modal = page.locator(".aam-modal");
    await pickCc(modal.locator("#aam-kind"), "google");
    await expect(modal.locator(".aam-form")).toContainText("Google's terms apply");
    await expect(modal.locator(".aam-form")).toContainText("sends the client's code to your personal Google plan");
    await expect(modal.locator(".aam-avatar .ph-google-logo")).toHaveCount(1);
    await page.waitForTimeout(300);
    await capture(modal, "settings-google-add-card");
    await modal.locator(".aam-save").click();
    await expect(modal).toHaveCount(0);
    expect((await invokeCalls(page)).filter((c) => c.cmd === "harness_add_google")).toHaveLength(1);
  });

  test("a refused add shows the plain message in the modal and keeps it open", async ({ page }) => {
    await mountView(page, { view: "settings-accounts", invoke: base([SUB], { harness_agy_installed: true }) });
    // No `harness_add_google` mock: the harness rejects the call, which the modal shows as its error line.
    await page.locator("#acc-add-btn").click();
    const modal = page.locator(".aam-modal");
    await pickCc(modal.locator("#aam-kind"), "google");
    await modal.locator(".aam-save").click();
    await expect(modal.locator(".aam-error")).toBeVisible();
    await expect(modal).toBeVisible();
  });

  test("a Google row names its plan, offers Edit and Remove, and a second one is dimmed", async ({ page }) => {
    await mountView(page, {
      view: "settings-accounts",
      invoke: base([SUB, GOOGLE], { harness_agy_installed: true, harness_remove_google: null }),
    });
    const row = page.locator('.acc-row[data-id="acct-google"]');
    await expect(row.locator(".acc-name")).toHaveText("Google");
    await expect(row.locator(".acc-sub")).toHaveText("Google fake-tier, through Antigravity");
    await page.locator("#acc-add-btn").click();
    await expect(kindOption(page, "google")).toContainText("already added");
    await page.locator(".aam-cancel").click();
    await row.locator(".acc-btn-kebab").click();
    await expect(row.locator(".menu-item")).toHaveText([/Edit/, /Remove/]);
    await capture(page.locator("#acc-list"), "settings-google-row");
    await row.locator('.menu-item[data-act="remove"]').click();
    await page.getByRole("button", { name: "Remove" }).last().click();
    await expect.poll(async () => (await invokeCalls(page)).filter((c) => c.cmd === "harness_remove_google").length).toBe(1);
  });
});

test.describe("view-harness / Settings > Accounts: Google account on the phone", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 800 } });

  test("the phone never lists or adds a Google account", async ({ page }) => {
    // No plan account here: the phone transport refuses get_account_identity, which a plan row asks for.
    await mountViewPhone(page, { view: "settings-accounts", invoke: base([GOOGLE]) });
    await expect(page.locator("#acc-list")).toBeVisible();
    await expect(page.locator('.acc-row[data-id="acct-google"]')).toHaveCount(0);
    await capture(page, "settings-google-phone");
  });
});

// CU1: accounts.ts no longer renders the cookie recapture row; contract rechecked and passing (2026-12-21).
// Round C3 (Codex UI): the provider split of harness accounts was re-run against this spec, contract unchanged.
// Settings S2 (2026-12-25): rewritten for the one flat list and the one Add account modal.
// Contract rechecked 2026-12-25 after the unused plain-text companyLine export left account-list-rows.ts; the drawn row is unchanged.
