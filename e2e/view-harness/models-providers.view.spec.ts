// Reviewed 2026-12-25 (Settings S3): Models & effort is one table (a row per chat kind and job, its account, model and effort dropdowns in the row, a For dropdown for the payment group, the caret to the side panel, the offered-models fold); the Models tests drive those.
// Reviewed 2026-12-25 (Settings S2): Accounts is one flat list with one Add account modal (Account kind first), and Who does what moved to its own Settings > Models & effort page (route settings-models); the tests drive those.
// Reviewed 2026-11-25: rewritten for the merged Accounts & models page (route settings-accounts, Accounts and Who does what tabs, one section per company with its own Add, the Endpoint rows' provider figures and counted tokens); the old Models & providers page it asserted is gone.
import { test, expect, type Locator, type Page } from "@playwright/test";
import { pickCc, ccValue } from "./cc-select-pick";
import { capture, fireEvent, invokeCalls, mountView, mountViewPhone } from "./harness";

// asserts: src/views/settings/subviews/models-providers/models-providers.ts, src/views/settings/subviews/models-providers/provider-modals.ts, src/views/settings/subviews/models-providers/role-sheet.ts, src/views/settings/subviews/models-providers/role-cards.ts, src/views/settings/subviews/accounts/account-list-rows.ts, src/views/settings/subviews/models-providers/provider-usage-rows.ts, src/views/settings/subviews/models-providers/who-does-what.ts, src/views/settings/subviews/models-providers/bulk-strip.ts, src/shared/routing-rules.ts,src/views/settings/subviews/models-providers/models-providers.css, src/views/settings/subviews/accounts/accounts.ts, src/views/settings/subviews/accounts/add-account-modal.ts, src/views/settings/subviews/models-providers/models-page.ts, src/views/settings/subviews/models-providers/models-table.ts, src/shared/provider-usage-format.ts, src/shared/provider-usage-watch.ts

// Settings > Accounts (one flat list, the Add account modal, each Endpoint row's
// figures) and Settings > Models & effort (the one models table and the role
// sheet behind each row's caret) in the browser harness.

const SUB = {
  id: "acct-sub", label: "Claude personal", colour: "#d97757", icon: "sparkle", config_dir: "", chrome_profile_dir: "",
  email: "joe@example.com", org_uuid: "org-1", subscription_tier: "claude_max", created_at: "2026-01-01T00:00:00Z",
  fleet_eligible: false, kind: "subscription",
};
const CREDIT = {
  id: "acct-credit", label: "API credit", colour: "#10b981", icon: "key", config_dir: "", chrome_profile_dir: "",
  email: "joe@example.com", org_uuid: "console-org", subscription_tier: "", created_at: "2026-10-26T00:00:00Z",
  fleet_eligible: false, kind: "api_credit",
};
const endpoint = (id: string, label: string, preset: string, base_url: string, models: string[]) => ({
  id, label, colour: "#4ea1ff", icon: "key", config_dir: "", chrome_profile_dir: "", email: "", org_uuid: "",
  subscription_tier: "", created_at: "2026-11-23T00:00:00Z", fleet_eligible: false, kind: "endpoint",
  endpoint: { preset, base_url, auth_style: "bearer", models },
});
const KIMI = endpoint("acct-kimi", "Kimi Code", "kimi_code", "https://api.kimi.ai/coding/", ["k3.1-pro", "kimi-for-coding"]);
const DEEPSEEK = endpoint("acct-ds", "DeepSeek", "deepseek", "https://api.deepseek.com/anthropic", ["deepseek-v4-pro", "deepseek-flash"]);
const OPENROUTER = endpoint("acct-or", "OpenRouter", "openrouter", "https://openrouter.ai/api", []);

const PROJECTS = [
  { id: "p1", path: "C:/a", name: "claude_usage_in_taskbar", payment_group: "personal" },
  { id: "p2", path: "C:/b", name: "save-christmas" },
  { id: "p3", path: "C:/c", name: "zng-app", payment_group: "client" },
];

const ROUTING = {
  groups: {
    personal: {
      build: { account_id: "acct-ds", model: "deepseek-v4-pro", effort: "high", fallback: { kind: "wait" } },
      plan: { account_id: "acct-sub", model: "opus", effort: "xhigh", range: { min_model: "sonnet", max_model: "opus" } },
    },
    client: {},
  },
};

const sums = (input: number, output: number) => ({ input, output, cache_read: 0, cache_creation: 0, turns: 3 });
const NO_TOKENS = sums(0, 0);
const tokens = (id: string, week: number) => ({
  account_id: id, five_hour: sums(week / 4, week / 4), today: sums(week / 4, week / 4), seven_day: sums(week / 2, week / 2),
});
const usage = (id: string, source: string, over: Record<string, unknown> = {}) => ({
  account_id: id, fetched_at: new Date().toISOString(), windows: [], balances: [], spend: null, available: null, error: null, source, ...over,
});
const inHours = (h: number): string => new Date(Date.now() + h * 3_600_000).toISOString();

const NO_FIGURES = { usage: {}, tokens: {} };

async function mount(
  page: Page,
  routing: unknown = ROUTING,
  accounts: unknown[] = [SUB, CREDIT, KIMI, DEEPSEEK],
  providerUsage: unknown = NO_FIGURES,
  view = "settings-accounts",
  settings: Record<string, unknown> = {},
): Promise<void> {
  await page.setViewportSize({ width: 1100, height: 900 });
  await mountView(page, {
    view,
    invoke: {
      list_accounts: accounts,
      list_projects: PROJECTS,
      get_settings: { theme: "void", routing, default_account_id: "acct-sub", ...settings },
      save_settings: null,
      add_endpoint_account: {},
      check_endpoint_connection: { ok: true, message: "The address and the key look right. Nothing was sent to the provider, so a key it does not accept still shows at the first chat." },
      remove_account: null,
      get_account_identity: { oauthAccount: null, tokenExpiresAt: null, refreshTokenExpiresAt: null, hasCookie: false, drift: false, driftMessage: null },
      get_auth_state_map: {},
      get_usage_map: {},
      get_api_credit_status: {},
      get_provider_usage: providerUsage,
    },
  });
  if (view === "settings-accounts") await page.locator("#acc-list .acc-row").first().waitFor();
}

/** Mounts the Models & effort page and waits for its rows to load. */
async function mountWho(page: Page, routing: unknown = ROUTING, accounts: unknown[] = [SUB, CREDIT, KIMI, DEEPSEEK], settings: Record<string, unknown> = {}): Promise<void> {
  await mount(page, routing, accounts, NO_FIGURES, "settings-models", settings);
  await page.locator(".view-settings-models .mp-tr:not(.is-loading)").first().waitFor();
}

/** Opens the Add account modal and picks a kind. */
async function addKind(page: Page, kind: string): Promise<void> {
  await page.locator("#acc-add-btn").click();
  await pickCc(page.locator("#aam-kind"), kind);
}

const row = (page: Page, kind: string) => page.locator(`.mp-tr[data-kind="${kind}"]`);
const cell = (page: Page, kind: string, c: "account" | "model" | "effort") => row(page, kind).locator(`[data-cell="${c}"]`);
/** What a dropdown's closed face reads. */
const face = (sel: Locator) => sel.locator(".ccs-value");
const openSheet = (page: Page, kind: string) => row(page, kind).locator(".mp-row-go").click();

async function lastSaved(page: Page): Promise<Record<string, unknown>> {
  const calls = (await invokeCalls(page)).filter((c) => c.cmd === "save_settings");
  return (calls[calls.length - 1]?.args as { updated: Record<string, unknown> } | undefined)?.updated ?? {};
}
const usageSlot = (page: Page, id: string) => page.locator(`.mp-usage[data-usage-for="${id}"]`);

async function savedRule(page: Page, kind: string, group = "personal"): Promise<Record<string, unknown> | undefined> {
  const calls = (await invokeCalls(page)).filter((c) => c.cmd === "save_settings");
  const last = calls[calls.length - 1];
  const routing = (last?.args as { updated: { routing: { groups: Record<string, Record<string, Record<string, unknown>>> } } }).updated.routing;
  return routing.groups[group]?.[kind];
}

test.describe("view-harness / Accounts and Models & effort", () => {
  test("Accounts is one flat list: each row names its company, with no sections, billing legend or Codex promise", async ({ page }) => {
    await mount(page);
    await expect(page.locator(".view-header .icon-btn[aria-label*='nfo']")).toHaveCount(0);
    const rows = page.locator("#acc-list .acc-row");
    await expect(rows).toHaveCount(4);
    await expect(rows.nth(0)).toHaveAttribute("data-id", "acct-sub");
    await expect(rows.nth(0).locator(".acc-sub").first()).toContainText("Claude");
    await expect(page.locator('.acc-row[data-id="acct-credit"] .acc-sub').first()).toContainText("Claude API credit");
    await expect(page.locator('.acc-row[data-id="acct-kimi"] .acc-sub').first()).toHaveText("Kimi Code · api.kimi.ai");
    await expect(page.locator('.acc-row[data-id="acct-ds"]')).toContainText("api.deepseek.com");
    await expect(page.locator(".acm-prov, .acm-legend-row, .acm-tabs, .mp-later, .acc-terminal-row, #acc-list .mp-badge")).toHaveCount(0);
    await expect(page.locator("#acc-add-btn")).toBeVisible();
    await capture(page, "mp-page-accounts");
  });

  test("Accounts draws no models table", async ({ page }) => {
    await mount(page);
    await expect(page.locator(".mp-tbl, #mp-sheet")).toHaveCount(0);
  });

  test("Models & effort is its own page with no account list", async ({ page }) => {
    await mountWho(page);
    await expect(page.locator("#mp-page > .view-header h2").first()).toHaveText("Models & effort");
    await expect(page.locator("#acc-list")).toHaveCount(0);
    await expect(page.locator(".mp-tr")).toHaveCount(13);
    await capture(page, "mp-page-personal");
  });

  test("the For dropdown switches the table and the strip to the other payment group", async ({ page }) => {
    await mountWho(page);
    await expect.poll(() => ccValue(page.locator("#mp-for"))).toBe("personal");
    await expect(face(cell(page, "build", "model"))).toHaveText("deepseek-v4-pro");
    await pickCc(page.locator("#mp-for"), "client");
    await expect(face(cell(page, "build", "model"))).toHaveText("Sonnet (default)");
    await expect(page.locator("#mp-bulk-client .mp-bulk-go")).toBeVisible();
    await expect(page.locator("#mp-bulk-personal")).toHaveCount(0);
    await capture(page, "mp-page-client");
  });

  test("a cell left on its default names what it runs today, a set one shows its value and the row its chips", async ({ page }) => {
    await mountWho(page);
    // A job with no rule runs on its main chat's account at the tier default; a chat kind on Settings' default account.
    await expect(face(cell(page, "research", "account"))).toHaveText("Same as main chat");
    await expect(face(cell(page, "research", "model"))).toHaveText("Sonnet (default)");
    await expect(face(cell(page, "research", "effort"))).toHaveText("Medium (default)");
    await expect(row(page, "research").locator(".mp-cell.is-dflt")).toHaveCount(3);
    await expect(face(cell(page, "main_chat", "account"))).toHaveText("Claude personal (default)");
    await expect(face(cell(page, "build", "account"))).toHaveText("DeepSeek");
    await expect(face(cell(page, "build", "model"))).toHaveText("deepseek-v4-pro");
    await expect(row(page, "build").locator(".mp-then")).toHaveText("Waits at limit");
    await expect(face(cell(page, "plan", "model"))).toHaveText("Opus");
    await expect(face(cell(page, "plan", "effort"))).toHaveText("Xhigh");
    await expect(row(page, "plan").locator(".mp-then")).toHaveText("Main chat can adjust");
    await expect(row(page, "plan").locator(".mp-pips i.f")).toHaveCount(4);
  });

  test("a row's dropdowns save each change to Settings.routing in place and keep the rest of the rule", async ({ page }) => {
    await mountWho(page);
    await pickCc(cell(page, "build", "model"), "deepseek-flash");
    await expect.poll(() => savedRule(page, "build")).toEqual({ account_id: "acct-ds", model: "deepseek-flash", effort: "high", fallback: { kind: "wait" } });
    await pickCc(cell(page, "build", "effort"), "low");
    await expect.poll(() => savedRule(page, "build")).toEqual({ account_id: "acct-ds", model: "deepseek-flash", effort: "low", fallback: { kind: "wait" } });
    await expect(face(cell(page, "build", "effort"))).toHaveText("Low");
    await expect(row(page, "build").locator(".mp-pips i.f")).toHaveCount(1);
    // Back on Default drops just that field.
    await pickCc(cell(page, "plan", "effort"), "");
    await expect.poll(() => savedRule(page, "plan")).toEqual({ account_id: "acct-sub", model: "opus", range: { min_model: "sonnet", max_model: "opus" } });
    await expect(cell(page, "plan", "effort").locator("xpath=..")).toHaveClass(/\bis-dflt\b/);
    await capture(page, "mp-row-edit");
  });

  test("changing a row's account re-lists its models and drops a model it does not serve", async ({ page }) => {
    await mountWho(page);
    await expect(cell(page, "plan", "model").locator("option")).toHaveText(["Sonnet (default)", "Haiku", "Sonnet", "Opus", "Fable"]);
    await pickCc(cell(page, "plan", "account"), "acct-kimi");
    await expect(cell(page, "plan", "model").locator("option")).toHaveText(["Default model", "k3.1-pro", "kimi-for-coding"]);
    await expect(cell(page, "plan", "effort").locator("option")).toHaveText(["Medium (default)", "Low", "Medium", "High"]);
    await expect.poll(() => savedRule(page, "plan")).toMatchObject({ account_id: "acct-kimi" });
    const saved = await savedRule(page, "plan");
    expect(saved).not.toHaveProperty("model");
    expect(saved).not.toHaveProperty("range");
  });

  test("the caret opens the side panel with the limit and range, Done closes it and puts the keyboard back on the caret", async ({ page }) => {
    await mountWho(page);
    await openSheet(page, "build");
    const sheet = page.locator("#mp-sheet");
    await expect(sheet).toHaveClass(/\bopen\b/);
    await expect(page.locator("#mp-sh-title")).toHaveText("Build");
    await expect(page.locator("#mp-sh-scope")).toContainText("Personal projects");
    await expect.poll(() => ccValue(page.locator("#sh-then"))).toBe("wait");
    await pickCc(page.locator("#sh-then"), "account:acct-sub");
    await expect.poll(() => savedRule(page, "build")).toMatchObject({ model: "deepseek-v4-pro", fallback: { kind: "account", account_id: "acct-sub" } });
    await page.waitForTimeout(450);
    await capture(page, "mp-sheet-build");
    await page.locator("#mp-sh-done").click();
    await expect(sheet).not.toHaveClass(/\bopen\b/);
    await expect(row(page, "build").locator(".mp-then")).toHaveText("Then Claude personal");
    await expect(row(page, "build").locator(".mp-row-go")).toBeFocused();
  });

  test("Escape closes the side panel", async ({ page }) => {
    await mountWho(page);
    await openSheet(page, "plan");
    await expect(page.locator("#mp-sheet")).toHaveClass(/\bopen\b/);
    await page.keyboard.press("Escape");
    await expect(page.locator("#mp-sheet")).not.toHaveClass(/\bopen\b/);
  });

  test("Other model id on an Endpoint account saves the typed id and refuses a bad one", async ({ page }) => {
    await mountWho(page);
    await openSheet(page, "build");
    await pickCc(page.locator("#sh-model"), "__other__");
    await expect(page.locator("#sh-other-fold")).toHaveClass(/\bon\b/);
    await page.locator("#sh-model-other").fill("-bad");
    await page.locator("#sh-model-other").blur();
    await expect(page.locator("#sh-model-error")).toBeVisible();
    await page.locator("#sh-model-other").fill("my/model:7b");
    await page.locator("#sh-model-other").blur();
    await expect.poll(() => savedRule(page, "build")).toMatchObject({ model: "my/model:7b" });
    await expect(page.locator("#sh-model-error")).toBeHidden();
    await page.locator("#mp-sh-done").click();
    // The row shows a typed id as itself.
    await expect(face(cell(page, "build", "model"))).toHaveText("my/model:7b");
  });

  test("the raise-or-lower switch is only on jobs and writes a range", async ({ page }) => {
    await mountWho(page);
    await openSheet(page, "main_chat");
    await expect(page.locator("#sh-flex")).toHaveCount(0);
    await page.locator("#mp-sh-back").click();
    await openSheet(page, "review");
    await expect(page.locator("#sh-flex")).not.toBeChecked();
    await page.locator("#sh-flex").evaluate((el: HTMLInputElement) => { el.click(); });
    await expect(page.locator("#sh-fold")).toHaveClass(/\bon\b/);
    await expect.poll(() => savedRule(page, "review")).toMatchObject({ range: { min_model: "haiku", max_model: "fable", min_effort: "low", max_effort: "max" } });
    await pickCc(page.locator("#sh-mnM"), "sonnet");
    await expect.poll(() => savedRule(page, "review")).toMatchObject({ range: { min_model: "sonnet", max_model: "fable" } });
  });

  test("a row's new account that drops its range says so, and Undo on the toast puts the rule back", async ({ page }) => {
    await mountWho(page);
    await pickCc(cell(page, "plan", "account"), "acct-kimi");
    await expect(page.locator(".toast")).toContainText("Plan lost its model, effort, range: the new account works differently.");
    await capture(page, "mp-account-undo");
    await page.locator(".toast .toast-act").last().click();
    await expect.poll(() => savedRule(page, "plan")).toEqual({ account_id: "acct-sub", model: "opus", effort: "xhigh", range: { min_model: "sonnet", max_model: "opus" } });
    await expect(face(cell(page, "plan", "model"))).toHaveText("Opus");
    await expect(row(page, "plan").locator(".mp-then")).toHaveText("Main chat can adjust");
  });

  test("Reset to default removes the rule", async ({ page }) => {
    await mountWho(page);
    await openSheet(page, "build");
    await page.locator("#mp-sh-reset").click();
    await expect.poll(() => savedRule(page, "build")).toBeUndefined();
    await page.locator("#mp-sh-done").click();
    await expect(row(page, "build").locator(".mp-cell.is-dflt")).toHaveCount(3);
    await expect(face(cell(page, "build", "account"))).toHaveText("Same as main chat");
    await expect(row(page, "build").locator(".mp-then")).toHaveCount(0);
  });

  test("the New chat row's model and effort are Settings' defaultModel and defaultEffort, saved where Chat defaults saved them", async ({ page }) => {
    const routing = { groups: { personal: { ...ROUTING.groups.personal, new_chat: { account_id: "acct-sub", model: "haiku", effort: "low" } }, client: {} } };
    await mountWho(page, routing, [SUB, CREDIT, KIMI, DEEPSEEK], { defaultModel: "claude-opus-4-8", defaultEffort: "xhigh" });
    await expect(face(cell(page, "new_chat", "account"))).toHaveText("Claude personal");
    await expect(face(cell(page, "new_chat", "model"))).toHaveText("Opus");
    await expect(face(cell(page, "new_chat", "effort"))).toHaveText("Xhigh");
    // The Main chat row with no rule names the same default.
    await expect(face(cell(page, "main_chat", "model"))).toHaveText("Opus (default)");
    // The old New chat rule's own model and effort still steer a chat another chat starts: the row names them.
    await expect(row(page, "new_chat").locator(".mp-then")).toHaveText("Started by a chat: Haiku, Low");
    await pickCc(cell(page, "new_chat", "model"), "sonnet");
    await expect.poll(async () => (await lastSaved(page))["defaultModel"]).toBe("sonnet");
    // The pick takes only that field off the rule; every other rule stays.
    expect((await lastSaved(page))["routing"]).toEqual({ groups: { personal: { ...ROUTING.groups.personal, new_chat: { account_id: "acct-sub", effort: "low" } }, client: {} } });
    await expect(row(page, "new_chat").locator(".mp-then")).toHaveText("Started by a chat: Low");
    await pickCc(cell(page, "new_chat", "effort"), "medium");
    await expect.poll(async () => (await lastSaved(page))["defaultEffort"]).toBe("medium");
    await expect(face(cell(page, "main_chat", "effort"))).toHaveText("Medium (default)");
    // Its side panel leaves model and effort to the row.
    await openSheet(page, "new_chat");
    await expect(page.locator("#sh-model, #sh-eff")).toHaveCount(0);
    await expect(page.locator("#sh-acc")).toBeVisible();
  });

  test("the offered models fold opens under the table and saves the list the New chat picker and the rows offer", async ({ page }) => {
    await mountWho(page, ROUTING, [SUB, CREDIT, KIMI, DEEPSEEK], { models: ["haiku", "sonnet", "opus"] });
    await expect(page.locator("#mp-offer-sum")).toHaveText("haiku, sonnet, opus");
    await expect(page.locator("#mp-offer-input")).toBeHidden();
    await page.locator("#mp-offer-toggle").click();
    await expect(page.locator("#mp-offer-toggle")).toHaveAttribute("aria-expanded", "true");
    await expect(page.locator("#mp-offer-input")).toBeVisible();
    await page.locator("#mp-offer-input").fill("sonnet, opus");
    await expect.poll(async () => (await lastSaved(page))["models"]).toEqual(["sonnet", "opus"]);
    await expect(cell(page, "research", "model").locator("option")).toHaveText(["Sonnet (default)", "Sonnet", "Opus"]);
    await page.waitForTimeout(400);
    await capture(page, "mp-offer-open", { fullPage: true });
  });

  test("the Every job strip stays dim until a pick, then sets model and effort on all 11 jobs of its own group and keeps each rule's account, fallback and range", async ({ page }) => {
    await mountWho(page);
    const go = page.locator("#mp-bulk-go-personal");
    await expect(go).toHaveText("Set all 11");
    await expect(go).toBeDisabled();
    await capture(page, "mp-bulk-rest");
    await pickCc(page.locator("#mp-bulk-model-personal"), "opus");
    await expect(go).toBeEnabled();
    await pickCc(page.locator("#mp-bulk-effort-personal"), "high");
    await page.waitForTimeout(250);
    await capture(page, "mp-bulk-picked");
    await go.click();
    await expect(page.locator(".toast")).toContainText("Opus, high set on 10 of 11 jobs");
    const calls = (await invokeCalls(page)).filter((c) => c.cmd === "save_settings");
    const groups = (calls[calls.length - 1]!.args as { updated: { routing: { groups: Record<string, Record<string, Record<string, unknown>>> } } }).updated.routing.groups;
    for (const kind of ["talk", "review", "release", "fix", "gate", "test", "triage", "research", "errand"]) {
      expect(groups["personal"]![kind]).toEqual({ model: "opus", effort: "high" });
    }
    // Plan keeps its account and range; Build sits on DeepSeek, which has no Opus: its model stays, the effort it offers moves.
    expect(groups["personal"]!["plan"]).toEqual({ account_id: "acct-sub", model: "opus", effort: "high", range: { min_model: "sonnet", max_model: "opus" } });
    expect(groups["personal"]!["build"]).toEqual({ account_id: "acct-ds", model: "deepseek-v4-pro", effort: "high", fallback: { kind: "wait" } });
    expect(groups["client"]).toEqual({});
    await expect(face(cell(page, "research", "model"))).toHaveText("Opus");
    await expect(cell(page, "research", "model").locator("xpath=..")).not.toHaveClass(/\bis-dflt\b/);
    await expect(cell(page, "main_chat", "model").locator("xpath=..")).toHaveClass(/\bis-dflt\b/);
    await capture(page, "mp-bulk-applied");
  });

  test("Reset all drops the model and effort of the group's jobs, and Undo on the toast brings them back", async ({ page }) => {
    await mountWho(page);
    await pickCc(page.locator("#mp-bulk-model-personal"), "opus");
    await page.locator("#mp-bulk-go-personal").click();
    await expect(face(cell(page, "research", "model"))).toHaveText("Opus");
    await page.locator("#mp-bulk-reset-personal").click();
    await expect(face(cell(page, "research", "model"))).toHaveText("Sonnet (default)");
    const saved = async (): Promise<Record<string, Record<string, unknown>>> => {
      const calls = (await invokeCalls(page)).filter((c) => c.cmd === "save_settings");
      return (calls[calls.length - 1]!.args as { updated: { routing: { groups: Record<string, Record<string, Record<string, unknown>>> } } }).updated.routing.groups["personal"]!;
    };
    await expect.poll(async () => (await saved())["research"]).toBeUndefined();
    // Build and Plan keep their account, fallback and range; only the model and effort went.
    expect((await saved())["build"]).toEqual({ account_id: "acct-ds", fallback: { kind: "wait" } });
    expect((await saved())["plan"]).toEqual({ account_id: "acct-sub", range: { min_model: "sonnet", max_model: "opus" } });
    await capture(page, "mp-bulk-reset");
    await page.locator(".toast .toast-act").last().click();
    await expect.poll(async () => (await saved())["build"]).toEqual({ account_id: "acct-ds", model: "deepseek-v4-pro", effort: "high", fallback: { kind: "wait" } });
    expect((await saved())["plan"]).toEqual({ account_id: "acct-sub", model: "opus", effort: "xhigh", range: { min_model: "sonnet", max_model: "opus" } });
    await expect(face(cell(page, "research", "model"))).toHaveText("Opus");
  });

  test("each payment group has its own strip, and a field left on Keep each is not written", async ({ page }) => {
    await mountWho(page);
    await pickCc(page.locator("#mp-for"), "client");
    await expect(page.locator("#mp-bulk-go-client")).toBeDisabled();
    await pickCc(page.locator("#mp-bulk-effort-client"), "max");
    await page.locator("#mp-bulk-go-client").click();
    const calls = (await invokeCalls(page)).filter((c) => c.cmd === "save_settings");
    const groups = (calls[calls.length - 1]!.args as { updated: { routing: { groups: Record<string, Record<string, Record<string, unknown>>> } } }).updated.routing.groups;
    expect(groups["client"]!["build"]).toEqual({ effort: "max" });
    expect(groups["personal"]!["build"]).toMatchObject({ model: "deepseek-v4-pro", effort: "high" });
  });

  test("the strip's controls take keyboard focus and hovering them leaves every box where it was", async ({ page }) => {
    await mountWho(page);
    await pickCc(page.locator("#mp-bulk-model-personal"), "opus");
    await page.waitForTimeout(700);
    const box = async (): Promise<unknown> => page.locator("#mp-bulk-personal").evaluate((e) => {
      // Focus may scroll the page by a pixel; positions are measured in scroller space so only a reflow shows.
      const r = e.getBoundingClientRect();
      const scrolled = document.querySelector(".mp-page .view-body")!.scrollTop;
      return [r.x, r.y + scrolled, r.width, r.height].map((n) => Math.round(n * 10));
    });
    const before = await box();
    await page.locator("#mp-bulk-go-personal").hover();
    await page.waitForTimeout(250);
    expect(await box()).toEqual(before);
    await page.locator("#mp-bulk-go-personal").focus();
    await expect(page.locator("#mp-bulk-go-personal")).toBeFocused();
    expect(await box()).toEqual(before);
    await capture(page, "mp-bulk-focus");
  });

  test("hovering an account row or the Add button leaves every box where it was", async ({ page }) => {
    await mount(page);
    const boxes = async (): Promise<unknown[]> => page.evaluate(() => {
      // The Add button itself is left out: its own hover lift is a transform.
      const sel = ".acc-row, .acc-use, .acc-toprow";
      // Hovering a row scrolls it into view; positions are measured in scroller space so only a reflow shows.
      const scrolled = document.querySelector(".mp-page .view-body")!.scrollTop;
      return Array.from(document.querySelectorAll(sel)).map((e) => {
        const r = e.getBoundingClientRect();
        return [Math.round(r.x * 10), Math.round((r.y + scrolled) * 10), Math.round(r.width * 10), Math.round(r.height * 10)];
      });
    });
    // Let the view's own entrance settle first, so only hover can move a box.
    await page.waitForTimeout(700);
    const before = await boxes();
    await page.locator(".acc-row").first().hover();
    await page.waitForTimeout(250);
    const during = await boxes();
    await page.locator("#acc-add-btn").hover();
    await page.waitForTimeout(250);
    const after = await boxes();
    expect(during).toEqual(before);
    expect(after).toEqual(before);
  });

  test("hovering a row, its caret or the For dropdown leaves every box where it was", async ({ page }) => {
    await mountWho(page);
    const boxes = async (): Promise<unknown[]> => page.evaluate(() => {
      const sel = ".mp-tr, .mp-cell, .mp-row-go, .mp-for, .mp-offer";
      const scrolled = document.querySelector(".mp-page .view-body")!.scrollTop;
      return Array.from(document.querySelectorAll(sel)).map((e) => {
        const r = e.getBoundingClientRect();
        return [Math.round(r.x * 10), Math.round((r.y + scrolled) * 10), Math.round(r.width * 10), Math.round(r.height * 10)];
      });
    });
    await row(page, "build").scrollIntoViewIfNeeded();
    await page.waitForTimeout(700);
    const before = await boxes();
    await row(page, "build").hover();
    await page.waitForTimeout(250);
    const during = await boxes();
    await row(page, "build").locator(".mp-row-go").hover();
    await page.waitForTimeout(250);
    const caret = await boxes();
    await page.locator("#mp-for").hover();
    await page.waitForTimeout(250);
    const after = await boxes();
    // The caret's chevron nudges by transform only; no box moves.
    expect(during).toEqual(before);
    expect(caret).toEqual(before);
    expect(after).toEqual(before);
  });

  test("the account rows declare transitions", async ({ page }) => {
    await mount(page);
    expect(await page.locator(".acc-row").first().evaluate((e) => getComputedStyle(e).transitionProperty)).toContain("border-color");
  });

  test("the sheet, the rows and the folds declare transitions", async ({ page }) => {
    await mountWho(page);
    const props = async (sel: string): Promise<string> => page.locator(sel).first().evaluate((e) => getComputedStyle(e).transitionProperty);
    expect(await props("#mp-sheet")).toContain("transform");
    expect(await props(".mp-tr")).toContain("background");
    expect(await props("#mp-offer-fold")).toContain("grid-template-rows");
    expect(await props(".mp-offer-caret")).toContain("transform");
    await openSheet(page, "review");
    expect(await props("#sh-fold")).toContain("grid-template-rows");
  });

  test("on the phone a row's model and effort change and the rest says it is changed on the PC", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const rpc: Array<{ method: string; params?: Record<string, unknown> }> = [];
    await mountViewPhone(page, {
      view: "settings-models",
      invoke: {
        list_accounts: [SUB, CREDIT, KIMI, DEEPSEEK],
        list_projects: PROJECTS,
        get_settings: { theme: "void", routing: ROUTING, default_account_id: "acct-sub", defaultModel: "opus", defaultEffort: "medium" },
        set_setting: (p?: Record<string, unknown>) => { rpc.push({ method: "set_setting", params: p }); return { ok: true, value: p?.["value"] }; },
        set_route_rule: (p?: Record<string, unknown>) => { rpc.push({ method: "set_route_rule", params: p }); return { ok: true }; },
        // The phone is refused the whole-object save, so a page that reached for it would fail here.
        save_settings: () => { rpc.push({ method: "save_settings" }); return null; },
      },
    });
    await page.locator(".view-settings-models .mp-tr:not(.is-loading)").first().waitFor();
    await expect(page.locator(".mp-ro-hint")).toBeVisible();
    await expect(page.locator(".mp-cell-sel:not([disabled])").first()).toBeVisible();
    // The account column is the one thing the phone cannot change; every row's model and effort are live.
    await expect(page.locator(".mp-tr .mp-c-acc .mp-cell-sel:not([disabled])")).toHaveCount(0);
    await expect(page.locator(".mp-tr .mp-c-mod .mp-cell-sel[disabled], .mp-tr .mp-c-eff .mp-cell-sel[disabled]")).toHaveCount(0);
    await expect(page.locator(".mp-row-go")).toHaveCount(0);
    // New chat's model is the app-wide default key; one row's model is a one-row rule edit.
    await pickCc(cell(page, "new_chat", "model"), "sonnet");
    await expect.poll(() => rpc.some((c) => c.method === "set_setting")).toBe(true);
    expect(rpc.find((c) => c.method === "set_setting")?.params).toEqual({ key: "defaultModel", value: "sonnet" });
    await pickCc(cell(page, "plan", "effort"), "high");
    await expect.poll(() => rpc.some((c) => c.method === "set_route_rule")).toBe(true);
    expect(rpc.find((c) => c.method === "set_route_rule")?.params).toMatchObject({ group: "personal", kind: "plan", effort: "high" });
    expect(rpc.some((c) => c.method === "save_settings")).toBe(false);
    await expect(page.locator("#mp-bulk-go-personal")).toBeDisabled();
    await expect(face(cell(page, "new_chat", "model"))).toHaveText("Sonnet");
    // Each row stacks: the name, then the account on its own line, then model beside effort.
    const [acc, mod, eff] = await Promise.all(["account", "model", "effort"].map((c) => cell(page, "plan", c as "account").boundingBox()));
    expect(mod!.y).toBeGreaterThan(acc!.y + acc!.height - 1);
    expect(Math.abs(mod!.y - eff!.y)).toBeLessThan(2);
    await expect(page.locator(".mp-th")).toBeHidden();
    // Nothing runs off the side of the phone.
    expect(await page.evaluate(() => document.querySelector(".mp-page .view-body")!.scrollWidth <= document.querySelector(".mp-page .view-body")!.clientWidth)).toBe(true);
    await capture(page, "mp-phone");
  });

  test("Add account > Kimi Code posts the preset's URL, auth style and models with the typed key", async ({ page }) => {
    await mount(page, ROUTING, [SUB]);
    await addKind(page, "kimi_code");
    await expect(page.locator(".aam-modal")).toBeVisible();
    await expect(page.locator(".aam-bill .mp-badge")).toHaveText("Subscription");
    await expect(page.locator(".aam-save")).toHaveText("Add account");
    await expect(page.locator("#aam-label")).toHaveValue("Kimi Code");
    await expect(page.locator(".aam-save")).toBeDisabled();
    await expect(page.locator("#mpm-key")).toHaveAttribute("type", "password");
    await page.locator("#mpm-key").fill("dummy-endpoint-key");
    await expect(page.locator(".aam-save")).toBeEnabled();
    await page.waitForTimeout(450);
    await capture(page.locator(".aam-modal"), "mp-modal-kimi");
    await page.locator(".aam-save").click();
    await expect.poll(async () => (await invokeCalls(page)).some((c) => c.cmd === "add_endpoint_account")).toBe(true);
    const call = (await invokeCalls(page)).find((c) => c.cmd === "add_endpoint_account");
    expect(call?.args).toEqual({
      label: "Kimi Code", preset: "kimi_code", baseUrl: "https://api.kimi.ai/coding/", authStyle: "bearer",
      models: ["k3.1-pro", "kimi-for-coding"], apiKey: "dummy-endpoint-key",
    });
  });

  test("Test connection on DeepSeek shows the check's answer under the key and adds nothing", async ({ page }) => {
    await mount(page, ROUTING, [SUB]);
    await addKind(page, "deepseek");
    await page.locator("#mpm-key").fill("dummy-endpoint-key");
    await page.locator(".mpm-test").click();
    await expect(page.locator(".mpm-test-fold")).toHaveClass(/\bon\b/);
    await expect(page.locator(".mp-test-line.is-ok")).toContainText("Nothing was sent");
    const call = (await invokeCalls(page)).find((c) => c.cmd === "check_endpoint_connection");
    expect(call?.args).toEqual({ preset: "deepseek", baseUrl: "https://api.deepseek.com/anthropic", apiKey: "dummy-endpoint-key" });
    expect((await invokeCalls(page)).some((c) => c.cmd === "add_endpoint_account")).toBe(false);
    await page.waitForTimeout(450);
    await capture(page.locator(".aam-modal"), "mp-modal-test-connection");
  });

  test("a company that already has an account adds another from the same modal", async ({ page }) => {
    await mount(page);
    await addKind(page, "deepseek");
    await expect(page.locator(".aam-bill .mp-badge")).toHaveText("Pay per token");
    await expect(page.locator("#aam-label")).toHaveValue("DeepSeek");
  });

  test("Custom endpoint asks for the URL, auth style and model ids", async ({ page }) => {
    await mount(page, ROUTING, [SUB]);
    await addKind(page, "custom");
    await expect(page.locator("#mpm-url")).toBeVisible();
    await page.locator("#aam-label").fill("Local proxy");
    await page.locator("#mpm-key").fill("k");
    await expect(page.locator(".aam-save")).toBeDisabled();
    await page.locator("#mpm-url").fill("http://localhost:4000/anthropic");
    await pickCc(page.locator("#mpm-auth"), "x_api_key");
    await page.locator("#mpm-models").fill("big, small, big");
    await expect(page.locator(".aam-save")).toBeEnabled();
    await page.locator(".aam-save").click();
    await expect.poll(async () => (await invokeCalls(page)).some((c) => c.cmd === "add_endpoint_account")).toBe(true);
    const call = (await invokeCalls(page)).find((c) => c.cmd === "add_endpoint_account");
    expect(call?.args).toEqual({
      label: "Local proxy", preset: "custom", baseUrl: "http://localhost:4000/anthropic", authStyle: "x_api_key",
      models: ["big", "small"], apiKey: "k",
    });
  });

  test("Add account leads with the Account kind and hands a Claude plan to the sign-in wizard", async ({ page }) => {
    await mount(page, ROUTING, [SUB]);
    await page.locator("#acc-add-btn").click();
    await expect.poll(() => ccValue(page.locator("#aam-kind"))).toBe("subscription");
    await page.locator("#aam-label").fill("Work");
    await page.locator(".aam-save").click();
    await expect(page.locator(".aaw-overlay .wizard")).toBeVisible();
  });

  test("an endpoint row's menu edits, replaces the key and removes", async ({ page }) => {
    await mount(page);
    const row = page.locator('.acc-row[data-id="acct-ds"]');
    await row.locator(".acc-btn-kebab").click();
    await expect(row.locator(".menu-item")).toHaveText([/Edit/, /Connection/, /Replace API key/, /Remove/]);
    await row.locator('[data-act="remove"]').click();
    await page.locator(".app-confirm-ok").click();
    await expect.poll(async () => (await invokeCalls(page)).some((c) => c.cmd === "remove_account")).toBe(true);
    expect((await invokeCalls(page)).find((c) => c.cmd === "remove_account")?.args).toEqual({ accountId: "acct-ds" });
  });
});

test.describe("view-harness / Accounts & models: provider figures", () => {
  test("an Endpoint row shows what its provider says is left and the tokens Sir counted, a plan row shows neither", async ({ page }) => {
    await mount(page, ROUTING, [SUB, CREDIT, KIMI, DEEPSEEK], {
      usage: {
        "acct-ds": usage("acct-ds", "deepseek", { balances: [{ currency: "USD", amount: 12.4 }], available: true }),
        "acct-kimi": usage("acct-kimi", "kimi_code", { windows: [{ label: "5h", used_pct: 42, resets_at: inHours(2) }] }),
      },
      tokens: { "acct-ds": tokens("acct-ds", 1_800_000), "acct-kimi": { account_id: "acct-kimi", five_hour: NO_TOKENS, today: NO_TOKENS, seven_day: NO_TOKENS } },
    });
    const ds = usageSlot(page, "acct-ds");
    await expect(ds.locator(".mp-usage-fig")).toHaveText("$12.40 left");
    await expect(ds.locator(".mp-usage-fig")).toHaveClass(/\bis-ok\b/);
    await expect(ds.locator(".mp-usage-tok")).toHaveText("1.8M tokens via Sir this week");
    await expect(ds.locator(".mp-usage-tok")).toHaveAttribute("title", /Usage outside Sir is not included/);
    await expect(ds.locator(".mp-usage-pill")).toHaveCount(0);
    const kimi = usageSlot(page, "acct-kimi");
    await expect(kimi.locator(".mp-usage-fig")).toContainText("5h 42%");
    await expect(kimi.locator(".mp-usage-fig")).toContainText("resets in");
    // Nothing counted on Kimi: no tokens line, never "0 tokens".
    await expect(kimi.locator(".mp-usage-tok")).toHaveCount(0);
    await expect(usageSlot(page, "acct-sub")).toHaveCount(0);
    await expect(usageSlot(page, "acct-credit")).toHaveCount(0);
    await capture(page.locator('.acc-row[data-id="acct-ds"]'), "mp-usage-deepseek-row");
  });

  test("an Endpoint account the daemon has no figures for reads Usage unknown, never a limit or 0", async ({ page }) => {
    await mount(page, ROUTING, [SUB, OPENROUTER, DEEPSEEK], {
      usage: { "acct-ds": usage("acct-ds", "deepseek", { error: "HTTP 401 from the provider" }) },
      tokens: {},
    });
    const or = usageSlot(page, "acct-or");
    await expect(or.locator(".mp-usage-fig")).toHaveText("Usage unknown");
    await expect(or.locator(".mp-usage-fig")).toHaveClass(/\bis-unknown\b/);
    await expect(or.locator(".mp-usage-pill")).toHaveCount(0);
    const ds = usageSlot(page, "acct-ds");
    await expect(ds.locator(".mp-usage-fig")).toHaveText("Usage unknown");
    // The provider's reason is a tooltip only: it is never drawn as a figure or a limit.
    await expect(ds.locator(".mp-usage-fig")).toHaveAttribute("title", "HTTP 401 from the provider");
    await expect(ds.locator(".mp-usage-fig")).not.toHaveClass(/\bis-limit\b/);
  });

  test("an empty balance is flagged Out of balance in the limit tone", async ({ page }) => {
    await mount(page, ROUTING, [SUB, DEEPSEEK], {
      usage: { "acct-ds": usage("acct-ds", "deepseek", { balances: [{ currency: "USD", amount: 0 }], available: false }) },
      tokens: {},
    });
    const ds = usageSlot(page, "acct-ds");
    await expect(ds.locator(".mp-usage-fig")).toHaveClass(/\bis-limit\b/);
    await expect(ds.locator(".mp-usage-pill")).toHaveText("Out of balance");
  });

  test("a provider-usage-changed event repaints that row's figures in place without rebuilding the row", async ({ page }) => {
    await mount(page, ROUTING, [SUB, DEEPSEEK], {
      usage: { "acct-ds": usage("acct-ds", "deepseek", { balances: [{ currency: "USD", amount: 12.4 }], available: true }) },
      tokens: {},
    });
    const slot = usageSlot(page, "acct-ds");
    await expect(slot.locator(".mp-usage-fig")).toHaveText("$12.40 left");
    // An open menu proves the row itself is not rebuilt by a figures change.
    const row = page.locator('.acc-row[data-id="acct-ds"]');
    await row.locator(".acc-btn-kebab").click();
    await expect(row.locator(".menu-popover")).not.toHaveClass(/\bhidden\b/);
    await fireEvent(page, "provider-usage-changed", [
      { account_id: "acct-ds", usage: usage("acct-ds", "deepseek", { balances: [{ currency: "USD", amount: 3 }], available: true }) },
    ]);
    await expect(slot.locator(".mp-usage-fig")).toHaveText("$3.00 left");
    await expect(row.locator(".menu-popover")).not.toHaveClass(/\bhidden\b/);
  });

  test("a Claude-only setup never asks the daemon for provider figures", async ({ page }) => {
    await mount(page, ROUTING, [SUB, CREDIT]);
    await page.waitForTimeout(300);
    expect((await invokeCalls(page)).some((c) => c.cmd === "get_provider_usage")).toBe(false);
  });
});

// Records the real-speed clip Joe reviews (group switch, open sheet, change model, close).
// Off unless MP_CLIP=1: the video lands in test-results/.
// `use({ video })` is only legal at the top level of the file.
if (process.env["MP_CLIP"]) test.use({ video: { mode: "on", size: { width: 1100, height: 900 } } });
test.describe("view-harness / Accounts & models clip", () => {
  test.skip(!process.env["MP_CLIP"], "set MP_CLIP=1 to record");

  test("group switch, open sheet, change model, close", async ({ page }) => {
    await mountWho(page);
    await page.waitForTimeout(800);
    await row(page, "build").scrollIntoViewIfNeeded();
    await page.waitForTimeout(500);
    await pickCc(page.locator("#mp-for"), "client");
    await page.waitForTimeout(900);
    await pickCc(page.locator("#mp-for"), "personal");
    await page.waitForTimeout(900);
    await openSheet(page, "build");
    await page.waitForTimeout(1000);
    await pickCc(page.locator("#sh-model"), "deepseek-flash");
    await page.waitForTimeout(800);
    await page.locator("#mp-sh-done").click();
    await page.waitForTimeout(1000);
  });
});

// Reviewed 2026-12-11 (shared reduced-motion helper, dead .mp-lvl i rule): nothing this spec asserts changed, and it passes.
// S1f: re-checked, a Google (Harness) account changes none of this spec's contract.
// Reviewed 2026-12-21 (G7: a Google account gets tray dials, dashboard cards, phone header dials and a Settings line beside Claude's): nothing this spec asserts changed, run after it and passing.

// CU1: accounts.ts no longer renders the cookie recapture row; contract rechecked and passing (2026-12-21).
// Round C3 (Codex UI): the provider split of harness accounts was re-run against this spec, contract unchanged.
// Reviewed 2026-12-25 (Settings S1: the Chats window's Settings is a full-screen page with a sidebar and search, the router hands it a view lookup so "settings" opens a section, settingsHeader marks its back target, the role sheet is a side panel there): what this spec asserts is unchanged, run after it and passing.
// Contract rechecked 2026-12-25 after the unused plain-text companyLine export left account-list-rows.ts; the drawn row is unchanged.
// Reviewed 2026-12-31 (canRunKind offers a Google or ChatGPT account on the chat rows too): this spec's fixtures hold no such account, so no drawn option changes; read, not re-run.
