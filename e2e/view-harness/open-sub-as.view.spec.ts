// Reviewed 2026-12-30 (a project page's Ship card, `ship` zone in dashboard-model.ts and dashboard-zones.ts, `ship` figures in project-scope-source.ts, shipPending in dash-sections.ts, a Settings switch in chat-defaults.ts): nothing this spec asserts changed; the zone draws only on a project's page; ran after the change, and failures that remain (chat-dashboard:176, jarvis-screen:20) reproduce on pristine HEAD.
// Reviewed 2026-12-30 (the Jarvis preview panel and Feed rows list and open every project's pages (preview-panel-selection.ts, shared-mockup-scope.ts, feed-html.ts)): contract unchanged, not re-run: the change only widens the Jarvis chat's preview list.
// Reviewed 2026-12-25 (Settings S3): Chat defaults lost its default model, effort and offered-models fields to Models & effort; the open-sub-as contract asserted here is untouched.
// asserts: src/views/sessions/chat-dashboard/features-card.ts, src/views/sessions/chat-dashboard/features-card.css, src/views/sessions/chat-dashboard/open-sub-windows.ts, src/views/sessions/chat-dashboard/chat-card.ts, src/views/sessions/chat-dashboard/chat-card-html.ts, src/views/sessions/chat-dashboard/chat-dashboard.ts, src/views/sessions/chat-dashboard/chat-dashboard.css, src/views/sessions/chat-dashboard/chat-view-pref.ts, src/views/sessions/chat-dashboard/features-wiring.ts, src/shared/float-window/float-window.ts, src/shared/float-window/float-window.css, src/views/settings/subviews/chat-defaults/chat-defaults.ts
import { test, expect, type Locator, type Page } from "@playwright/test";
import { capture, mountView, mountViewPhone, SESSIONS_BASE_INVOKE, sessionInstance, openChat } from "./harness";

// "Open a sub as" on the Plan card (docs/design/open-sub-under-row.html): a line opens a window Joe can move (E)
// or one box straight under it (F). Run alone. The agreed pictures are docs/design/open-sub-under-row/*.png;
// the numbers asserted here are written out from its decisions page: the list is 324 px (nine lines) and the card
// 338 px closed, 660 px with the F box open, a window is 312 px, a phone sheet 400 px, whatever the sub is doing.

const CWD = "C:/Projects/cv-site";
const MIN = 60_000;
const ago = (ms: number): string => new Date(Date.now() - ms).toISOString();
type Over = Parameters<typeof sessionInstance>[0];
const chat = (id: string, name: string, pid: number, over: Over = {}) => sessionInstance({ session_id: id, name, pid, cwd: CWD, project_id: "p-cv", ...over });
const sub = (id: string, name: string, pid: number, over: Over = {}) =>
  chat(id, name, pid, { subchat_of: "main", busy: false, awaiting: null, started_at: ago(12 * MIN), ...over });

const STEPS = [
  { text: "Read subchats docs and sub_view", status: "done" }, { text: "Stamp plan_line on the sub row", status: "done" },
  { text: "Carry plan_line on list and events", status: "active" }, { text: "Mirror plan_line to paired machines", status: "pending" },
  { text: "Regenerate the ipc types", status: "pending" }, { text: "Tests: spawn, list, mirror, history", status: "pending" },
] as const;

const MAIN = chat("main", "CV redesign", 101);
const RUN = sub("sub-run", "sc-56701 mac plan grouping", 102, { busy: true, progress: { plan: [...STEPS] as never, state_since: ago(2 * MIN) } });
const QUEUE = sub("sub-queue", "sc-56702 narrow submit cutoff", 103, { started_at: null as never, progress: { plan: null, state_since: null, waiting_for: "mac plan grouping" } as never });
const DONE = sub("sub-done", "sc-56703 preview refresh", 104, { subchat_finished: true, awaiting: "done", started_at: ago(50 * MIN), progress: { plan: null, state_since: ago(30 * MIN) } });
// Enough more running lines that the list has to scroll: nine full lines show, the rest sit under the fade.
const MORE = Array.from({ length: 10 }, (_, i) => sub(`sub-more-${i}`, `sc-5671${i} extra job ${i}`, 110 + i, { busy: true, started_at: ago((20 + i) * MIN), progress: { plan: null, state_since: ago(MIN) } }));

const SESSIONS = [MAIN, RUN, QUEUE, DONE, ...MORE];
const invokeFor = (settings: Record<string, unknown> = {}) => ({
  ...SESSIONS_BASE_INVOKE,
  ...(Object.keys(settings).length ? { get_settings: settings } : {}),
  list_instances: SESSIONS, get_active_sessions: SESSIONS,
  list_subchats_on: ["main"],
  get_project_icon: null, get_project_tech: null,
  load_history_page: { events: [], oldest_seq: 0, newest_seq: 0, has_more: false },
  load_dashboard_digest: { events: [] },
  context_status: { model: "claude-opus-5", window: 1_000_000, occupancy: 340_000, remaining: 660_000, pct_used: 34, pct_left: 66 },
  list_subchat_cards: [], list_session_images: { images: [] }, list_chat_questions: { questions: [] },
  list_done_history: { subs: [], total: 0 }, list_previews: [],
  get_sub_brief: { brief: { task: "Wire it", goal: "Match the mock", done_when: "Tests green", kind: "build" } },
  freeze_session: null,
});

const plan = (page: Page) => page.locator("#session-pane .cdash-plan");
// A Done line is keyed with its day in front (done:<day>:<key>), so the key is matched at the end.
const row = (page: Page, key: string) => plan(page).locator(`.pf-feat[data-feat$="${key}"] > .pf-row`);
const wins = (page: Page) => page.locator(".fw:not(.is-out)");
const boxes = (page: Page) => plan(page).locator(".pf-card:not(.is-ghost)");

const RUNK = "ticket:sc-56701";
const QUEUEK = "ticket:sc-56702";
const DONEK = "ticket:sc-56703";

async function openDesktop(page: Page, openSubAs: "window" | "line"): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 900 });
  await mountView(page, { view: "sessions", chatView: "dashboard", openSubAs, invoke: invokeFor() });
  await openChat(page, "main");
  await page.locator("#session-pane .cdash").waitFor();
  await plan(page).locator(".pf-list").waitFor();
}

const height = (l: Locator): Promise<number> => l.evaluate((e) => Math.round(e.getBoundingClientRect().height * 100) / 100);
const settle = (page: Page): Promise<void> => page.waitForTimeout(500);

test.describe("Plan card list", () => {
  test("shows nine full lines at 324 px with no scrollbar, in a card 338 px tall", async ({ page }) => {
    await openDesktop(page, "line");
    const list = plan(page).locator(".pf-list");
    await expect.poll(() => height(list)).toBe(324);
    // The hidden scrollbar leaves the full width: nothing is taken off the right edge.
    expect(await list.evaluate((e) => (e as HTMLElement).offsetWidth - e.clientWidth)).toBe(0);
    expect(await list.evaluate((e) => e.scrollHeight > e.clientHeight)).toBe(true);
    // The card is the list plus its own padding: 338 px closed.
    await expect.poll(() => height(plan(page))).toBe(338);
    await capture(plan(page), "open-sub-F-closed-desktop");
  });
});

test.describe("Open a sub as: Under its line (F), desktop", () => {
  test("one box under the clicked line: 322 px in every state, the card 660 px open, one box at a time, Esc closes", async ({ page }) => {
    await openDesktop(page, "line");
    const list = plan(page).locator(".pf-list");
    const states: Array<[string, string]> = [[RUNK, "run"], [QUEUEK, "queue"], [DONEK, "done"]];
    for (const [key, name] of states) {
      await row(page, key).scrollIntoViewIfNeeded();
      await row(page, key).click();
      await expect(plan(page).locator(`.pf-feat[data-feat$="${key}"] > .pf-card.is-open`)).toHaveCount(1);
      await settle(page);
      // One box in the list, directly under the clicked line, and no other open one left behind.
      await expect(boxes(page)).toHaveCount(1);
      expect(await height(boxes(page))).toBe(322);
      await expect.poll(() => height(plan(page))).toBe(660);
      expect(await height(list)).toBe(324 + 322);
      expect(await list.evaluate((e) => (e as HTMLElement).offsetWidth - e.clientWidth)).toBe(0);
      await capture(plan(page), `open-sub-F-${name}-desktop`);
    }
    // Esc shuts it and the card goes back to 338.
    await page.keyboard.press("Escape");
    await expect(plan(page).locator(".pf-card.is-open")).toHaveCount(0);
    await expect.poll(() => height(plan(page))).toBe(338);
    // A click on the open line shuts it too.
    await row(page, RUNK).click();
    await expect(plan(page).locator(".pf-card.is-open")).toHaveCount(1);
    await row(page, RUNK).click();
    await expect(plan(page).locator(".pf-card.is-open")).toHaveCount(0);
    await expect.poll(() => height(plan(page))).toBe(338);
  });

  test("the box has a view dropdown and no X", async ({ page }) => {
    await openDesktop(page, "line");
    await row(page, RUNK).click();
    await expect(boxes(page).locator(".pf-dd-view")).toHaveCount(1);
    await expect(boxes(page).locator(".fw-x, [data-act='pf-close']")).toHaveCount(0);
  });
});

test.describe("Open a sub as: Window (E), desktop", () => {
  test("a window of 400 x 312 px in every state, the same line closes it, Esc closes it", async ({ page }) => {
    await openDesktop(page, "window");
    // No box in the list: the old tall block under the lines is gone.
    await expect(boxes(page)).toHaveCount(0);
    await capture(plan(page), "open-sub-E-closed-desktop");
    const states: Array<[string, string]> = [[RUNK, "run"], [QUEUEK, "queue"], [DONEK, "done"]];
    for (const [key, name] of states) {
      await row(page, key).scrollIntoViewIfNeeded();
      await row(page, key).click();
      await expect(wins(page)).toHaveCount(1);
      await settle(page);
      const inner = wins(page).locator(".fw-in");
      expect(await height(inner)).toBe(312);
      expect(await inner.evaluate((e) => Math.round(e.getBoundingClientRect().width))).toBe(400);
      // Opening a window never changes the card: it stays 338 px.
      expect(await height(plan(page))).toBe(338);
      await capture(page.locator("#session-pane"), `open-sub-E-${name}-desktop`);
      // The next line takes the window that still sits under its first line.
      await row(page, key).click();
      await expect(wins(page)).toHaveCount(0);
    }
    await row(page, RUNK).click();
    await expect(wins(page)).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(wins(page)).toHaveCount(0);
  });

  test("a dragged window stays and the next line opens a second one", async ({ page }) => {
    await openDesktop(page, "window");
    await row(page, RUNK).click();
    await expect(wins(page)).toHaveCount(1);
    const bar = (await wins(page).first().locator(".fw-bar").boundingBox())!;
    // A slow drag (no flick): the window stays where it is let go.
    await page.mouse.move(bar.x + 120, bar.y + 18);
    await page.mouse.down();
    for (let i = 1; i <= 10; i++) {
      await page.mouse.move(bar.x + 120 - i * 40, bar.y + 18 + i * 4, { steps: 2 });
      await page.waitForTimeout(40);
    }
    await page.waitForTimeout(200);
    await page.mouse.up();
    await expect(wins(page).first()).toHaveClass(/is-loose/);
    await row(page, QUEUEK).click();
    await expect(wins(page)).toHaveCount(2);
    await settle(page);
    for (const w of await wins(page).all()) expect(await height(w.locator(".fw-in"))).toBe(312);
    await capture(page.locator("#session-pane"), "open-sub-E-two-desktop");
  });
});

test.describe("Open a sub as: phone", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 800 } });

  async function openPhone(page: Page, settings: Record<string, unknown>): Promise<void> {
    await mountViewPhone(page, { view: "sessions", invoke: invokeFor(settings) });
    await openChat(page, "main");
    await page.locator("#session-pane .session-composer").waitFor();
    await page.locator('#session-pane .cdp-tab[data-key="progress"]').tap();
    await plan(page).locator(".pf-list").waitFor();
  }

  async function swipeDown(page: Page, from: { x: number; y: number }, toY: number): Promise<void> {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: from.x, y: from.y }] });
    for (let i = 1; i <= 10; i++) {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: from.x, y: from.y + ((toY - from.y) * i) / 10 }] });
      await page.waitForTimeout(12);
    }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  }

  const sheet = (page: Page): Locator => page.locator(".msheet:not(.is-shutting) .msheet-panel.fw-sheet");

  test("Window: one 400 px sheet in every state, closed by the same line, the X and a real swipe", async ({ page }) => {
    await openPhone(page, {});
    // The page slide to the Progress screen is still playing right after the tab tap.
    await page.waitForTimeout(600);
    await capture(page, "open-sub-E-closed-phone");
    const states: Array<[string, string]> = [[RUNK, "run"], [QUEUEK, "queue"], [DONEK, "done"]];
    for (const [key, name] of states) {
      await row(page, key).scrollIntoViewIfNeeded();
      await row(page, key).tap();
      await expect(sheet(page)).toHaveCount(1);
      await page.waitForTimeout(500);
      await expect.poll(() => height(sheet(page))).toBe(400);
      await expect(page.locator(".fw")).toHaveCount(0);
      await capture(page, `open-sub-E-${name}-phone`);
      await sheet(page).locator(".fw-x").tap();
      await expect(page.locator(".msheet:not(.is-shutting)")).toHaveCount(0);
    }
    // A real swipe down on the bar slides it away.
    await row(page, RUNK).tap();
    await expect(sheet(page)).toHaveCount(1);
    await page.waitForTimeout(500);
    const bar = (await sheet(page).locator(".fw-sbar").boundingBox())!;
    await swipeDown(page, { x: bar.x + 160, y: bar.y + 30 }, 780);
    await expect(page.locator(".msheet:not(.is-shutting)")).toHaveCount(0);
  });

  test("Under its line: the box sits in the list, 322 px, whatever the sub does", async ({ page }) => {
    await openPhone(page, { openSubAs: "line" });
    await page.waitForTimeout(600);
    await capture(page, "open-sub-F-closed-phone");
    for (const [key, name] of [[RUNK, "run"], [QUEUEK, "queue"], [DONEK, "done"]] as Array<[string, string]>) {
      await row(page, key).scrollIntoViewIfNeeded();
      await row(page, key).tap();
      await expect(plan(page).locator(`.pf-feat[data-feat$="${key}"] > .pf-card.is-open`)).toHaveCount(1);
      await page.waitForTimeout(500);
      expect(await height(boxes(page))).toBe(322);
      await expect(page.locator(".msheet")).toHaveCount(0);
      await capture(page, `open-sub-F-${name}-phone`);
    }
  });
});
// Reviewed against the queued sub's box (plan under Steps, first message under Chat, Starts after foot): this spec's contract is unchanged.
// Reviewed 2026-12-21 (Feed kind icons: a card's mark carries a rich tip, a finish that only lists work left is a History note, Stop showing cards like this in the card menu): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-23 (a missed question lapses after a week and a day-old line has a Dismiss): what this spec asserts is unchanged, run after it and passing.
// reviewed for the Jarvis screen zones (S4): the contract asserted here is unchanged
// Reviewed 2026-12-25 (never-blank loading states: Feed skeleton while loading, boot splash): 510/510 passed against the change.
// Reviewed 2026-12-26 (chat-dashboard.ts passes busy as unknown when the pane has no status line, which keeps the Feed's old end-of-turn reading; with a line, a turn with no report_turn_status ends at the next Joe message or wake or when idle): this spec's contract holds.
// Reviewed 2026-12-26 (Jarvis home R5a: every project's asks are Feed cards on the Jarvis chat only, sorted above the news; its Needs you, tiles and Plan card are gone): nothing this spec asserts changed for a chat that is not Jarvis.
// Reviewed 2026-12-26 (pc-1986: features-card.css split into @import parts and a shared chatIn lookup, both pure moves; this spec's contract is unchanged and it passes).
// Reviewed 2026-12-26 (Jarvis home R5b: project faces on the Jarvis chat's Feed cards, a four-card Feed skeleton, Jarvis's own message box text): passes unchanged.
// Reviewed 2026-12-27 (Jarvis home R6: a Usage card above Projects on desktop Jarvis, the phone's header dial row moved into Jarvis's header, one shared usage source): passes unchanged.
// Reviewed 2026-12-28 (going into a project from Jarvis, its Open, menu, phone line or Feed face, shows its dashboard page instead of one of its chats): nothing this spec asserts changed.
// Reviewed 2026-12-28 (the Jarvis chat's desktop dashboard is parked, not disposed, while another chat or a project page is open, and its transcript is pinned in the pane cache; any other chat's dashboard still goes with its pane): what this spec asserts is unchanged, run after it and passing (or red on pristine HEAD too).
// Reviewed 2026-12-29 (a project's page is Jarvis's dashboard scoped to the project, project-page.ts): what this spec asserts is unchanged, run after the change; failures that remain here reproduce without it.
// Reviewed 2026-12-29 (the phone Jarvis dashboard is kept while a project page has the pane, phone-pages.ts park/adopt): what this spec asserts is unchanged, run after the change.
// Reviewed 2026-12-30 (chat-dashboard.ts split into drafts-source, dashboard-nav, feed-reply-composer and dashboard-chat-info, pc-1986): what this spec asserts is unchanged, run after the change and passing (a timing flake in a rerun passed).
// Reviewed 2026-12-30 (the project page's right column gains a Todos chart card, todos zone + ProjectStatsSource): what this spec asserts is unchanged, run after the change; failures that remain here reproduce on HEAD without it.
// Reviewed 2026-12-30 (a project page's Previews card, `previews` zone in dashboard-model.ts and dashboard-zones.ts, a Settings switch in chat-defaults.ts): nothing this spec asserts changed; the zone draws only on a project's page; ran after the change, and failures that remain here (feed-blockers, chat-dashboard, jarvis-screen, jarvis-feed-faces phone) reproduce on pristine HEAD.
// Reviewed 2026-12-30 (the project page's Chat-made cards zone, chat-dashboard/custom-cards-card.ts, and dash-cards.ts/paging.ts taking a narrower ctx): what this spec asserts is unchanged, run after the change; the zone draws only on a project's page, which this spec does not open. Failures that remain here (status-single held-count, feed-blockers, jarvis-screen, feed-faces) are on cards this change does not touch.
// Reviewed 2027-01-01 (the Autopilot picks card, its settings row and its phone count are removed): nothing this spec asserts involves that card.
// Reviewed with the phone settings writes (setting-write.ts): this spec's contract still holds.

// Reviewed 2027-01-01 (a sub draws its own dashboard and the chat sheet icon, pc-2054; dashboard-model, links-model +/- counts, chat-sheet-gate, phone-pages): what this spec asserts is unchanged, run after the change and passing (or red on pristine HEAD too).
