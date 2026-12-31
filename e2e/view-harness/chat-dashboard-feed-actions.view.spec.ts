// Reviewed 2026-12-30 (the Jarvis preview panel and Feed rows list and open every project's pages (preview-panel-selection.ts, shared-mockup-scope.ts, feed-html.ts)): contract unchanged, run after the change and passing.
// asserts: src/views/sessions/chat-dashboard/feed-card.ts, src/views/sessions/chat-dashboard/feed-card-keys.ts, src/views/sessions/chat-dashboard/feed-card.css, src/views/sessions/chat-dashboard/feed-html.ts, src/views/sessions/chat-dashboard/feed-pins.ts, src/views/sessions/chat-dashboard/feed-clear-all.ts, src/views/sessions/chat-dashboard/feed-card-clearing.ts
import { test, expect, type Locator, type Page } from "@playwright/test";
import { animationsDone, capture, installFeedMarks, invokeCalls, mountView, mountViewPhone, SESSIONS_BASE_INVOKE, sessionInstance, openChat } from "./harness";

// Joe, 2026-12-15: a quiet Clear on each day header, and Reply and Close back on every card, with R replying to the
// card under the pointer (or the focused card) instead of being typed into the message box.

const SESSION = sessionInstance();
const CHANNEL = `chat:${SESSION.session_id}`;
const SEND = "mcp__cc_conductor__send_message";
const STATUS = "mcp__cc_conductor__report_turn_status";

const NOW = new Date();
const TODAY = NOW.getTime() - 120_000;
const YESTERDAY = new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() - 1, 12).getTime();

const tool = (tool_name: string, input: Record<string, unknown>, at: number, id: string) => [
  { type: "tool_use", tool_name, input, id, timestamp: at, parent_tool_use_id: null },
  { type: "tool_result", tool_use_id: id, output: { type: "text", text: "{\"ok\":true}" }, is_error: false, timestamp: at },
];
const user = (text: string, at: number) => ({ type: "user_message", content: [{ type: "text", text }], timestamp: at });

// Two cards yesterday, two today: a day header over each pair.
const HISTORY = [
  user("is the board id stored per project?", YESTERDAY - 60_000),
  ...tool(SEND, { kind: "answer", verdict: "Yes, per project", text: "Each project keeps its own board id." }, YESTERDAY, "y1"),
  ...tool(SEND, { kind: "do_this", verdict: "Add the board name", text: "Type the board name in the settings modal." }, YESTERDAY + 60_000, "y2"),
  ...tool(SEND, { kind: "report", verdict: "Trello is in", tone: "good", text: "Trello works next to Shortcut and Linear.", done: ["Board id per project"] }, TODAY, "t1"),
  ...tool(SEND, { kind: "blocker", verdict: "Stuck on the hook", text: "A hook blocks every flutter command." }, TODAY + 30_000, "t2"),
  // A report counts once the turn that sent it closed.
  ...tool(STATUS, { status: "done" }, TODAY + 40_000, "t3"),
];

const INVOKE = {
  ...SESSIONS_BASE_INVOKE,
  list_instances: [SESSION],
  get_active_sessions: [SESSION],
  load_history_page: { events: HISTORY, oldest_seq: 0, newest_seq: HISTORY.length, has_more: false },
};

// The daemon's mark verbs the phone reads over /api/rpc: dismiss, Clear all's batch of gone marks, and its undo.
type PhoneMarks = { dismissed: Record<string, number>; gone: Record<string, { reason: string; at: number; batch: string | null }> };
function applyMark(marks: PhoneMarks, p: Record<string, unknown>): void {
  const ids = (p.keys as string[] | undefined) ?? [];
  if (p.state === "dismissed") ids.forEach((id) => { marks.dismissed[id] = Date.now(); });
  else if (p.state === "gone") ids.forEach((id) => { marks.gone[id] = { reason: String(p.reason ?? "dismissed"), at: Date.now(), batch: (p.batch as string | undefined) ?? null }; });
  else if (p.state === "ungone") {
    for (const [id, g] of Object.entries(marks.gone)) if (ids.includes(id) || (p.batch && g.batch === p.batch)) delete marks.gone[id];
  }
}

async function waitStream(page: Page): Promise<void> {
  await page.waitForFunction((name) => {
    const w = window as unknown as { __ccListeners?: Map<string, Set<unknown>> };
    return (w.__ccListeners?.get(name)?.size ?? 0) > 0;
  }, CHANNEL);
}

const feed = (page: Page) => page.locator("#session-pane .cdash .cdash-feed");
const rows = (page: Page) => feed(page).locator(".fd-list > .fd-item:not(.is-leaving) > .fd-row[data-fd-key]");
const byVerdict = (page: Page, text: string) => rows(page).filter({ has: page.locator(".fd-verdict", { hasText: text }) });
const dayHeader = (page: Page, label: string) => feed(page).locator(".fd-list .fd-day", { has: page.locator(".fd-day-t", { hasText: label }) });
const replyStrip = (page: Page) => page.locator("#session-pane .composer-reply");

async function openDesktop(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 860 });
  await mountView(page, { view: "sessions", chatView: "dashboard", invoke: INVOKE });
  await installFeedMarks(page, {});
  await openChat(page, SESSION.session_id);
  await waitStream(page);
  await expect(rows(page)).toHaveCount(4);
}

test.describe("Feed card buttons and keys, desktop", () => {
  test("a card shows its time at rest and Reply and Close in its place on a hover, with no gap left by the hidden buttons", async ({ page }) => {
    await openDesktop(page);
    const card = byVerdict(page, "Yes, per project");
    await capture(feed(page), "feed-actions-desktop-idle");
    // At rest: the time is read, the buttons are invisible and take no room beside it.
    await expect(card.locator(".fd-acts button")).toHaveCount(2);
    await expect(card.locator(".fd-acts .fd-reply")).toHaveAttribute("aria-label", "Reply");
    await expect(card.locator(".fd-acts .fd-x")).toHaveAttribute("aria-label", "Close");
    await expect(card.locator(".fd-meta .fd-at")).toHaveCSS("opacity", "1");
    await expect(card.locator(".fd-acts .fd-reply")).toHaveCSS("opacity", "0");
    const at = (await card.locator(".fd-at").boundingBox())!;
    const row = (await card.boundingBox())!;
    // The time sits at the row's right edge (inside its padding), not pushed left by two hidden buttons.
    expect(row.x + row.width - (at.x + at.width)).toBeLessThan(20);

    await card.hover();
    await expect(card.locator(".fd-acts .fd-reply")).toHaveCSS("opacity", "1");
    await expect(card.locator(".fd-acts .fd-x")).toHaveCSS("opacity", "1");
    await expect(card.locator(".fd-meta .fd-at")).toHaveCSS("opacity", "0");
    // Exactly two buttons and the buttons stand where the time was.
    const a = (await card.locator(".fd-reply").boundingBox())!;
    const b = (await card.locator(".fd-x").boundingBox())!;
    expect(b.x).toBeGreaterThan(a.x);
    expect(Math.abs(b.x + b.width - (at.x + at.width))).toBeLessThan(6);
    await capture(feed(page), "feed-actions-desktop-hover");
  });

  test("the Reply button quotes the card above the message box and the x closes it", async ({ page }) => {
    await openDesktop(page);
    const card = byVerdict(page, "Yes, per project");
    await card.hover();
    await card.locator(".fd-reply").click();
    await expect(replyStrip(page)).toBeVisible();
    await expect(replyStrip(page).locator(".composer-reply-v")).toHaveText("Yes, per project");
    const other = byVerdict(page, "Add the board name");
    await other.hover();
    await other.locator(".fd-x").click();
    await expect(byVerdict(page, "Add the board name")).toHaveCount(0);
    expect((await invokeCalls(page)).some((c) => c.cmd === "feed_mark" && (c.args as { state?: string }).state === "dismissed")).toBe(true);
  });

  test("R replies to the card under the pointer, and the letter is not typed into the message box", async ({ page }) => {
    await openDesktop(page);
    const card = byVerdict(page, "Trello is in");
    await card.hover();
    await page.keyboard.press("r");
    await expect(replyStrip(page)).toBeVisible();
    await expect(replyStrip(page).locator(".composer-reply-v")).toHaveText("Trello is in");
    await expect(page.locator("#session-pane .session-composer .composer-textarea")).toHaveValue("");
  });

  test("R replies from an empty message box just after the pointer moved onto a card, and is a letter otherwise", async ({ page }) => {
    await openDesktop(page);
    const box = page.locator("#session-pane .session-composer .composer-textarea");
    await expect(box).toBeFocused();
    // Pointer just moved onto the card, empty box focused (how every open chat is): the key is the card's.
    await byVerdict(page, "Trello is in").hover();
    await page.keyboard.press("r");
    await expect(replyStrip(page)).toBeVisible();
    await expect(box).toHaveValue("");
    await page.keyboard.press("Escape");
  });

  test("a message that starts with r stays typeable with the pointer resting on a card", async ({ page }) => {
    await openDesktop(page);
    const box = page.locator("#session-pane .session-composer .composer-textarea");
    await byVerdict(page, "Trello is in").hover();
    // Once the pointer has rested a few seconds the box keeps its letters.
    await page.waitForTimeout(4300);
    await page.keyboard.type("run it");
    await expect(box).toHaveValue("run it");
    await expect(replyStrip(page)).toBeHidden();
    // A box with words in it never gives a letter away, however fresh the pointer is.
    await byVerdict(page, "Stuck on the hook").hover();
    await page.keyboard.type("r");
    await expect(box).toHaveValue("run itr");
    await expect(replyStrip(page)).toBeHidden();
  });

  test("R on a focused card (keyboard) replies to that card, not the one under the pointer", async ({ page }) => {
    await openDesktop(page);
    await byVerdict(page, "Stuck on the hook").focus();
    await byVerdict(page, "Trello is in").hover();
    await page.keyboard.press("r");
    await expect(replyStrip(page).locator(".composer-reply-v")).toHaveText("Stuck on the hook");
  });
});

test.describe("Feed day Clear, desktop", () => {
  test("each day header has a quiet Clear that takes that day's cards only, and Ctrl+Z brings them back", async ({ page }) => {
    await openDesktop(page);
    await expect(dayHeader(page, "Today")).toBeVisible();
    await expect(dayHeader(page, "Yesterday")).toBeVisible();
    await expect(dayHeader(page, "Yesterday").locator(".fd-day-clear")).toHaveText("Clear");
    // Quiet: the label is the loud part, and Clear is a small muted word, not a filled button.
    await expect(dayHeader(page, "Yesterday").locator(".fd-day-clear")).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    // The Feed is a short scrolling panel: bring the older day into view so the picture shows both headers.
    await dayHeader(page, "Yesterday").locator(".fd-day-clear").scrollIntoViewIfNeeded();
    await animationsDone(feed(page));
    await capture(feed(page), "feed-day-clear-headers");

    await dayHeader(page, "Yesterday").hover();
    await dayHeader(page, "Yesterday").locator(".fd-day-clear").click();
    await expect(byVerdict(page, "Yes, per project")).toHaveCount(0);
    await expect(byVerdict(page, "Add the board name")).toHaveCount(0);
    await expect(byVerdict(page, "Trello is in")).toHaveCount(1);
    await expect(byVerdict(page, "Stuck on the hook")).toHaveCount(1);
    await animationsDone(feed(page));
    // The emptied day's header leaves with its cards; the other day keeps its own.
    await expect(dayHeader(page, "Yesterday")).toHaveCount(0);
    const sent = (await invokeCalls(page)).filter((c) => c.cmd === "feed_mark" && (c.args as { reason?: string }).reason === "cleared_all");
    expect(sent).toHaveLength(1);
    await expect(page.locator("#toastStack .toast-msg")).toHaveText("Cleared 2 cards. Click to undo, or press Ctrl+Z.");
    await capture(page, "feed-day-clear-after");

    await page.keyboard.press("Control+z");
    await expect(rows(page)).toHaveCount(4);
    await expect(dayHeader(page, "Yesterday")).toBeVisible();
  });

  test("a day's Clear is hidden at rest and shows only while its own bar is hovered or focused", async ({ page }) => {
    await openDesktop(page);
    const yClear = dayHeader(page, "Yesterday").locator(".fd-day-clear");
    const tClear = dayHeader(page, "Today").locator(".fd-day-clear");
    await yClear.scrollIntoViewIfNeeded();
    await page.mouse.move(0, 0);
    await expect(yClear).toHaveCSS("opacity", "0");
    await expect(tClear).toHaveCSS("opacity", "0");
    await capture(feed(page), "feed-day-clear-at-rest");
    const restBox = (await yClear.boundingBox())!;
    const restBar = (await dayHeader(page, "Yesterday").boundingBox())!;
    await dayHeader(page, "Yesterday").hover({ position: { x: 20, y: 6 } });
    await expect(yClear).toHaveCSS("opacity", "1");
    // Only the hovered day shows its Clear, and it did not move or resize when it appeared.
    await expect(tClear).toHaveCSS("opacity", "0");
    const shownBox = (await yClear.boundingBox())!;
    expect([shownBox.x, shownBox.width, shownBox.height]).toEqual([restBox.x, restBox.width, restBox.height]);
    // Vertical place is read against the bar itself (the list may settle a sub-pixel while the pointer arrives).
    const barBox = (await dayHeader(page, "Yesterday").boundingBox())!;
    expect(Math.abs(shownBox.y - barBox.y - (restBox.y - restBar.y))).toBeLessThan(2);
    await capture(feed(page), "feed-day-clear-hovered");
    // Keyboard focus shows it too.
    await page.mouse.move(0, 0);
    await yClear.focus();
    await expect(yClear).toHaveCSS("opacity", "1");
  });

  test("a pinned card stays when its day is cleared", async ({ page }) => {
    await openDesktop(page);
    // Pin yesterday's first card through its menu: it moves under PINNED, so yesterday's header is left with one card.
    await byVerdict(page, "Yes, per project").click({ button: "right", position: { x: 140, y: 14 } });
    await page.locator('.fd-menu .fd-menu-item[data-id="pin"]').click();
    await expect(feed(page).locator(".fd-day-pin")).toBeVisible();
    await dayHeader(page, "Yesterday").locator(".fd-day-clear").click();
    await expect(byVerdict(page, "Add the board name")).toHaveCount(0);
    await expect(byVerdict(page, "Yes, per project")).toHaveCount(1);
    // Today's cards are not touched by yesterday's Clear.
    await expect(byVerdict(page, "Trello is in")).toHaveCount(1);
    await expect(byVerdict(page, "Stuck on the hook")).toHaveCount(1);
  });
});

test.describe("Feed card buttons, phone", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 800 } });

  async function openPhone(page: Page): Promise<void> {
    // The phone reads and writes its marks over /api/rpc: this daemon keeps none, which is all these taps need.
    type Gone = { reason: string; at: number; batch: string | null };
    const marks = { dismissed: {} as Record<string, number>, restored: {}, seen: {}, pinned: {}, muted: {}, gone: {} as Record<string, Gone> };
    const snapshot = () => ({ read: {}, threads: {}, questions: [], ...marks, recaps: [] });
    const main = sessionInstance({ session_id: "main", name: "Conductor", pid: 201, cwd: "C:/Projects/conductor", project_id: "p-cc" });
    await mountViewPhone(page, {
      view: "sessions",
      invoke: { ...INVOKE, list_instances: [main], get_active_sessions: [main], list_subchats_on: ["main"], list_session_characters: {}, get_project_icon: null, get_project_tech: null },
    });
    // After the mount: a route added later wins over the harness's own static answers.
    await page.route("**/api/rpc", async (route) => {
      const body = route.request().postDataJSON() as { method: string; params?: Record<string, unknown> };
      if (body.method === "feed_mark") {
        applyMark(marks, body.params ?? {});
        await route.fulfill({ json: snapshot() });
      } else if (body.method === "answers_state") await route.fulfill({ json: snapshot() });
      else if (body.method === "feed_context") await route.fulfill({ json: { started_by: null, earlier: [], has_more: false } });
      else await route.fallback();
    });
    await openChat(page, "main");
    await page.locator("#session-pane .session-composer").waitFor();
  }

  const card = (page: Page, text: string): Locator => page.locator("#session-pane .cdash-left .fd-row", { has: page.locator(".fd-verdict", { hasText: text }) });

  // A real finger (CDP touch): a held press of 60 ms, retried once when Chromium sent no click at all.
  async function finger(page: Page, target: Locator): Promise<void> {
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

  test("a card shows Reply and Close beside its time without a hover, big enough for a finger, and a tap on each works", async ({ page }) => {
    await openPhone(page);
    const c = card(page, "Trello is in");
    await expect(c).toBeInViewport();
    await expect(c.locator(".fd-acts button")).toHaveCount(2);
    await expect(c.locator(".fd-reply")).toHaveCSS("opacity", "1");
    await expect(c.locator(".fd-x")).toHaveCSS("opacity", "1");
    // The time is still read, and both buttons are at least a finger wide.
    await expect(c.locator(".fd-at")).toHaveCSS("opacity", "1");
    for (const sel of [".fd-reply", ".fd-x"]) {
      const box = (await c.locator(sel).boundingBox())!;
      expect(box.width).toBeGreaterThanOrEqual(30);
      expect(box.height).toBeGreaterThanOrEqual(30);
    }
    // Neither button crosses the row's edge.
    const row = (await c.boundingBox())!;
    const x = (await c.locator(".fd-x").boundingBox())!;
    expect(x.x + x.width).toBeLessThanOrEqual(row.x + row.width + 1);
    await capture(page, "feed-actions-phone");

    await finger(page, c.locator(".fd-reply"));
    await expect(replyStrip(page)).toBeVisible();
    await expect(replyStrip(page).locator(".composer-reply-v")).toHaveText("Trello is in");

    const other = card(page, "Stuck on the hook");
    await finger(page, other.locator(".fd-x"));
    await expect(card(page, "Stuck on the hook")).toHaveCount(0);
  });

  test("a day header has its Clear on the phone too, and a tap on it clears that day", async ({ page }) => {
    await openPhone(page);
    const header = page.locator("#session-pane .cdash-left .fd-day", { has: page.locator(".fd-day-t", { hasText: "Yesterday" }) });
    await expect(header).toBeVisible();
    await expect(card(page, "Yes, per project")).toBeVisible();
    await animationsDone(page.locator("#session-pane .cdash-left .fd-list"));
    await capture(page, "feed-day-clear-phone");
    const box = (await header.locator(".fd-day-clear").boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(28);
    await finger(page, header.locator(".fd-day-clear"));
    await expect(card(page, "Yes, per project")).toHaveCount(0);
    await expect(card(page, "Add the board name")).toHaveCount(0);
    await expect(card(page, "Trello is in")).toHaveCount(1);
  });
});

// Reviewed 2026-12-15 (one card per job: a Close also writes the topic's gone mark, the Feed's rows fold by job and the phone count counts topics): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-16 (History: smaller type per line, the filter moved to the Feed header's right end): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-16 (Feed contract round 5: a seen quiet card leaves for History at the day change, a shipped release card): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-17 (draft card D2: the words of a closed draft open its editor on Enter, in feed-card-keys.ts): the contract this spec asserts still holds, run green.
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
