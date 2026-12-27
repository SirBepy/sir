// Reviewed 2026-12-25 (Settings redesign S2): Settings > Accounts draws a Google or ChatGPT row's 5h and weekly windows as the row's two meters (docs/design/settings-redesign/desktop-accounts.png), not a line under it, and the mocks store the icon the daemon stamps (harness.rs), since a stored look now wins.
// asserts: src/views/overlay/overlay.ts, src/views/overlay/overlay-logic.ts, src/shared/usage-dial.ts, src/shared/google-usage.ts, src/views/dashboard/dashboard.ts, src/views/dashboard/account-selector.ts, src/views/sessions/usage-dials.ts, src/views/settings/subviews/models-providers/provider-usage-rows.ts
import { test, expect, type Page } from "@playwright/test";
import { capture, invokeCalls, mountView, mountViewPhone, SESSIONS_BASE_INVOKE, sessionInstance } from "./harness";

// Round C3: a ChatGPT (Codex) account's plan limits beside Claude's and Gemini's, built to docs/design/codex-ui/
// (grouped usage of docs/design/gemini-usage): one dial pair per window in the tray under a small grey "ChatGPT"
// name, one card under its own "ChatGPT" heading on the dashboard with no group name inside it (Codex has one
// group), the phone header's third dial group and the real card on a tap, and the row's two meters in Settings. The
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

test.describe("view-harness / ChatGPT limits: dashboard", () => {
  const INVOKE = {
    get_accounts_setup_prompt_state: { shouldShow: false },
    list_accounts: [PERSONAL, GOOGLE, CODEX],
    get_usage_map: { "acc-personal": usage(0, 15) },
    get_auth_state_map: {},
    get_skill_usage_week: { entries: [], total_sessions: 0 },
    list_instances: [],
    poll_now: null,
    schedule_list: [],
    schedule_list_external: [],
    get_provider_usage: PROVIDER_USAGE,
  };

  test("a ChatGPT heading of its own beside Claude and Gemini, its card with one pair of rings and no group name", async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 800 });
    await mountView(page, { view: "dashboard", invoke: INVOKE });
    await expect(page.locator(".dash-gcard .dash-ring").first()).toBeVisible();
    await expect(page.locator(".dash-prov-h")).toHaveText(["Claude", "Gemini", "ChatGPT"]);
    const card = page.locator('.dash-gcard[data-g-id="acc-codex"]');
    await expect(card.locator(".dash-gname")).toHaveCount(0);
    await expect(card.locator(".dash-ring-col")).toHaveCount(2);
    await expect(card.locator(".dash-ring-cur")).toHaveText(["32%", "11%"]);
    await expect(card.locator(".ph-open-ai-logo")).toHaveCount(1);
    // The card wears the account colour.
    expect(await card.evaluate((e) => (e as HTMLElement).style.getPropertyValue("--acc"))).toBe("#10a37f");
    // Gemini's card keeps its group name.
    await expect(page.locator('.dash-gcard[data-g-id="acc-google"] .dash-gname')).toHaveText(["Gemini Models"]);
    await capture(page.locator(".dash-prov-row"), "codex-built-desktop-usage-dashboard");
  });

  test("clicking the ChatGPT card re-reads the limits and does not change the selected Claude card", async ({ page }) => {
    await mountView(page, { view: "dashboard", invoke: INVOKE });
    const plan = page.locator(".dash-acard");
    await expect(plan).toHaveClass(/active/);
    const before = (await invokeCalls(page)).filter((c) => c.cmd === "get_provider_usage").length;
    await page.locator('.dash-gcard[data-g-id="acc-codex"]').click();
    await expect.poll(async () => (await invokeCalls(page)).filter((c) => c.cmd === "get_provider_usage").length).toBeGreaterThan(before);
    await expect(plan).toHaveClass(/active/);
  });

  test("a ChatGPT account alone beside Claude gets the same two headings; a read with no window shows No data yet", async ({ page }) => {
    await mountView(page, {
      view: "dashboard",
      invoke: { ...INVOKE, list_accounts: [PERSONAL, CODEX], get_provider_usage: { usage: {}, tokens: {}, plan_usage: {} } },
    });
    await expect(page.locator(".dash-prov-h")).toHaveText(["Claude", "ChatGPT"]);
    await expect(page.locator('.dash-gcard[data-g-id="acc-codex"]')).toContainText("No data yet");
  });
});

test.describe("view-harness / ChatGPT limits: phone", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 800 } });

  const tap = async (page: Page, selector: string): Promise<void> => {
    const box = (await page.locator(selector).boundingBox())!;
    const cdp = await page.context().newCDPSession(page);
    const point = { x: box.x + box.width / 2, y: box.y + box.height / 2, id: 1 };
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  };

  test("the header keeps only hairlines and a real tap on the ChatGPT dial opens its card with one pair of rings", async ({ page }) => {
    const chat = sessionInstance({ session_id: "s1", name: "Alpha chat" });
    await mountViewPhone(page, {
      view: "sessions",
      invoke: {
        ...SESSIONS_BASE_INVOKE,
        list_instances: [chat], get_active_sessions: [chat],
        list_accounts: [PERSONAL, CODEX], get_usage_map: { "acc-personal": usage(0, 15) },
        get_provider_usage: PROVIDER_USAGE,
      },
    });
    const row = page.locator("#usage-dial-host");
    await expect(row.locator(".oc-cell")).toHaveCount(2);
    await expect(row.locator(".oc-prov-rule")).toHaveCount(1);
    await expect(row.locator(".oc-prov-name")).toHaveCount(0);
    await expect(row.locator(".oc-cell[data-acc-id='acc-codex'] .ph-open-ai-logo")).toHaveCount(1);
    await capture(page, "codex-built-phone-usage-rest");
    await tap(page, "#usage-dial-host .oc-cell[data-acc-id='acc-codex']");
    const card = page.locator(".usage-detail-menu .dash-gcard");
    await expect(card).toBeVisible();
    await expect(card.locator(".dash-gname")).toHaveCount(0);
    await expect(card.locator(".dash-ring-cur")).toHaveText(["32%", "11%"]);
    const menu = (await page.locator(".usage-detail-menu").boundingBox())!;
    expect(menu.x).toBeGreaterThanOrEqual(0);
    expect(menu.x + menu.width).toBeLessThanOrEqual(390);
    await capture(page, "codex-built-phone-usage-tap");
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
