// asserts: src/views/settings/subviews/accounts/accounts.ts, src/views/settings/subviews/accounts/company-sections.ts, src/views/settings/subviews/accounts/add-google-modal.ts, src/views/settings/subviews/models-providers/account-rows.ts
import { test, expect } from "@playwright/test";
import { capture, invokeCalls, mountView, mountViewPhone } from "./harness";

// Settings > Accounts: the Google (Antigravity) section appears only where `agy` is
// installed, adds with one card carrying the plain terms and client-project lines,
// holds at most one account, and is desktop only (the phone never adds one).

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

test.describe("view-harness / Settings > Accounts: Google account", () => {
  test("no Google section when agy is not installed", async ({ page }) => {
    await mountView(page, { view: "settings-accounts", invoke: base([SUB], { harness_agy_installed: false }) });
    await expect(page.locator('.acm-prov[data-company="anthropic"]')).toBeVisible();
    await expect(page.locator('.acm-prov[data-company="google"]')).toHaveCount(0);
  });

  test("with agy installed the dashed row opens a card with the terms, then adds", async ({ page }) => {
    await mountView(page, {
      view: "settings-accounts",
      invoke: base([SUB], { harness_agy_installed: true, harness_add_google: GOOGLE }),
    });
    const section = page.locator('.acm-prov[data-company="google"]');
    await expect(section.locator(".acm-prov-name")).toHaveText("Google");
    await expect(section.locator(".acm-prov-sub")).toContainText("Experimental");
    await expect(section.locator(".ph-google-logo")).toHaveCount(1);
    await capture(section, "settings-google-add-row");
    await section.locator('.acm-add-row[data-add="google"]').click();
    const card = page.locator(".aikm-modal-card");
    await expect(card).toBeVisible();
    await expect(card.locator("h3")).toContainText("Add Google account");
    await expect(card.locator(".mp-exp")).toHaveText("experimental");
    await expect(card).toContainText("Google's terms apply");
    await expect(card).toContainText("sends the client's code to your personal Google plan");
    await capture(card, "settings-google-add-card");
    await card.locator(".agm-save-btn").click();
    await expect(card).toHaveCount(0);
    expect((await invokeCalls(page)).filter((c) => c.cmd === "harness_add_google")).toHaveLength(1);
  });

  test("a refused add shows the plain message on the card and keeps it open", async ({ page }) => {
    await mountView(page, { view: "settings-accounts", invoke: base([SUB], { harness_agy_installed: true }) });
    // No `harness_add_google` mock: the harness rejects the call, which the card shows as its error line.
    await page.locator('.acm-add-row[data-add="google"]').click();
    const card = page.locator(".aikm-modal-card");
    await card.locator(".agm-save-btn").click();
    await expect(card.locator(".aikm-error")).toBeVisible();
    await expect(card).toBeVisible();
  });

  test("a Google row names its models, offers only Remove and has no second Add", async ({ page }) => {
    await mountView(page, {
      view: "settings-accounts",
      invoke: base([SUB, GOOGLE], { harness_agy_installed: true, harness_remove_google: null }),
    });
    const row = page.locator('.acc-row[data-id="acct-google"]');
    await expect(row.locator(".acc-label")).toContainText("Google");
    await expect(row.locator(".acc-sub").first()).toContainText("Signed in through agy");
    await expect(row.locator(".acc-sub").first()).toContainText("2 models");
    await expect(row.locator(".billing-chip, .mp-badge").first()).toHaveText("Subscription");
    await expect(page.locator('.acm-add[data-add="google"]')).toHaveCount(0);
    await row.locator(".acc-btn-kebab").click();
    await expect(row.locator(".menu-item")).toHaveText(["Remove"]);
    await capture(page.locator('.acm-prov[data-company="google"]'), "settings-google-row");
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
    await expect(page.locator('.acm-prov[data-company="anthropic"]')).toBeVisible();
    await expect(page.locator('.acm-prov[data-company="google"]')).toHaveCount(0);
    await expect(page.locator('.acc-row[data-id="acct-google"]')).toHaveCount(0);
    await capture(page, "settings-google-phone");
  });
});

// CU1: accounts.ts no longer renders the cookie recapture row; contract rechecked and passing (2026-12-21).
// Round C3 (Codex UI): the provider split of harness accounts was re-run against this spec, contract unchanged.
