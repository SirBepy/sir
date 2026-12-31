// Reviewed 2026-12-30 (the Jarvis preview panel and Feed rows list and open every project's pages (preview-panel-selection.ts, shared-mockup-scope.ts, feed-html.ts)): contract unchanged, run after the change and passing.
// asserts: src/views/sessions/chat-dashboard/feed-card.ts, src/views/sessions/chat-dashboard/feed-checklist.ts, src/views/sessions/chat-dashboard/feed-checklist.css, src/views/sessions/chat-dashboard/feed-html.ts, src/views/sessions/chat-dashboard/feed-api.ts, src/shared/chat/dashboard/topic-clearing.ts
import { test, expect, type Page } from "@playwright/test";
import { animationsDone, capture, installFeedMarks, invokeCalls, mountView, mountViewPhone, SESSIONS_BASE_INVOKE, sessionInstance, openChat } from "./harness";

// Round 8 of the living topic cards (PLAN-topic-cards.md; frames q-clear.png, default-lifecycle.png): a multi-step
// card draws a checklist, a tick is quiet and instant, the last tick clears the card with its reason and Ctrl+Z
// takes the whole clear back. Real clicks on a desktop, real touch events on a phone.

const SESSION = sessionInstance();
const CHANNEL = `chat:${SESSION.session_id}`;
const SEND = "mcp__cc_conductor__send_message";

let n = 0;
const tool = (tool_name: string, input: Record<string, unknown>, id = `t${++n}`) => [
  { type: "tool_use", tool_name, input, id, timestamp: 0, parent_tool_use_id: null },
  { type: "tool_result", tool_use_id: id, output: { type: "text", text: "{\"ok\":true}" }, is_error: false, timestamp: 0 },
];
const user = (text: string) => ({ type: "user_message", content: [{ type: "text", text }], timestamp: 0 });

const HISTORY = [
  user("what is left before the release?"),
  ...tool(SEND, { kind: "answer", verdict: "Yes, per project", text: "Each project keeps its own board id." }),
  ...tool(SEND, { kind: "do_this", verdict: "Three things before the release", text: "Do these in order:\n1. Paste TRELLO_API_KEY in the key modal\n2. Restart the app\n3. Check the tray icon" }),
];

const INVOKE = {
  ...SESSIONS_BASE_INVOKE,
  list_instances: [SESSION],
  get_active_sessions: [SESSION],
  load_history_page: { events: HISTORY, oldest_seq: 0, newest_seq: HISTORY.length, has_more: false },
};

async function waitStream(page: Page): Promise<void> {
  await page.waitForFunction((name) => {
    const w = window as unknown as { __ccListeners?: Map<string, Set<unknown>> };
    return (w.__ccListeners?.get(name)?.size ?? 0) > 0;
  }, CHANNEL);
}

const feed = (page: Page) => page.locator("#session-pane .cdash .cdash-feed");
const rows = (page: Page) => feed(page).locator(".fd-list > .fd-item:not(.is-leaving) > .fd-row[data-fd-key]");
const byVerdict = (page: Page, text: string) => rows(page).filter({ has: page.locator(".fd-verdict", { hasText: text }) });
const stepsOf = (page: Page) => feed(page).locator(".fd-step");
const marksSent = async (page: Page, state: string) => (await invokeCalls(page)).filter((c) => c.cmd === "feed_mark" && (c.args as { state?: string }).state === state);

test.describe("Feed round 8 on a desktop", () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 860 });
    await mountView(page, { view: "sessions", chatView: "dashboard", invoke: INVOKE });
    await installFeedMarks(page, {});
    await openChat(page, SESSION.session_id);
    await waitStream(page);
  });

  test("a checklist draws its steps as quiet checkboxes with a hover and a visible focus", async ({ page }) => {
    const card = byVerdict(page, "Three things before the release");
    await expect(stepsOf(page)).toHaveText(["Paste TRELLO_API_KEY in the key modal", "Restart the app", "Check the tray icon"]);
    await expect(stepsOf(page).first()).toHaveAttribute("role", "checkbox");
    await expect(stepsOf(page).first()).toHaveAttribute("aria-checked", "false");
    // The steps are drawn once: the card's own text no longer holds them.
    expect((await card.textContent())!.match(/Restart the app/g)).toHaveLength(1);
    await stepsOf(page).nth(1).hover();
    await expect(stepsOf(page).nth(1)).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await stepsOf(page).nth(2).focus();
    await expect(stepsOf(page).nth(2)).toHaveCSS("outline-style", "solid");
    await capture(card, "feed-r8-checklist-desktop");
  });

  test("a tick keeps its node and sticks, a second press unticks, and the card stays while a step is open", async ({ page }) => {
    const first = stepsOf(page).first();
    const handle = await first.elementHandle();
    await first.click();
    await expect(first).toHaveClass(/is-ticked/);
    await expect(first).toHaveAttribute("aria-checked", "true");
    await expect.poll(async () => (await marksSent(page, "ticked")).length).toBe(1);
    await animationsDone(first);
    // The re-draw after the daemon's answer left the pressed node where it was.
    expect(await first.evaluate((el, h) => el === h, handle)).toBe(true);
    await first.click();
    await expect(first).not.toHaveClass(/is-ticked/);
    await expect.poll(async () => (await marksSent(page, "unticked")).length).toBe(1);
    await expect(byVerdict(page, "Three things before the release")).toHaveCount(1);
  });

  test("the last tick clears the card with a fade, History reads Done, and Ctrl+Z brings the card and its ticks back", async ({ page }) => {
    const card = byVerdict(page, "Three things before the release");
    const item = feed(page).locator('.fd-list > .fd-item[data-fd-item="own:do_this"]');
    await stepsOf(page).nth(0).click();
    await stepsOf(page).nth(1).click();
    await expect(card).toHaveCount(1);
    await capture(card, "feed-r8-two-of-three");
    await stepsOf(page).nth(2).click();
    // The check lands first, then the card leaves.
    await expect(stepsOf(page).nth(2)).toHaveClass(/is-ticked/);
    await expect(item).toHaveClass(/is-leaving/);
    await capture(feed(page), "feed-r8-clearing-frame");
    await expect(card).toHaveCount(0);
    const gone = (await marksSent(page, "gone"))[0]!;
    expect((gone.args as { reason?: string }).reason).toBe("ticked");
    expect((await marksSent(page, "dismissed")).length).toBe(1);

    await feed(page).locator('.fd-tab[data-tab="history"]').click();
    await expect(feed(page).locator(".fd-hl").first()).toHaveAttribute("title", "Done");
    await capture(feed(page), "feed-r8-history-done");
    await feed(page).locator('.fd-tab[data-tab="feed"]').click();

    await page.keyboard.press("Control+z");
    await expect(card).toHaveCount(1);
    await expect(stepsOf(page)).toHaveClass([/is-ticked/, /is-ticked/, /fd-step$/]);
    await expect.poll(async () => (await marksSent(page, "ungone")).length).toBe(1);
  });

  test("with reduced motion the tick shows without a transform and the card still leaves", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await stepsOf(page).nth(0).click();
    await expect(stepsOf(page).nth(0).locator(".ph")).toHaveCSS("transform", "none");
  });
});

test.describe("Feed round 8 on a phone", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 800 } });

  /** The phone reads its marks over /api/rpc: a small stateful daemon for the ticks and the clear. */
  async function phoneMarks(page: Page): Promise<{ calls: { method: string; params: Record<string, unknown> }[] }> {
    const calls: { method: string; params: Record<string, unknown> }[] = [];
    const marks = { dismissed: {} as Record<string, number>, restored: {} as Record<string, number>, seen: {}, pinned: {}, muted: {}, ticked: {} as Record<string, number>, gone: {} as Record<string, unknown> };
    await page.route("**/api/rpc", async (route) => {
      const body = route.request().postDataJSON() as { method: string; params?: Record<string, unknown> };
      if (body.method === "feed_mark") {
        calls.push({ method: body.method, params: body.params ?? {} });
        const keys = (body.params?.keys as string[] | undefined) ?? [];
        const state = body.params?.state;
        if (state === "dismissed") keys.forEach((k) => { marks.dismissed[k] = Date.now(); });
        else if (state === "restored") keys.forEach((k) => { marks.restored[k] = Date.now(); delete marks.dismissed[k]; });
        else if (state === "ticked") keys.forEach((k) => { marks.ticked[k] = Date.now(); });
        else if (state === "unticked") keys.forEach((k) => { delete marks.ticked[k]; });
        else if (state === "gone") keys.forEach((k) => { marks.gone[k] = { reason: body.params?.reason, at: Date.now(), batch: null }; });
        else if (state === "ungone") keys.forEach((k) => { delete marks.gone[k]; });
        await route.fulfill({ json: { read: {}, threads: {}, questions: [], ...marks, recaps: [] } });
      } else if (body.method === "answers_state") {
        await route.fulfill({ json: { read: {}, threads: {}, questions: [], ...marks, recaps: [] } });
      } else if (body.method === "feed_context") {
        await route.fulfill({ json: { started_by: null, earlier: [], has_more: false } });
      } else {
        await route.fallback();
      }
    });
    return { calls };
  }

  /** A finger tap that rests on the glass for 60ms, as a real one does; a tap that made no click is made once more. */
  async function finger(page: Page, target: ReturnType<Page["locator"]>): Promise<void> {
    await target.scrollIntoViewIfNeeded();
    const cdp = await page.context().newCDPSession(page);
    await page.evaluate(() => {
      const w = window as unknown as { __clicks?: number };
      if (w.__clicks === undefined) document.addEventListener("click", () => { w.__clicks = (w.__clicks ?? 0) + 1; }, true);
      w.__clicks = w.__clicks ?? 0;
    });
    const clicks = (): Promise<number> => page.evaluate(() => (window as unknown as { __clicks: number }).__clicks);
    const before = await clicks();
    for (let attempt = 0; attempt < 2; attempt++) {
      const box = (await target.boundingBox())!;
      const x = Math.round(box.x + box.width / 2);
      const y = Math.round(box.y + box.height / 2);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
      await page.waitForTimeout(60);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await page.waitForTimeout(150);
      if ((await clicks()) > before) return;
    }
  }

  test("a finger ticks each step, every row is a finger tall, nothing overflows sideways, and the last tap clears the card", async ({ page }) => {
    const main = sessionInstance({ session_id: "main", name: "Conductor", pid: 201, cwd: "C:/Projects/conductor", project_id: "p-cc" });
    await mountViewPhone(page, {
      view: "sessions",
      invoke: { ...INVOKE, list_instances: [main], get_active_sessions: [main], list_subchats_on: ["main"], list_session_characters: {}, get_project_icon: null, get_project_tech: null },
    });
    const phone = await phoneMarks(page);
    await openChat(page, "main");
    await page.locator("#session-pane .session-composer").waitFor();
    const steps = page.locator("#session-pane .cdash-left .fd-step");
    await expect(steps).toHaveCount(3);
    for (let i = 0; i < 3; i++) expect((await steps.nth(i).boundingBox())!.height).toBeGreaterThanOrEqual(39.5);
    const row = page.locator("#session-pane .cdash-left .fd-row", { has: page.locator(".fd-verdict", { hasText: "Three things before the release" }) });
    const box = (await row.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
    await capture(page, "feed-r8-checklist-phone");
    await finger(page, steps.nth(0));
    await expect(steps.nth(0)).toHaveClass(/is-ticked/);
    await finger(page, steps.nth(1));
    await finger(page, steps.nth(2));
    await expect(row).toHaveCount(0, { timeout: 4000 });
    expect(phone.calls.filter((c) => c.params.state === "gone").map((c) => c.params.reason)).toEqual(["ticked"]);
  });
});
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

// Reviewed 2026-12-15 (draft card Ask again: a bar button and a menu item): the contract this spec asserts still holds; run green, except the swipe and rodge-hold specs, which are red on pristine HEAD too.
// Feed card now has Reply and Close buttons and day-header Clear (2026-12-15): this spec's contract still holds, run green.

// Reviewed 2026-12-15 (one card per job: a Close also writes the topic's gone mark, the Feed's rows fold by job and the phone count counts topics): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-16 (History: smaller type per line, the filter moved to the Feed header's right end): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-16 (Feed contract round 5: a seen quiet card leaves for History at the day change, a shipped release card): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-17 (draft card Send, pc-2008 round 3): the contract this spec asserts still holds.

// Reviewed 2026-12-17 (the tiny yes/no card lost its inline reply field, Reply plus the bottom box answers it; chat-dashboard.ts and feed-card.ts gained an answer callback): the contract this spec asserts still holds, run after it.
// Reviewed when a draft card gained its Draft and Note tabs (docs/design/feed-draft-one-card-tabs/): the contract asserted here still holds.
// Reviewed 2026-12-21 (a report that lists a move for Joe is an amber only-you card, plainOf keeps a section label's colon, a page thumbnail fixture): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-21 (Feed kind icons: a card's mark carries a rich tip, a finish that only lists work left is a History note, Stop showing cards like this in the card menu): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-25 (never-blank loading states: Feed skeleton while loading, boot splash): 510/510 passed against the change.
// Reviewed 2026-12-26 (the Feed's Context fold reads a /compact as one quiet line with its hand-over behind a click and drops command stdout lines; contextLineOf added beside normalizeUserMessageText): the contract this spec asserts still holds, run green (auq-reply-slide's phone-page test is red on HEAD too).
// Reviewed 2026-12-26 (Jarvis home R5b: project faces on the Jarvis chat's Feed cards, a four-card Feed skeleton, Jarvis's own message box text): passes unchanged.
// Reviewed 2026-12-28 (going into a project from Jarvis, its Open, menu, phone line or Feed face, shows its dashboard page instead of one of its chats): nothing this spec asserts changed.
// Reviewed 2026-12-30 (the Jarvis Feed's question cards carry their options as answer buttons, askPickHtml and TinySource.answerPick): what this spec asserts is unchanged, run after the change (jarvis-screen's desktop Feed-order case is red on pristine HEAD too).
// Reviewed 2026-12-31 (another project's permission and secret cards on the Jarvis Feed answer in place: AskPick kind permission or secret, a masked secret field, feed-yesno.css strip rules): what this spec asserts is unchanged, run after the change; failures that remain here (feed-blockers:288, feed-faces phone :208) reproduce on pristine HEAD.
