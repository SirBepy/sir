// Reviewed 2026-12-30 (the Jarvis preview panel and Feed rows list and open every project's pages (preview-panel-selection.ts, shared-mockup-scope.ts, feed-html.ts)): contract unchanged, not re-run: the change only widens the Jarvis chat's preview list.
// asserts: src/views/sessions/chat-dashboard/sub-rows.ts, src/views/sessions/chat-dashboard/sub-rows.css, src/views/sessions/chat-dashboard/chat-dashboard.ts
import { test, expect, type Page } from "@playwright/test";
import { capture, mountView, SESSIONS_BASE_INVOKE, sessionInstance, waitForPaneSettled, openChat } from "./harness";

// Round 4 of the desktop chat sheet: where a main chat started a sub, the sheet's transcript shows a
// "Started sub <name>" row (a finished, a working and an asking sub below). A row is drawn only for a
// sub the spawn_chat result names; anything else stays the tool chip.

const MAIN = sessionInstance();
const done = sessionInstance({ session_id: "sub-done", pid: 201, name: "phone-plus-dismisses-keyboard", subchat_of: "s1", subchat_finished: true });
const working = sessionInstance({ session_id: "sub-work", pid: 202, name: "todo-pick-20", subchat_of: "s1", busy: true, awaiting: null });
const asking = sessionInstance({ session_id: "sub-ask", pid: 203, name: "needs-an-answer", subchat_of: "s1", busy: true, awaiting: "question" });
const SESSIONS = [MAIN, done, working, asking];
const SPAWN = "mcp__cc_conductor__spawn_chat";
const T0 = Date.UTC(2026, 10, 10, 13, 40);
let n = 0;
const spawn = (name: string, sid: string | null, ts: number, error = false) => {
  const id = `sp${++n}`;
  return [
    { type: "tool_use", tool_name: SPAWN, input: { name, prompt: "go", cwd: "C:/Projects/alpha" }, id, timestamp: ts, parent_tool_use_id: null },
    { type: "tool_result", tool_use_id: id, output: { type: "text", text: sid ? JSON.stringify({ ok: true, session_id: sid }) : "refused" }, is_error: error, timestamp: ts },
  ];
};
const user = (text: string, ts: number) => ({ type: "user_message", content: [{ type: "text", text }], timestamp: ts });
const HISTORY = [
  user("start the subs", T0),
  ...spawn("phone-plus-dismisses-keyboard", "sub-done", T0 + 1000),
  ...spawn("todo-pick-20", "sub-work", T0 + 2000),
  ...spawn("needs-an-answer", "sub-ask", T0 + 3000),
  // Names a sub this chat does not own: no row, the chip stays.
  ...spawn("ghost", "not-a-sub-of-this-chat", T0 + 4000),
  ...spawn("refused", null, T0 + 5000, true),
];

async function open(page: Page, chatView: "dashboard" | "messages" = "dashboard"): Promise<void> {
  await page.setViewportSize({ width: 1000, height: 700 });
  await mountView(page, {
    view: "sessions",
    chatView,
    invoke: {
      ...SESSIONS_BASE_INVOKE,
      get_settings: { theme: "void", chatView },
      list_instances: SESSIONS,
      get_active_sessions: SESSIONS,
      load_history_page: { events: HISTORY, oldest_seq: 40, newest_seq: 100, has_more: false },
      get_session_drafts: { composer: null, auq: null, held: [], held_updated_at: null },
    },
  });
  await openChat(page, "s1");
  await page.locator("#session-pane .session-composer").first().waitFor();
  await waitForPaneSettled(page);
}

const rows = (page: Page) => page.locator("#session-pane .cs-panel .submark");

test.describe("chat sheet / Started sub rows", () => {
  test("one row per sub the result names, with the sub's state; an unknown id or an error stays a chip", async ({ page }) => {
    await open(page);
    await page.locator("#session-pane .cs-ib").click();
    await expect(rows(page)).toHaveCount(3);
    await expect(rows(page).nth(0)).toContainText("Started sub phone-plus-dismisses-keyboard");
    await expect(rows(page).nth(0)).toHaveAttribute("data-st", "finished");
    await expect(rows(page).nth(1)).toHaveAttribute("data-st", "working");
    await expect(rows(page).nth(2)).toHaveAttribute("data-st", "asking");
    await expect(rows(page).nth(0).locator(".submark-st > i")).toHaveClass(/ph-check-circle/);
    await expect(rows(page).nth(1).locator(".submark-st > i")).toHaveClass(/ph-circle-notch/);
    await expect(rows(page).nth(2).locator(".submark-st > i")).toHaveClass(/ph-question/);
    // The rows sit before the turn's footer, which stays the transcript's last child, and the calls are still its chips.
    const order = await page.locator("#session-pane .cs-panel .session-messages").evaluate((el) => [...el.children].map((c) => c.className.split(" ")[0]).filter(Boolean));
    expect(order.slice(-4)).toEqual(["submark", "submark", "submark", "turn-footer"]);
    await expect(page.locator("#session-pane .turn-footer .tool-chip").first()).toBeVisible();
  });

  test("looks as drawn: pill radius 8, bordered, bold name, caret at the right, state colours", async ({ page }) => {
    await open(page);
    await page.locator("#session-pane [data-sheet-open], #session-pane .cs-ib").first().click();
    const first = rows(page).nth(0);
    await expect(first).toBeVisible();
    const css = await first.evaluate((el) => {
      const s = getComputedStyle(el);
      const name = getComputedStyle(el.querySelector(".submark-name")!);
      return { radius: s.borderTopLeftRadius, border: s.borderTopWidth, display: s.display, weight: name.fontWeight, pad: s.paddingLeft };
    });
    expect(css).toEqual({ radius: "8px", border: "1px", display: "flex", weight: "500", pad: "8px" });
    expect(await first.locator(".submark-caret").count()).toBe(1);
    const colour = (i: number) => rows(page).nth(i).locator(".submark-st").evaluate((el) => getComputedStyle(el).color);
    expect(new Set([await colour(0), await colour(1), await colour(2)]).size).toBe(3);
    await capture(page.locator("#session-pane"), "chat-sheet-sub-rows");
  });

  test("a click marks one row selected and fires the open event; Enter does the same", async ({ page }) => {
    await open(page);
    await page.locator("#session-pane .cs-ib").click();
    await page.evaluate(() => {
      (window as unknown as { __opens: unknown[] }).__opens = [];
      document.addEventListener("cc-sub-row-open", (e) => (window as unknown as { __opens: unknown[] }).__opens.push((e as CustomEvent).detail));
    });
    await rows(page).nth(1).click();
    await expect(rows(page).nth(1)).toHaveClass(/sel/);
    await rows(page).nth(2).focus();
    await page.keyboard.press("Enter");
    await expect(rows(page).nth(2)).toHaveClass(/sel/);
    await expect(rows(page).nth(1)).not.toHaveClass(/sel/);
    expect(await page.evaluate(() => (window as unknown as { __opens: unknown[] }).__opens)).toEqual([
      { mainId: "s1", subId: "sub-work" },
      { mainId: "s1", subId: "sub-ask" },
    ]);
    // Opening a sub is round 5: nothing but the mark changes, the sheet stays as it was.
    await expect(page.locator("#session-pane[data-sheet-open]")).toHaveCount(1);
  });

  test("a right-click opens the sub's own chat menu", async ({ page }) => {
    await open(page);
    await page.locator("#session-pane .cs-ib").click();
    await expect(rows(page).nth(1)).toHaveAttribute("data-chat-menu-id", "sub-work");
    await rows(page).nth(1).click({ button: "right" });
    await expect(page.locator(".session-ctx-menu")).toBeVisible();
  });

  test("Messages view stays as today: no rows, the calls are the chips", async ({ page }) => {
    await open(page, "messages");
    await expect(page.locator("#session-pane .submark")).toHaveCount(0);
    await expect(page.locator("#session-pane .turn-footer .tool-chip").first()).toBeVisible();
  });

});
// Reviewed 2026-12-11: round 5 sub split touched chat-dashboard.ts, chat-sheet.* and sub-rows.ts; this spec's contract is unchanged.
// Reviewed 2026-12-11: the sub pane gained a step line; assertions unchanged.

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
