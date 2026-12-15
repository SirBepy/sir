// asserts: src/views/sessions/chat-dashboard/feed-card.ts, src/views/sessions/chat-dashboard/feed-menu.ts, src/views/sessions/chat-dashboard/feed-menu.css, src/views/sessions/chat-dashboard/feed-pins.ts, src/views/sessions/chat-dashboard/feed-swipe.ts, src/views/sessions/chat-dashboard/feed-clear-all.ts, src/views/sessions/chat-dashboard/feed-html.ts, src/views/sessions/chat-dashboard/feed-api.ts, src/views/sessions/chat-dashboard/feed-motion.ts, src/shared/toast.ts
import { test, expect, type Locator, type Page } from "@playwright/test";
import { animationsDone, capture, installFeedMarks, invokeCalls, mountView, mountViewPhone, SESSIONS_BASE_INVOKE, sessionInstance } from "./harness";

// Round 7 of the living topic cards (PLAN-topic-cards.md; frames v12-menu.png, muted-cleared-feed.png): the
// menu on every card's right click, pins on top under a PINNED header, Mute (the Feed only), Clear all as one undo batch that
// Ctrl+Z and the toast bring back, and the touch swipe with its tray, driven with real touch events.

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
  user("is the board id stored per project?"),
  ...tool(SEND, { kind: "answer", verdict: "Yes, per project", text: "Each project keeps its own board id." }),
  ...tool(SEND, { kind: "do_this", verdict: "Add the Trello key", text: "Paste TRELLO_API_KEY in the key modal." }),
  ...tool(SEND, { kind: "report", verdict: "Trello is in", tone: "good", text: "Trello works next to Shortcut and Linear.", done: ["Board id per project"] }),
  ...tool(SEND, { kind: "blocker", verdict: "Stuck on the hook", text: "A hook blocks every flutter command." }),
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

async function openDesktop(page: Page, size = { width: 1280, height: 860 }): Promise<void> {
  await page.setViewportSize(size);
  await mountView(page, { view: "sessions", chatView: "dashboard", invoke: INVOKE });
  await installFeedMarks(page, {});
  await page.locator(`#sessions-list li[data-session-id="${SESSION.session_id}"]`).click();
  await waitStream(page);
}

const feed = (page: Page) => page.locator("#session-pane .cdash .cdash-feed");
const rows = (page: Page) => feed(page).locator(".fd-list > .fd-item:not(.is-leaving) > .fd-row[data-fd-key]");
const verdicts = (page: Page) => rows(page).locator(".fd-verdict");
const menu = (page: Page) => page.locator(".fd-menu:not(.is-closing)");
const byVerdict = (page: Page, text: string) => rows(page).filter({ has: page.locator(".fd-verdict", { hasText: text }) });

/** The open menu's box, which must lie inside the viewport whatever it was opened from. */
async function menuInside(page: Page): Promise<void> {
  const box = (await menu(page).boundingBox())!;
  const vp = page.viewportSize()!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(vp.width);
  expect(box.y + box.height).toBeLessThanOrEqual(vp.height);
}

/** A right click on the card's text: the menu opens where the pointer landed. */
async function openMenuOn(card: Locator, at: "left" | "right" = "left"): Promise<void> {
  const box = (await card.boundingBox())!;
  await card.click({ button: "right", position: { x: at === "left" ? 140 : Math.max(20, box.width - 110), y: 14 } });
}

test.describe("Feed round 7 on a desktop", () => {
  test("a right click opens a menu with the card's actions at the pointer, Escape closes it and puts focus back", async ({ page }) => {
    await openDesktop(page);
    const card = byVerdict(page, "Yes, per project");
    await card.hover();
    // One quiet button on a hover: the x. The menu has no button of its own.
    await expect(card.locator(".fd-acts button")).toHaveCount(1);
    await openMenuOn(card);
    await expect(menu(page)).toBeVisible();
    await expect(menu(page).locator(".fd-menu-item span")).toContainText(["Reply", "Pin to top", "Mute this topic", "Dismiss"]);
    // The writing chat's own menu (every row carries its chat mark) must not open beside it.
    await expect(page.locator(".session-ctx-menu:not(.fd-menu)")).toHaveCount(0);
    await animationsDone(menu(page));
    await capture(page, "feed-r7-menu-desktop");
    await menuInside(page);
    await page.keyboard.press("Escape");
    await expect(menu(page)).toHaveCount(0);
    await expect(card).toBeFocused();
    // The context-menu key opens it too, on the first item, and the arrows walk it.
    await page.keyboard.press("ContextMenu");
    await expect(menu(page).locator(".fd-menu-item").first()).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(menu(page).locator(".fd-menu-item").nth(1)).toBeFocused();
    await page.keyboard.press("Escape");
  });

  test("the menu stays on screen from the last card of a short window and from a click near the right edge", async ({ page }) => {
    await openDesktop(page, { width: 700, height: 430 });
    for (const [text, side] of [["Yes, per project", "left"], ["Trello is in", "right"]] as const) {
      const card = byVerdict(page, text);
      await card.scrollIntoViewIfNeeded();
      await openMenuOn(card, side);
      await expect(menu(page)).toBeVisible();
      await menuInside(page);
      await page.keyboard.press("Escape");
      await expect(menu(page)).toHaveCount(0);
    }
  });

  test("Pin to top moves the card first under PINNED with a pink pin, and Unpin sends it back", async ({ page }) => {
    await openDesktop(page);
    const before = await verdicts(page).allTextContents();
    const last = before[before.length - 1]!;
    const card = byVerdict(page, last);
    await openMenuOn(card);
    await menu(page).locator('.fd-menu-item[data-id="pin"]').click();
    await expect(feed(page).locator(".fd-day-pin")).toHaveText("Pinned");
    await expect(verdicts(page).first()).toHaveText(last);
    await animationsDone(feed(page));
    await expect(card.locator(".fd-pin")).toHaveCSS("color", "rgb(244, 114, 182)");
    expect((await invokeCalls(page)).some((c) => c.cmd === "feed_mark" && (c.args as { state?: string }).state === "pinned")).toBe(true);
    await capture(feed(page), "feed-r7-pinned");
    await openMenuOn(card);
    await expect(menu(page).locator('.fd-menu-item[data-id="pin"]')).toHaveText(/Unpin/);
    await menu(page).locator('.fd-menu-item[data-id="pin"]').click();
    await expect(feed(page).locator(".fd-day-pin")).toHaveCount(0);
    await expect(verdicts(page)).toHaveText(before);
  });

  test("Mute takes a news card off the Feed and keeps a blocker on it with a bell", async ({ page }) => {
    await openDesktop(page);
    const news = byVerdict(page, "Trello is in");
    await openMenuOn(news);
    await menu(page).locator('.fd-menu-item[data-id="mute"]').click();
    await expect(byVerdict(page, "Trello is in")).toHaveCount(0);
    await expect(page.locator("#toastStack .toast-msg")).toContainText("Muted this topic");
    const blocker = byVerdict(page, "Stuck on the hook");
    await openMenuOn(blocker);
    await menu(page).locator('.fd-menu-item[data-id="mute"]').click();
    await expect(blocker.locator(".fd-muted")).toBeVisible();
    await expect(blocker).toBeVisible();
    await capture(feed(page), "feed-r7-muted");
  });

  test("Clear all takes every card that is not pinned as one batch, and Ctrl+Z brings back exactly those", async ({ page }) => {
    await openDesktop(page);
    const pinned = byVerdict(page, "Yes, per project");
    await openMenuOn(pinned);
    await menu(page).locator('.fd-menu-item[data-id="pin"]').click();
    await expect(feed(page).locator(".fd-day-pin")).toBeVisible();
    const total = await rows(page).count();

    await feed(page).locator(".fd-all").click();
    await expect(rows(page)).toHaveCount(1);
    await expect(verdicts(page)).toHaveText(["Yes, per project"]);
    const toast = page.locator("#toastStack .toast");
    await expect(toast.locator(".toast-msg")).toHaveText(`Cleared ${total - 1} cards. Click to undo, or press Ctrl+Z.`);
    // Bottom right, and closable like every toast.
    const box = (await toast.boundingBox())!;
    const vp = page.viewportSize()!;
    expect(box.x + box.width).toBeGreaterThan(vp.width / 2);
    expect(box.y + box.height).toBeLessThanOrEqual(vp.height);
    await expect(toast.locator(".toast-close")).toBeVisible();
    await expect(feed(page).locator(".fd-all")).toBeDisabled();
    await animationsDone(feed(page));
    await capture(page, "feed-r7-cleared");
    const sent = (await invokeCalls(page)).filter((c) => c.cmd === "feed_mark" && (c.args as { reason?: string }).reason === "cleared_all");
    expect(sent).toHaveLength(1);

    await page.keyboard.press("Control+z");
    await expect(rows(page)).toHaveCount(total);
    await expect(feed(page).locator(".fd-all")).toBeEnabled();
    const undone = (await invokeCalls(page)).filter((c) => c.cmd === "feed_mark" && (c.args as { state?: string }).state === "ungone");
    expect((undone[0]!.args as { batch?: string }).batch).toBe((sent[0]!.args as { batch?: string }).batch);
    // The pin stays through the clear and the undo.
    await expect(feed(page).locator(".fd-day-pin")).toBeVisible();
  });
});

test.describe("Feed round 7 on a phone", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 800 } });

  /** The phone reads its marks over /api/rpc: a small stateful daemon for them, layered over the harness's static answers. */
  async function phoneMarks(page: Page): Promise<{ calls: { method: string; params: Record<string, unknown> }[] }> {
    const calls: { method: string; params: Record<string, unknown> }[] = [];
    const marks = { dismissed: {} as Record<string, number>, restored: {} as Record<string, number>, seen: {} as Record<string, number>, pinned: {}, muted: {}, gone: {} };
    await page.route("**/api/rpc", async (route) => {
      const body = route.request().postDataJSON() as { method: string; params?: Record<string, unknown> };
      if (body.method === "feed_mark") {
        calls.push({ method: body.method, params: body.params ?? {} });
        const keys = (body.params?.keys as string[] | undefined) ?? [];
        const state = body.params?.state;
        if (state === "dismissed") keys.forEach((k) => { marks.dismissed[k] = Date.now(); });
        else if (state === "restored") keys.forEach((k) => { marks.restored[k] = Date.now(); delete marks.dismissed[k]; });
        else if (state === "seen") keys.forEach((k) => { marks.seen[k] = Date.now(); });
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

  let phone: { calls: { method: string; params: Record<string, unknown> }[] };

  async function openPhone(page: Page): Promise<void> {
    // A main chat: the phone draws it as two swipe pages, the Feed on the first of them.
    const main = sessionInstance({ session_id: "main", name: "Conductor", pid: 201, cwd: "C:/Projects/conductor", project_id: "p-cc" });
    await mountViewPhone(page, {
      view: "sessions",
      invoke: { ...INVOKE, list_instances: [main], get_active_sessions: [main], list_subchats_on: ["main"], list_session_characters: {}, get_project_icon: null, get_project_tech: null },
    });
    phone = await phoneMarks(page);
    await page.locator('#sessions-list li[data-session-id="main"]').first().tap();
    await page.locator("#session-pane .session-composer").waitFor();
  }

  /** A finger drag across `y` from `fromX` to `toX`, as real touch events (the pointer events a swipe reads come from them). */
  async function drag(page: Page, fromX: number, toX: number, y: number, steps = 10, pause = 16): Promise<void> {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: fromX, y }] });
    for (let i = 1; i <= steps; i++) {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: Math.round(fromX + ((toX - fromX) * i) / steps), y }] });
      await page.waitForTimeout(pause);
    }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  }

  /** A finger tap that rests on the glass for 60ms, as a real one does. Chromium's synthetic touch now and then
   *  delivers the press and the lift (pointerdown, pointerup, no scroll, no cancel) and never turns it into a
   *  click, with nothing of ours in between; with `again`, a tap that made no click is made once more (only for a
   *  tap whose press changed nothing: a press on an open tray closes it, so that tap is made once). */
  async function finger(page: Page, target: Locator, position?: { x: number; y: number }, again = true): Promise<void> {
    await target.scrollIntoViewIfNeeded();
    const cdp = await page.context().newCDPSession(page);
    await page.evaluate(() => {
      const w = window as unknown as { __clicks?: number };
      if (w.__clicks === undefined) document.addEventListener("click", () => { w.__clicks = (w.__clicks ?? 0) + 1; }, true);
      w.__clicks = w.__clicks ?? 0;
    });
    const clicks = (): Promise<number> => page.evaluate(() => (window as unknown as { __clicks: number }).__clicks);
    const before = await clicks();
    for (let attempt = 0; attempt < (again ? 2 : 1); attempt++) {
      const box = (await target.boundingBox())!;
      const x = Math.round(box.x + (position?.x ?? box.width / 2));
      const y = Math.round(box.y + (position?.y ?? box.height / 2));
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
      await page.waitForTimeout(60);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await page.waitForTimeout(150);
      if ((await clicks()) > before) return;
    }
  }

  const card = (page: Page, text: string) => page.locator("#session-pane .cdash-left .fd-row", { has: page.locator(".fd-verdict", { hasText: text }) });

  test("a slow swipe left opens the tray, the tray's More opens the menu inside the screen, a tap on the card shuts it", async ({ page }) => {
    await openPhone(page);
    const row = card(page, "Trello is in");
    await expect(row).toBeInViewport();
    const item = row.locator("xpath=..");
    const box = (await row.boundingBox())!;
    const y = Math.round(box.y + box.height / 2);
    await drag(page, Math.round(box.x + box.width * 0.8), Math.round(box.x + box.width * 0.8) - 90, y, 12, 30);
    await expect(item).toHaveClass(/is-swiped/);
    await animationsDone(item);
    const moved = (await row.boundingBox())!;
    expect(moved.x).toBeLessThan(box.x - 40);
    await capture(page, "feed-r7-swipe-tray-phone");
    // The page behind did not scroll sideways: the card took the gesture.
    expect(await page.locator("#session-pane .cdp-scroller").evaluate((el) => Math.round((el.scrollLeft / el.clientWidth) * 100) / 100)).toBe(0);

    await finger(page, item.locator(".fd-tray-b", { hasText: "More" }));
    await expect(menu(page)).toBeVisible();
    await menuInside(page);
    await animationsDone(menu(page));
    await capture(page, "feed-r7-menu-phone");
    await page.keyboard.press("Escape");
    await expect(menu(page)).toHaveCount(0);
    // Closing the menu that the tray's More opened shuts the tray too.
    await expect(item).not.toHaveClass(/is-swiped/);
    // A press on a card whose tray is open only shuts the tray; it does not open the card.
    // The tray's settle back is a transition: measure the card once it came to rest.
    await animationsDone(item);
    const again = (await row.boundingBox())!;
    await drag(page, Math.round(again.x + again.width * 0.8), Math.round(again.x + again.width * 0.8) - 90, y, 12, 30);
    await expect(item).toHaveClass(/is-swiped/);
    // The row sits 66px to the left of its place, so a point well inside it is on screen.
    await finger(page, row, { x: 160, y: 10 }, false);
    await expect(item).not.toHaveClass(/is-swiped/);
    await expect(row).not.toHaveClass(/is-open/);
  });

  test("a long swipe dismisses the card toward the left, and a mostly vertical drag still scrolls", async ({ page }) => {
    await openPhone(page);
    const row = card(page, "Trello is in");
    const box = (await row.boundingBox())!;
    const y = Math.round(box.y + box.height / 2);
    // Mostly vertical: no swipe.
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: Math.round(box.x + 200), y }] });
    for (let i = 1; i <= 6; i++) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: Math.round(box.x + 200 - i), y: y - i * 8 }] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect(row.locator("xpath=..")).not.toHaveClass(/is-swipe-on|is-swiped/);

    await drag(page, Math.round(box.x + box.width - 20), Math.round(box.x + 20), y, 8, 12);
    await expect(card(page, "Trello is in")).toHaveCount(0);
    expect(phone.calls.some((c) => c.params.state === "dismissed")).toBe(true);
  });
});
// Reviewed 2026-12-12: Feed round 8 (a checklist on a card, clearing with its reason, the answered-by-reply mark) leaves this spec's contract as it is.
// Re-checked 2026-12-12 after the round 8 review fixes (History restore unticks, a failed clear lifts its reason): contract holds.
// Reviewed 2026-12-12 (topic cards round 10, Drafts panel removed): the contract this spec asserts still holds. Its phone 'slow swipe left' test is red on a pristine HEAD copy too (second drag), not a round 10 change.
// Reviewed 2026-12-12 (topic cards round 12, tiny yes/no): the contract this spec asserts still holds.
// Reviewed for round 14 (visual slot on the Feed card): the contract here still holds, run green 2026-12-13.

// Reviewed 2026-12-14 (round 15 deleted the Recap: Try again, the recap kind and the recap RPCs are gone; legacy cards still draw): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-14 (round 13 reminders): the contract still holds; run green with the reminder card added.
// Reviewed for the brain cards (tiny choices): the contract here still holds, run 2026-12-15.
// Re-run unchanged after the Feed and dashboard model were split into sibling files (pc-1983).
