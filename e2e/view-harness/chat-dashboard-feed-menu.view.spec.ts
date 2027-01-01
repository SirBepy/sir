// Reviewed 2026-12-30 (the Jarvis preview panel and Feed rows list and open every project's pages (preview-panel-selection.ts, shared-mockup-scope.ts, feed-html.ts)): contract unchanged, run after the change and passing.
// asserts: src/views/sessions/chat-dashboard/feed-card.ts, src/views/sessions/chat-dashboard/feed-menu.ts, src/views/sessions/chat-dashboard/feed-menu.css, src/views/sessions/chat-dashboard/feed-pins.ts, src/views/sessions/chat-dashboard/feed-swipe.ts, src/views/sessions/chat-dashboard/feed-clear-all.ts, src/views/sessions/chat-dashboard/feed-html.ts, src/views/sessions/chat-dashboard/feed-api.ts, src/views/sessions/chat-dashboard/feed-motion.ts, src/shared/toast.ts
import { test, expect, type Locator, type Page } from "@playwright/test";
import { animationsDone, capture, installFeedMarks, invokeCalls, mountView, mountViewPhone, SESSIONS_BASE_INVOKE, sessionInstance, openChat } from "./harness";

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
  await openChat(page, SESSION.session_id);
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
    // Two quiet buttons on a hover: Reply and the x. The menu has no button of its own.
    await expect(card.locator(".fd-acts button")).toHaveCount(2);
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

// "Stop showing cards like this" (docs/design/feed-kind-icons/decisions.md): a card of a kind Joe may place offers two items under a
// hairline, a locked kind offers neither, and the toast that follows carries an Undo.
const PROJECT_SESSION = sessionInstance({ project_id: "p-cc" });
const STOP_INVOKE = {
  ...INVOKE,
  list_instances: [PROJECT_SESSION],
  get_active_sessions: [PROJECT_SESSION],
  get_settings: { theme: "void", feed_kinds: {}, projects: [{ id: "p-cc", name: "Conductor" }] },
  save_settings: null,
};

test.describe("Feed stop showing, on a desktop", () => {
  async function openProject(page: Page): Promise<void> {
    await page.setViewportSize({ width: 1280, height: 860 });
    await mountView(page, { view: "sessions", chatView: "dashboard", invoke: STOP_INVOKE });
    await installFeedMarks(page, {});
    await openChat(page, PROJECT_SESSION.session_id);
    await waitStream(page);
  }
  const savedMaps = async (page: Page) =>
    (await invokeCalls(page)).filter((c) => c.cmd === "save_settings").map((c) => (c.args as { updated?: { feed_kinds?: Record<string, string>; projects?: { id: string; feed_kinds?: Record<string, string> }[] } }).updated);

  test("a report card offers both stop items under a hairline, and a question, a problem or an answer offers none", async ({ page }) => {
    await openProject(page);
    await openMenuOn(byVerdict(page, "Trello is in"));
    await expect(menu(page).locator(".fd-menu-item span")).toContainText([
      "Reply", "Pin to top", "Mute this topic", "Stop showing finished-work cards in every project", "Stop showing them in this project only",
    ]);
    await expect(menu(page).locator('.fd-menu-item[data-id="stop-all"]')).toHaveClass(/is-apart/);
    await expect(menu(page).locator('.fd-menu-item[data-id="stop-all"] .ph')).toHaveClass(/ph-eye-slash/);
    await expect(menu(page).locator('.fd-menu-item[data-id="stop-here"] .ph')).toHaveClass(/ph-selection/);
    await animationsDone(menu(page));
    await capture(page, "feed-stop-menu-desktop");
    await menuInside(page);
    await page.keyboard.press("Escape");
    // A question, a problem and an answer need Joe or inform him: no way to stop them.
    for (const text of ["Yes, per project", "Stuck on the hook", "Add the Trello key"]) {
      await openMenuOn(byVerdict(page, text));
      await expect(menu(page).locator('.fd-menu-item[data-id^="stop-"]')).toHaveCount(0);
      await page.keyboard.press("Escape");
      await expect(menu(page)).toHaveCount(0);
    }
  });

  test("stopping for every project writes the kind to History, says so with an Undo, and the Undo puts it back", async ({ page }) => {
    await openProject(page);
    await openMenuOn(byVerdict(page, "Trello is in"));
    await menu(page).locator('.fd-menu-item[data-id="stop-all"]').click();
    await expect.poll(async () => (await savedMaps(page)).at(-1)?.feed_kinds).toMatchObject({ report: "history" });
    const toast = page.locator("#toastStack .toast").last();
    await expect(toast.locator(".toast-msg")).toHaveText("Cards for finished work a chat reports now go to History, in every project. Change it in Settings > Feed.");
    await expect(toast.locator(".toast-act")).toHaveText("Undo");
    await expect(toast.locator(".toast-close")).toBeVisible();
    await animationsDone(toast);
    await capture(page, "feed-stop-toast-desktop");
    await toast.locator(".toast-act").click();
    await expect.poll(async () => (await savedMaps(page)).at(-1)?.feed_kinds).toMatchObject({ report: "feed" });
  });

  test("stopping for this project only writes that project's own map and leaves the all-projects one alone", async ({ page }) => {
    await openProject(page);
    await openMenuOn(byVerdict(page, "Trello is in"));
    await menu(page).locator('.fd-menu-item[data-id="stop-here"]').click();
    await expect.poll(async () => (await savedMaps(page)).at(-1)?.projects?.find((p) => p.id === "p-cc")?.feed_kinds).toMatchObject({ report: "history" });
    expect((await savedMaps(page)).at(-1)?.feed_kinds ?? {}).not.toHaveProperty("report");
    await expect(page.locator("#toastStack .toast .toast-msg").last()).toContainText("in this project");
    await page.locator("#toastStack .toast .toast-act").last().click();
    await expect.poll(async () => (await savedMaps(page)).at(-1)?.projects?.find((p) => p.id === "p-cc")?.feed_kinds).toEqual({});
  });
});

test.describe("Feed round 7 on a phone", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 800 } });

  /** The phone reads its marks over /api/rpc: a small stateful daemon for them, layered over the harness's static answers. */
  async function phoneMarks(page: Page): Promise<{ calls: { method: string; params: Record<string, unknown> }[] }> {
    const calls: { method: string; params: Record<string, unknown> }[] = [];
    const marks = { dismissed: {} as Record<string, number>, restored: {} as Record<string, number>, seen: {} as Record<string, number>, pinned: {} as Record<string, number>, muted: {}, gone: {} };
    await page.route("**/api/rpc", async (route) => {
      const body = route.request().postDataJSON() as { method: string; params?: Record<string, unknown> };
      if (body.method === "feed_mark") {
        calls.push({ method: body.method, params: body.params ?? {} });
        const keys = (body.params?.keys as string[] | undefined) ?? [];
        const state = body.params?.state;
        if (state === "dismissed") keys.forEach((k) => { marks.dismissed[k] = Date.now(); });
        else if (state === "restored") keys.forEach((k) => { marks.restored[k] = Date.now(); delete marks.dismissed[k]; });
        else if (state === "seen") keys.forEach((k) => { marks.seen[k] = Date.now(); });
        else if (state === "pinned") keys.forEach((k) => { marks.pinned[k] = Date.now(); });
        else if (state === "unpinned") keys.forEach((k) => { delete marks.pinned[k]; });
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
      invoke: {
        ...INVOKE, list_instances: [main], get_active_sessions: [main], list_subchats_on: ["main"], get_project_icon: null, get_project_tech: null,
        get_settings: { theme: "void", feed_kinds: {}, projects: [{ id: "p-cc", name: "Conductor" }] }, set_feed_kind: { ok: true },
      },
    });
    phone = await phoneMarks(page);
    await openChat(page, "main");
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

  /** A finger that goes down and moves but stays on the glass: `release` lifts it. */
  async function hold(page: Page, fromX: number, toX: number, y: number, steps = 12): Promise<{ release: () => Promise<void> }> {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: fromX, y }] });
    for (let i = 1; i <= steps; i++) {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: Math.round(fromX + ((toX - fromX) * i) / steps), y }] });
      await page.waitForTimeout(30);
    }
    return { release: () => cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }).then(() => undefined) };
  }

  /** What is drawn at a point of the page: the layer a finger would land on. */
  const topAt = (page: Page, x: number, y: number) => page.evaluate(([px, py]) => {
    const el = document.elementFromPoint(px!, py!);
    return { row: !!el?.closest(".fd-row"), tray: !!el?.closest(".fd-tray"), act: el?.closest<HTMLElement>("[data-act]")?.dataset.act ?? null };
  }, [x, y]);

  test("a swipe uncovers one action per side under the card: Dismiss on the right edge going left, Pin on the left edge going right", async ({ page }) => {
    await openPhone(page);
    const row = card(page, "Trello is in");
    await expect(row).toBeInViewport();
    const item = row.locator("xpath=..");
    const tray = item.locator(":scope > .fd-tray");
    const box = (await row.boundingBox())!;
    const y = Math.round(box.y + box.height / 2);
    const startX = Math.round(box.x + box.width * 0.5);
    // At rest no action is drawn at all, and one action per side is all the tray ever holds.
    await expect(tray).toBeHidden();
    await expect(tray.locator(".fd-tray-b")).toHaveCount(2);
    await expect(tray.locator(".is-start .fd-tray-b")).toHaveText("Pin");
    await expect(tray.locator(".is-end .fd-tray-b")).toHaveText("Dismiss");
    await expect(page.locator("#session-pane .cdash-left .fd-tray [data-act='fd-more']")).toHaveCount(0);

    // 25% to the left, held: the card is over the row beneath, and only Dismiss shows, in the strip the card left.
    const quarter = Math.round(box.width * 0.25);
    const left = await hold(page, startX, startX - quarter, y);
    await expect(item).toHaveClass(/is-swiping/);
    await expect(tray.locator(".is-end")).toBeVisible();
    await expect(tray.locator(".is-start")).toBeHidden();
    const moved = (await row.boundingBox())!;
    expect(Math.round(box.x - moved.x)).toBeGreaterThan(quarter - 12);
    // Nothing is painted above the card: its own point is the card, the freed strip is the action.
    expect(await topAt(page, startX - 40, y)).toMatchObject({ row: true, tray: false });
    expect(await topAt(page, Math.round(box.x + box.width - 12), y)).toMatchObject({ tray: true, act: "fd-x" });
    expect(await row.evaluate((el) => getComputedStyle(el).zIndex)).toBe("1");
    expect(await tray.evaluate((el) => getComputedStyle(el).zIndex)).toBe("0");
    await capture(page, "feed-swipe-left-25-phone");
    await left.release();
    await expect(item).toHaveClass(/is-swiped/);
    await animationsDone(item);
    // Short of the far edge it rests open on exactly the button's width.
    const open = (await row.boundingBox())!;
    expect(Math.round(box.x - open.x)).toBe(76);
    await capture(page, "feed-swipe-left-open-phone");
    // The page behind did not scroll sideways: the card took the gesture, so the pages still stand on Feed, the second of three.
    expect(await page.locator("#session-pane .cdp-scroller").evaluate((el) => Math.round((el.scrollLeft / el.clientWidth) * 100) / 100)).toBe(1);
    // A press on a card whose action is open only shuts it; it does not open the card.
    await finger(page, row, { x: 120, y: 10 }, false);
    await expect(item).not.toHaveClass(/is-swiped/);
    await expect(row).not.toHaveClass(/is-open/);
    await animationsDone(item);
    await expect(tray).toBeHidden();

    // 60% to the right, held: Pin shows on the left edge, Dismiss stays away, and the button is centred in the strip.
    const start2 = Math.round(box.x + box.width * 0.2);
    const right = await hold(page, start2, start2 + Math.round(box.width * 0.6), y, 16);
    await expect(tray.locator(".is-start")).toBeVisible();
    await expect(tray.locator(".is-end")).toBeHidden();
    const slid = (await row.boundingBox())!;
    expect(slid.x - box.x).toBeGreaterThan(box.width * 0.3);
    expect(await topAt(page, Math.round(box.x + 10), y)).toMatchObject({ tray: true });
    expect(await topAt(page, Math.round(slid.x + 60), y)).toMatchObject({ row: true, tray: false });
    const pin = (await tray.locator(".is-start .fd-tray-b").boundingBox())!;
    const strip = slid.x - box.x;
    // Centred in what the card uncovered, and what a finger lands on there is the Pin button.
    expect(Math.abs(pin.x + pin.width / 2 - (box.x + strip / 2))).toBeLessThan(3);
    expect(await topAt(page, Math.round(pin.x + pin.width / 2), y)).toMatchObject({ tray: true, act: "fd-pin" });
    await capture(page, "feed-swipe-right-60-phone");
    await right.release();
    await page.waitForTimeout(70);
    await capture(page, "feed-swipe-right-released-phone");
    // Past the far edge the pin is done, and the card comes back over its row.
    await expect(row.locator(".fd-pin")).toBeVisible();
    await animationsDone(item);
    expect(Math.abs((await row.boundingBox())!.x - box.x)).toBeLessThan(2);
    await expect(tray.locator(".is-start .fd-tray-b")).toHaveText("Unpin");
    expect(phone.calls.some((c) => c.params.state === "pinned")).toBe(true);
  });


  test("the other swipe states: 60% left, 25% right, open on the left edge, and released past the far edge either way", async ({ page }) => {
    await openPhone(page);
    const row = card(page, "Trello is in");
    const item = row.locator("xpath=..");
    const tray = item.locator(":scope > .fd-tray");
    const box = (await row.boundingBox())!;
    const y = Math.round(box.y + box.height / 2);

    const left60 = await hold(page, Math.round(box.x + box.width * 0.9), Math.round(box.x + box.width * 0.9 - box.width * 0.6), y, 16);
    await expect(tray.locator(".is-end")).toBeVisible();
    await expect(tray.locator(".is-start")).toBeHidden();
    const moved = (await row.boundingBox())!;
    const dismiss = (await tray.locator(".is-end .fd-tray-b").boundingBox())!;
    // The button sits in the middle of the strip the card uncovered on the right.
    const stripMid = (moved.x + moved.width + box.x + box.width) / 2;
    expect(Math.abs(dismiss.x + dismiss.width / 2 - stripMid)).toBeLessThan(3);
    expect(await topAt(page, Math.round(dismiss.x + dismiss.width / 2), y)).toMatchObject({ tray: true, act: "fd-x" });
    await capture(page, "feed-swipe-left-60-phone");
    // Let go past the far edge: the card leaves toward the left and the dismiss is written.
    await left60.release();
    await page.waitForTimeout(90);
    await capture(page, "feed-swipe-left-released-phone");
    await expect(card(page, "Trello is in")).toHaveCount(0);
    expect(phone.calls.some((c) => c.params.state === "dismissed")).toBe(true);

    // Another card, to the right: 25% held, then released short of the far edge so Pin stays open under it.
    const other = card(page, "Add the Trello key");
    const oitem = other.locator("xpath=..");
    const obox = (await other.boundingBox())!;
    const oy = Math.round(obox.y + obox.height / 2);
    const right25 = await hold(page, Math.round(obox.x + obox.width * 0.2), Math.round(obox.x + obox.width * 0.2 + obox.width * 0.25), oy);
    await expect(oitem.locator(".fd-tray .is-start")).toBeVisible();
    await expect(oitem.locator(".fd-tray .is-end")).toBeHidden();
    await capture(page, "feed-swipe-right-25-phone");
    await right25.release();
    await expect(oitem).toHaveClass(/is-swiped/);
    await animationsDone(oitem);
    expect(Math.round((await other.boundingBox())!.x - obox.x)).toBe(76);
    await capture(page, "feed-swipe-right-open-phone");
    // Tapping the Pin under the card pins it and the card slides back.
    await finger(page, oitem.locator(".fd-tray-b[data-act='fd-pin']"));
    await expect(oitem).not.toHaveClass(/is-swiped/);
    expect(phone.calls.some((c) => c.params.state === "pinned")).toBe(true);
  });

  test("a finger put down on a card still sliding back picks it up where it is drawn, with no jump to the other side", async ({ page }) => {
    await openPhone(page);
    const row = card(page, "Trello is in");
    const item = row.locator("xpath=..");
    const box = (await row.boundingBox())!;
    const y = Math.round(box.y + box.height / 2);
    const startX = Math.round(box.x + box.width * 0.5);
    const open = await hold(page, startX, startX - Math.round(box.width * 0.25), y);
    await open.release();
    await expect(item).toHaveClass(/is-swiped/);
    await animationsDone(item);
    // A slower slide back than the real one, so a press lands while the card is on its way (the swipe's own timer
    // ends a settle after its set time, so this is measured well inside that).
    await page.addStyleTag({ content: ".fd-item.is-settling > .fd-row { transition-duration: 2500ms !important; }" });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: box.x + 120, y }] });
    await page.waitForTimeout(40);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await page.waitForTimeout(40);
    await expect(item).toHaveClass(/is-settling/);
    const mid = (await row.boundingBox())!;
    expect(mid.x).toBeLessThan(box.x - 5);
    expect(mid.x).toBeGreaterThan(box.x - 76 + 5);
    const nudge = await hold(page, startX, startX + 24, y, 4);
    const held = (await row.boundingBox())!;
    // Picked up where it was drawn: still on the Dismiss side of its rest. A drag that started from zero would put it
    // 24px over on the Pin side.
    expect(held.x).toBeLessThan(box.x - 10);
    await nudge.release();
  });

  test("a long press opens the card menu inside the screen with the stop items, and a tap on one sends the narrow write and shows Undo", async ({ page }) => {
    await openPhone(page);
    const sent: { method: string; params?: Record<string, unknown> }[] = [];
    await page.route("**/api/rpc", async (route) => {
      const body = route.request().postDataJSON() as { method: string; params?: Record<string, unknown> };
      if (body.method === "set_feed_kind") sent.push(body);
      await route.fallback();
    });
    const row = card(page, "Trello is in");
    await row.scrollIntoViewIfNeeded();
    const box = (await row.boundingBox())!;
    // A finger held still on the card. A phone's own engine (Android WebView) answers the hold with a `contextmenu` event;
    // desktop Chromium under touch emulation never does, so the spec sends the event the phone would at the finger's point,
    // while the finger is down. The card's menu code is the same for both, and the taps on the menu below are real touches.
    const cdp = await page.context().newCDPSession(page);
    const fx = Math.round(box.x + 140);
    const fy = Math.round(box.y + 20);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: fx, y: fy }] });
    await page.waitForTimeout(500);
    await page.evaluate(([x, y]) => {
      document.elementFromPoint(x!, y!)?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: x!, clientY: y! }));
    }, [fx, fy]);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect(menu(page)).toBeVisible();
    await expect(menu(page).locator('.fd-menu-item[data-id="stop-all"]')).toBeVisible();
    await expect(menu(page).locator('.fd-menu-item[data-id="stop-here"]')).toBeVisible();
    await animationsDone(menu(page));
    // The whole menu, the last item included, is on the screen: a long menu from a card low on the page is moved up or scrolls.
    await menuInside(page);
    const last = (await menu(page).locator(".fd-menu-item").last().boundingBox())!;
    expect(last.y + last.height).toBeLessThanOrEqual(800);
    await capture(page, "feed-stop-menu-phone");
    await finger(page, menu(page).locator('.fd-menu-item[data-id="stop-all"]'));
    await expect.poll(() => sent.at(-1)?.params).toMatchObject({ kind: "report", value: "history" });
    const toast = page.locator("#toastStack .toast").last();
    await expect(toast.locator(".toast-act")).toHaveText("Undo");
    await animationsDone(toast);
    await capture(page, "feed-stop-toast-phone");
    await finger(page, toast.locator(".toast-act"));
    await expect.poll(() => sent.at(-1)?.params).toMatchObject({ kind: "report", value: "feed" });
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
// Reviewed 2026-12-15: Feed gate without a timer, History pages of ten; this spec ran green or is red on HEAD.
// Reviewed 2026-12-15 (visual-review fixes: press class, edge fade on a swiped card, phone pane clip): the contract this spec asserts still holds.

// Reviewed 2026-12-15 (draft card Ask again: a bar button and a menu item): the contract this spec asserts still holds; run green, except the swipe and rodge-hold specs, which are red on pristine HEAD too.

// Reviewed 2026-12-15 (one card per job: a Close also writes the topic's gone mark, the Feed's rows fold by job and the phone count counts topics): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-16 (History: smaller type per line, the filter moved to the Feed header's right end): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-16 (Feed contract round 5: a seen quiet card leaves for History at the day change, a shipped release card): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-17 (draft card Send, pc-2008 round 3): the contract this spec asserts still holds.
// Rechecked 2026-12-17: touch sizing now needs (pointer: coarse) too, and this spec's contract still holds.

// Reviewed 2026-12-17 (the tiny yes/no card lost its inline reply field, Reply plus the bottom box answers it; chat-dashboard.ts and feed-card.ts gained an answer callback): the contract this spec asserts still holds, run after it.
// Reviewed when a draft card gained its Draft and Note tabs (docs/design/feed-draft-one-card-tabs/): the contract asserted here still holds.
// Reviewed 2026-12-21 (a report that lists a move for Joe is an amber only-you card, plainOf keeps a section label's colon, a page thumbnail fixture): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-25 (never-blank loading states: Feed skeleton while loading, boot splash): 510/510 passed against the change.
// Reviewed 2026-12-26 (the Feed's Context fold reads a /compact as one quiet line with its hand-over behind a click and drops command stdout lines; contextLineOf added beside normalizeUserMessageText): the contract this spec asserts still holds, run green (auq-reply-slide's phone-page test is red on HEAD too).
// Reviewed 2026-12-26 (Jarvis home R5b: project faces on the Jarvis chat's Feed cards, a four-card Feed skeleton, Jarvis's own message box text): passes unchanged.
// Reviewed 2026-12-28 (going into a project from Jarvis, its Open, menu, phone line or Feed face, shows its dashboard page instead of one of its chats): nothing this spec asserts changed.
// Reviewed 2026-12-30 (the Jarvis Feed's question cards carry their options as answer buttons, askPickHtml and TinySource.answerPick): what this spec asserts is unchanged, run after the change (jarvis-screen's desktop Feed-order case is red on pristine HEAD too).
// Reviewed 2026-12-31 (another project's permission and secret cards on the Jarvis Feed answer in place: AskPick kind permission or secret, a masked secret field, feed-yesno.css strip rules): what this spec asserts is unchanged, run after the change; failures that remain here (feed-blockers:288, feed-faces phone :208) reproduce on pristine HEAD.
