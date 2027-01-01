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
// round R6): on a desktop a Usage card above Projects with the tray's dials, one per subscription, grouped by provider
// with names, the reset popup on hover and a chart button to the Dashboard; on the phone the same card is the only thing on
// Jarvis's left-hand Dashboard page (docs/design/phone-tabs/) and no header carries dials. Before the first figures both
// draw three round placeholders, never an empty card or a gap.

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
    await card.locator(".oc-cell").first().waitFor();
    // The first card of the column, right above Projects.
    expect(await right.locator(":scope > .cdash-slot").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.zone))).toEqual(
      expect.arrayContaining(["usage", "jarvisProjects"]),
    );
    const zones = await right.locator(":scope > .cdash-slot").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.zone));
    expect(zones.slice(0, 2)).toEqual(["usage", "jarvisProjects"]);
    expect((await box(card)).y + (await box(card)).height).toBeLessThan((await box(right.locator(".jv-projects"))).y);
    await expect(card.locator(".cdash-h-t")).toHaveText("Usage");
    // One dial per subscription, each provider's under its name, a hairline between.
    expect(await card.locator(".oc-cell").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.accId))).toEqual(["acc-personal", "acc-work", "acc-google"]);
    expect(await card.locator(".oc-prov-name").allTextContents()).toEqual(["Claude", "Gemini"]);
    await expect(card.locator(".oc-prov-rule")).toHaveCount(1);
    // A project's own chat shows its own screen: no Usage card.
    await openChat(page, "cc");
    await expect.poll(() => selectedId(page)).toBe("cc");
    await expect(page.locator("#session-pane .cdash-right")).toBeVisible();
    await expect(page.locator('#session-pane [data-zone="usage"]')).toHaveCount(0);
  });

  test("hovering a dial shows its reset popup on screen, and moves nothing in the card", async ({ page }) => {
    await openJarvis(page, "desktop", { inChats: true, invoke: USAGE });
    const card = page.locator('#session-pane [data-zone="usage"] .cdash-usage');
    const work = card.locator('.oc-cell[data-acc-id="acc-work"]');
    await work.waitFor();
    await page.mouse.move(2, 2);
    const rest = await Promise.all([card, ...await card.locator(".oc-cell").all()].map(box));
    await work.hover();
    const pop = work.locator(".oc-reset-pop");
    await expect(pop).toBeVisible();
    await expect.poll(() => pop.evaluate((el) => getComputedStyle(el).opacity)).toBe("1");
    await expect(pop).toContainText("5h");
    await expect(pop).toContainText("7d");
    // Inside the window and not cut by the column it hangs from.
    const p = await box(pop);
    const vp = page.viewportSize()!;
    expect(p.x).toBeGreaterThanOrEqual(0);
    expect(p.y).toBeGreaterThanOrEqual(0);
    expect(p.x + p.width).toBeLessThanOrEqual(vp.width);
    // The popup takes no pointer events, so no hit test: every clipping ancestor's box must hold it whole.
    const clippedBy = await pop.evaluate((el) => {
      const r = el.getBoundingClientRect();
      for (let a = el.parentElement; a; a = a.parentElement) {
        const s = getComputedStyle(a);
        if (s.overflowX === "visible" && s.overflowY === "visible") continue;
        const b = a.getBoundingClientRect();
        if (r.top < b.top - 0.5 || r.left < b.left - 0.5 || r.right > b.right + 0.5 || r.bottom > b.bottom + 0.5) return a.className;
      }
      return null;
    });
    expect(clippedBy, "no parent cuts the popup").toBeNull();    expect(await Promise.all([card, ...await card.locator(".oc-cell").all()].map(box))).toEqual(rest);
  });

  test("the chart button opens the Dashboard", async ({ page }) => {
    await openJarvis(page, "desktop", { inChats: true, invoke: USAGE });
    const open = page.locator('#session-pane [data-zone="usage"] .ug-open');
    await open.waitFor();
    await expect(open).toHaveAccessibleName("Open the usage dashboard");
    await expect(page.locator(".view-dashboard")).toHaveCount(0);
    await open.click();
    await expect(page.locator(".view-dashboard").first()).toBeVisible();
  });

  test("before the first figures the card shows three round dial places, and keeps its height when the dials land", async ({ page }) => {
    await openJarvis(page, "desktop", { inChats: true, invoke: USAGE, beforeOpen: (p) => delayInvokes(p, ["list_accounts", "get_usage_map"], 4000) });
    const card = page.locator('#session-pane [data-zone="usage"] .cdash-usage');
    const skel = card.locator(".ug-skel");
    await expect(skel).toBeVisible();
    await expect(skel.locator(".ug-skel-dial.v-skeleton")).toHaveCount(3);
    const loading = await box(card);
    await card.locator(".oc-cell").first().waitFor({ timeout: 15_000 });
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
    await card.locator('.oc-cell[data-acc-id="acc-personal"]').waitFor();
    await expect(card).toBeVisible();
    expect(await card.locator(".oc-cell").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.accId))).toEqual(["acc-personal", "acc-work", "acc-google"]);
    // The Feed and Progress pages carry no Usage card.
    await expect(page.locator('#session-pane .cdp-page:not([data-key="dashboard"]) [data-zone="usage"]')).toHaveCount(0);
    await page.evaluate(async () => (await import("/views/sessions/session-controls.ts")).openChatById("cc"));
    await expect.poll(() => selectedId(page)).toBe("cc");
    await expect(page.locator('#session-pane [data-zone="usage"]')).toHaveCount(0);
    // A project's main chat has the page too, with nothing on it yet.
    await expect(dashboardTab(page)).toHaveCount(1);
    await expect(page.locator('#session-pane .cdp-page[data-key="dashboard"] .cdp-empty')).toHaveText("Nothing here yet.");
  });

  test("before the first figures the Dashboard page shows three round dial places, and keeps the card's height when the dials land", async ({ page }) => {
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
    await expect(skel.locator(".ug-skel-dial.v-skeleton")).toHaveCount(3);
    const loading = await box(card);
    await card.locator(".oc-cell").first().waitFor({ timeout: 15_000 });
    await expect(skel).toHaveCount(0);
    await card.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished)));
    expect(Math.abs((await box(card)).height - loading.height)).toBeLessThanOrEqual(1);
  });

  test("a reopened phone paints the last dials on the Dashboard page before list_accounts / get_usage_map answer", async ({ page }) => {
    await openJarvis(page, "phone", { invoke: USAGE });
    await dashboardTab(page).tap();
    await page.locator('#session-pane [data-zone="usage"] .oc-cell').first().waitFor();
    await delayInvokes(page, ["list_accounts", "get_usage_map"], 600_000);
    await page.reload();
    await dashboardTab(page).tap();
    await expect(page.locator('#session-pane [data-zone="usage"] .oc-cell[data-acc-id="acc-personal"]')).toBeVisible({ timeout: 4000 });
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
