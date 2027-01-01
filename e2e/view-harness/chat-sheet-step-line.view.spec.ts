// Reviewed 2026-12-30 (the Jarvis preview panel and Feed rows list and open every project's pages (preview-panel-selection.ts, shared-mockup-scope.ts, feed-html.ts)): contract unchanged, not re-run: the change only widens the Jarvis chat's preview list.
// asserts: src/views/sessions/chat-dashboard/sub-step-line.ts, src/views/sessions/chat-dashboard/sub-step-line.css, src/views/sessions/chat-dashboard/sub-pane.ts, src/views/sessions/chat-dashboard/chat-card.ts, src/views/sessions/chat-dashboard/chat-dashboard.ts
import { test, expect, type Page } from "@playwright/test";
import { capture, mountView, SESSIONS_BASE_INVOKE, sessionInstance, waitForPaneSettled, openChat } from "./harness";

// Round 6 of the desktop chat sheet: under the sub pane's header, the sub's plan is ONE line, "Step N of M"
// plus the step's name, with a thin segmented bar; a click opens the whole list centred on the step in
// hand; Escape, a press outside or the line again closes it. A sub with no plan draws no line.

const MAIN = sessionInstance();
const steps = (n: number, active: number) =>
  Array.from({ length: n }, (_, i) => ({ text: `Write briefs ${i + 1}`, status: i < active ? "done" : i === active ? "active" : "pending" }));
const plan = (p: { text: string; status: string }[]) => ({ plan: p, state_since: null });
const long = sessionInstance({ session_id: "sub-long", pid: 202, name: "long-plan", subchat_of: "s1", busy: true, awaiting: null, progress: plan(steps(22, 13)) });
const short = sessionInstance({ session_id: "sub-short", pid: 203, name: "short-plan", subchat_of: "s1", busy: true, awaiting: null, progress: plan(steps(3, 1)) });
const none = sessionInstance({ session_id: "sub-none", pid: 204, name: "no-plan", subchat_of: "s1", busy: true, awaiting: null });
const SESSIONS = [MAIN, long, short, none];
const SPAWN = "mcp__cc_conductor__spawn_chat";
const T0 = Date.UTC(2026, 10, 10, 13, 40);
let n = 0;
const spawn = (name: string, sid: string, ts: number) => {
  const id = `sp${++n}`;
  return [
    { type: "tool_use", tool_name: SPAWN, input: { name, prompt: "go", cwd: "C:/Projects/alpha" }, id, timestamp: ts, parent_tool_use_id: null },
    { type: "tool_result", tool_use_id: id, output: { type: "text", text: JSON.stringify({ ok: true, session_id: sid }) }, is_error: false, timestamp: ts },
  ];
};
const HISTORY = {
  events: [
    ...spawn("long-plan", "sub-long", T0 + 1000),
    ...spawn("short-plan", "sub-short", T0 + 2000),
    ...spawn("no-plan", "sub-none", T0 + 2500),
    { type: "user_message", content: [{ type: "text", text: "MAIN-LAST-MESSAGE" }], timestamp: T0 + 3000 },
  ],
  oldest_seq: 0, newest_seq: 100, has_more: false,
};

async function open(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1500, height: 800 });
  await mountView(page, {
    view: "sessions",
    chatView: "dashboard",
    invoke: {
      ...SESSIONS_BASE_INVOKE,
      get_settings: { theme: "void", chatView: "dashboard" },
      list_instances: SESSIONS,
      get_active_sessions: SESSIONS,
      load_history_page: HISTORY,
      get_session_drafts: { composer: null, auq: null, held: [], held_updated_at: null },
      send_message: null,
      cancel_turn: null,
    },
  });
  await openChat(page, "s1");
  await page.locator("#session-pane .session-composer").first().waitFor();
  await waitForPaneSettled(page);
  await page.locator("#session-pane .cs-ib").click();
  await expect(page.locator("#session-pane .cs-panel .submark")).toHaveCount(3);
}

const rows = (page: Page) => page.locator("#session-pane .cs-panel .submark");
const sub = (page: Page) => page.locator("#session-pane .cs-sub");
const line = (page: Page) => page.locator("#session-pane .cs-sub .sbp-prog");
const settle = (page: Page) => page.waitForTimeout(450);
const box = (page: Page, sel: string) => page.locator(sel).first().evaluate((el) => {
  const r = el.getBoundingClientRect();
  return { top: Math.round(r.top), bottom: Math.round(r.bottom), height: Math.round(r.height) };
});

test.describe("chat sheet / the sub's step line", () => {
  test("a 22-step plan: one 34px line, Step 14 of 22 and the name, 22 thin segments", async ({ page }) => {
    await open(page);
    await rows(page).nth(0).click();
    await settle(page);
    await expect(line(page).locator(".sbp-prog-n")).toHaveText("Step 14 of 22");
    await expect(line(page).locator(".sbp-prog-t")).toContainText("Write briefs 14");
    expect((await box(page, "#session-pane .cs-sub .sbp-prog")).height).toBe(34);
    await expect(sub(page).locator(".sbp-seg")).toHaveCount(22);
    expect((await box(page, "#session-pane .cs-sub .sbp-seg")).height).toBe(2);
    await expect(sub(page).locator(".sbp-seg--done")).toHaveCount(13);
    await expect(sub(page).locator(".sbp-seg--active")).toHaveCount(1);
    // The list is shut: nothing of it is on screen or tabbable.
    await expect(sub(page).locator(".sbp-plist")).toBeHidden();
    await capture(page.locator("#session-pane"), "chat-sheet-step-line-shut");
  });

  test("a click opens the whole list with the active step centred; Escape closes the list first, then the pane", async ({ page }) => {
    await open(page);
    await rows(page).nth(0).click();
    await settle(page);
    await line(page).click();
    await settle(page);
    await expect(sub(page).locator(".sbp-plist")).toBeVisible();
    await expect(sub(page).locator(".sbp-step")).toHaveCount(22);
    const list = await box(page, "#session-pane .cs-sub .sbp-plist-in");
    const active = await box(page, "#session-pane .cs-sub .sbp-step--active");
    expect(Math.abs((active.top + active.bottom) / 2 - (list.top + list.bottom) / 2)).toBeLessThanOrEqual(24);
    await capture(page.locator("#session-pane"), "chat-sheet-step-line-open");
    await page.keyboard.press("Escape");
    await settle(page);
    await expect(sub(page).locator(".sbp-plist")).toBeHidden();
    await expect(sub(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await settle(page);
    await expect(page.locator("#session-pane[data-sheet-split]")).toHaveCount(0);
    await expect(page.locator("#session-pane .cs-panel")).toBeVisible();
  });

  test("a press outside the list and a second click on the line close it", async ({ page }) => {
    await open(page);
    await rows(page).nth(0).click();
    await settle(page);
    await line(page).click();
    await expect(sub(page).locator(".sbp-plist")).toBeVisible();
    await sub(page).locator(".sbp-head .sbp-name").click();
    await settle(page);
    await expect(sub(page).locator(".sbp-plist")).toBeHidden();
    await line(page).click();
    await line(page).click();
    await settle(page);
    await expect(sub(page).locator(".sbp-plist")).toBeHidden();
  });

  test("a short plan reads Step 2 of 3, and a sub with no plan draws no line and reserves no room", async ({ page }) => {
    await open(page);
    await rows(page).nth(1).click();
    await settle(page);
    await expect(line(page).locator(".sbp-prog-n")).toHaveText("Step 2 of 3");
    await expect(sub(page).locator(".sbp-seg")).toHaveCount(3);
    await capture(page.locator("#session-pane"), "chat-sheet-step-line-short");
    await rows(page).nth(2).click();
    await expect(sub(page).locator(".sbp-name")).toHaveText("no-plan");
    await settle(page);
    await expect(sub(page).locator(".sbp-steps")).toBeHidden();
    const head = await box(page, "#session-pane .cs-sub .sbp-head");
    const body = await box(page, "#session-pane .cs-sub .sbp-body");
    expect(body.top).toBeLessThanOrEqual(head.bottom + 1);
  });
});

// Reviewed 2026-12-11 (the phone draws no latest-message strip, and its Settings row is gone): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-12 (topic cards round 10, Drafts panel removed): the contract this spec asserts still holds.
// Reviewed 2026-12-12 (topic cards round 12, tiny yes/no): the contract this spec asserts still holds.
// Reviewed 2026-12-14 (the phone's chat is a sheet from the status icon, two pages, chat-sheet-gate.ts now on for the phone's pages): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-14 (round 13 reminders): the contract still holds; run green with the reminder card added.
// Reviewed 2026-12-15: Feed gate without a timer, History pages of ten; this spec ran green or is red on HEAD.

// Reviewed 2026-12-15 (draft card Ask again: a bar button and a menu item): the contract this spec asserts still holds; run green, except the swipe and rodge-hold specs, which are red on pristine HEAD too.

// Reviewed 2026-12-15 (sub hover card gains job type and model words, Feed sub icons hover too): what this spec asserts is unchanged, run after it and passing.

// Reviewed 2026-12-16 (Settings Feed page: the dashboard reads feed_kinds with its settings, a new Feed settings row and a phone set_feed_kind method): nothing this spec asserts changed, run after it and passing.

// Reviewed 2026-12-17 (the tiny yes/no card lost its inline reply field, Reply plus the bottom box answers it; chat-dashboard.ts and feed-card.ts gained an answer callback): the contract this spec asserts still holds, run after it.

// Reviewed 2026-12-17 (Plan card look round: one list, no tabs or header, queued lines keep their time column; the Plan card scene states in visual-review-scenes.ts): nothing this spec asserts changed, run after it and passing.
// Reviewed 2026-12-18 (a sub's Plan card line now comes from its row's plan_line): what this spec asserts is unchanged; run after the change, passing except the cases that already fail on HEAD (queued-section cases of sub-states and chat-dashboard-subs).

// Reviewed 2026-12-18 (a Plan card line opens its sub as a float window or one box under the line, Settings > Chat defaults > Open a sub as; the list is 324px): what this spec asserts is unchanged; run alone after the change, passing.
// Reviewed against the queued sub's box (plan under Steps, first message under Chat, Starts after foot): this spec's contract is unchanged.
// Reviewed 2026-12-21 (Feed kind icons: a card's mark carries a rich tip, a finish that only lists work left is a History note, Stop showing cards like this in the card menu): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-23 (a missed question lapses after a week and a day-old line has a Dismiss): what this spec asserts is unchanged, run after it and passing.
// reviewed for the Jarvis screen zones (S4): the contract asserted here is unchanged
// Reviewed 2026-12-25 (never-blank loading states: Feed skeleton while loading, boot splash): 510/510 passed against the change.
// Reviewed 2026-12-26 (chat-dashboard.ts passes busy as unknown when the pane has no status line, which keeps the Feed's old end-of-turn reading; with a line, a turn with no report_turn_status ends at the next Joe message or wake or when idle): this spec's contract holds.
// Reviewed 2026-12-26 (the working light turns with transform only in a .cs-light child, and a hidden page pauses every animation): what this spec asserts is unchanged, run after it; a red here is also red or flaky on pristine HEAD.
// Reviewed 2026-12-26 (Jarvis home R5a: every project's asks are Feed cards on the Jarvis chat only, sorted above the news; its Needs you, tiles and Plan card are gone): nothing this spec asserts changed for a chat that is not Jarvis.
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
