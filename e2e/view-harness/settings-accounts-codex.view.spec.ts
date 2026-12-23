// asserts: src/views/settings/subviews/accounts/accounts.ts, src/views/settings/subviews/accounts/company-sections.ts, src/views/settings/subviews/accounts/add-codex-modal.ts, src/views/settings/subviews/models-providers/account-rows.ts
import { test, expect } from "@playwright/test";
import { capture, invokeCalls, mountView, mountViewPhone } from "./harness";

// Round C3: Settings > Accounts' ChatGPT (Codex) section, built to docs/design/codex-ui/ (desktop-settings-0..3).
// The dim "coming later" row stays where the Codex program is not on the machine; where it is, the section is an
// "Add ChatGPT account" row that opens the same card as the Google add, holds at most one account, offers only
// Remove, and is desktop only (the phone never lists or adds one).

const SUB = {
  id: "acct-sub", label: "Personal", colour: "#8b5cf6", icon: "user", config_dir: "", chrome_profile_dir: "",
  email: "joe@example.com", org_uuid: "org-1", subscription_tier: "claude_max", created_at: "2026-01-01T00:00:00Z",
  fleet_eligible: false, kind: "subscription",
};
const GOOGLE = {
  id: "acct-google", label: "Google", colour: "#4285f4", icon: "user", config_dir: "", chrome_profile_dir: "",
  email: "", org_uuid: "", subscription_tier: "", created_at: "2026-12-19T00:00:00Z", fleet_eligible: false, kind: "harness",
  harness: { provider: "antigravity", models: [{ id: "n", label: "N", efforts: ["low"] }], default_model: "n", tier: "Ultra" },
};
const CODEX = {
  id: "acct-codex", label: "ChatGPT", colour: "#10a37f", icon: "user", config_dir: "", chrome_profile_dir: "",
  email: "", org_uuid: "", subscription_tier: "", created_at: "2026-12-23T00:00:00Z", fleet_eligible: false, kind: "harness",
  harness: {
    provider: "codex",
    models: [{ id: "gpt-codex", label: "GPT Codex", efforts: ["low", "high"] }, { id: "gpt-mini", label: "GPT Mini", efforts: ["low"] }],
    default_model: "gpt-codex",
    tier: "Plus",
  },
};

const inHours = (h: number): string => new Date(Date.now() + h * 3_600_000).toISOString();
const win = (label: string, used: number, resets: string) => ({ label, used_pct: used, used: null, limit: null, resets_at: resets, group: null });
// Illustrative Codex read (UNVERIFIED until round C2c reads a real `account/rateLimits/read`).
const CODEX_READ = {
  account_id: "acct-codex", fetched_at: new Date().toISOString(), balances: [], spend: null, available: null, error: null, source: "codex",
  windows: [win("5h limit", 32, inHours(2.1)), win("Weekly limit", 11, inHours(130))],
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

test.describe("view-harness / Settings > Accounts: ChatGPT account", () => {
  test("without the Codex program the dim 'coming later' row stays and no ChatGPT section is drawn", async ({ page }) => {
    await mountView(page, { view: "settings-accounts", invoke: base([SUB], { harness_codex_installed: false }) });
    await expect(page.locator(".acm-prov-later")).toContainText("ChatGPT / Codex: coming later");
    await expect(page.locator('.acm-prov[data-company="codex"]')).toHaveCount(0);
    await capture(page.locator(".acm-prov-later"), "codex-built-desktop-settings-0-today");
  });

  test("with Codex installed the dashed row opens a card with the terms, then adds", async ({ page }) => {
    await mountView(page, {
      view: "settings-accounts",
      invoke: base([SUB], { harness_codex_installed: true, harness_add_codex: CODEX }),
    });
    const section = page.locator('.acm-prov[data-company="codex"]');
    await expect(section.locator(".acm-prov-name")).toHaveText("ChatGPT");
    await expect(section.locator(".acm-prov-sub")).toHaveText("Experimental, signs in through Codex");
    await expect(section.locator(".acm-prov-head .ph-open-ai-logo")).toHaveCount(1);
    await expect(section.locator(".acm-add-row b")).toHaveText("Add ChatGPT account");
    await expect(section.locator(".acm-add-row small")).toHaveText("Sign in with your ChatGPT plan, no API key");
    await expect(page.locator(".acm-prov-later")).toHaveCount(0);
    await capture(section, "codex-built-desktop-settings-1-add-row");
    await section.locator('.acm-add-row[data-add="codex"]').click();
    const card = page.locator(".aikm-modal-card");
    await expect(card).toBeVisible();
    await expect(card.locator("h3")).toContainText("Add ChatGPT account");
    await expect(card.locator(".mp-exp")).toHaveText("experimental");
    await expect(card.locator(".ph-open-ai-logo")).toHaveCount(1);
    await expect(card).toContainText("run codex login in a terminal first");
    await expect(card).toContainText("OpenAI's terms apply");
    await expect(card).toContainText("sends the client's code to your personal ChatGPT plan");
    await capture(card, "codex-built-desktop-settings-3-add-card");
    await card.locator(".acx-save-btn").click();
    await expect(card).toHaveCount(0);
    expect((await invokeCalls(page)).filter((c) => c.cmd === "harness_add_codex")).toHaveLength(1);
  });

  test("a refused add shows the plain message on the card and keeps it open", async ({ page }) => {
    await mountView(page, { view: "settings-accounts", invoke: base([SUB], { harness_codex_installed: true }) });
    // No `harness_add_codex` mock: the harness rejects the call, which the card shows as its error line.
    await page.locator('.acm-add-row[data-add="codex"]').click();
    const card = page.locator(".aikm-modal-card");
    await card.locator(".acx-save-btn").click();
    await expect(card.locator(".aikm-error")).toBeVisible();
    await expect(card).toBeVisible();
  });

  test("a ChatGPT row names its models and tier, offers only Remove, has no second Add and takes only itself away", async ({ page }) => {
    await mountView(page, {
      view: "settings-accounts",
      invoke: base([SUB, GOOGLE, CODEX], { harness_agy_installed: true, harness_codex_installed: true, harness_remove_codex: null, get_provider_usage: { usage: { "acct-codex": CODEX_READ }, tokens: {}, plan_usage: {} } }),
    });
    const section = page.locator('.acm-prov[data-company="codex"]');
    const row = section.locator('.acc-row[data-id="acct-codex"]');
    await expect(row.locator(".acc-label")).toContainText("ChatGPT");
    await expect(row.locator(".mp-ok")).toContainText("Signed in with ChatGPT · 2 models · Plus");
    await expect(row.locator(".mp-usage")).toHaveText(/^5h 32% · resets in .+ · week 11%$/);
    await expect(row.locator(".mp-badge").first()).toHaveText("Subscription");
    // Counted, not "visible": an icon-font glyph has no box until the font is ready.
    await expect(row.locator(".ph-open-ai-logo")).toHaveCount(1);
    await expect(page.locator('.acm-add[data-add="codex"]')).toHaveCount(0);
    // The Google account sits in its own section, not this one.
    await expect(section.locator('.acc-row[data-id="acct-google"]')).toHaveCount(0);
    await expect(page.locator('.acm-prov[data-company="google"] .acc-row[data-id="acct-google"] .mp-ok')).toContainText("Signed in through agy");
    await capture(section, "codex-built-desktop-settings-2-row");
    await row.locator(".acc-btn-kebab").click();
    await expect(row.locator(".menu-item")).toHaveText(["Remove"]);
    await row.locator('.menu-item[data-act="remove"]').click();
    await page.getByRole("button", { name: "Remove" }).last().click();
    await expect.poll(async () => (await invokeCalls(page)).filter((c) => c.cmd === "harness_remove_codex").length).toBe(1);
    expect((await invokeCalls(page)).filter((c) => c.cmd === "harness_remove_google")).toHaveLength(0);
  });
});

test.describe("view-harness / Settings > Accounts: ChatGPT account on the phone", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 800 } });

  test("the phone never lists or adds a ChatGPT account", async ({ page }) => {
    await mountViewPhone(page, { view: "settings-accounts", invoke: base([CODEX]) });
    await expect(page.locator('.acm-prov[data-company="anthropic"]')).toBeVisible();
    await expect(page.locator('.acm-prov[data-company="codex"]')).toHaveCount(0);
    await expect(page.locator('.acc-row[data-id="acct-codex"]')).toHaveCount(0);
  });
});
