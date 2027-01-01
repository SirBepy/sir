// Reviewed 2026-12-30 (the Jarvis preview panel and Feed rows list and open every project's pages (preview-panel-selection.ts, shared-mockup-scope.ts, feed-html.ts)): contract unchanged, run after the change and passing.
// asserts: src/views/sessions/chat-dashboard/feed-card-marks.ts, src/views/sessions/chat-dashboard/feed-api.ts, src/views/sessions/chat-dashboard/feed-card.ts, src/views/sessions/chat-dashboard/feed-history.ts, src/views/sessions/chat-dashboard/feed-history.css, src/shared/chat/dashboard/history-lines.ts, src/shared/chat/dashboard/phone-counts.ts, src/views/sessions/chat-dashboard/chat-dashboard.ts
import { test, expect, type Page } from "@playwright/test";
import { capture, installFeedMarks, invokeCalls, mountView, mountViewPhone, SESSIONS_BASE_INVOKE, sessionInstance, openChat } from "./harness";

// Going from one project to another (Joe, 2026-12-15): the Feed of the chat that opens never draws a card Joe
// already cleared, not even for a frame while the daemon is slow to answer, and a chat opened before draws at once
// from what it knew. And History draws ten lines first and loads ten more as the end of the list nears.

const SEND = "mcp__cc_conductor__send_message";
const NOW = Date.now();

const tool = (tool_name: string, input: Record<string, unknown>, at: number, id: string) => [
  { type: "tool_use", tool_name, input, id, timestamp: at, parent_tool_use_id: null },
  { type: "tool_result", tool_use_id: id, output: { type: "text", text: "{\"ok\":true}" }, is_error: false, timestamp: at },
];
const user = (text: string, at: number) => ({ type: "user_message", content: [{ type: "text", text }], timestamp: at });

/** Three topics: e1 and e2 are cleared in the daemon's marks, e3 stands. */
const HISTORY = [
  user("is the board id stored per project?", NOW - 600_000),
  ...tool(SEND, { kind: "answer", verdict: "Yes, per project", text: "Each project keeps its own **board id**." }, NOW - 590_000, "e1"),
  ...tool(SEND, { kind: "do_this", verdict: "Add the Trello key", text: "Paste TRELLO_API_KEY in the key modal." }, NOW - 380_000, "e2"),
  ...tool(SEND, { kind: "blocker", verdict: "Stuck on auth", tone: "bad", text: "No token for the board." }, NOW - 60_000, "e3"),
];
const DISMISSED = { e1: NOW - 5_000, e2: NOW - 4_000 };

/** Makes the daemon slow to answer the marks, and records every Feed card that ever enters the page (any frame). */
async function slowMarksAndWatch(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as {
      __TAURI__: { core: { invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown> } };
      __marksDelay: number; __feedSeen: string[];
    };
    w.__marksDelay = 0;
    w.__feedSeen = [];
    const core = w.__TAURI__.core;
    const orig = core.invoke;
    core.invoke = (cmd, args) => (cmd === "answers_state" && w.__marksDelay > 0
      ? new Promise((res) => setTimeout(() => res(orig(cmd, args)), w.__marksDelay))
      : orig(cmd, args));
    const note = (n: Node): void => {
      if (n.nodeType !== 1) return;
      const el = n as HTMLElement;
      for (const c of [el, ...Array.from(el.querySelectorAll<HTMLElement>("[data-fd-key]"))]) if (c.dataset?.fdKey) w.__feedSeen.push(c.dataset.fdKey);
    };
    new MutationObserver((recs) => recs.forEach((m) => m.addedNodes.forEach(note))).observe(document, { childList: true, subtree: true });
  });
}
const setDelay = (page: Page, ms: number) => page.evaluate((v) => { (window as unknown as { __marksDelay: number }).__marksDelay = v; }, ms);
const seen = (page: Page) => page.evaluate(() => [...new Set((window as unknown as { __feedSeen: string[] }).__feedSeen)].sort());

const feed = (page: Page) => page.locator("#session-pane .cdash-left .cdash-feed");
const cards = (page: Page) => feed(page).locator(".fd-row:not(.is-leaving)");
const tab = (page: Page, id: "feed" | "history") => feed(page).locator(`.fd-tab[data-tab="${id}"]`);
const lines = (page: Page) => feed(page).locator(".fd-hl");
/** A scroll of the column to its end, the way a thumb or a wheel does (the scroller is the nearest scrolling ancestor of the Feed). */
const scrollToEnd = (page: Page) => feed(page).evaluate((el) => {
  for (let p: HTMLElement | null = el.parentElement; p; p = p.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(p).overflowY) && p.scrollHeight > p.clientHeight) { p.scrollTop = p.scrollHeight; return; }
  }
  window.scrollTo(0, document.body.scrollHeight);
});

test.describe("Feed on a project switch, desktop", () => {
  const A = sessionInstance({ session_id: "s-alpha", name: "Alpha", pid: 101, cwd: "C:/Projects/alpha" });
  const B = sessionInstance({ session_id: "s-beta", name: "Beta", pid: 102, cwd: "C:/Projects/beta" });
  const open = (page: Page, id: string) => openChat(page, id);

  test("a chat opened for the first time draws no cleared card while the daemon is slow, and one opened before draws at once", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 860 });
    await mountView(page, {
      view: "sessions",
      chatView: "dashboard",
      invoke: {
        ...SESSIONS_BASE_INVOKE,
        list_instances: [A, B],
        get_active_sessions: [A, B],
        load_history_page: { events: HISTORY, oldest_seq: 0, newest_seq: HISTORY.length, has_more: false },
      },
    });
    await installFeedMarks(page, { dismissed: DISMISSED });
    await slowMarksAndWatch(page);

    await open(page, A.session_id);
    await expect(cards(page)).toHaveCount(1);
    await expect(cards(page).locator(".fd-verdict")).toHaveText("Stuck on auth");

    // The other project: the daemon needs 2.2 s to say what Joe cleared there (the old wait drew everything at 1.5 s).
    await setDelay(page, 2200);
    await open(page, B.session_id);
    await page.waitForTimeout(450);
    await expect(feed(page)).toHaveClass(/is-loading/);
    await expect(cards(page)).toHaveCount(0);
    await capture(page.locator("#session-pane"), "feed-switch-1-first-paint-desktop");
    // Past the old 1.5 s wait, the read still out: still nothing drawn.
    await page.waitForTimeout(1500);
    await expect(cards(page)).toHaveCount(0);
    await expect(cards(page)).toHaveCount(1, { timeout: 4000 });
    await expect(cards(page).locator(".fd-verdict")).toHaveText("Stuck on auth");
    await page.waitForTimeout(400);
    await capture(page.locator("#session-pane"), "feed-switch-2-settled-desktop");
    // At no frame did a cleared card enter the page.
    expect(await seen(page)).toEqual(["e3"]);

    // Back to the first project with the daemon still slow: it knew its marks, so the card is there at once.
    await open(page, A.session_id);
    await expect(cards(page)).toHaveCount(1, { timeout: 900 });
    await expect(feed(page)).not.toHaveClass(/is-loading/);
    await capture(page.locator("#session-pane"), "feed-switch-3-revisit-desktop");
    await page.waitForTimeout(2400);
    expect(await seen(page)).toEqual(["e3"]);
    await expect(cards(page)).toHaveCount(1);
  });
});

/** Twenty-five cleared topics, as legacy cards (each its own topic) the daemon holds under `recaps`. */
const LEGACY = Array.from({ length: 25 }, (_, i) => ({
  key: `lg-${i}`, at: NOW - (i + 1) * 3_600_000, title: `Cleared topic ${i + 1}`, line: `What topic ${i + 1} said.`, urgent: false, settled: false, covers: [], sources: [],
}));
const LEGACY_DISMISSED = Object.fromEntries(LEGACY.map((c) => [c.key, NOW - 1000]));

test.describe("Feed History pages, desktop", () => {
  const SESSION = sessionInstance();

  test("History draws ten lines, then ten more at the end of the list, until none are left", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 520 });
    await mountView(page, {
      view: "sessions",
      chatView: "dashboard",
      invoke: {
        ...SESSIONS_BASE_INVOKE,
        list_instances: [SESSION],
        get_active_sessions: [SESSION],
        load_history_page: { events: [], oldest_seq: 0, newest_seq: 0, has_more: false },
      },
    });
    await installFeedMarks(page, { dismissed: LEGACY_DISMISSED, recaps: LEGACY });
    await openChat(page, SESSION.session_id);
    await tab(page, "history").click();
    await expect(lines(page)).toHaveCount(10);
    // Nothing more was asked of the daemon for the lines: they come from the marks read once.
    expect((await invokeCalls(page)).filter((c) => c.cmd === "feed_context")).toHaveLength(0);
    await expect(lines(page).first().locator(".fd-hl-t")).toHaveText("Cleared topic 1");
    await capture(page.locator("#session-pane"), "history-pages-1-first-load-desktop");

    // Short of the end nothing more loads on its own: the first paint stays ten lines, with its quiet button.
    const more = feed(page).locator('.fd-item:not(.is-leaving) [data-act="hl-more"]');
    await expect(more).toHaveText("Show 10 more");
    await page.waitForTimeout(500);
    await expect(lines(page)).toHaveCount(10);

    // Scroll to the end of the list: ten more arrive.
    await scrollToEnd(page);
    await expect(lines(page)).toHaveCount(20);
    await expect(lines(page).nth(19).locator(".fd-hl-t")).toHaveText("Cleared topic 20");
    await capture(page.locator("#session-pane"), "history-pages-2-after-one-scroll-desktop");
    await page.waitForTimeout(450);
    await scrollToEnd(page);
    await expect(lines(page)).toHaveCount(25);
    // The end: no button, one quiet line.
    await expect(feed(page).locator('.fd-item:not(.is-leaving) [data-act="hl-more"]')).toHaveCount(0);
    await expect(feed(page).locator(".fd-hl-hint")).toBeVisible();
    await capture(page.locator("#session-pane"), "history-pages-3-end-desktop");
  });
});

test.describe("Feed History pages, phone", () => {
  // A short phone: ten lines overflow the column, so there is an end to scroll to (a tall one shows the button instead).
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 520 } });
  const MAIN = sessionInstance({ session_id: "main", name: "Conductor", pid: 201, cwd: "C:/Projects/conductor", project_id: "p-cc" });

  test("on a phone, History draws ten lines, then ten more as the list is scrolled to its end", async ({ page }) => {
    await mountViewPhone(page, {
      view: "sessions",
      invoke: {
        ...SESSIONS_BASE_INVOKE,
        list_instances: [MAIN], get_active_sessions: [MAIN],
        list_subchats_on: ["main"], get_project_icon: null, get_project_tech: null,
        answers_state: { read: {}, threads: {}, questions: [], dismissed: LEGACY_DISMISSED, restored: {}, recaps: LEGACY },
        load_history_page: { events: [], oldest_seq: 0, newest_seq: 0, has_more: false },
      },
    });
    await openChat(page, "main");
    await page.locator("#session-pane .session-composer").waitFor();
    await tab(page, "history").tap();
    await expect(lines(page)).toHaveCount(10);
    await capture(page.locator("#session-pane"), "history-pages-1-first-load-phone");
    const more = () => feed(page).locator('.fd-item:not(.is-leaving) [data-act="hl-more"]');
    await scrollToEnd(page);
    await expect(lines(page)).toHaveCount(20);
    await capture(page.locator("#session-pane"), "history-pages-2-after-one-scroll-phone");
    await page.waitForTimeout(450);
    await scrollToEnd(page);
    await expect(lines(page)).toHaveCount(25);
    await expect(more()).toHaveCount(0);
    await expect(feed(page).locator(".fd-hl-hint")).toBeVisible();
  });
});

test.describe("Feed on a project switch, phone", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 800 } });
  const MAIN = sessionInstance({ session_id: "main", name: "Conductor", pid: 201, cwd: "C:/Projects/conductor", project_id: "p-cc" });
  const OTHER = sessionInstance({ session_id: "other", name: "Fix the footer", pid: 202, cwd: "C:/Projects/conductor", project_id: "p-cc" });

  test("the second project's Feed waits for its cleared marks and never draws a cleared card", async ({ page }) => {
    await mountViewPhone(page, {
      view: "sessions",
      invoke: {
        ...SESSIONS_BASE_INVOKE,
        list_instances: [MAIN, OTHER], get_active_sessions: [MAIN, OTHER],
        list_subchats_on: ["main", "other"], get_project_icon: null, get_project_tech: null,
        answers_state: { read: {}, threads: {}, questions: [], dismissed: DISMISSED, restored: {} },
        load_history_page: { events: HISTORY, oldest_seq: 0, newest_seq: HISTORY.length, has_more: false },
      },
    });
    // The newest route wins: the marks of every chat after the first take 2.2 s, as on a slow link.
    let slow = false;
    await page.route("**/api/rpc", async (route) => {
      const body = route.request().postDataJSON() as { method: string };
      if (slow && body.method === "answers_state") await new Promise((res) => setTimeout(res, 2200));
      await route.fallback();
    });
    await page.evaluate(() => {
      const w = window as unknown as { __feedSeen: string[] };
      w.__feedSeen = [];
      const note = (n: Node): void => {
        if (n.nodeType !== 1) return;
        const el = n as HTMLElement;
        for (const c of [el, ...Array.from(el.querySelectorAll<HTMLElement>("[data-fd-key]"))]) if (c.dataset?.fdKey) w.__feedSeen.push(c.dataset.fdKey);
      };
      new MutationObserver((recs) => recs.forEach((m) => m.addedNodes.forEach(note))).observe(document, { childList: true, subtree: true });
    });
    await openChat(page, "main");
    await page.locator("#session-pane .session-composer").waitFor();
    await expect(cards(page)).toHaveCount(1);
    slow = true;
    // The other chat, switched to with the first one still on screen.
    await openChat(page, "other");
    await page.waitForTimeout(450);
    await expect(cards(page)).toHaveCount(0);
    // The tab's number counts what waits on Joe: the two cleared cards are not in it before the read answers.
    const needsYou = page.locator('.cdp-tab[data-key="feed"] .cdp-count');
    await expect(needsYou).toBeHidden();
    await capture(page.locator("#session-pane"), "feed-switch-1-first-paint-phone");
    await page.waitForTimeout(1500);
    await expect(cards(page)).toHaveCount(0);
    await expect(needsYou).toBeHidden();
    await expect(cards(page)).toHaveCount(1, { timeout: 4000 });
    await expect(needsYou).toHaveText("1");
    await page.waitForTimeout(400);
    await capture(page.locator("#session-pane"), "feed-switch-2-settled-phone");
    expect(await seen(page)).toEqual(["e3"]);
  });
});

// Reviewed 2026-12-15 (draft card Ask again: a bar button and a menu item): the contract this spec asserts still holds; run green, except the swipe and rodge-hold specs, which are red on pristine HEAD too.
// Feed card now has Reply and Close buttons and day-header Clear (2026-12-15): this spec's contract still holds, run green.

// Reviewed 2026-12-15 (sub hover card gains job type and model words, Feed sub icons hover too): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-15 (one card per job: a Close also writes the topic's gone mark, the Feed's rows fold by job and the phone count counts topics): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-16 (History: smaller type per line, the filter moved to the Feed header's right end): the contract this spec asserts still holds, run green.

// Reviewed 2026-12-16 (Settings Feed page: the dashboard reads feed_kinds with its settings, a new Feed settings row and a phone set_feed_kind method): nothing this spec asserts changed, run after it and passing.
// Reviewed 2026-12-17 (draft card Send, pc-2008 round 3): the contract this spec asserts still holds.
// Rechecked 2026-12-17: touch sizing now needs (pointer: coarse) too, and this spec's contract still holds.

// Reviewed 2026-12-17 (the tiny yes/no card lost its inline reply field, Reply plus the bottom box answers it; chat-dashboard.ts and feed-card.ts gained an answer callback): the contract this spec asserts still holds, run after it.

// Reviewed 2026-12-17 (Plan card look round: one list, no tabs or header, queued lines keep their time column; the Plan card scene states in visual-review-scenes.ts): nothing this spec asserts changed, run after it and passing.
// Reviewed 2026-12-18 (a sub's Plan card line now comes from its row's plan_line): what this spec asserts is unchanged; run after the change, passing except the cases that already fail on HEAD (queued-section cases of sub-states and chat-dashboard-subs).

// Reviewed 2026-12-18 (a Plan card line opens its sub as a float window or one box under the line, Settings > Chat defaults > Open a sub as; the list is 324px): what this spec asserts is unchanged; run alone after the change, passing.
// Reviewed against the queued sub's box (plan under Steps, first message under Chat, Starts after foot): this spec's contract is unchanged.
// Reviewed when a draft card gained its Draft and Note tabs (docs/design/feed-draft-one-card-tabs/): the contract asserted here still holds.
// Reviewed 2026-12-21 (Feed kind icons: a card's mark carries a rich tip, a finish that only lists work left is a History note, Stop showing cards like this in the card menu): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-23 (a missed question lapses after a week and a day-old line has a Dismiss): what this spec asserts is unchanged, run after it and passing.
// reviewed for the Jarvis screen zones (S4): the contract asserted here is unchanged
// Reviewed 2026-12-25 (never-blank loading states: Feed skeleton while loading, boot splash): 510/510 passed against the change.
// Reviewed 2026-12-26 (chat-dashboard.ts passes busy as unknown when the pane has no status line, which keeps the Feed's old end-of-turn reading; with a line, a turn with no report_turn_status ends at the next Joe message or wake or when idle): this spec's contract holds.
// Reviewed 2026-12-26 (Jarvis home R5a: every project's asks are Feed cards on the Jarvis chat only, sorted above the news; its Needs you, tiles and Plan card are gone): nothing this spec asserts changed for a chat that is not Jarvis.
// Reviewed 2026-12-26 (Jarvis home R5b: project faces on the Jarvis chat's Feed cards, a four-card Feed skeleton, Jarvis's own message box text): passes unchanged.
// Reviewed 2026-12-27 (Jarvis home R6: a Usage card above Projects on desktop Jarvis, the phone's header dial row moved into Jarvis's header, one shared usage source): passes unchanged.
// Reviewed 2026-12-28 (going into a project from Jarvis, its Open, menu, phone line or Feed face, shows its dashboard page instead of one of its chats): nothing this spec asserts changed.
// Reviewed 2026-12-28 (the Jarvis chat's desktop dashboard is parked, not disposed, while another chat or a project page is open, and its transcript is pinned in the pane cache; any other chat's dashboard still goes with its pane): what this spec asserts is unchanged, run after it and passing (or red on pristine HEAD too).
// Reviewed 2026-12-29 (a project's page is Jarvis's dashboard scoped to the project, project-page.ts): what this spec asserts is unchanged, run after the change; failures that remain here reproduce without it.
// Reviewed 2026-12-29 (the phone Jarvis dashboard is kept while a project page has the pane, phone-pages.ts park/adopt): what this spec asserts is unchanged, run after the change.
// Reviewed 2026-12-30 (the Jarvis Feed's question cards carry their options as answer buttons, askPickHtml and TinySource.answerPick): what this spec asserts is unchanged, run after the change (jarvis-screen's desktop Feed-order case is red on pristine HEAD too).
// Reviewed 2026-12-30 (chat-dashboard.ts split into drafts-source, dashboard-nav, feed-reply-composer and dashboard-chat-info, pc-1986): what this spec asserts is unchanged, run after the change and passing (a timing flake in a rerun passed).
// Reviewed 2026-12-30 (the project page's right column gains a Todos chart card, todos zone + ProjectStatsSource): what this spec asserts is unchanged, run after the change; failures that remain here reproduce on HEAD without it.
// Reviewed 2026-12-30 (a project page's Previews card, `previews` zone in dashboard-model.ts and dashboard-zones.ts, a Settings switch in chat-defaults.ts): nothing this spec asserts changed; the zone draws only on a project's page; ran after the change, and failures that remain here (feed-blockers, chat-dashboard, jarvis-screen, jarvis-feed-faces phone) reproduce on pristine HEAD.
// Reviewed 2026-12-30 (the project page's Chat-made cards zone, chat-dashboard/custom-cards-card.ts, and dash-cards.ts/paging.ts taking a narrower ctx): what this spec asserts is unchanged, run after the change; the zone draws only on a project's page, which this spec does not open. Failures that remain here (status-single held-count, feed-blockers, jarvis-screen, feed-faces) are on cards this change does not touch.
// Reviewed 2026-12-31 (another project's permission and secret cards on the Jarvis Feed answer in place: AskPick kind permission or secret, a masked secret field, feed-yesno.css strip rules): what this spec asserts is unchanged, run after the change; failures that remain here (feed-blockers:288, feed-faces phone :208) reproduce on pristine HEAD.
// Reviewed 2027-01-01 (the Autopilot picks card, its settings row and its phone count are removed): nothing this spec asserts involves that card.

// Reviewed 2027-01-01 (a sub draws its own dashboard and the chat sheet icon, pc-2054): this spec opens no sub and no Changes card, so its contract is unchanged; not re-run.
