// Reviewed 2026-12-30 (the Jarvis preview panel and Feed rows list and open every project's pages (preview-panel-selection.ts, shared-mockup-scope.ts, feed-html.ts)): contract unchanged, not re-run: the change only widens the Jarvis chat's preview list.
// asserts: src/views/sessions/chat-dashboard/sub-hover.ts, src/views/sessions/chat-dashboard/chat-dashboard.ts, src/views/sessions/chat-dashboard/features-card.ts, src/views/sessions/sidebar-hover-card-html.ts, src/views/sessions/sidebar-hover-card.css
import { test, expect, type Page } from "@playwright/test";
import { capture, mountView, SESSIONS_BASE_INVOKE, sessionInstance, openChat } from "./harness";

// Hovering a sub's icon (a Plan line's trail icon, a Feed card's kind mark or its "From" link) draws
// the sub's hover card: name, model and effort in words, state, and what the sub is for. Desktop only:
// a finger cannot hover, and the phone's long-press on a Feed card already opens the card menu.

const CWD = "C:/Projects/conductor";
const MIN = 60_000;
const NOW = Date.now();
const MAIN = sessionInstance({ session_id: "main", name: "App polish batch", pid: 101, cwd: CWD });
const SUB = sessionInstance({
  session_id: "sub-q", name: "why-slow", pid: 104, cwd: CWD, subchat_of: "main", subchat_finished: true, awaiting: "done", busy: false,
  started_at: new Date(NOW - 40 * MIN).toISOString(), model: "claude-sonnet-5-5", effort: "high",
});
const CARD = {
  id: "f-q", ts: NOW - 5 * MIN, parent_id: "main", kind: "finish", sub_id: "sub-q", sub_name: "why-slow", round: 1, model: "sonnet", effort: "high",
  verdict: "The history read is not it", tone: "good", text: "Chat open spends its time in the bulk load.", points: [], done: ["Root cause found"],
  not_done: [], waiting_on: [], your_move: [], facts: null, sum: null, set_key: null, question: "Why is chat open slow?",
};
const HISTORY = [
  { type: "user_message", content: [{ type: "text", text: "why is chat open slow" }], timestamp: NOW - 30 * MIN, remote_echo: false, is_meta: false, author_session_id: null },
];

async function open(page: Page, width: number): Promise<void> {
  await page.setViewportSize({ width, height: 900 });
  await mountView(page, {
    view: "sessions",
    chatView: "dashboard",
    invoke: {
      ...SESSIONS_BASE_INVOKE,
      list_instances: [MAIN, SUB],
      get_active_sessions: [MAIN, SUB],
      list_subchats_on: ["main"],
      load_history_page: { events: HISTORY, oldest_seq: 0, newest_seq: 1, has_more: false },
      list_subchat_cards: [CARD],
      list_session_images: { images: [] },
      get_sub_brief: { brief: { task: "Find why chat open is slow", kind: "research" } },
      list_previews: [],
    },
  });
  await openChat(page, "main");
}

/** The painted card sits whole inside the window and no line of it is cut off. */
async function expectWhole(page: Page): Promise<void> {
  const box = await page.locator(".sx-hover-card").evaluate((el) => {
    const r = el.getBoundingClientRect();
    const cut = [...el.querySelectorAll<HTMLElement>("*")].filter((c) => c.scrollWidth > c.clientWidth + 1 && getComputedStyle(c).display !== "inline").length;
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, w: innerWidth, h: innerHeight, cut };
  });
  expect(box.left).toBeGreaterThanOrEqual(0);
  expect(box.top).toBeGreaterThanOrEqual(0);
  expect(box.right).toBeLessThanOrEqual(box.w);
  expect(box.bottom).toBeLessThanOrEqual(box.h);
  expect(box.cut).toBe(0);
}

async function expectWords(page: Page): Promise<void> {
  const card = page.locator('.sx-hover-card[data-sub="sub-q"]');
  await expect(card).toBeVisible();
  await expect(card.locator(".hc-title")).toHaveText("why-slow");
  // Model and effort go through modelEffortTextHtml.
  await expect(card.locator(".hc-sub .session-model-text")).toHaveText("Sonnet high");
  await expect(card.locator(".hc-job")).toHaveText("Research");
  await expect(card.locator(".hc-state")).toContainText("Finished");
}

test.describe("chat dashboard / sub icon hover", () => {
  test("a Feed card's kind mark names the sub, its model and effort, its state and its job type", async ({ page }) => {
    await open(page, 1280);
    await page.locator(".cdash-feed .fd-row[data-kind='answer'] .fd-kind").hover();
    await expectWords(page);
    await expectWhole(page);
    await capture(page.locator('.sx-hover-card[data-sub="sub-q"]'), "sub-hover-feed-desktop");
  });

  test("the card stays inside the window at the narrowest desktop width", async ({ page }) => {
    await open(page, 700);
    await page.locator(".cdash-feed .fd-row[data-kind='answer'] .fd-kind").hover();
    await expectWords(page);
    await expectWhole(page);
  });

  test("a Plan line's trail icon says the same", async ({ page }) => {
    await open(page, 1280);
    await page.locator(".cdash-plan .pf-ti[data-chat='sub-q']").first().hover();
    await expectWords(page);
    await expectWhole(page);
  });
});

// Reviewed 2026-12-16 (Settings Feed page: the dashboard reads feed_kinds with its settings, a new Feed settings row and a phone set_feed_kind method): nothing this spec asserts changed, run after it and passing.

// Reviewed 2026-12-17 (tiny yes/no Reply change): nothing this spec asserts about the Plan card changed; it fails the same on HEAD (waits for .pf-tabs).
// Reviewed 2026-12-18 (a sub's Plan card line now comes from its row's plan_line): what this spec asserts is unchanged; run after the change, passing except the cases that already fail on HEAD (queued-section cases of sub-states and chat-dashboard-subs).

// Reviewed 2026-12-18 (a Plan card line opens its sub as a float window or one box under the line, Settings > Chat defaults > Open a sub as; the list is 324px): what this spec asserts is unchanged; run alone after the change, passing.
// Reviewed against the queued sub's box (plan under Steps, first message under Chat, Starts after foot): this spec's contract is unchanged.
// Reviewed 2026-12-21 (Feed kind icons: a card's mark carries a rich tip, a finish that only lists work left is a History note, Stop showing cards like this in the card menu): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-23 (a missed question lapses after a week and a day-old line has a Dismiss): what this spec asserts is unchanged, run after it and passing.
// reviewed for the Jarvis screen zones (S4): the contract asserted here is unchanged
// Reviewed 2026-12-25 (never-blank loading states: Feed skeleton while loading, boot splash): 510/510 passed against the change.
// Reviewed 2026-12-26 (chat-dashboard.ts passes busy as unknown when the pane has no status line, which keeps the Feed's old end-of-turn reading; with a line, a turn with no report_turn_status ends at the next Joe message or wake or when idle): this spec's contract holds.
// Reviewed 2026-12-26 (Jarvis home R5a: every project's asks are Feed cards on the Jarvis chat only, sorted above the news; its Needs you, tiles and Plan card are gone): nothing this spec asserts changed for a chat that is not Jarvis.
// Reviewed 2026-12-26 (pc-1986: features-card.css split into @import parts and a shared chatIn lookup, both pure moves; this spec's contract is unchanged and it passes).
// Reviewed 2026-12-26 (Round R3a: the chat heads are gone, syncChats replaces renderSidebar, Jarvis is the way into a chat): what this spec asserts is unchanged, run after it and passing.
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
// Reviewed for the phone's three tabs and no bottom bar or header dials (2026-12-31): contract holds.
// Reviewed 2027-01-01 (the Autopilot picks card, its settings row and its phone count are removed): nothing this spec asserts involves that card.

// Reviewed 2027-01-01 (a sub draws its own dashboard and the chat sheet icon, pc-2054; dashboard-model, links-model +/- counts, chat-sheet-gate, phone-pages): what this spec asserts is unchanged, run after the change and passing (or red on pristine HEAD too).
