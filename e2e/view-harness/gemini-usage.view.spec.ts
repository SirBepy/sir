// Reviewed 2026-12-25 (Settings redesign S2): Settings > Accounts draws a Google or ChatGPT row's 5h and weekly windows as the row's two meters (docs/design/settings-redesign/desktop-accounts.png), not a line under it, and the mocks store the icon the daemon stamps (harness.rs), since a stored look now wins.
// Reviewed 2026-12-21 (pc-2014: a swipe that throws lets go of both boxes, a slide ending inside another keeps its direction, the dashboard cache drops an account-less read, the release card names the newest version): what this spec asserts is unchanged, run after it and passing.
// asserts: src/views/overlay/overlay.ts, src/views/overlay/overlay-logic.ts, src/views/overlay/overlay.css, src/shared/usage-dial.ts, src/shared/google-usage.ts, src/views/dashboard/dashboard.ts, src/views/dashboard/dashboard.css, src/views/dashboard/account-selector.ts, src/views/sessions/usage-dials.ts, src/views/sessions/sessions.css, src/views/settings/subviews/models-providers/provider-usage-rows.ts
import { test, expect, type Page } from "@playwright/test";
import { capture, invokeCalls, mountView, mountViewPhone, SESSIONS_BASE_INVOKE, sessionInstance } from "./harness";

// G7: a Google (Antigravity) account's plan limits next to Claude's, built to the agreed picture
// docs/design/gemini-usage (variant B): the tray has Claude's dials and Google's a hairline apart
// under a small grey provider name each, the dashboard has one card per subscription under a
// provider heading (the Gemini card holding both groups agy reports), the phone header keeps only
// the hairline and a tap on the Google dial opens the real card, and Settings > Accounts draws the
// Google row's two meters.

const base = { config_dir: "", chrome_profile_dir: "", email: "", org_uuid: "", subscription_tier: "", created_at: "", fleet_eligible: false };
const PERSONAL = { ...base, id: "acc-personal", label: "personal", colour: "#8b5cf6", icon: "user", kind: "subscription" };
const GOOGLE = {
  ...base, id: "acc-google", label: "Google", colour: "#4285f4", icon: "google-logo", kind: "harness",
  harness: { provider: "google", models: [{ id: "m", label: "M", efforts: ["low"] }], default_model: "m", tier: "t" },
};

const inHours = (h: number): string => new Date(Date.now() + h * 3_600_000).toISOString();
const usage = (five: number, seven: number) => ({
  captured_at: new Date().toISOString(),
  five_hour: { utilization: five, resets_at: inHours(3) },
  seven_day: { utilization: seven, resets_at: inHours(96) },
});
const win = (group: string, label: string, used: number, resets: string | null = null) =>
  ({ label, used_pct: used, used: null, limit: null, resets_at: resets, group });
// What `agy usage --json` read on 2026-12-21, as the daemon stores it (percent USED): Gemini 5% of
// the 5h and 21% of the week, the Claude and GPT group untouched with no reset time.
const READ = {
  account_id: "acc-google", fetched_at: new Date().toISOString(), balances: [], spend: null, available: null, error: null, source: "antigravity",
  windows: [
    win("Gemini Models", "5h limit", 4.5, inHours(4.4)),
    win("Gemini Models", "Weekly limit", 21.4, inHours(102.6)),
    win("Claude and GPT models", "5h limit", 0),
    win("Claude and GPT models", "Weekly limit", 0),
  ],
};
const PROVIDER_USAGE = { usage: { "acc-google": READ }, tokens: {}, plan_usage: {} };

test.describe("view-harness / Gemini limits: tray", () => {
  test("Claude's dial and Google's sit apart by a hairline, each group under its small grey name", async ({ page }) => {
    await mountView(page, {
      entry: "overlay",
      invoke: { list_accounts: [PERSONAL, GOOGLE], get_usage_map: { "acc-personal": usage(0, 15) }, get_provider_usage: PROVIDER_USAGE },
    });
    await expect(page.locator(".oc-cell")).toHaveCount(2);
    await expect(page.locator(".oc-prov")).toHaveCount(2);
    await expect(page.locator(".oc-prov-rule")).toHaveCount(1);
    await expect(page.locator(".oc-prov-name")).toHaveText(["Claude", "Gemini"]);
    const google = page.locator(".oc-cell[data-acc-id='acc-google']");
    // Its click re-reads the daemon's own poll, never the claude.ai one.
    await expect(google).toHaveAttribute("data-kind", "provider");
    await expect(google.locator(".oc-ic-glyph.ph-google-logo")).toHaveCount(1);
    await capture(page.locator("#ocPanel"), "gemini-usage-tray-rest");
    await google.hover();
    await expect(google.locator(".oc-info")).toContainText("Google");
    await expect(google.locator(".oc-info")).toContainText("5%");
    await expect(google.locator(".oc-info")).toContainText("21%");
    // The hover circle stays over its dial: the provider name under the group is not covered.
    const info = (await google.locator(".oc-info").boundingBox())!;
    const name = (await page.locator(".oc-prov-name").nth(1).boundingBox())!;
    expect(info.y + info.height).toBeLessThanOrEqual(name.y + 1);
    await capture(page.locator("#ocPanel"), "gemini-usage-tray-hover");
  });

  test("a Claude-only setup draws no provider wrapper and never asks for Google figures", async ({ page }) => {
    await mountView(page, { entry: "overlay", invoke: { list_accounts: [PERSONAL], get_usage_map: { "acc-personal": usage(10, 15) } } });
    await expect(page.locator(".oc-cell")).toHaveCount(1);
    await expect(page.locator(".oc-prov, .oc-prov-rule")).toHaveCount(0);
    expect((await invokeCalls(page)).some((c) => c.cmd === "get_provider_usage")).toBe(false);
  });
});

test.describe("view-harness / Gemini limits: dashboard", () => {
  const INVOKE = {
    get_accounts_setup_prompt_state: { shouldShow: false },
    list_accounts: [PERSONAL, GOOGLE],
    get_usage_map: { "acc-personal": usage(0, 15) },
    get_auth_state_map: {},
    get_skill_usage_week: { entries: [], total_sessions: 0 },
    list_instances: [],
    poll_now: null,
    schedule_list: [],
    schedule_list_external: [],
    get_provider_usage: PROVIDER_USAGE,
  };

  test("a Claude and a Gemini heading, the Gemini card holding both groups with no ring left unfinished", async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 800 });
    await mountView(page, { view: "dashboard", invoke: INVOKE });
    await expect(page.locator(".dash-gcard .dash-ring").first()).toBeVisible();
    await expect(page.locator(".dash-prov-h")).toHaveText(["Claude", "Gemini"]);
    await expect(page.locator(".dash-gname")).toHaveText(["Gemini Models", "Claude and GPT models"]);
    const card = page.locator(".dash-gcard");
    await expect(card.locator(".dash-ring-col")).toHaveCount(4);
    // The untouched group has no reset time: 0%, no safe-pace line, never `--`.
    await expect(card).not.toContainText("--");
    await expect(card.locator(".dash-ring-row").nth(1).locator(".dash-ring-cur")).toHaveText(["0%", "0%"]);
    await expect(card.locator(".dash-ring-row").nth(1).locator(".dash-ring-safe")).toHaveCount(0);
    // No ring leaves its card.
    const overflow = await card.evaluate((el) => {
      const c = el.getBoundingClientRect();
      return Math.max(...[...el.querySelectorAll(".dash-ring")].map((r) => r.getBoundingClientRect().right - c.right));
    });
    expect(overflow).toBeLessThanOrEqual(0);
    await capture(page.locator(".dash-prov-row"), "gemini-usage-dashboard-cards");
  });

  test("clicking the Gemini card re-reads the limits and does not change the selected Claude card", async ({ page }) => {
    await mountView(page, { view: "dashboard", invoke: INVOKE });
    const plan = page.locator(".dash-acard");
    await expect(plan).toHaveClass(/active/);
    const before = (await invokeCalls(page)).filter((c) => c.cmd === "get_provider_usage").length;
    await page.locator(".dash-gcard").click();
    await expect.poll(async () => (await invokeCalls(page)).filter((c) => c.cmd === "get_provider_usage").length).toBeGreaterThan(before);
    await expect(plan).toHaveClass(/active/);
  });

  test("a Claude-only dashboard keeps its plain row with no heading", async ({ page }) => {
    await mountView(page, { view: "dashboard", invoke: { ...INVOKE, list_accounts: [PERSONAL] } });
    await expect(page.locator(".dash-acard")).toHaveCount(1);
    await expect(page.locator(".dash-prov-row, .dash-prov-h, .dash-gcard")).toHaveCount(0);
  });
});

test.describe("view-harness / Gemini limits: phone", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 800 } });

  const tap = async (page: Page, selector: string): Promise<void> => {
    const box = (await page.locator(selector).boundingBox())!;
    const cdp = await page.context().newCDPSession(page);
    const point = { x: box.x + box.width / 2, y: box.y + box.height / 2, id: 1 };
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  };

  test("the header keeps only the hairline and a real tap on the Google dial opens its card with both groups", async ({ page }) => {
    const chat = sessionInstance({ session_id: "s1", name: "Alpha chat" });
    await mountViewPhone(page, {
      view: "sessions",
      invoke: {
        ...SESSIONS_BASE_INVOKE,
        list_instances: [chat], get_active_sessions: [chat],
        list_accounts: [PERSONAL, GOOGLE], get_usage_map: { "acc-personal": usage(0, 15) },
        get_provider_usage: PROVIDER_USAGE,
      },
    });
    const row = page.locator("#usage-dial-host");
    await expect(row.locator(".oc-cell")).toHaveCount(2);
    await expect(row.locator(".oc-prov-rule")).toHaveCount(1);
    await expect(row.locator(".oc-prov-name")).toHaveCount(0);
    await capture(page, "gemini-usage-phone-rest");
    await tap(page, "#usage-dial-host .oc-cell[data-acc-id='acc-google']");
    const card = page.locator(".usage-detail-menu .dash-gcard");
    await expect(card).toBeVisible();
    await expect(card.locator(".dash-gname")).toHaveText(["Gemini Models", "Claude and GPT models"]);
    const menu = (await page.locator(".usage-detail-menu").boundingBox())!;
    expect(menu.x).toBeGreaterThanOrEqual(0);
    expect(menu.x + menu.width).toBeLessThanOrEqual(390);
    await capture(page, "gemini-usage-phone-tap");
  });
});

test.describe("view-harness / Gemini limits: Settings > Accounts", () => {
  const SETTINGS = {
    list_accounts: [PERSONAL, GOOGLE],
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
    harness_agy_installed: true,
    get_provider_usage: PROVIDER_USAGE,
  };

  test("the Google row's two meters read the Gemini models' windows", async ({ page }) => {
    await mountView(page, { view: "settings-accounts", invoke: SETTINGS });
    const row = page.locator('.acc-row[data-id="acc-google"]');
    await expect(row.locator(".acc-use b")).toHaveCount(2);
    await expect(row.locator(".acc-use b").nth(0)).toHaveAttribute("title", "5h: 5% used");
    await expect(row.locator(".acc-use b").nth(1)).toHaveAttribute("title", "week: 21% used");
    await capture(row, "gemini-usage-settings-line");
  });

  test("with no read yet the row draws no meters, never a percent", async ({ page }) => {
    await mountView(page, { view: "settings-accounts", invoke: { ...SETTINGS, get_provider_usage: { usage: {}, tokens: {}, plan_usage: {} } } });
    const row = page.locator('.acc-row[data-id="acc-google"]');
    await expect(row).toBeVisible();
    await expect(row.locator(".acc-use b")).toHaveCount(0);
    await expect(row).not.toContainText("%");
  });
});
// Round C3 (Codex UI): the provider split of harness accounts was re-run against this spec, contract unchanged.
// Reviewed 2026-12-27 (Jarvis home R6: a Usage card above Projects on desktop Jarvis, the phone's header dial row moved into Jarvis's header, one shared usage source): passes unchanged.
// Reviewed 2026-12-27 (Jarvis home R8): sessions.css gives the phone header dial placeholders a base darker than the header; this spec does not draw them.
