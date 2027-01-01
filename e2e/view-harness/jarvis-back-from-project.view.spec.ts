// Reviewed 2026-12-30 (the Jarvis preview panel and Feed rows list and open every project's pages (preview-panel-selection.ts, shared-mockup-scope.ts, feed-html.ts)): contract unchanged, run after the change and passing.
// asserts: src/views/sessions/chat-dashboard/chat-dashboard.ts, src/views/sessions/project-page.ts, src/views/sessions/project-dashboard/dashboard-page.ts, src/views/sessions/active-session.ts
// Reviewed 2026-12-30 (a project page narrows the Jarvis window's question cards to the project's own, permission-modal/gating.ts and page-scope.ts): nothing this spec asserts changed; it opens no project page with another project's card waiting.
import { test, expect, type Page } from "@playwright/test";
import { openJarvis } from "./visual-review-scenes";

// Joe, 2026-12-29: from a project's page back to Jarvis everything must already be loaded, on desktop and on the phone.
// The same Jarvis dashboard element comes back (no rebuild), its Feed never shows the loading skeleton on the way, and
// the queue is not read again.

const CC = "C:/Projects/conductor";

type Probe = { __skelSeen: boolean; __watchSkel: boolean };

async function arm(page: Page): Promise<void> {
  await expect(page.locator('#session-pane [data-zone="feed"] [data-fd-item]').first()).toBeVisible();
  await expect(page.locator("#session-pane .cdash-feed.is-loading")).toHaveCount(0);
  await page.evaluate(() => {
    const w = window as unknown as Probe & { __TAURI__?: { core: { invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown> } }; __calls: Record<string, number> };
    w.__calls = {};
    w.__skelSeen = false;
    w.__watchSkel = false;
    const core = w.__TAURI__?.core;
    if (core) {
      const orig = core.invoke;
      core.invoke = (cmd, args) => {
        w.__calls[cmd] = (w.__calls[cmd] ?? 0) + 1;
        return orig(cmd, args);
      };
    }
    const tick = (): void => {
      if (w.__watchSkel && document.querySelector("#session-pane .cdash .cdash-feed.is-loading")) w.__skelSeen = true;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    (document.querySelector("#session-pane .cdash") as HTMLElement & { __mark?: string }).__mark = "kept";
  });
}

const isKept = (page: Page): Promise<boolean> =>
  page.evaluate(() => (document.querySelector("#session-pane .cdash") as (HTMLElement & { __mark?: string }) | null)?.__mark === "kept");

async function backReads(page: Page): Promise<{ skel: boolean; calls: Record<string, number> }> {
  return page.evaluate(() => {
    const w = window as unknown as Probe & { __calls: Record<string, number> };
    return { skel: w.__skelSeen, calls: w.__calls };
  });
}

test("desktop: Jarvis, a project's page and back is the same dashboard with nothing read again", async ({ page }) => {
  await openJarvis(page, "desktop", { inChats: true });
  await arm(page);
  await page.evaluate(async (cwd) => { await (await import("/views/sessions/project-page.ts")).openProjectPage(cwd, "p-cc"); }, CC);
  await page.locator("#session-pane .cdash-scope:not([hidden])").waitFor();
  await page.evaluate(() => { (window as unknown as Probe & { __calls: Record<string, number> }).__calls = {}; (window as unknown as Probe).__watchSkel = true; });
  await page.locator('#session-pane [data-scope-btn="back"]').click();
  await expect(page.locator("#session-pane .cdash-scope")).toBeHidden();
  await expect(page.locator('#session-pane [data-zone="feed"] [data-fd-item]').first()).toBeVisible();
  expect(await isKept(page)).toBe(true);
  const r = await backReads(page);
  console.log(`[back-from-project desktop] ${JSON.stringify(r)}`);
  expect(r.skel).toBe(false);
  expect(r.calls.attention_queue ?? 0).toBe(0);
});

test("desktop: Jarvis, the project's stats page and back is the same dashboard with nothing read again", async ({ page }) => {
  await openJarvis(page, "desktop", { inChats: true });
  await arm(page);
  await page.evaluate(async (cwd) => { await (await import("/views/sessions/project-dashboard/dashboard-page.ts")).openDashboardPage(cwd, "p-cc"); }, CC);
  await expect(page.locator("#session-pane .cdash")).toHaveCount(0);
  await page.evaluate(() => { (window as unknown as Probe & { __calls: Record<string, number> }).__calls = {}; (window as unknown as Probe).__watchSkel = true; });
  await page.evaluate(async () => { (await import("/views/sessions/project-dashboard/dashboard-page.ts")).leaveDashboardPage(true); });
  await expect(page.locator('#session-pane [data-zone="feed"] [data-fd-item], #session-pane .cdash-feed').first()).toBeVisible();
  expect(await isKept(page)).toBe(true);
  const r = await backReads(page);
  console.log(`[back-from-stats desktop] ${JSON.stringify(r)}`);
  expect(r.skel).toBe(false);
  expect(r.calls.attention_queue ?? 0).toBe(0);
});

test.describe("phone", () => {
test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });
test("phone: Jarvis, a project's page and back is the same dashboard, never the loading skeleton", async ({ page }) => {
  await openJarvis(page, "phone", {});
  await arm(page);
  await page.evaluate(async (cwd) => { await (await import("/views/sessions/project-page.ts")).openProjectPage(cwd, "p-cc"); }, CC);
  await expect(page.locator("#session-pane .pd-page-body")).toBeVisible();
  await page.evaluate(() => { (window as unknown as Probe & { __calls: Record<string, number> }).__calls = {}; (window as unknown as Probe).__watchSkel = true; });
  await page.evaluate(async () => { (await import("/views/sessions/project-dashboard/dashboard-page.ts")).leaveDashboardPage(true); });
  await expect(page.locator('#session-pane [data-zone="feed"] [data-fd-item]').first()).toBeVisible();
  expect(await isKept(page)).toBe(true);
  const r = await backReads(page);
  console.log(`[back-from-project phone] ${JSON.stringify(r)}`);
  expect(r.skel).toBe(false);
});
});
// Reviewed 2026-12-29 (the phone Jarvis dashboard is kept while a project page has the pane, phone-pages.ts park/adopt): what this spec asserts is unchanged, run after the change.

// Reviewed 2026-12-29 (Jarvis's box lists projects on @, a new project picker row in the caret popup): what this spec asserts is unchanged, run after the change.
// Reviewed 2026-12-30 (pc-2071: the chat heads' order RPC, the unused sidebar row-exit helpers and the hover card's row-fed state are gone; the open chat's header status class and a chat's card read one shared chat-status-class): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-30 (chat-dashboard.ts split into drafts-source, dashboard-nav, feed-reply-composer and dashboard-chat-info, pc-1986): what this spec asserts is unchanged, run after the change and passing (a timing flake in a rerun passed).
// Reviewed 2026-12-30 (the project page's right column gains a Todos chart card, todos zone + ProjectStatsSource): what this spec asserts is unchanged, run after the change; failures that remain here reproduce on HEAD without it.
// Reviewed 2026-12-30 (a project page's Previews card, `previews` zone in dashboard-model.ts and dashboard-zones.ts, a Settings switch in chat-defaults.ts): nothing this spec asserts changed; the zone draws only on a project's page; ran after the change, and failures that remain here (feed-blockers, chat-dashboard, jarvis-screen, jarvis-feed-faces phone) reproduce on pristine HEAD.
// Reviewed 2026-12-30 (the project page's Chat-made cards zone, chat-dashboard/custom-cards-card.ts, and dash-cards.ts/paging.ts taking a narrower ctx): what this spec asserts is unchanged, run after the change; the zone draws only on a project's page, which this spec does not open. Failures that remain here (status-single held-count, feed-blockers, jarvis-screen, feed-faces) are on cards this change does not touch.
// Reviewed 2026-12-31 (pc-2125: the chat menu has no Pin to sidemenu, Instance.pinned_to_sidebar and the Ctrl-hold numbers hint are gone): what this spec asserts is unchanged, run after the change and passing (or red on pristine HEAD too).
// Reviewed 2026-12-31 (pc-2062: Jarvis's box lists projects on # instead of @, @ stays on files): what this spec asserts is unchanged, run after the change and passing.
// Reviewed 2026-12-31 (the characters feature is gone: no character pick, portrait or sounds item, Characters page or phone sounds toggle): what this spec asserts is unchanged, run after the change and passing (or red on pristine HEAD too).
// Reviewed for the phone's three tabs and no bottom bar or header dials (2026-12-31): contract holds.
// Reviewed 2027-01-01 (the Autopilot picks card, its settings row and its phone count are removed): nothing this spec asserts involves that card.

// Reviewed 2027-01-01 (a sub draws its own dashboard and the chat sheet icon, pc-2054): this spec opens no sub and no Changes card, so its contract is unchanged; not re-run.
