// asserts: src/views/settings/subviews/accounts/accounts.ts, src/views/settings/subviews/accounts/account-list-rows.ts, src/views/settings/subviews/accounts/add-account-modal.ts, src/views/settings/subviews/accounts/account-meters.ts
import { test, expect, type Page } from "@playwright/test";
import { capture, invokeCalls, mountView, mountViewPhone } from "./harness";
import { pickCc } from "./cc-select-pick";

// Settings > Accounts: a ChatGPT (Codex) account in the one flat list and the one
// Add account modal (docs/design/settings-redesign/). The ChatGPT kind is dimmed
// where the Codex program is not on the machine or one is already added; adding
// shows OpenAI's terms; the row offers Edit and Remove; the phone never lists or
// adds one.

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

const kindOption = (page: Page, kind: string) => page.locator(`#aam-kind option[value="${kind}"]`);

test.describe("view-harness / Settings > Accounts: ChatGPT account", () => {
  test("without the Codex program the ChatGPT kind is dimmed and says why", async ({ page }) => {
    await mountView(page, { view: "settings-accounts", invoke: base([SUB], { harness_codex_installed: false }) });
    await page.locator("#acc-add-btn").click();
    await expect(kindOption(page, "codex")).toBeDisabled();
    await expect(kindOption(page, "codex")).toHaveText("ChatGPT (signs in through Codex) - install Codex on this PC first");
    await expect(page.locator(".acm-prov-later, .mp-later")).toHaveCount(0);
  });

  test("with Codex installed the ChatGPT kind shows the terms, then adds", async ({ page }) => {
    await mountView(page, {
      view: "settings-accounts",
      invoke: base([SUB], { harness_codex_installed: true, harness_add_codex: CODEX }),
    });
    await page.locator("#acc-add-btn").click();
    const modal = page.locator(".aam-modal");
    await pickCc(modal.locator("#aam-kind"), "codex");
    await expect(modal.locator("#aam-label")).toHaveValue("ChatGPT");
    await expect(modal.locator(".aam-form")).toContainText("your browser opens to sign in when you add the account");
    await expect(modal.locator(".aam-form")).toContainText("OpenAI's terms apply");
    await expect(modal.locator(".aam-form")).toContainText("sends the client's code to your personal ChatGPT plan");
    await expect(modal.locator(".aam-avatar .ph-open-ai-logo")).toHaveCount(1);
    await page.waitForTimeout(300);
    await capture(modal, "codex-built-desktop-settings-3-add-card");
    await modal.locator(".aam-save").click();
    await expect(modal).toHaveCount(0);
    expect((await invokeCalls(page)).filter((c) => c.cmd === "harness_add_codex")).toHaveLength(1);
  });

  test("a refused add shows the plain message in the modal and keeps it open", async ({ page }) => {
    await mountView(page, { view: "settings-accounts", invoke: base([SUB], { harness_codex_installed: true }) });
    // No `harness_add_codex` mock: the harness rejects the call, which the modal shows as its error line.
    await page.locator("#acc-add-btn").click();
    const modal = page.locator(".aam-modal");
    await pickCc(modal.locator("#aam-kind"), "codex");
    await modal.locator(".aam-save").click();
    await expect(modal.locator(".aam-error")).toBeVisible();
    await expect(modal).toBeVisible();
  });

  test("a ChatGPT row names its plan and meters, offers Edit and Remove, and takes only itself away", async ({ page }) => {
    await mountView(page, {
      view: "settings-accounts",
      invoke: base([SUB, GOOGLE, CODEX], { harness_agy_installed: true, harness_codex_installed: true, harness_remove_codex: null, get_provider_usage: { usage: { "acct-codex": CODEX_READ }, tokens: {}, plan_usage: {} } }),
    });
    const row = page.locator('.acc-row[data-id="acct-codex"]');
    await expect(row.locator(".acc-name")).toHaveText("ChatGPT");
    await expect(row.locator(".acc-sub")).toHaveText("ChatGPT Plus, through Codex");
    await expect(row.locator(".acc-use b")).toHaveCount(2);
    await expect(row.locator('.acc-use b[title="5h: 32% used"]')).toHaveCount(1);
    await expect(page.locator('.acc-row[data-id="acct-google"] .acc-sub')).toHaveText("Google Ultra, through Antigravity");
    await capture(row, "codex-built-desktop-settings-2-row");
    // Already added: the modal dims a second one.
    await page.locator("#acc-add-btn").click();
    await expect(kindOption(page, "codex")).toBeDisabled();
    await page.locator(".aam-cancel").click();
    await row.locator(".acc-btn-kebab").click();
    await expect(row.locator(".menu-item")).toHaveText([/Edit/, /Remove/]);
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
    await expect(page.locator("#acc-list")).toBeVisible();
    await expect(page.locator('.acc-row[data-id="acct-codex"]')).toHaveCount(0);
    await page.locator("#acc-add-btn").click();
    await expect.poll(() => page.locator("#aam-kind option").evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value))).toEqual(["subscription", "api_credit"]);
  });
});
// Contract rechecked 2026-12-25 after the unused plain-text companyLine export left account-list-rows.ts; the drawn row is unchanged.
