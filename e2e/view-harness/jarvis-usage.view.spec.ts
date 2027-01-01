// Reviewed 2026-12-30 (a project page's Ship card, `ship` zone in dashboard-model.ts and dashboard-zones.ts, `ship` figures in project-scope-source.ts, shipPending in dash-sections.ts, a Settings switch in chat-defaults.ts): nothing this spec asserts changed; the zone draws only on a project's page; ran after the change, and failures that remain (chat-dashboard:176, jarvis-screen:20) reproduce on pristine HEAD.
// Reviewed 2026-12-30 (usageSource() reads list_accounts / get_usage_map through api's throwing variants so a failed read keeps the drawn dials): the same invoke commands are issued, so what this spec asserts is unchanged (fixtures reviewed, not run).
// Reviewed 2026-12-30 (the Jarvis preview panel and Feed rows list and open every project's pages (preview-panel-selection.ts, shared-mockup-scope.ts, feed-html.ts)): contract unchanged, run after the change and passing.
// Reviewed 2026-12-29 (Ctrl+N has no default keys, Ctrl+O opens the project's main chat): this spec presses neither key nor reads either binding, so what it asserts is unchanged (fixtures reviewed, not run: another chat held the Playwright lock).
// asserts: src/views/sessions/chat-dashboard/usage-card.ts, src/views/sessions/chat-dashboard/usage-card.css, src/views/sessions/chat-dashboard/dashboard-zones.ts, src/shared/chat/dashboard/dashboard-model.ts
// asserts: src/views/sessions/usage-dials.ts, src/views/sessions/usage-source.ts, src/views/sessions/sessions-wiring.ts, src/views/sessions/sessions-mobile.css, src/views/sessions/chat-dashboard/chat-dashboard.ts
// Reviewed 2026-12-28 (Ctrl+N and the project page's "+ New main chat" open a main chat of the project's own, a draft flagged newMainChat that never routes to Jarvis): nothing this spec asserts changed; run after the change and it passes.
import { test, expect, type Locator, type Page } from "@playwright/test";
import { delayInvokes, openChat, type InvokeMap } from "./harness";
import { openJarvis } from "./visual-review-scenes";

// Usage lives on Jarvis (docs/design/jarvis-home/ pictures 1, 4, 5, 6, 8 and 10; .for_bepy/jarvis-home-build/plan.md
// round R6): on a desktop a Usage card above Projects with one account card per subscription in the old Dashboard's look
// (a ring per limit with its percent inside, the window, the countdown and its clock), each marked with its provider, and a
// tooltip on every part you hover (no chart button: the old Dashboard screen is gone); on the phone the same card is the only
// thing on Jarvis's left-hand Dashboard page (docs/design/phone-tabs/) and no header carries dials. Before the first figures
// both draw three placeholder cards, never an empty card or a gap.

const NOW = Date.now();
const base = { config_dir: "", chrome_profile_dir: "", email: "", org_uuid: "", subscription_tier: "", created_at: "", fleet_eligible: false };
const ACCOUNTS = [
  { ...base, id: "acc-personal", label: "personal", colour: "#8b5cf6", icon: "user", kind: "subscription" },
  { ...base, id: "acc-work", label: "work", colour: "#f59e0b", icon: "briefcase", kind: "subscription" },
  { ...base, id: "acc-google", label: "Google", colour: "#4285f4", icon: "user", kind: "harness",
    harness: { provider: "google", models: [{ id: "m", label: "M", efforts: ["low"] }], default_model: "m", tier: "t" } },
];
const inHours = (h: number): string => new Date(NOW + h * 3_600_000).toISOString();
const snap = (five: number, seven: number, fiveIn: number, sevenIn: number) => ({
  captured_at: new Date(NOW).toISOString(),
  five_hour: { utilization: five, resets_at: inHours(fiveIn) },
  seven_day: { utilization: seven, resets_at: inHours(sevenIn) },
});
const win = (label: string, used: number, resets: string) => ({ label, used_pct: used, used: null, limit: null, resets_at: resets, group: "Gemini Models" });
const USAGE: InvokeMap = {
  list_accounts: ACCOUNTS,
  get_usage_map: { "acc-personal": snap(38, 15, 2.2, 114), "acc-work": snap(71, 48, 0.8, 64) },
  get_provider_usage: {
    usage: { "acc-google": { account_id: "acc-google", fetched_at: new Date(NOW).toISOString(), balances: [], spend: null, available: null, error: null, source: "antigravity",
      windows: [win("5h limit", 4.5, inHours(4.4)), win("Weekly limit", 21.4, inHours(102.6))] } },
    tokens: {}, plan_usage: {},
  },
  get_auth_state_map: {},
};

const selectedId = (page: Page) => page.evaluate(async () => (await import("/views/sessions/state.ts")).state.selectedId);
const box = async (l: Locator) => {
  const b = await l.boundingBox();
  if (!b) throw new Error("no box");
  return b;
};

test.describe("desktop", () => {
  test("Jarvis's right column leads with the Usage card, its dials grouped by provider, and a project's chat has none", async ({ page }) => {
    await openJarvis(page, "desktop", { inChats: true, invoke: USAGE });
    const right = page.locator("#session-pane .cdash-right");
    const card = right.locator('[data-zone="usage"] .cdash-usage');
    await card.locator(".ug-acct").first().waitFor();
    // The first card of the column, right above Projects.
    expect(await right.locator(":scope > .cdash-slot").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.zone))).toEqual(
      expect.arrayContaining(["usage", "jarvisProjects"]),
    );
    const zones = await right.locator(":scope > .cdash-slot").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.zone));
    expect(zones.slice(0, 2)).toEqual(["usage", "jarvisProjects"]);
    expect((await box(card)).y + (await box(card)).height).toBeLessThan((await box(right.locator(".jv-projects"))).y);
    await expect(card.locator(".cdash-h-t")).toHaveText("Usage");
    // One row per subscription, each marked with its provider's small grey name.
    expect(await card.locator(".ug-acct").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.accId))).toEqual(["acc-personal", "acc-work", "acc-google"]);
    expect(await card.locator(".ug-prov").allTextContents()).toEqual(["Claude", "Claude", "Gemini"]);
    // A project's own chat shows its own screen: no Usage card.
    await openChat(page, "cc");
    await expect.poll(() => selectedId(page)).toBe("cc");
    await expect(page.locator("#session-pane .cdash-right")).toBeVisible();
    await expect(page.locator('#session-pane [data-zone="usage"]')).toHaveCount(0);
  });

  test("each account's card shows the real figures: a ring with the percent used, the time to each reset and its clock", async ({ page }) => {
    await openJarvis(page, "desktop", { inChats: true, invoke: USAGE });
    const work = page.locator('#session-pane [data-zone="usage"] .ug-acct[data-acc-id="acc-work"]');
    await work.waitFor();
    await expect(work.locator(".ug-name")).toHaveText("work");
    await expect(work.locator('.ug-met[data-win="5h"] .ug-pct')).toHaveText("71%");
    await expect(work.locator('.ug-met[data-win="7d"] .ug-pct')).toHaveText("48%");
    await expect(work.locator('.ug-met[data-win="5h"] .ug-safe')).toHaveText(/^\/\d+%$/);
    await expect(work.locator('.ug-met[data-win="5h"] .ug-reset')).toHaveText(/^\d+m$|^0h \d+m$/);
    await expect(work.locator('.ug-met[data-win="7d"] .ug-reset')).toHaveText(/^2d \d+h$/);
    await expect(work.locator('.ug-met[data-win="5h"] .ug-clock')).toHaveText(/^\d{2}:\d{2}$/);
    await expect(work.locator('.ug-met[data-win="7d"] .ug-clock')).toHaveText(/^[A-Z][a-z]{2} \d{2}:\d{2}$/);
    // The ring's solid arc is as long as the percent says (71% of 360 degrees: the safe pace, 84%, is past it).
    await expect.poll(() => work.locator('.ug-met[data-win="5h"] .ug-ring').evaluate((el) => getComputedStyle(el).getPropertyValue("--ug-a").trim())).toBe("255.6deg");
    // Every card keeps its size, and the rings sit inside it.
    const card = await box(work);
    const ring = await box(work.locator('.ug-met[data-win="5h"] .ug-ring'));
    expect(ring.width).toBeGreaterThanOrEqual(64);
    expect(ring.x).toBeGreaterThanOrEqual(card.x);
    expect(ring.x + ring.width).toBeLessThanOrEqual(card.x + card.width);
    // A Gemini account has its windows too.
    await expect(page.locator('#session-pane [data-zone="usage"] .ug-acct[data-acc-id="acc-google"] .ug-met[data-win="5h"] .ug-pct')).toHaveText(/^[45](\.5)?%$/);
  });

  test("hovering any part opens a tooltip that explains it, on screen, and moves nothing in the card", async ({ page }) => {
    await openJarvis(page, "desktop", { inChats: true, invoke: USAGE });
    const card = page.locator('#session-pane [data-zone="usage"] .cdash-usage');
    const work = card.locator('.ug-acct[data-acc-id="acc-work"]');
    await work.waitFor();
    await page.mouse.move(2, 2);
    const rest = await Promise.all([card, ...await card.locator(".ug-acct").all()].map(box));
    const tip = page.locator(".ug-tip");
    const open = async (part: Locator, text: RegExp): Promise<void> => {
      await part.hover();
      await expect(tip).toHaveClass(/is-open/);
      await expect(tip).toContainText(text);
      await expect.poll(() => tip.evaluate((el) => getComputedStyle(el).opacity)).toBe("1");
      // Inside the window on every edge.
      const t = await box(tip);
      const vp = page.viewportSize()!;
      expect(t.x).toBeGreaterThanOrEqual(0);
      expect(t.y).toBeGreaterThanOrEqual(0);
      expect(t.x + t.width).toBeLessThanOrEqual(vp.width);
      expect(t.y + t.height).toBeLessThanOrEqual(vp.height);
    };
    await open(work.locator('.ug-met[data-win="5h"] .ug-ring'), /71% of the 5-hour limit used/);
    await open(work.locator('.ug-met[data-win="5h"] .ug-pct'), /safe pace/);
    await open(work.locator('.ug-met[data-win="5h"] .ug-reset'), /5-hour limit resets \d{2}:\d{2}/);
    await open(work.locator('.ug-met[data-win="7d"] .ug-clock'), /7-day limit resets /);
    await open(work.locator('.ug-met[data-win="7d"] .ug-k'), /7-day limit/);
    await open(work.locator(".ug-prov"), /Claude subscription/);
    await open(work.locator(".ug-ref"), /A Claude account/);
    // Leaving the card closes it.
    await page.mouse.move(2, 2);
    await expect(tip).not.toHaveClass(/is-open/);
    expect(await Promise.all([card, ...await card.locator(".ug-acct").all()].map(box))).toEqual(rest);
  });

  test("keyboard focus opens the same tooltip, Escape closes it", async ({ page }) => {
    await openJarvis(page, "desktop", { inChats: true, invoke: USAGE });
    const met = page.locator('#session-pane [data-zone="usage"] .ug-acct[data-acc-id="acc-personal"] .ug-met[data-win="7d"]');
    await met.waitFor();
    await met.focus();
    const tip = page.locator(".ug-tip");
    await expect(tip).toHaveClass(/is-open/);
    await expect(tip).toContainText(/7-day limit: 15% used, resets /);
    await expect(met).toHaveAttribute("aria-describedby", "ug-tip");
    await page.keyboard.press("Escape");
    await expect(tip).not.toHaveClass(/is-open/);
  });

  test("a tooltip opened from the card's right edge stays inside the window", async ({ page }) => {
    await openJarvis(page, "desktop", { inChats: true, invoke: USAGE });
    await page.setViewportSize({ width: 900, height: 700 });
    const reset = page.locator('#session-pane [data-zone="usage"] .ug-acct[data-acc-id="acc-work"] .ug-met[data-win="5h"] .ug-reset');
    await reset.hover();
    await expect(page.locator(".ug-tip")).toHaveClass(/is-open/);
    const t = await box(page.locator(".ug-tip"));
    const width = await page.evaluate(() => window.innerWidth);
    expect(width).toBe(900);
    expect(t.x).toBeGreaterThanOrEqual(0);
    expect(t.x + t.width).toBeLessThanOrEqual(width);
  });

  test("the card has no chart button: the old Dashboard screen is gone", async ({ page }) => {
    await openJarvis(page, "desktop", { inChats: true, invoke: USAGE });
    const card = page.locator('#session-pane [data-zone="usage"] .cdash-usage');
    await card.locator(".ug-acct").first().waitFor();
    await expect(card.locator(".ug-open, .cdash-head button")).toHaveCount(0);
  });

  test("before the first figures the card shows three card places, and keeps its height when the cards land", async ({ page }) => {
    await openJarvis(page, "desktop", { inChats: true, invoke: USAGE, beforeOpen: (p) => delayInvokes(p, ["list_accounts", "get_usage_map"], 4000) });
    const card = page.locator('#session-pane [data-zone="usage"] .cdash-usage');
    const skel = card.locator(".ug-skel");
    await expect(skel).toBeVisible();
    await expect(skel.locator(".ug-skel-card")).toHaveCount(3);
    const loading = await box(card);
    await card.locator(".ug-acct").first().waitFor({ timeout: 15_000 });
    await expect(skel).toHaveCount(0);
    await card.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished)));
    expect(Math.abs((await box(card)).height - loading.height)).toBeLessThanOrEqual(1);
  });
});

test.describe("phone", () => {
  test.use({ hasTouch: true, isMobile: true });

  const header = (page: Page) => page.locator("#session-pane > .session-header");
  const dashboardTab = (page: Page) => page.locator('#session-pane .cdp-tab[data-key="dashboard"]');

  test("the dials live on Jarvis's Dashboard page, no header row carries them, and a project's chat has the page empty", async ({ page }) => {
    await openJarvis(page, "phone", { invoke: USAGE });
    // The header has no dial row any more, on any screen.
    await expect(page.locator("#usage-dial-host, .usage-dial-row")).toHaveCount(0);
    expect(await header(page).locator(".session-header-trail > *").evaluateAll((els) => els.map((e) => e.id))).toEqual(["viewMoreBtn"]);
    await dashboardTab(page).tap();
    const card = page.locator('#session-pane .cdp-page[data-key="dashboard"] [data-zone="usage"] .cdash-usage');
    await card.locator('.ug-acct[data-acc-id="acc-personal"]').waitFor();
    await expect(card).toBeVisible();
    expect(await card.locator(".ug-acct").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.accId))).toEqual(["acc-personal", "acc-work", "acc-google"]);
    // The same figures as the desktop card, and a tap on a part opens its tooltip.
    await expect(card.locator('.ug-acct[data-acc-id="acc-work"] .ug-met[data-win="5h"] .ug-pct')).toHaveText("71%");
    await expect(card.locator('.ug-acct[data-acc-id="acc-work"] .ug-met[data-win="7d"] .ug-reset')).toHaveText(/^2d \d+h$/);
    await card.locator('.ug-acct[data-acc-id="acc-work"] .ug-met[data-win="5h"]').tap();
    await expect(page.locator(".ug-tip")).toHaveClass(/is-open/);
    await expect(page.locator(".ug-tip")).toContainText(/5-hour limit: 71% used, resets /);
    const t = await box(page.locator(".ug-tip"));
    const vp = page.viewportSize()!;
    expect(t.x).toBeGreaterThanOrEqual(0);
    expect(t.x + t.width).toBeLessThanOrEqual(vp.width);
    // The Feed and Progress pages carry no Usage card.
    await expect(page.locator('#session-pane .cdp-page:not([data-key="dashboard"]) [data-zone="usage"]')).toHaveCount(0);
    await page.evaluate(async () => (await import("/views/sessions/session-controls.ts")).openChatById("cc"));
    await expect.poll(() => selectedId(page)).toBe("cc");
    await expect(page.locator('#session-pane [data-zone="usage"]')).toHaveCount(0);
    // A project's main chat has the page too, with nothing on it yet.
    await expect(dashboardTab(page)).toHaveCount(1);
    await expect(page.locator('#session-pane .cdp-page[data-key="dashboard"] .cdp-empty')).toHaveText("Nothing here yet.");
  });

  test("before the first figures the Dashboard page shows three card places, and keeps the card's height when the cards land", async ({ page }) => {
    await openJarvis(page, "phone", {
      invoke: USAGE,
      // A route added later runs first: the reads wait, then go on to the harness's own answers.
      beforeOpen: async (p) => {
        // A cold start: the first load's reads can land before the reload and leave last-known dials in the cache,
        // which the reloaded page would paint at once instead of placeholders.
        await p.addInitScript(() => localStorage.removeItem("cc_usage_dials_v1"));
        await p.route("**/api/rpc", async (route) => {
          const method = (route.request().postDataJSON() as { method?: string } | null)?.method;
          if (method === "list_accounts" || method === "get_usage_map") await new Promise((r) => setTimeout(r, 5000));
          await route.fallback();
        });
        await p.reload();
      },
    });
    await dashboardTab(page).tap();
    const card = page.locator('#session-pane .cdp-page[data-key="dashboard"] [data-zone="usage"] .cdash-usage');
    const skel = card.locator(".ug-skel");
    await expect(skel).toBeVisible();
    await expect(skel.locator(".ug-skel-card")).toHaveCount(3);
    const loading = await box(card);
    await card.locator(".ug-acct").first().waitFor({ timeout: 15_000 });
    await expect(skel).toHaveCount(0);
    await card.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished)));
    expect(Math.abs((await box(card)).height - loading.height)).toBeLessThanOrEqual(1);
  });

  test("a reopened phone paints the last dials on the Dashboard page before list_accounts / get_usage_map answer", async ({ page }) => {
    await openJarvis(page, "phone", { invoke: USAGE });
    await dashboardTab(page).tap();
    await page.locator('#session-pane [data-zone="usage"] .ug-acct').first().waitFor();
    await delayInvokes(page, ["list_accounts", "get_usage_map"], 600_000);
    await page.reload();
    await dashboardTab(page).tap();
    await expect(page.locator('#session-pane [data-zone="usage"] .ug-acct[data-acc-id="acc-personal"]')).toBeVisible({ timeout: 4000 });
  });
});
// Reviewed 2026-12-28 (going into a project from Jarvis, its Open, menu, phone line or Feed face, shows its dashboard page instead of one of its chats): nothing this spec asserts changed.
// Reviewed 2026-12-28 (the Jarvis chat's desktop dashboard is parked, not disposed, while another chat or a project page is open, and its transcript is pinned in the pane cache; any other chat's dashboard still goes with its pane): what this spec asserts is unchanged, run after it and passing (or red on pristine HEAD too).
// Reviewed 2026-12-29 (a project's page is Jarvis's dashboard scoped to the project, project-page.ts): what this spec asserts is unchanged, run after the change; failures that remain here reproduce without it.
// Reviewed 2026-12-29 (the phone Jarvis dashboard is kept while a project page has the pane, phone-pages.ts park/adopt): what this spec asserts is unchanged, run after the change.
// Reviewed 2026-12-30 (openChatById switches in place on Chats, a new-chat draft's header leads with the arrow to Jarvis, the phone's back leaves a project page and a draft): nothing this spec asserts changed; run after the change and it passes (changelog-assets was not run: it rewrites its pictures).
// Reviewed 2026-12-30 (long main-thread blocks are named: the chats window wraps event handlers and the instances-changed sync steps in perf phases): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-30 (chat-dashboard.ts split into drafts-source, dashboard-nav, feed-reply-composer and dashboard-chat-info, pc-1986): what this spec asserts is unchanged, run after the change and passing (a timing flake in a rerun passed).
// Reviewed 2026-12-30 (the project page's right column gains a Todos chart card, todos zone + ProjectStatsSource): what this spec asserts is unchanged, run after the change; failures that remain here reproduce on HEAD without it.
// Reviewed 2026-12-30 (a project page's Previews card, `previews` zone in dashboard-model.ts and dashboard-zones.ts, a Settings switch in chat-defaults.ts): nothing this spec asserts changed; the zone draws only on a project's page; ran after the change, and failures that remain here (feed-blockers, chat-dashboard, jarvis-screen, jarvis-feed-faces phone) reproduce on pristine HEAD.
// Reviewed 2026-12-30 (the project page's Chat-made cards zone, chat-dashboard/custom-cards-card.ts, and dash-cards.ts/paging.ts taking a narrower ctx): what this spec asserts is unchanged, run after the change; the zone draws only on a project's page, which this spec does not open. Failures that remain here (status-single held-count, feed-blockers, jarvis-screen, feed-faces) are on cards this change does not touch.
// Reviewed 2026-12-31 (the characters feature is gone: no character pick, portrait or sounds item, Characters page or phone sounds toggle): what this spec asserts is unchanged, run after the change and passing (or red on pristine HEAD too).
// Reviewed 2027-01-01 (the Autopilot picks card, its settings row and its phone count are removed): nothing this spec asserts involves that card.

// Reviewed 2027-01-01 (a sub draws its own dashboard and the chat sheet icon, pc-2054): this spec opens no sub and no Changes card, so its contract is unchanged; not re-run.
