// Reviewed 2026-12-30 (the Jarvis preview panel and Feed rows list and open every project's pages (preview-panel-selection.ts, shared-mockup-scope.ts, feed-html.ts)): contract unchanged, run after the change and passing.
// asserts: src/views/sessions/chat-dashboard/feed-yesno.ts, src/views/sessions/chat-dashboard/feed-yesno.css, src/views/sessions/chat-dashboard/tiny-source.ts, src/shared/chat/dashboard/tiny-model.ts, src/views/sessions/chat-dashboard/feed-card.ts, src/views/sessions/chat-dashboard/feed-html.ts, src/views/sessions/chat-dashboard/chat-dashboard.ts
import { test, expect, type Page } from "@playwright/test";
import { capture, installFeedMarks, invokeCalls, mountView, mountViewPhone, SESSIONS_BASE_INVOKE, sessionInstance, openChat as selectChat } from "./harness";

// Round 12 of the living topic cards (PLAN-topic-cards.md; frame q3-kinds-fade.png "Yes or no"): a chat asks a tiny
// yes/no, the daemon stores it and raises no floating card, and the Feed shows it with Yes and No and a reply box. An
// answer leaves the card at once and goes to Claude once its undo window has passed; Ctrl+Z inside the window brings
// the question back and nothing is sent.

const SESSION = sessionInstance();
const QUESTION = "Ship the migration tonight?";

const PENDING = [{
  id: "tiny-1", event: "question-requested", ts: 0,
  payload: { session_id: SESSION.session_id, tiny: true, kind: "yes_no", questions: [{ question: QUESTION }] },
}];

const INVOKE = {
  ...SESSIONS_BASE_INVOKE,
  get_settings: { theme: "void", chatView: "dashboard" },
  list_instances: [SESSION],
  get_active_sessions: [SESSION],
  load_history_page: { events: [], oldest_seq: 0, newest_seq: 0, has_more: false },
  ask_list_threads: [],
  list_previews: [],
  list_pending_prompts: PENDING,
  respond_tiny_question: { ok: true, delivered: true },
  send_message: null,
};

async function openChat(page: Page): Promise<void> {
  await mountView(page, { view: "sessions", chatView: "dashboard", invoke: INVOKE });
  await installFeedMarks(page);
  await selectChat(page, SESSION.session_id);
}

const feed = (page: Page) => page.locator("#session-pane .cdash-left .cdash-feed");
const card = (page: Page) => feed(page).locator(".fd-row[data-topic-kind='yes_no']");
const calls = async (page: Page, cmd: string) => (await invokeCalls(page)).filter((c) => c.cmd === cmd).map((c) => c.args as Record<string, unknown>);

for (const [name, size] of [["a desktop", { width: 1280, height: 860 }], ["a phone", { width: 390, height: 844 }]] as const) {
  test.describe(`Feed tiny yes/no on ${name}`, () => {
    // A phone has a finger: only a touch screen gets the finger-sized buttons.
    test.use(name === "a phone" ? { hasTouch: true, isMobile: true } : {});
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize(size);
      await openChat(page);
    });

    test("the question is a card with Yes, No and the Reply button, no reply field, and it fits", async ({ page }) => {
      const c = card(page);
      await expect(c).toHaveCount(1);
      await expect(c.locator(".fd-verdict")).toHaveText(QUESTION);
      await expect(c.locator(".fd-yn-b")).toHaveText(["Yes", "No"]);
      await expect(c.locator(".fd-yn-in, .fd-yn-send, .fd-yn-reply")).toHaveCount(0);
      await expect(c.locator(".fd-acts .fd-reply")).toHaveCount(1);
      const box = (await c.boundingBox())!;
      expect(box.x + box.width).toBeLessThanOrEqual(size.width);
      expect(await c.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      if (size.width < 500) for (const b of await c.locator(".fd-yn-b").all()) expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(33);
      await capture(c, `feed-r12-tiny-${size.width}`);
    });

    test("Yes clears the card at once and Ctrl+Z inside the undo window brings it back with nothing sent", async ({ page }) => {
      const c = card(page);
      await c.locator(".fd-yn-b.is-yes").click();
      await expect(c).toHaveCount(0);
      await page.keyboard.press("Control+z");
      await expect(c).toHaveCount(1);
      await expect(c.locator(".fd-yn-b")).toHaveText(["Yes", "No"]);
      await page.waitForTimeout(7000);
      expect(await calls(page, "respond_tiny_question")).toHaveLength(0);
    });

    test("an answer left alone is sent to the asking chat after the undo window", async ({ page }) => {
      await card(page).locator(".fd-yn-b", { hasText: "No" }).click();
      await expect.poll(async () => (await calls(page, "respond_tiny_question")).length, { timeout: 12000 }).toBe(1);
      expect((await calls(page, "respond_tiny_question"))[0]).toMatchObject({ id: "tiny-1", sessionId: SESSION.session_id, answer: "No" });
    });

  });
}

const composerBox = (page: Page) => page.locator("#session-pane .session-composer .composer-textarea");
const replyStrip = (page: Page) => page.locator("#session-pane .composer-reply");

test.describe("Feed tiny yes/no Reply on a desktop", () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 860 });
    await openChat(page);
  });

  test("Reply selects the card for the message box at the bottom, and what is typed there is the answer", async ({ page }) => {
    const c = card(page);
    await c.hover();
    await c.locator(".fd-reply").click();
    await expect(replyStrip(page)).toBeVisible();
    await expect(replyStrip(page).locator(".composer-reply-v")).toHaveText(QUESTION);
    await capture(page, "feed-yesno-reply-selected-1280");
    await composerBox(page).fill("Only after the backup");
    await composerBox(page).press("Enter");
    await expect(c).toHaveCount(0);
    await expect.poll(async () => (await calls(page, "respond_tiny_question")).length, { timeout: 12000 }).toBe(1);
    expect((await calls(page, "respond_tiny_question"))[0]).toMatchObject({ id: "tiny-1", sessionId: SESSION.session_id, answer: "Only after the backup" });
    // The words answered the card; they are not a second message to the chat.
    expect(await calls(page, "send_message")).toHaveLength(0);
  });
});

test.describe("Feed tiny yes/no Reply on a phone", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 800 } });

  // A real finger (CDP touch), retried once when Chromium sent no click at all.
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

  test("a finger on Reply selects the card, there is no reply field, and the typed words answer it", async ({ page }) => {
    const marks = { dismissed: {} as Record<string, number>, restored: {}, seen: {}, pinned: {}, muted: {}, gone: {} };
    const snapshot = () => ({ read: {}, threads: {}, questions: [], ...marks, recaps: [] });
    const main = sessionInstance({ session_id: "main", name: "Conductor", pid: 201, cwd: "C:/Projects/conductor", project_id: "p-cc" });
    await mountViewPhone(page, {
      view: "sessions",
      invoke: { ...INVOKE, list_instances: [main], get_active_sessions: [main], list_subchats_on: ["main"], get_project_icon: null, get_project_tech: null,
        list_pending_prompts: [{ ...PENDING[0]!, payload: { ...PENDING[0]!.payload, session_id: "main" } }] },
    });
    await page.route("**/api/rpc", async (route) => {
      const body = route.request().postDataJSON() as { method: string };
      if (body.method === "feed_mark" || body.method === "answers_state") await route.fulfill({ json: snapshot() });
      else if (body.method === "feed_context") await route.fulfill({ json: { started_by: null, earlier: [], has_more: false } });
      else await route.fallback();
    });
    await selectChat(page, "main");
    await page.locator("#session-pane .session-composer").waitFor();
    const c = card(page);
    await expect(c).toHaveCount(1);
    await expect(c.locator(".fd-yn-in, .fd-yn-send, .fd-yn-reply")).toHaveCount(0);
    await capture(page, "feed-yesno-phone-after");
    await finger(page, c.locator(".fd-reply"));
    await expect(replyStrip(page)).toBeVisible();
    await expect(replyStrip(page).locator(".composer-reply-v")).toHaveText(QUESTION);
    await composerBox(page).fill("Only after the backup");
    // A phone's Enter is a new line: its send button is the send.
    await finger(page, page.locator("#session-pane .session-composer .composer-send"));
    // The phone keeps the answered card in view with its answer in place of Yes and No.
    await expect(feed(page)).toContainText("You answered: Only after the backup");
    await expect(c.locator(".fd-yn-b")).toHaveCount(0);
    await expect(replyStrip(page)).toBeHidden();
  });
});
// A brain card (daemon/brain/cards.rs) is the same tiny card with buttons of its own: one per option label, the first
// filled, no reply box, and the label itself is the answer.
const BRAIN_CHOICES = ["Keep it", "Make it a rule", "Drop it"];
const BRAIN_PENDING = [{
  id: "tiny-brain", event: "question-requested", ts: 0,
  payload: {
    session_id: SESSION.session_id, tiny: true, kind: "yes_no", daemon_card: true, card_kind: "brain_card",
    questions: [{ question: "Keep this note?" }], tiny_choices: BRAIN_CHOICES,
  },
}];

for (const [name, size] of [["a desktop", { width: 1280, height: 860 }], ["a phone", { width: 390, height: 844 }]] as const) {
  test.describe(`Feed brain card with its own buttons on ${name}`, () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize(size);
      await mountView(page, { view: "sessions", chatView: "dashboard", invoke: { ...INVOKE, list_pending_prompts: BRAIN_PENDING } });
      await installFeedMarks(page);
      await selectChat(page, SESSION.session_id);
    });

    test("one button per option, no reply box, and it fits", async ({ page }) => {
      const c = card(page);
      await expect(c).toHaveCount(1);
      await expect(c.locator(".fd-yn-b")).toHaveText(BRAIN_CHOICES);
      await expect(c.locator(".fd-yn-b.is-yes")).toHaveText("Keep it");
      await expect(c.locator(".fd-yn-in, .fd-yn-reply")).toHaveCount(0);
      expect(await c.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      const box = (await c.boundingBox())!;
      expect(box.x + box.width).toBeLessThanOrEqual(size.width);
    });

    test("the clicked label is the answer, sent after the undo window", async ({ page }) => {
      await card(page).locator(".fd-yn-b", { hasText: "Make it a rule" }).click();
      await expect(card(page)).toHaveCount(0);
      await expect.poll(async () => (await calls(page, "respond_tiny_question")).length, { timeout: 12000 }).toBe(1);
      expect((await calls(page, "respond_tiny_question"))[0]).toMatchObject({ id: "tiny-brain", sessionId: SESSION.session_id, answer: "Make it a rule" });
    });
  });
}
// Reviewed for round 14 (visual slot on the Feed card): the contract here still holds, run green 2026-12-13.

// Reviewed 2026-12-14 (round 15 deleted the Recap: Try again, the recap kind and the recap RPCs are gone; legacy cards still draw): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-14 (the phone's chat is a sheet from the status icon, two pages, chat-sheet-gate.ts now on for the phone's pages): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-14 (round 13 reminders): the contract still holds; run green with the reminder card added.
// Re-run unchanged after the Feed and dashboard model were split into sibling files (pc-1983).

// Reviewed 2026-12-15 (Feed swipe: one action per side, the card over a static row; the tray lost its More button): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-15 (Feed swipe review fixes: a press mid-slide, dead menu press-toggle removed): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-15: Feed gate without a timer, History pages of ten; this spec ran green or is red on HEAD.

// Reviewed 2026-12-15 (draft card Ask again: a bar button and a menu item): the contract this spec asserts still holds; run green, except the swipe and rodge-hold specs, which are red on pristine HEAD too.
// Feed card now has Reply and Close buttons and day-header Clear (2026-12-15): this spec's contract still holds, run green.

// Reviewed 2026-12-15 (sub hover card gains job type and model words, Feed sub icons hover too): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-16 (History: smaller type per line, the filter moved to the Feed header's right end): the contract this spec asserts still holds, run green.

// Reviewed 2026-12-16 (Settings Feed page: the dashboard reads feed_kinds with its settings, a new Feed settings row and a phone set_feed_kind method): nothing this spec asserts changed, run after it and passing.
// Reviewed 2026-12-16 (Feed contract round 5: a seen quiet card leaves for History at the day change, a shipped release card): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-17 (draft card Send, pc-2008 round 3): the contract this spec asserts still holds.

// Reviewed 2026-12-17 (Plan card look round: one list, no tabs or header, queued lines keep their time column; the Plan card scene states in visual-review-scenes.ts): nothing this spec asserts changed, run after it and passing.
// Reviewed 2026-12-18 (a sub's Plan card line now comes from its row's plan_line): what this spec asserts is unchanged; run after the change, passing except the cases that already fail on HEAD (queued-section cases of sub-states and chat-dashboard-subs).

// Reviewed 2026-12-18 (a Plan card line opens its sub as a float window or one box under the line, Settings > Chat defaults > Open a sub as; the list is 324px): what this spec asserts is unchanged; run alone after the change, passing.
// Reviewed against the queued sub's box (plan under Steps, first message under Chat, Starts after foot): this spec's contract is unchanged.
// Reviewed when a draft card gained its Draft and Note tabs (docs/design/feed-draft-one-card-tabs/): the contract asserted here still holds.
// Reviewed 2026-12-21 (a report that lists a move for Joe is an amber only-you card, plainOf keeps a section label's colon, a page thumbnail fixture): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-21 (Feed kind icons: a card's mark carries a rich tip, a finish that only lists work left is a History note, Stop showing cards like this in the card menu): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-23 (a missed question lapses after a week and a day-old line has a Dismiss): what this spec asserts is unchanged, run after it and passing.
// reviewed for the Jarvis screen zones (S4): the contract asserted here is unchanged
// Reviewed 2026-12-25 (never-blank loading states: Feed skeleton while loading, boot splash): 510/510 passed against the change.
// Reviewed 2026-12-26 (the Feed's Context fold reads a /compact as one quiet line with its hand-over behind a click and drops command stdout lines; contextLineOf added beside normalizeUserMessageText): the contract this spec asserts still holds, run green (auq-reply-slide's phone-page test is red on HEAD too).
// Reviewed 2026-12-26 (chat-dashboard.ts passes busy as unknown when the pane has no status line, which keeps the Feed's old end-of-turn reading; with a line, a turn with no report_turn_status ends at the next Joe message or wake or when idle): this spec's contract holds.
// Reviewed 2026-12-26 (Jarvis home R5a: every project's asks are Feed cards on the Jarvis chat only, sorted above the news; its Needs you, tiles and Plan card are gone): nothing this spec asserts changed for a chat that is not Jarvis.
// Reviewed 2026-12-26 (phone idle reads: one pending-prompt read, phone read marks once a minute, nothing while hidden): what this spec asserts is unchanged, run after it.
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
// Reviewed for the phone's three tabs and no bottom bar or header dials (2026-12-31): contract holds.
// Reviewed 2027-01-01 (the Autopilot picks card, its settings row and its phone count are removed): nothing this spec asserts involves that card.

// Reviewed 2027-01-01 (a sub draws its own dashboard and the chat sheet icon, pc-2054): this spec opens no sub and no Changes card, so its contract is unchanged; not re-run.
