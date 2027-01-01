// Reviewed 2026-12-25 (Settings redesign S2): Settings > Accounts draws a Google or ChatGPT row's 5h and weekly windows as the row's two meters (docs/design/settings-redesign/desktop-accounts.png), not a line under it, and the mocks store the icon the daemon stamps (harness.rs), since a stored look now wins.
// asserts: src/views/overlay/overlay.ts, src/views/overlay/overlay-logic.ts, src/shared/usage-dial.ts, src/shared/google-usage.ts, src/views/dashboard/account-selector.ts, src/views/sessions/usage-dials.ts, src/views/settings/subviews/models-providers/provider-usage-rows.ts
import { test, expect } from "@playwright/test";
import { capture, mountView } from "./harness";
import { openJarvis } from "./visual-review-scenes";

// Round C3: a ChatGPT (Codex) account's plan limits beside Claude's and Gemini's, built to docs/design/codex-ui/
// (grouped usage of docs/design/gemini-usage): one dial pair per window in the tray under a small grey "ChatGPT"
// name, the same dials on the phone's Jarvis Dashboard page, and the row's two meters in Settings. The
// windows carry no `group` (Codex reports none) and are found by their "5h" / "Weekly" labels.

const base = { config_dir: "", chrome_profile_dir: "", email: "", org_uuid: "", subscription_tier: "", created_at: "", fleet_eligible: false };
const PERSONAL = { ...base, id: "acc-personal", label: "personal", colour: "#8b5cf6", icon: "user", kind: "subscription" };
const GOOGLE = {
  ...base, id: "acc-google", label: "Google", colour: "#4285f4", icon: "google-logo", kind: "harness",
  harness: { provider: "antigravity", models: [{ id: "m", label: "M", efforts: ["low"] }], default_model: "m", tier: "t" },
};
const CODEX = {
  ...base, id: "acc-codex", label: "ChatGPT", colour: "#10a37f", icon: "open-ai-logo", kind: "harness",
  harness: { provider: "codex", models: [{ id: "gpt-codex", label: "GPT Codex", efforts: ["low", "high"] }, { id: "gpt-mini", label: "GPT Mini", efforts: ["low"] }], default_model: "gpt-codex", tier: "Plus" },
};

const inHours = (h: number): string => new Date(Date.now() + h * 3_600_000).toISOString();
const usage = (five: number, seven: number) => ({
  captured_at: new Date().toISOString(),
  five_hour: { utilization: five, resets_at: inHours(3) },
  seven_day: { utilization: seven, resets_at: inHours(96) },
});
const win = (group: string | null, label: string, used: number, resets: string | null = null) =>
  ({ label, used_pct: used, used: null, limit: null, resets_at: resets, group });
// Illustrative Codex read (UNVERIFIED until round C2c reads a real `account/rateLimits/read`): 32% of the 5h, 11% of the week.
const CODEX_READ = {
  account_id: "acc-codex", fetched_at: new Date().toISOString(), balances: [], spend: null, available: null, error: null, source: "codex",
  windows: [win(null, "5h limit", 32, inHours(2.1)), win(null, "Weekly limit", 11, inHours(130))],
};
const GOOGLE_READ = {
  account_id: "acc-google", fetched_at: new Date().toISOString(), balances: [], spend: null, available: null, error: null, source: "antigravity",
  windows: [win("Gemini Models", "5h limit", 4.5, inHours(4.4)), win("Gemini Models", "Weekly limit", 21.4, inHours(102.6))],
};
const PROVIDER_USAGE = { usage: { "acc-google": GOOGLE_READ, "acc-codex": CODEX_READ }, tokens: {}, plan_usage: {} };

test.describe("view-harness / ChatGPT limits: tray", () => {
  test("Claude's, Gemini's and ChatGPT's dials sit apart by hairlines, ChatGPT's under its own small grey name with OpenAI's mark", async ({ page }) => {
    await mountView(page, {
      entry: "overlay",
      invoke: { list_accounts: [PERSONAL, GOOGLE, CODEX], get_usage_map: { "acc-personal": usage(0, 15) }, get_provider_usage: PROVIDER_USAGE },
    });
    await expect(page.locator(".oc-cell")).toHaveCount(3);
    await expect(page.locator(".oc-prov-name")).toHaveText(["Claude", "Gemini", "ChatGPT"]);
    await expect(page.locator(".oc-prov-rule")).toHaveCount(2);
    const codex = page.locator(".oc-cell[data-acc-id='acc-codex']");
    await expect(codex).toHaveAttribute("data-kind", "provider");
    await expect(codex.locator(".oc-ic-glyph.ph-open-ai-logo")).toHaveCount(1);
    await expect(page.locator(".oc-cell[data-acc-id='acc-google'] .oc-ic-glyph.ph-google-logo")).toHaveCount(1);
    await capture(page.locator("#ocPanel"), "codex-built-desktop-usage-tray-with-gemini-rest");
    await codex.hover();
    await expect(codex.locator(".oc-info")).toContainText("ChatGPT");
    await expect(codex.locator(".oc-info")).toContainText("32%");
    await expect(codex.locator(".oc-info")).toContainText("11%");
    await capture(page.locator("#ocPanel"), "codex-built-desktop-usage-tray-with-gemini-hover");
  });

  test("with no Gemini account ChatGPT sits beside Claude under its own name (the agreed pictures)", async ({ page }) => {
    await mountView(page, {
      entry: "overlay",
      invoke: { list_accounts: [PERSONAL, CODEX], get_usage_map: { "acc-personal": usage(0, 15) }, get_provider_usage: PROVIDER_USAGE },
    });
    await expect(page.locator(".oc-prov-name")).toHaveText(["Claude", "ChatGPT"]);
    await capture(page.locator("#ocPanel"), "codex-built-desktop-usage-tray-rest");
    const codex = page.locator(".oc-cell[data-acc-id='acc-codex']");
    await codex.hover();
    await expect(codex.locator(".oc-info")).toContainText("32%");
    await capture(page.locator("#ocPanel"), "codex-built-desktop-usage-tray-hover");
  });

  test("with no read the ChatGPT dial is empty, never 0%", async ({ page }) => {
    await mountView(page, {
      entry: "overlay",
      invoke: { list_accounts: [PERSONAL, CODEX], get_usage_map: { "acc-personal": usage(0, 15) }, get_provider_usage: { usage: {}, tokens: {}, plan_usage: {} } },
    });
    const codex = page.locator(".oc-cell[data-acc-id='acc-codex']");
    await codex.hover();
    await expect(codex.locator(".oc-info")).not.toContainText("0%");
  });
});

test.describe("view-harness / ChatGPT limits: phone", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 800 } });

  test("the Dashboard page draws a row for Claude's and one for ChatGPT's account, each marked with its small grey provider name, with OpenAI's mark", async ({ page }) => {
    await openJarvis(page, "phone", {
      invoke: { list_accounts: [PERSONAL, CODEX], get_usage_map: { "acc-personal": usage(0, 15) }, get_provider_usage: PROVIDER_USAGE },
    });
    await page.locator('#session-pane .cdp-tab[data-key="dashboard"]').tap();
    const card = page.locator('#session-pane .cdp-page[data-key="dashboard"] [data-zone="usage"] .cdash-usage');
    await expect(card.locator(".ug-acct")).toHaveCount(2);
    await expect(card.locator(".ug-prov")).toHaveText(["Claude", "ChatGPT"]);
    await expect(card.locator(".ug-acct[data-acc-id='acc-codex'] .ph-open-ai-logo")).toHaveCount(1);
    // A ChatGPT dial's figures read from the daemon's own poll, as the tray's do.
    await expect(card.locator(".ug-acct[data-acc-id='acc-codex']")).toHaveAttribute("data-kind", "provider");
  });
});

test.describe("view-harness / ChatGPT limits: Settings > Accounts", () => {
  const SETTINGS = {
    list_accounts: [PERSONAL, CODEX],
    get_settings: { theme: "void", default_account_id: "acc-personal" },
    get_auth_state_map: {},
    get_account_identity: { oauthAccount: null, tokenExpiresAt: null, refreshTokenExpiresAt: null, hasCookie: false, drift: false, driftMessage: null },
    get_terminal_identity: null,
    list_api_keys: [],
    get_api_credit_status: {},
    list_provider_usage: {},
    get_usage_map: {},
    list_auto_accept: [],
    list_subchats_on: [],
    harness_agy_installed: false,
    harness_codex_installed: true,
    get_provider_usage: PROVIDER_USAGE,
  };

  test("the ChatGPT row's two meters read its 5h and weekly windows", async ({ page }) => {
    await mountView(page, { view: "settings-accounts", invoke: SETTINGS });
    const row = page.locator('.acc-row[data-id="acc-codex"]');
    await expect(row.locator(".acc-use b")).toHaveCount(2);
    await expect(row.locator(".acc-use b").nth(0)).toHaveAttribute("title", "5h: 32% used");
    await expect(row.locator(".acc-use b").nth(1)).toHaveAttribute("title", "week: 11% used");
    await expect(row.locator(".acc-sub")).toHaveText("ChatGPT Plus, through Codex");
  });

  test("with no read yet the row draws no meters, never a percent", async ({ page }) => {
    await mountView(page, { view: "settings-accounts", invoke: { ...SETTINGS, get_provider_usage: { usage: {}, tokens: {}, plan_usage: {} } } });
    const row = page.locator('.acc-row[data-id="acc-codex"]');
    await expect(row).toBeVisible();
    await expect(row.locator(".acc-use b")).toHaveCount(0);
    await expect(row).not.toContainText("%");
  });
});
// Reviewed 2026-12-27 (Jarvis home R6: a Usage card above Projects on desktop Jarvis, the phone's header dial row moved into Jarvis's header, one shared usage source): passes unchanged.
// Reviewed 2027-01-01 (the Usage card's accounts are cards with a ring per limit, usage-dials.ts): the account count, provider names, ChatGPT mark and data-kind this spec asserts are unchanged, run after the change and passing.
