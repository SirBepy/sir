// Reviewed 2026-12-30 (the Jarvis preview panel and Feed rows list and open every project's pages (preview-panel-selection.ts, shared-mockup-scope.ts, feed-html.ts)): contract unchanged, run after the change and passing.
// asserts: src/views/sessions/chat-dashboard/feed-seen.ts, src/views/sessions/chat-dashboard/feed-card.ts, src/views/sessions/chat-dashboard/feed-card.css, src/views/sessions/chat-dashboard/feed-html.ts, src/views/sessions/chat-dashboard/feed-api.ts, src/shared/chat/dashboard/topic-feed.ts
import { test, expect, type Page } from "@playwright/test";
import { capture, fireEvent, installFeedMarks, mountView, mountViewPhone, SESSIONS_BASE_INVOKE, sessionInstance, openChat } from "./harness";

// Seen and fade (PLAN-topic-cards.md round 6, frames q3-fade.png and feed-tabs.png), in a real engine:
// a card fades once Joe opened or tapped it and closed it again, never for being on screen, never a
// blocker or an only-you-can-do; the fade is a transition and a re-draw of an unchanged card does not
// restart it; a History line never fades.

const SEND = "mcp__cc_conductor__send_message";
const STATUS = "mcp__cc_conductor__report_turn_status";
const NOW = Date.now();

let n = 0;
const tool = (tool_name: string, input: Record<string, unknown>, at: number, id = `t${++n}`) => [
  { type: "tool_use", tool_name, input, id, timestamp: at, parent_tool_use_id: null },
  { type: "tool_result", tool_use_id: id, output: { type: "text", text: "{\"ok\":true}" }, is_error: false, timestamp: at },
];
const user = (text: string, at: number) => ({ type: "user_message", content: [{ type: "text", text }], timestamp: at });

const HISTORY = [
  user("is the board id stored per project?", NOW - 600_000),
  ...tool(SEND, { kind: "answer", verdict: "Yes, per project", text: "Each project keeps its own board id." }, NOW - 590_000),
  ...tool(SEND, { kind: "do_this", verdict: "Add the Trello key", text: "Paste TRELLO_API_KEY in the key modal." }, NOW - 380_000),
  ...tool(SEND, { kind: "blocker", verdict: "Stuck on auth", tone: "bad", text: "No token for the board." }, NOW - 60_000),
  ...tool(STATUS, { status: "done" }, NOW - 59_000),
];

const feed = (page: Page) => page.locator("#session-pane .cdash-left .cdash-feed");
const row = (page: Page, topic: string) => feed(page).locator(`.fd-list .fd-item[data-fd-item="${topic}"] .fd-row`);
const opacityOf = (page: Page, topic: string) => row(page, topic).evaluate((el) => Number(getComputedStyle(el).opacity));
/** The row's opacity once its transition ran: the fade is animated, so a read right after the tap would be mid-way. */
async function settled(page: Page, topic: string): Promise<number> {
  await row(page, topic).evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished.catch(() => undefined))));
  return opacityOf(page, topic);
}

test.describe("Feed seen and fade, desktop", () => {
  const SESSION = sessionInstance();

  async function open(page: Page): Promise<void> {
    await page.setViewportSize({ width: 1280, height: 860 });
    await mountView(page, {
      view: "sessions",
      chatView: "dashboard",
      invoke: {
        ...SESSIONS_BASE_INVOKE,
        list_instances: [SESSION],
        get_active_sessions: [SESSION],
        load_history_page: { events: HISTORY, oldest_seq: 0, newest_seq: HISTORY.length, has_more: false },
      },
    });
    await installFeedMarks(page, {});
    await openChat(page, SESSION.session_id);
    await expect(feed(page).locator(".fd-row")).toHaveCount(3);
  }

  test("nothing fades from being on screen; a tapped and closed card fades with a transition, a blocker never does", async ({ page }) => {
    await open(page);
    await page.waitForTimeout(600);
    for (const t of ["own:answer", "own:do_this", "own:blocker"]) expect(await opacityOf(page, t)).toBe(1);

    // Tap opens the card, a second tap closes it: it is seen, and the pointer goes away.
    await row(page, "own:answer").click();
    await expect(row(page, "own:answer")).toHaveClass(/is-open/);
    await row(page, "own:answer").click();
    await page.mouse.move(2, 2);
    await expect(row(page, "own:answer")).toHaveClass(/is-seen/);
    await expect.poll(() => settled(page, "own:answer")).toBeLessThan(0.7);
    expect(await settled(page, "own:answer")).toBeGreaterThan(0.4);
    const duration = await row(page, "own:answer").evaluate((el) => getComputedStyle(el).transitionDuration);
    expect(duration).toContain("0.3s");

    // The blocker and the only-you-can-do are tapped the same way and stay at full strength.
    for (const t of ["own:blocker", "own:do_this"]) {
      await row(page, t).click();
      await row(page, t).click();
    }
    await page.mouse.move(2, 2);
    await page.waitForTimeout(500);
    for (const t of ["own:blocker", "own:do_this"]) {
      await expect(row(page, t)).not.toHaveClass(/is-seen/);
      expect(await opacityOf(page, t)).toBe(1);
    }
    // Pointing at a faded card brings it back to full strength.
    await row(page, "own:answer").hover();
    await expect.poll(() => settled(page, "own:answer")).toBe(1);
    await capture(feed(page), "feed-seen-desktop");
  });

  test("a re-draw of a seen, unchanged card keeps its node and does not restart the fade", async ({ page }) => {
    await open(page);
    await row(page, "own:answer").click();
    await row(page, "own:answer").click();
    await page.mouse.move(2, 2);
    await expect.poll(() => settled(page, "own:answer")).toBeLessThan(0.7);
    const handle = await row(page, "own:answer").elementHandle();
    // A report counts once its turn closed.
    await fireEvent(page, `chat:${SESSION.session_id}`, [...tool(SEND, { kind: "report", verdict: "Trello is in", text: "It works." }, Date.now()), ...tool(STATUS, { status: "done" }, Date.now())]);
    await expect(feed(page).locator(".fd-row")).toHaveCount(4);
    await page.waitForTimeout(100);
    expect(await handle!.evaluate((el, now) => el === now, await row(page, "own:answer").elementHandle())).toBe(true);
    const running = await row(page, "own:answer").evaluate((el) => el.getAnimations().filter((a) => a.playState === "running").length);
    expect(running).toBe(0);
    expect(await opacityOf(page, "own:answer")).toBeLessThan(0.7);
  });
});

test.describe("Feed seen and fade, phone", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 800 } });
  const MAIN = sessionInstance({ session_id: "main", name: "Conductor", pid: 201, cwd: "C:/Projects/conductor", project_id: "p-cc" });

  test("a tapped and closed card fades on the phone, a blocker does not", async ({ page }) => {
    await mountViewPhone(page, {
      view: "sessions",
      invoke: {
        ...SESSIONS_BASE_INVOKE,
        list_instances: [MAIN], get_active_sessions: [MAIN],
        list_subchats_on: ["main"], list_session_characters: {}, get_project_icon: null, get_project_tech: null,
        // The phone's rpc mock is static: the marks it reads, and what the seen mark answers (the daemon's whole state).
        answers_state: { read: {}, threads: {}, questions: [], dismissed: {}, restored: {}, seen: {} },
        feed_mark: { dismissed: {}, restored: {}, seen: { "own:answer": NOW + 3_600_000 } },
        load_history_page: { events: HISTORY, oldest_seq: 0, newest_seq: HISTORY.length, has_more: false },
      },
    });
    await openChat(page, "main");
    await page.locator("#session-pane .session-composer").waitFor();
    await expect(feed(page).locator(".fd-row")).toHaveCount(3);
    expect(await opacityOf(page, "own:answer")).toBe(1);
    await row(page, "own:answer").tap();
    await row(page, "own:answer").tap();
    await expect(row(page, "own:answer")).toHaveClass(/is-seen/);
    await expect.poll(() => settled(page, "own:answer")).toBeLessThan(0.7);
    await row(page, "own:blocker").tap();
    await row(page, "own:blocker").tap();
    await expect(row(page, "own:blocker")).not.toHaveClass(/is-seen/);
    expect(await settled(page, "own:blocker")).toBe(1);
    await capture(page.locator("#session-pane"), "feed-seen-phone");
  });
});
// Reviewed 2026-12-11: Feed round 7 (the card menu, pins, swipe, Clear all, showToast's close handle) leaves this spec's contract as it is.
// Reviewed for the Feed card menu on a right click (round 7 follow-up): this spec passes unchanged.
// Reviewed 2026-12-12: Feed round 8 (a checklist on a card, clearing with its reason, the answered-by-reply mark) leaves this spec's contract as it is.
// Re-checked 2026-12-12 after the round 8 review fixes (History restore unticks, a failed clear lifts its reason): contract holds.
// Reviewed 2026-12-12 (topic cards round 10, Drafts panel removed): the contract this spec asserts still holds.
// Reviewed 2026-12-12 (topic cards round 12, tiny yes/no): the contract this spec asserts still holds.
// Reviewed for round 14 (visual slot on the Feed card): the contract here still holds, run green 2026-12-13.

// Reviewed 2026-12-14 (round 15 deleted the Recap: Try again, the recap kind and the recap RPCs are gone; legacy cards still draw): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-14 (round 13 reminders): the contract still holds; run green with the reminder card added.
// Reviewed for the brain cards (tiny choices): the contract here still holds, run 2026-12-15.
// Re-run unchanged after the Feed and dashboard model were split into sibling files (pc-1983).

// Reviewed 2026-12-15 (Feed swipe: one action per side, the card over a static row; the tray lost its More button): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-15 (Feed swipe review fixes: a press mid-slide, dead menu press-toggle removed): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-15: Feed gate without a timer, History pages of ten; this spec ran green or is red on HEAD.
// Reviewed 2026-12-15 (visual-review fixes: press class, edge fade on a swiped card, phone pane clip): the contract this spec asserts still holds.

// Reviewed 2026-12-15 (draft card Ask again: a bar button and a menu item): the contract this spec asserts still holds; run green, except the swipe and rodge-hold specs, which are red on pristine HEAD too.

// Feed card now has Reply and Close buttons and day-header Clear (2026-12-15): this spec's contract still holds, run green.

// Reviewed 2026-12-15 (one card per job: a Close also writes the topic's gone mark, the Feed's rows fold by job and the phone count counts topics): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-16 (History: smaller type per line, the filter moved to the Feed header's right end): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-16 (Feed contract round 5: a seen quiet card leaves for History at the day change, a shipped release card): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-17 (draft card Send, pc-2008 round 3): the contract this spec asserts still holds.
// Rechecked 2026-12-17: touch sizing now needs (pointer: coarse) too, and this spec's contract still holds.

// Reviewed 2026-12-17 (the tiny yes/no card lost its inline reply field, Reply plus the bottom box answers it; chat-dashboard.ts and feed-card.ts gained an answer callback): the contract this spec asserts still holds, run after it.
// Reviewed when a draft card gained its Draft and Note tabs (docs/design/feed-draft-one-card-tabs/): the contract asserted here still holds.
// Reviewed when the Draft and Note tabs began showing only on an open card (docs/design/feed-draft-one-card-tabs/): the contract asserted here still holds.
// Reviewed 2026-12-21 (a report that lists a move for Joe is an amber only-you card, plainOf keeps a section label's colon, a page thumbnail fixture): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-21 (Feed kind icons: a card's mark carries a rich tip, a finish that only lists work left is a History note, Stop showing cards like this in the card menu): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-25 (never-blank loading states: Feed skeleton while loading, boot splash): 510/510 passed against the change.
// Reviewed 2026-12-26 (the Feed's Context fold reads a /compact as one quiet line with its hand-over behind a click and drops command stdout lines; contextLineOf added beside normalizeUserMessageText): the contract this spec asserts still holds, run green (auq-reply-slide's phone-page test is red on HEAD too).
// Reviewed 2026-12-26 (Jarvis home R5b: project faces on the Jarvis chat's Feed cards, a four-card Feed skeleton, Jarvis's own message box text): passes unchanged.
// Reviewed 2026-12-28 (going into a project from Jarvis, its Open, menu, phone line or Feed face, shows its dashboard page instead of one of its chats): nothing this spec asserts changed.
// Reviewed 2026-12-30 (the Jarvis Feed's question cards carry their options as answer buttons, askPickHtml and TinySource.answerPick): what this spec asserts is unchanged, run after the change (jarvis-screen's desktop Feed-order case is red on pristine HEAD too).
// Reviewed 2026-12-31 (another project's permission and secret cards on the Jarvis Feed answer in place: AskPick kind permission or secret, a masked secret field, feed-yesno.css strip rules): what this spec asserts is unchanged, run after the change; failures that remain here (feed-blockers:288, feed-faces phone :208) reproduce on pristine HEAD.
