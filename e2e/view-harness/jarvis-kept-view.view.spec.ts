// Reviewed 2027-01-01 (old Dashboard screen, Skills list, token tracker UI and Usage card chart button removed; router default is Chats, harness default route is a blank view): what this spec asserts is unchanged, run after it and passing except the cases red on untouched HEAD (feed-blockers, chat-dashboard, feed-rodge, continue-plan doors).
// Reviewed 2026-12-30 (the Jarvis preview panel and Feed rows list and open every project's pages (preview-panel-selection.ts, shared-mockup-scope.ts, feed-html.ts)): contract unchanged, run after the change and passing.
// asserts: src/views/sessions/chat-dashboard/chat-dashboard.ts, src/views/sessions/chat-pane-cache.ts, src/views/sessions/active-session.ts, src/views/sessions/active-session-mount.ts, src/views/sessions/sessions-teardown.ts
import { test, expect, type Page } from "@playwright/test";
import { openChat } from "./harness";
import { openJarvis } from "./visual-review-scenes";

// Joe, 2026-12-28: going from Jarvis into a project chat or a project page and back took a second, because the Jarvis
// screen was built again each time (the queue read, every project's transcript replayed into the Feed). The Jarvis
// dashboard is now kept while Joe is away: the way back puts the same element in the pane, with its scroll, and reads
// nothing again.

type Core = { invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown> };
type Probe = { __calls: Record<string, number>; __skelSeen: boolean; __watchSkel: boolean };

async function openKeptJarvis(page: Page): Promise<void> {
  await openJarvis(page, "desktop", { inChats: true });
  await page.setViewportSize({ width: 1280, height: 520 });
  await expect(page.locator('#session-pane [data-zone="feed"] [data-fd-item]').first()).toBeVisible();
  await expect(page.locator("#session-pane .cdash-feed.is-loading")).toHaveCount(0);
  await page.evaluate(() => {
    const w = window as unknown as Probe & { __TAURI__: { core: Core } };
    w.__calls = {};
    w.__skelSeen = false;
    w.__watchSkel = false;
    const core = w.__TAURI__.core;
    const orig = core.invoke;
    core.invoke = (cmd, args) => {
      w.__calls[cmd] = (w.__calls[cmd] ?? 0) + 1;
      return orig(cmd, args);
    };
    // Every frame on the way back: the Jarvis Feed's loading skeleton must never show. Only a Jarvis dashboard
    // counts (its Projects card), not the project chat's own Feed on the way there.
    const tick = (): void => {
      if (w.__watchSkel && document.querySelector("#session-pane .cdash:has(.jv-projects) .cdash-feed.is-loading")) w.__skelSeen = true;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    (document.querySelector("#session-pane .cdash") as HTMLElement & { __mark?: string }).__mark = "kept";
  });
}

/** Scrolls the first scroller inside the Jarvis dashboard and returns its offset. */
const scrollDashboard = (page: Page): Promise<number> => page.evaluate(() => {
  const dash = document.querySelector<HTMLElement>("#session-pane .cdash")!;
  const scroller = [dash, ...dash.querySelectorAll<HTMLElement>("*")].find((n) => n.scrollHeight > n.clientHeight + 20 && /auto|scroll/.test(getComputedStyle(n).overflowY));
  if (!scroller) throw new Error("nothing scrolls in the Jarvis dashboard at this size");
  scroller.dataset.keptScroller = "1";
  scroller.scrollTop = 40;
  return scroller.scrollTop;
});

const dashIsKept = (page: Page): Promise<boolean> =>
  page.evaluate(() => (document.querySelector("#session-pane .cdash") as (HTMLElement & { __mark?: string }) | null)?.__mark === "kept");

test("desktop: a project chat and back puts the same Jarvis dashboard back, scrolled where it was, with no reload", async ({ page }) => {
  await openKeptJarvis(page);
  const top = await scrollDashboard(page);
  expect(top).toBeGreaterThan(0);

  await openChat(page, "cc");
  await expect(page.locator("#session-pane .session-header")).toContainText("conductor", { ignoreCase: true });
  // Off screen: no Jarvis dashboard in the pane, its project panels gone with it.
  await expect.poll(() => dashIsKept(page)).toBe(false);

  await page.evaluate(() => { (window as unknown as Probe).__watchSkel = true; });
  const t0 = Date.now();
  await openChat(page, "jarvis");
  await expect.poll(() => dashIsKept(page)).toBe(true);
  await expect(page.locator('#session-pane [data-zone="feed"] [data-fd-item]').first()).toBeVisible();
  console.log(`[jarvis-kept] back to a filled Jarvis Feed in ${Date.now() - t0} ms`);
  const back = await page.evaluate(() => ({
    top: document.querySelector<HTMLElement>("#session-pane .cdash [data-kept-scroller]")?.scrollTop ?? -1,
    calls: (window as unknown as Probe).__calls,
    skel: (window as unknown as Probe).__skelSeen,
  }));
  expect(back.top).toBe(top);
  expect(back.skel).toBe(false);
  // The queue and the project transcripts are not read again: the kept sources are live.
  expect(back.calls.attention_queue ?? 0).toBe(0);
});

test("desktop: the parked Jarvis dashboard goes when its transcript is let go", async ({ page }) => {
  await openKeptJarvis(page);
  await openChat(page, "cc");
  const keptAfter = await page.evaluate(async () => {
    const dash = await import("/views/sessions/chat-dashboard/chat-dashboard.ts");
    const cache = await import("/views/sessions/chat-pane-cache.ts");
    const parked = dash.keptChatDashboard() !== null;
    cache.dropRetainedChat("jarvis");
    return { parked, after: dash.keptChatDashboard() !== null };
  });
  expect(keptAfter).toEqual({ parked: true, after: false });
});

test("desktop: a project page and back keeps the Jarvis dashboard too", async ({ page }) => {
  await openKeptJarvis(page);
  // dismountActivePane is what a project page does before it draws (dashboard-page.ts).
  await page.evaluate(async () => {
    const { dismountActivePane } = await import("/views/sessions/active-session.ts");
    dismountActivePane({ rerenderSidebar: false });
  });
  await expect(page.locator("#session-pane .cdash")).toHaveCount(0);
  await openChat(page, "jarvis");
  await expect.poll(() => dashIsKept(page)).toBe(true);
  expect(await page.evaluate(() => (window as unknown as Probe).__calls.attention_queue ?? 0)).toBe(0);
});

test("desktop: another screen (Schedule) and back puts the same Jarvis dashboard back, no queue read, no skeleton", async ({ page }) => {
  await openKeptJarvis(page);
  await page.evaluate(async () => (await import("/shared/navigation.ts")).showView("schedule"));
  // The Sessions view was torn down and its pane left the document.
  await expect(page.locator("#app .view-sessions")).toHaveCount(0);

  await page.evaluate(() => { (window as unknown as Probe).__watchSkel = true; });
  await page.evaluate(async () => (await import("/shared/navigation.ts")).showView("sessions"));
  await expect.poll(() => dashIsKept(page)).toBe(true);
  await expect(page.locator('#session-pane [data-zone="feed"] [data-fd-item]').first()).toBeVisible();
  const back = await page.evaluate(() => ({ calls: (window as unknown as Probe).__calls, skel: (window as unknown as Probe).__skelSeen }));
  expect(back.skel).toBe(false);
  expect(back.calls.attention_queue ?? 0).toBe(0);
  // Its chat pieces work in the new pane: opening a project chat from the new pane's dashboard parks it again.
  await openChat(page, "cc");
  await expect(page.locator("#session-pane .session-header")).toContainText("conductor", { ignoreCase: true });
  await expect.poll(() => dashIsKept(page)).toBe(false);
});
// Reviewed 2026-12-29 (a project's page is Jarvis's dashboard scoped to the project, project-page.ts): what this spec asserts is unchanged, run after the change; failures that remain here reproduce without it.
// Reviewed 2026-12-29 (the phone Jarvis dashboard is kept while a project page has the pane, phone-pages.ts park/adopt): what this spec asserts is unchanged, run after the change.
// Reviewed 2026-12-30 (pc-2071: the chat heads' order RPC, the unused sidebar row-exit helpers and the hover card's row-fed state are gone; the open chat's header status class and a chat's card read one shared chat-status-class): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-30 (a draft a Jarvis sub wrote in another project reaches the Jarvis Feed, and a sub's turnless finish joins its draft as one card; dashboard-feed.ts joinSub, jarvis-feed.ts jarvisAskCandidates): what this spec asserts is unchanged, run after the change and passing.
// Reviewed 2026-12-30 (chat-dashboard.ts split into drafts-source, dashboard-nav, feed-reply-composer and dashboard-chat-info, pc-1986): what this spec asserts is unchanged, run after the change and passing (a timing flake in a rerun passed).
// Reviewed 2026-12-30 (the project page's right column gains a Todos chart card, todos zone + ProjectStatsSource): what this spec asserts is unchanged, run after the change; failures that remain here reproduce on HEAD without it.
// Reviewed 2026-12-30 (a project page's Previews card, `previews` zone in dashboard-model.ts and dashboard-zones.ts, a Settings switch in chat-defaults.ts): nothing this spec asserts changed; the zone draws only on a project's page; ran after the change, and failures that remain here (feed-blockers, chat-dashboard, jarvis-screen, jarvis-feed-faces phone) reproduce on pristine HEAD.
// Reviewed 2026-12-30 (the project page's Chat-made cards zone, chat-dashboard/custom-cards-card.ts, and dash-cards.ts/paging.ts taking a narrower ctx): what this spec asserts is unchanged, run after the change; the zone draws only on a project's page, which this spec does not open. Failures that remain here (status-single held-count, feed-blockers, jarvis-screen, feed-faces) are on cards this change does not touch.
// Reviewed 2026-12-31 (pc-2125: the chat menu has no Pin to sidemenu, Instance.pinned_to_sidebar and the Ctrl-hold numbers hint are gone): what this spec asserts is unchanged, run after the change and passing (or red on pristine HEAD too).
// Reviewed 2026-12-31 (the characters feature is gone: no character pick, portrait or sounds item, Characters page or phone sounds toggle): what this spec asserts is unchanged, run after the change and passing (or red on pristine HEAD too).
// Reviewed for the phone's three tabs and no bottom bar or header dials (2026-12-31): contract holds.
// Reviewed 2027-01-01 (the Autopilot picks card, its settings row and its phone count are removed): nothing this spec asserts involves that card.

// Reviewed 2027-01-01 (a sub draws its own dashboard and the chat sheet icon, pc-2054): this spec opens no sub and no Changes card, so its contract is unchanged; not re-run.
