// Reviewed 2027-01-01 (old Dashboard screen, Skills list, token tracker UI and Usage card chart button removed; router default is Chats, harness default route is a blank view): what this spec asserts is unchanged, run after it and passing except the cases red on untouched HEAD (feed-blockers, chat-dashboard, feed-rodge, continue-plan doors).
// Reviewed 2026-12-30 (the Jarvis preview panel and Feed rows list and open every project's pages (preview-panel-selection.ts, shared-mockup-scope.ts, feed-html.ts)): contract unchanged, not re-run: the change only widens the Jarvis chat's preview list.
// asserts: src/index.html, src/shared/boot-splash.ts, src/router.ts, src/views/sessions/chat-dashboard/feed-card.ts, src/views/sessions/chat-dashboard/feed-card.css, src/views/sessions/chat-dashboard/feed-html.ts, src/views/sessions/chat-dashboard/chat-dashboard.ts, src/shared/chat/dashboard/dashboard-feed.ts
// asserts: src/views/sessions/chat-dashboard/plan-card.ts, src/views/sessions/chat-dashboard/features-card-lines.css, src/views/sessions/chat-dashboard/sub-kinds.ts
import { test, expect, type Page, type Route } from "@playwright/test";
import { capture, installFeedMarks, mountView, mountViewPhone, SESSIONS_BASE_INVOKE, sessionInstance, openChat } from "./harness";

// Joe, 2026-12-25: the phone app showed the record button, then a fully blank dark screen; the phone's link journal put
// the SPA's boot 15s after the tunnel came up over a relay path, all of it spent fetching the main bundle with nothing on
// screen. And the dashboard's Needs you sat blank while it loaded. Neither may ever show the bare background again.

test.use({ serviceWorkers: "block" });

const MAIN = sessionInstance({ session_id: "main", name: "Conductor", pid: 201, cwd: "C:/Projects/conductor", project_id: "p-cc" });
// Recent, not a fixed day: a finish that does not wait on Joe leaves the Feed for History after two days (topic-model.ts `olderThanCutoff`).
const T = Date.now() - 2 * 3_600_000;
const DEAD = sessionInstance({
  session_id: "gate", name: "release-gate-dec16b", pid: 202, cwd: "C:/Projects/conductor", project_id: "p-cc", subchat_of: "main",
  busy: false, progress: { plan: null, state_since: new Date(Date.now() - 10 * 60_000).toISOString() },
});
const CARDS = [{
  id: "left", ts: T + 1000, parent_id: "main", kind: "finish", sub_id: "sub-left", sub_name: "Job left", round: 1, tone: null, points: [],
  done: [], not_done: ["Push to origin: the network was down"], waiting_on: [], your_move: ["Push it once the network is back"],
  facts: { merged: true, uncommitted: 2 }, sum: null, set_key: null, verdict: "Gate passed, push left", text: "All checks are green.",
}];
const HISTORY = [{ type: "user_message", content: [{ type: "text", text: "run the release gate" }], timestamp: T / 1000 }];
const INVOKE = {
  ...SESSIONS_BASE_INVOKE,
  list_instances: [MAIN, DEAD], get_active_sessions: [MAIN, DEAD], list_subchats_on: ["main"],
  list_subchat_cards: CARDS,
  load_history_page: { events: HISTORY, oldest_seq: 0, newest_seq: HISTORY.length, has_more: false },
  load_dashboard_digest: { events: [], continues_from: null },
  answers_state: { read: {}, threads: {}, questions: [], dismissed: {}, restored: {} },
};

const feed = (page: Page) => page.locator("#session-pane .cdash-feed");
const skeleton = (page: Page) => page.locator("#session-pane .cdash-feed .fd-skel .fd-skel-row");
const verdicts = (page: Page) => page.locator("#session-pane .cdash-feed .fd-list .fd-row .fd-verdict");

test.describe("the phone never boots to a blank screen", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

  test("a ring holds the screen while the main bundle is on its way, and leaves once the chats are up", async ({ page }) => {
    test.setTimeout(60_000);
    // The tunnel is slow: the app's main bundle does not arrive until the test lets it through.
    const held: Route[] = [];
    await page.route(/\/main\.ts(\?|$)/, (route) => { held.push(route); });
    const mounted = mountViewPhone(page, { view: "sessions", invoke: INVOKE });
    await expect.poll(() => held.length, { timeout: 15_000 }).toBeGreaterThan(0);
    const ring = page.locator("#boot-splash .boot-splash-ring");
    await expect(ring).toBeVisible();
    // Past the fade-in delay, the ring is on screen, not merely in the page.
    await expect.poll(() => page.locator("#boot-splash").evaluate((el) => Number(getComputedStyle(el).opacity)), { timeout: 3000 }).toBeGreaterThan(0.9);
    await capture(page.locator("body"), "never-blank-phone-boot-loading");

    await page.unroute(/\/main\.ts(\?|$)/);
    for (const r of held) await r.continue();
    await mounted;
    await expect(page.locator("#boot-splash")).toHaveCount(0, { timeout: 5000 });
    await expect(page.locator(".view-sessions")).toBeVisible();
    await capture(page.locator("body"), "never-blank-phone-boot-final");
  });

  test("a quick boot never shows the ring", async ({ page }) => {
    await mountViewPhone(page, { view: "sessions", invoke: INVOKE });
    await expect(page.locator("#boot-splash")).toHaveCount(0, { timeout: 5000 });
  });

  test("Needs you shows shimmer rows, not its empty text, while Joe's marks are read, then the cards", async ({ page }) => {
    await mountViewPhone(page, { view: "sessions", invoke: INVOKE });
    const held: Route[] = [];
    let holding = true;
    await page.route("**/api/rpc", async (route) => {
      const body = route.request().postDataJSON() as { method: string };
      if (holding && body.method === "answers_state") { held.push(route); return; }
      await route.fallback();
    });
    await openChat(page, "main");
    await page.locator("#session-pane .session-composer").waitFor();
    await expect(skeleton(page).first()).toBeVisible();
    await expect(skeleton(page)).toHaveCount(4);
    // The Dashboard page to its left has its own "Nothing here yet." on a project chat; the Feed page is the one that loads.
    await expect(page.locator('#session-pane .cdp-page[data-key="feed"] .cdp-empty')).toBeHidden();
    await expect(verdicts(page)).toHaveCount(0);
    await page.waitForTimeout(500);
    await capture(page.locator("#session-pane"), "never-blank-phone-needs-you-loading");

    holding = false;
    for (const r of held) await r.fallback();
    await expect(verdicts(page)).toHaveCount(2, { timeout: 5000 });
    await expect(skeleton(page).first()).toBeHidden();
    await page.waitForTimeout(500);
    await capture(page.locator("#session-pane"), "never-blank-phone-needs-you-final");
  });
});

test.describe("the desktop's Needs you never sits blank", () => {
  test("the Feed card shows shimmer rows while the marks are read, then its rows come in", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 860 });
    await mountView(page, { view: "sessions", chatView: "dashboard", invoke: INVOKE });
    await installFeedMarks(page);
    // The daemon is slow to say what Joe cleared: the read waits until the test lets it answer.
    await page.evaluate(() => {
      const w = window as unknown as { __TAURI__: { core: { invoke: (cmd: string, a?: unknown) => Promise<unknown> } }; __releaseMarks: () => void };
      const core = w.__TAURI__.core;
      const orig = core.invoke;
      let open!: () => void;
      const gate = new Promise<void>((res) => { open = res; });
      w.__releaseMarks = open;
      core.invoke = (cmd, a) => (cmd === "answers_state" ? gate.then(() => orig(cmd, a)) : orig(cmd, a));
    });
    await openChat(page, "main");
    await expect(feed(page)).toHaveClass(/is-loading/);
    await expect(skeleton(page).first()).toBeVisible();
    await expect(verdicts(page)).toHaveCount(0);
    await page.waitForTimeout(500);
    await capture(page.locator("#session-pane"), "never-blank-desktop-needs-you-loading");

    await page.evaluate(() => (window as unknown as { __releaseMarks: () => void }).__releaseMarks());
    await expect(verdicts(page)).toHaveCount(2, { timeout: 5000 });
    await expect(feed(page)).not.toHaveClass(/is-loading/);
    await expect(skeleton(page).first()).toBeHidden();
    await page.waitForTimeout(500);
    await capture(page.locator("#session-pane"), "never-blank-desktop-needs-you-final");
  });
});

// A main chat's Plan card waits for its subs' briefs before it groups their lines (so it never draws a split plan that
// merges a moment later). It used to wait as no card at all, which left the desktop's right column and the phone's
// Progress page bare; it now keeps its place with shimmering lines at the card's shut height (Jarvis home R8).
const planCard = (page: Page) => page.locator("#session-pane .cdash-plan.is-features").first();
const planSkeleton = (page: Page) => page.locator("#session-pane .cdash-plan.is-pending .pf-skel .pf-skel-line");
const height = (page: Page) => planCard(page).evaluate((el) => el.getBoundingClientRect().height);

test.describe("a main chat's Plan card never sits blank while its subs' briefs are read", () => {
  test("desktop: shimmering lines at the card's own height, then the lines in the same box", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 860 });
    await mountView(page, { view: "sessions", chatView: "dashboard", invoke: INVOKE });
    await installFeedMarks(page);
    // The briefs are slow: the read waits until the test lets it answer (well inside the card's 2.5 s give-up).
    await page.evaluate(() => {
      const w = window as unknown as { __TAURI__: { core: { invoke: (cmd: string, a?: unknown) => Promise<unknown> } }; __releaseBriefs: () => void };
      const core = w.__TAURI__.core;
      const orig = core.invoke;
      let open!: () => void;
      const gate = new Promise<void>((res) => { open = res; });
      w.__releaseBriefs = open;
      core.invoke = (cmd, a) => (cmd === "get_sub_brief" ? gate.then(() => orig(cmd, a)) : orig(cmd, a));
    });
    await openChat(page, "main");
    await expect(planSkeleton(page)).toHaveCount(5);
    await expect(planSkeleton(page).first()).toBeVisible();
    await expect(planCard(page)).toHaveAttribute("aria-busy", "true");
    const loading = await height(page);
    expect(loading).toBeGreaterThan(300);
    // Past the lines' staggered fade-in, so the picture shows them.
    await page.waitForTimeout(600);
    await capture(page.locator("#session-pane"), "never-blank-desktop-plan-loading");

    await page.evaluate(() => (window as unknown as { __releaseBriefs: () => void }).__releaseBriefs());
    await expect(page.locator("#session-pane .cdash-plan .pf-host .pf-list")).toBeVisible({ timeout: 5000 });
    await expect(planSkeleton(page)).toHaveCount(0);
    expect(Math.abs((await height(page)) - loading)).toBeLessThanOrEqual(1);
    await capture(page.locator("#session-pane"), "never-blank-desktop-plan-final");
  });

  test.describe("phone", () => {
    test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

    test("the Progress page holds the card's place with shimmering lines, then the lines in the same box", async ({ page }) => {
      await mountViewPhone(page, { view: "sessions", invoke: INVOKE });
      const held: Route[] = [];
      let holding = true;
      await page.route("**/api/rpc", async (route) => {
        const body = route.request().postDataJSON() as { method: string };
        if (holding && body.method === "get_sub_brief") { held.push(route); return; }
        await route.fallback();
      });
      await openChat(page, "main");
      await page.locator("#session-pane .session-composer").waitFor();
      // The Progress page sits beside the Feed's, laid out whether or not it is scrolled to: a blank page is a card of
      // no height there.
      await expect(planSkeleton(page)).toHaveCount(5);
      const loading = await height(page);
      expect(loading).toBeGreaterThan(300);

      holding = false;
      for (const r of held) await r.fallback();
      await expect(page.locator("#session-pane .cdash-plan .pf-host .pf-list")).toHaveCount(1, { timeout: 5000 });
      await expect(planSkeleton(page)).toHaveCount(0);
      expect(Math.abs((await height(page)) - loading)).toBeLessThanOrEqual(1);
    });
  });
});
// pc-2034 reviewed: a report counts once its turn ended, a "working" end too (dashboard-feed.ts turnEnded); this spec's contract holds.
// Reviewed 2026-12-26 (the Feed's Context fold reads a /compact as one quiet line with its hand-over behind a click and drops command stdout lines; contextLineOf added beside normalizeUserMessageText): the contract this spec asserts still holds, run green (auq-reply-slide's phone-page test is red on HEAD too).
// The Feed's two-day age rule (topic-model.ts `olderThanCutoff`) leaves this spec's contract as it was: its cards are fresh or of a kind that needs Joe.
// Reviewed 2026-12-26 (a turn with no report_turn_status ends where the next turn starts or once the chat is idle, dashboard-rows.ts turnEnded/reportClosed; only a chat that reports at all is affected): this spec's fixtures end each turn with a status call or never report, so its contract holds.
// Reviewed 2026-12-26 (Jarvis home R5a: every project's asks are Feed cards on the Jarvis chat only, sorted above the news; its Needs you, tiles and Plan card are gone): nothing this spec asserts changed for a chat that is not Jarvis.
// Reviewed 2026-12-27 (a same-turn report that lists a move of Joe's joins its draft's card and the draft leads it, dashboard-feed.ts joinSameTurnNotes, topic-model.ts cardOf): this spec's contract holds, run green.
// Reviewed 2026-12-27 (Jarvis home R6: a Usage card above Projects on desktop Jarvis, the phone's header dial row moved into Jarvis's header, one shared usage source): passes unchanged.
// Reviewed 2026-12-27 (Jarvis home R4: the desktop has no top bar, the rail is Jarvis / Schedule / Settings with the when-done countdown at its foot, the phone bar is recorder / Jarvis / Settings and stands over Jarvis, go-home opens Jarvis): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-28 (going into a project from Jarvis, its Open, menu, phone line or Feed face, shows its dashboard page instead of one of its chats): nothing this spec asserts changed.
// Reviewed 2026-12-28 (the Jarvis chat's desktop dashboard is parked, not disposed, while another chat or a project page is open, and its transcript is pinned in the pane cache; any other chat's dashboard still goes with its pane): what this spec asserts is unchanged, run after it and passing (or red on pristine HEAD too).
// Reviewed 2026-12-28 (the phone's Settings moved from the bottom bar into the ⋮ sheet, the phone Settings index gained a back arrow to Jarvis, the recorder's bar place is off): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-29 (a project's page is Jarvis's dashboard scoped to the project, project-page.ts): what this spec asserts is unchanged, run after the change; failures that remain here reproduce without it.
// Reviewed 2026-12-29 (the phone Jarvis dashboard is kept while a project page has the pane, phone-pages.ts park/adopt): what this spec asserts is unchanged, run after the change.
// Reviewed 2026-12-30 (the Jarvis Feed's question cards carry their options as answer buttons, askPickHtml and TinySource.answerPick): what this spec asserts is unchanged, run after the change (jarvis-screen's desktop Feed-order case is red on pristine HEAD too).
// Reviewed 2026-12-30 (a finish is a Feed card only when its facts show trouble, never a Needs you row): the "left" fixture carries uncommitted files so it still draws.
// Reviewed 2026-12-30 (a draft a Jarvis sub wrote in another project reaches the Jarvis Feed, and a sub's turnless finish joins its draft as one card; dashboard-feed.ts joinSub, jarvis-feed.ts jarvisAskCandidates): what this spec asserts is unchanged, run after the change and passing.
// Reviewed 2026-12-30 (chat-dashboard.ts split into drafts-source, dashboard-nav, feed-reply-composer and dashboard-chat-info, pc-1986): what this spec asserts is unchanged, run after the change and passing (a timing flake in a rerun passed).
// Reviewed 2026-12-30 (the project page's right column gains a Todos chart card, todos zone + ProjectStatsSource): what this spec asserts is unchanged, run after the change; failures that remain here reproduce on HEAD without it.
// Reviewed 2026-12-30 (a project page's Previews card, `previews` zone in dashboard-model.ts and dashboard-zones.ts, a Settings switch in chat-defaults.ts): nothing this spec asserts changed; the zone draws only on a project's page; ran after the change, and failures that remain here (feed-blockers, chat-dashboard, jarvis-screen, jarvis-feed-faces phone) reproduce on pristine HEAD.
// Reviewed 2026-12-30 (the project page's Chat-made cards zone, chat-dashboard/custom-cards-card.ts, and dash-cards.ts/paging.ts taking a narrower ctx): what this spec asserts is unchanged, run after the change; the zone draws only on a project's page, which this spec does not open. Failures that remain here (status-single held-count, feed-blockers, jarvis-screen, feed-faces) are on cards this change does not touch.
// Reviewed 2026-12-31 (another project's permission and secret cards on the Jarvis Feed answer in place: AskPick kind permission or secret, a masked secret field, feed-yesno.css strip rules): what this spec asserts is unchanged, run after the change; failures that remain here (feed-blockers:288, feed-faces phone :208) reproduce on pristine HEAD.
// Reviewed 2027-01-01 (the Autopilot picks card, its settings row and its phone count are removed): nothing this spec asserts involves that card.

// Reviewed 2027-01-01 (a sub draws its own dashboard and the chat sheet icon, pc-2054; dashboard-model, links-model +/- counts, chat-sheet-gate, phone-pages): what this spec asserts is unchanged, run after the change and passing (or red on pristine HEAD too).
