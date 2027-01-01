// Reviewed 2026-12-30 (the Jarvis preview panel and Feed rows list and open every project's pages (preview-panel-selection.ts, shared-mockup-scope.ts, feed-html.ts)): contract unchanged, not re-run: the change only widens the Jarvis chat's preview list.
// Reviewed 2026-12-26 (no small icon on an avatar corner: the header, head and sub-row badges are gone, and an unnamed chat's header is its project alone): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-23 (Todos tile in the phone chat sheet carries the open todo count): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-08 (Recap & dismiss puts merged cards into the Feed, no pop-up): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-08 (one account tag on a group main chat, no GROUP word pill): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-08 (a group's chat head has no corner badge): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-08 (a repo group's face is its home repo's icon, the stack icon without one): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-07 (the Backlog is switched off, shared/backlog-switch.ts): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-07 (a question card can carry the chat's reply as a first slide, and the Feed keeps it dismissed): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-07 (the phone's Hidden chats and New chat stand under the stack behind a divider, and the bottom bar is navigation): nothing this spec asserts changed, run after it and passing.
// Reviewed 2026-12-07 (a question card that focuses its own option as it renders no longer pulls the pages onto Chat): the question test below is the proof, it failed without the fix.
// Reviewed 2026-12-06 (a switch to main chat that waits for the chat's work to end, and the open header following it in place): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-05 (every put-away asks first, and the phone can reopen a put-away main chat): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-04 (the chat card's Chat view holds its chat's live feed with the pane, pages its own pictures, and is skipped by the dashboard's row passes): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-04 (the Plan card's chat card has a Chat view): its transcript scroller joined the page-swipe check below; the rest is unchanged and passes.
// Reviewed 2026-12-04 (the phone latest-message card and its folded head stack, review fixes included): what this spec asserts is unchanged, and it passes.
// asserts: src/views/sessions/chat-dashboard/phone-pages.ts, src/views/sessions/chat-dashboard/phone-pages.css, src/views/sessions/chat-dashboard/chat-dashboard.ts, src/views/sessions/more-sheet/more-sheet.ts, src/views/sessions/fab-dial.ts, src/views/sessions/session-header.ts
// Reviewed 2026-12-04 (the phone draws a main chat as three swipe pages under a name-and-menu header): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-04 (the phone pages tidy up after a pane rebuild and keep focus and pinned cards in place): what this spec asserts is unchanged.
// asserts: src/views/sessions/chat-dashboard/picks-card.ts, src/views/sessions/chat-dashboard/test-progress-card.ts
import { test, expect, type Page } from "@playwright/test";
import { capture, mountViewPhone, SESSIONS_BASE_INVOKE, sessionInstance, openChat } from "./harness";

// A main chat on the phone (docs/design/phone-dashboard/): a header that is the
// name and the menu, three swipe pages under tabs (Dashboard, Feed, Progress), and one message
// box under both, with a collapsed question bar standing on it. The chat is a sheet
// that the status icon in the message box opens, and Android Back closes.
// asserts: src/views/sessions/chat-dashboard/chat-sheet.ts, src/views/sessions/chat-dashboard/chat-sheet.css, src/views/sessions/chat-dashboard/chat-sheet-gate.ts, src/views/sessions/chat-dashboard/status-icon.ts, src/views/sessions/chat-dashboard/status-icon.css

const MAIN = sessionInstance({ session_id: "main", name: "Conductor", pid: 201, cwd: "C:/Projects/conductor", project_id: "p-cc" });
const PLAIN = sessionInstance({ session_id: "plain", name: "Fix the footer", pid: 202, cwd: "C:/Projects/conductor", project_id: "p-cc" });
const SUB = sessionInstance({ session_id: "sub-1", name: "Footer sub", pid: 203, cwd: "C:/Projects/conductor", project_id: "p-cc", subchat_of: "main", busy: true });
const SESSIONS = [MAIN, PLAIN, SUB];

let n = 0;
const tool = (tool_name: string, input: Record<string, unknown>, id = `t${++n}`) => [
  { type: "tool_use", tool_name, input, id, timestamp: 0, parent_tool_use_id: null },
  { type: "tool_result", tool_use_id: id, output: { type: "text", text: "{\"ok\":true}" }, is_error: false, timestamp: 0 },
];
const user = (text: string) => ({ type: "user_message", content: [{ type: "text", text }], timestamp: 0 });
const SEND = "mcp__cc_conductor__send_message";
const HISTORY = [
  user("can the phone show the dashboard?"),
  ...tool(SEND, { kind: "answer", verdict: "Yes", tone: "good", text: "As three swipe pages." }),
  user("do it, and tell me what you need"),
  ...tool("mcp__cc_conductor__write_plan", { steps: [{ text: "Build the pages", status: "active" }, { text: "Check on a phone", status: "pending" }] }),
  ...tool(SEND, { kind: "blocker", verdict: "Needs a pairing code", tone: "bad", text: "The test phone is not paired yet." }),
];

const INVOKE = {
  ...SESSIONS_BASE_INVOKE,
  list_instances: SESSIONS, get_active_sessions: SESSIONS,
  list_subchats_on: ["main"],
  get_project_icon: null,
  get_project_tech: null,
  load_history_page: { events: HISTORY, oldest_seq: 0, newest_seq: HISTORY.length, has_more: false },
};

test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 800 } });

async function open(page: Page, id: string, extra: Record<string, unknown> = {}): Promise<void> {
  await mountViewPhone(page, { view: "sessions", invoke: { ...INVOKE, ...extra } });
  await openChat(page, id);
  await page.locator("#session-pane .session-composer").waitFor();
}

const pane = (page: Page) => page.locator("#session-pane");
// The Dashboard page is the first of three (Joe, 2026-12-31), so this spec counts from Feed: 0 is Feed, 1 is Progress.
const tab = (page: Page, i: number) => pane(page).locator(`.cdp-tab[data-key="${["feed", "progress"][i]}"]`);
const scrolledTo = (page: Page) => pane(page).locator(".cdp-scroller").evaluate((el) => Math.round((el.scrollLeft / el.clientWidth - 1) * 100) / 100);

// Listed as pending by the daemon, as a real open question is: a card the list
// does not hold is cleared by the next poll.
const PENDING = [{
  id: "q1", event: "question-requested", durable: false,
  payload: { id: "q1", session_id: "main", questions: [{ question: "Which phone should the pass run on?", options: [{ label: "Redmi" }, { label: "Z Flip4" }] }] },
}];

test.describe("view-harness / the phone's main chat dashboard", () => {
  test("opens on Feed between Dashboard and Progress, with the Feed there and the plan on Progress, and there is no Chat tab", async ({ page }) => {
    await open(page, "main");
    await expect(pane(page).locator(".cdp-tab")).toHaveCount(3);
    await expect(pane(page).locator(".cdp-tab")).toHaveText([/^Dashboard/, /^Feed/, /^Progress/]);
    // Nothing is on a project's Dashboard yet, and it says so.
    await expect(pane(page).locator('.cdp-page[data-key="dashboard"] .cdp-empty')).toHaveText("Nothing here yet.");
    await expect(tab(page, 0)).toHaveAttribute("aria-selected", "true");
    await expect(pane(page).locator(".cdash-left .fd-row")).toHaveCount(2);
    await expect.poll(() => scrolledTo(page)).toBe(0);
    await expect(pane(page).locator(".cdash-left .fd-row").first()).toBeInViewport();
    // Only the blocker waits on Joe; the answer does not count. One sub works.
    await expect(tab(page, 0).locator(".cdp-count")).toHaveText("1");
    await expect(tab(page, 1).locator(".cdp-count")).toHaveText("1");
    await capture(page, "phone-dashboard-needs-you");

    await tab(page, 1).tap();
    await expect.poll(() => scrolledTo(page)).toBe(1);
    await expect(pane(page).locator(".cdash-right .cdash-plan")).toBeInViewport();
    await capture(page, "phone-dashboard-progress");

    // The message box is under both pages, and sending from one stays on it.
    const box = pane(page).locator(".session-composer textarea");
    await expect(box).toBeInViewport();
    await box.fill("go ahead");
    await pane(page).locator(".session-composer .composer-send").first().tap();
    await expect(pane(page).locator(".cs-panel .session-messages")).toContainText("go ahead");
    await page.waitForTimeout(500); // long enough for a smooth page scroll to have moved
    await expect.poll(() => scrolledTo(page)).toBe(1);
    await expect(box).toBeInViewport();
    // No floating button: the sheet behind the header's menu holds the panels.
    await expect(pane(page).locator(".fab-dial-fab")).toHaveCount(0);
  });

  test("the icon in the message box opens the chat as a sheet over the pages, and Back, the icon and the scrim close it", async ({ page }) => {
    await open(page, "main");
    await tab(page, 1).tap();
    await expect.poll(() => scrolledTo(page)).toBe(1);
    const icon = pane(page).locator(".composer-shell .cs-ib");
    const dock = pane(page).locator(".cs-dock");
    const messages = pane(page).locator(".cs-panel .session-messages");
    const goBack = () => page.evaluate(() => (window as unknown as { __ccHandleBack: () => boolean }).__ccHandleBack());

    // The chat is not on screen until the icon opens it, and the finger can reach the icon.
    await expect(messages).not.toBeInViewport();
    const hit = await icon.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const probe = (x: number, y: number) => document.elementFromPoint(x, y)?.closest(".cs-ib") === el;
      // 44px target: a press 9px outside the drawn 24px badge still lands on the button.
      return [r.width, probe(r.left - 9, r.top + r.height / 2), probe(r.right + 9, r.top + r.height / 2), probe(r.left + r.width / 2, r.top - 9)];
    });
    expect(hit).toEqual([24, true, true, true]);
    // Empty box: the badge sits inside the field, centred on it, with the placeholder after it (it lifts onto the top edge once typed, composer-status-badge spec).
    const seat = await page.evaluate(() => {
      const box = (sel: string) => document.querySelector(sel)!.getBoundingClientRect();
      const field = box("#session-pane .composer-shell .composer-input-wrap");
      const ic = box("#session-pane .composer-shell .cs-ib");
      const ta = document.querySelector("#session-pane .composer-shell .composer-textarea") as HTMLElement;
      const textLeft = ta.getBoundingClientRect().left + parseFloat(getComputedStyle(ta).paddingLeft);
      return { left: ic.left - field.left, vertical: (ic.top + ic.height / 2) - (field.top + field.height / 2), textInset: textLeft - field.left };
    });
    expect(seat.left).toBeGreaterThanOrEqual(6);
    expect(Math.abs(seat.vertical)).toBeLessThanOrEqual(0.5);
    expect(seat.textInset).toBe(36);
    await capture(page, "phone-chat-sheet-closed");

    await icon.tap();
    await expect(dock).toHaveAttribute("data-open", "");
    await expect(icon).toHaveAttribute("aria-expanded", "true");
    await expect(messages).toBeInViewport();
    await expect(messages).toContainText("can the phone show the dashboard?");
    await expect(messages).toContainText("The test phone is not paired yet.");
    // Full height: from just under the header down to the message box, over the tabs and both pages.
    const sheet = (await pane(page).locator(".cs-panel").boundingBox())!;
    const tabs = (await pane(page).locator(".cdp-tabs").boundingBox())!;
    const row = (await pane(page).locator(".composer-shell .composer-row").boundingBox())!;
    expect(sheet.y).toBeLessThanOrEqual(tabs.y + 12);
    expect(Math.abs(sheet.y + sheet.height - row.y)).toBeLessThanOrEqual(2);
    expect(Math.abs(sheet.x - row.x)).toBeLessThanOrEqual(2);
    expect(Math.abs(sheet.x + sheet.width - (row.x + row.width))).toBeLessThanOrEqual(2);
    await page.waitForTimeout(450); // the reveal, for the picture
    await capture(page, "phone-chat-sheet-open");

    await goBack();
    await expect(dock).not.toHaveAttribute("data-open", "");
    await expect(icon).toHaveAttribute("aria-expanded", "false");
    // The pages are as they were, and the chat is still open under the sheet.
    await expect.poll(() => scrolledTo(page)).toBe(1);
    await expect(pane(page).locator(".session-composer")).toHaveCount(1);
    await expect(page.locator(".view-sessions")).toHaveAttribute("data-mobile-pane", "chat");

    // The icon turns to its chevron and shuts it again; a tap on the scrim above the sheet does too.
    await icon.tap();
    await expect(dock).toHaveAttribute("data-open", "");
    await icon.tap();
    await expect(dock).not.toHaveAttribute("data-open", "");
    await icon.tap();
    await expect(dock).toHaveAttribute("data-open", "");
    await pane(page).locator(".cs-scrim").tap({ position: { x: 100, y: 3 } });
    await expect(dock).not.toHaveAttribute("data-open", "");
  });

  test("a message sent while the sheet is open lands in it, and the sheet keeps the newest message in view", async ({ page }) => {
    await open(page, "main");
    await pane(page).locator(".composer-shell .cs-ib").tap();
    const messages = pane(page).locator(".cs-panel .session-messages");
    await expect(messages).toBeInViewport();
    const box = pane(page).locator(".session-composer textarea");
    await box.fill("ship it");
    await pane(page).locator(".session-composer .composer-send").first().tap();
    await expect(messages).toContainText("ship it");
    const atBottom = () => messages.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight < 40);
    await expect.poll(atBottom).toBe(true);
    await capture(page, "phone-chat-sheet-sent");
  });

  test("Back closes the chat's menu and leaves the chat open", async ({ page }) => {
    await open(page, "main");
    await page.locator("#viewMoreBtn").tap();
    await expect(page.locator('.msheet[data-state="open"]')).toBeVisible();
    await page.evaluate(() => (window as unknown as { __ccHandleBack: () => boolean }).__ccHandleBack());
    await expect(page.locator(".msheet")).toHaveCount(0);
    await expect(pane(page).locator(".session-composer")).toHaveCount(1);
    await expect(page.locator(".view-sessions")).toHaveAttribute("data-mobile-pane", "chat");
  });

  test("a swipe's scroll position moves the selected tab", async ({ page }) => {
    await open(page, "main");
    await expect.poll(() => scrolledTo(page)).toBe(0);
    await pane(page).locator(".cdp-scroller").evaluate((el) => { el.scrollLeft = el.clientWidth * 2; });
    await expect(tab(page, 1)).toHaveAttribute("aria-selected", "true");
  });

  test("a finger swipe that starts on the Progress page turns back to Needs you, and no scroller inside a page swallows it", async ({ page }) => {
    await open(page, "main");
    await tab(page, 1).tap();
    await expect.poll(() => scrolledTo(page)).toBe(1);
    const box = (await pane(page).locator(".cdp-scroller").boundingBox())!;
    // Real touch events: setting scrollLeft skips the overscroll chaining a finger goes
    // through, and CDP's synthesizeScrollGesture scrolls nothing in this headless page.
    const cdp = await page.context().newCDPSession(page);
    const from = Math.round(box.x + box.width * 0.15);
    const y = Math.round(box.y + box.height / 2);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: from, y }] });
    for (let i = 1; i <= 12; i++) {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: from + Math.round(i * box.width * 0.058), y }] });
      await page.waitForTimeout(16);
    }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect.poll(() => scrolledTo(page)).toBe(0);
    // The card lists that scroll on their own, which a seeded chat does not always draw.
    const chained = await pane(page).locator(".cdp-dash .cdp-col .cdash-col").first().evaluate((col) =>
      ["cdash-llist", "pf-msgs"].map((name) => {
        const list = col.appendChild(document.createElement("div"));
        list.className = name;
        const x = getComputedStyle(list).overscrollBehaviorX;
        list.remove();
        return x;
      }));
    expect(chained).toEqual(["auto", "auto"]);
  });

  test("the header is the project's name and the menu, whose sheet holds history", async ({ page }) => {
    await open(page, "main");
    const header = pane(page).locator(".session-header");
    await expect(header.locator(".meta-proj")).toHaveText("conductor");
    await expect(header.locator(".meta-cfg")).toBeHidden();
    await expect(header.locator(".session-header-avatar-wrap")).toBeHidden();
    await expect(header.locator(".sub-count-btn")).toBeHidden();
    expect((await header.boundingBox())!.height).toBeLessThanOrEqual(58);
    const more = header.locator("#viewMoreBtn");
    const box = (await more.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
    await expect(pane(page).locator(".session-statusbar")).toBeHidden();

    await more.tap();
    await page.locator('.msheet [data-tile="history"]').tap();
    await expect(page.locator(".msheet")).toHaveCount(0);
    await expect(page.getByRole("dialog").first()).toBeVisible();
    await page.waitForTimeout(600); // the dialog's own fade-in, for the picture
    await capture(page, "phone-dashboard-history");
  });

  test("a question opens full screen from any page, and closed it is a bar on every page", async ({ page }) => {
    await open(page, "main", { list_pending_prompts: PENDING });
    await expect.poll(() => scrolledTo(page)).toBe(0);
    const card = page.locator("#prompt-card-host .prompt-card");
    await expect(card).toBeVisible();
    const full = (await card.boundingBox())!;
    const area = (await pane(page).boundingBox())!;
    expect(full.height).toBeGreaterThanOrEqual(area.height - 2);
    expect(Math.round(full.x)).toBe(Math.round(area.x));
    await capture(page, "phone-dashboard-question-card");

    await page.locator('#prompt-card-host [data-act="minimize"]').tap();
    const bar = page.locator("#prompt-card-host .prompt-collapsed");
    await expect(bar).toBeInViewport();
    const composer = pane(page).locator(".session-composer");
    // How far the bar stands above the message box under the pages; below zero would cover it.
    const gap = async () => {
      const b = (await bar.boundingBox())!;
      return Math.round((await composer.boundingBox())!.y - (b.y + b.height));
    };
    await expect.poll(gap).toBeGreaterThanOrEqual(-1);
    await expect.poll(gap).toBeLessThanOrEqual(10);
    await capture(page, "phone-dashboard-question-bar");

    await tab(page, 1).tap();
    await expect.poll(() => scrolledTo(page)).toBe(1);
    await expect(bar).toBeInViewport();
    await expect.poll(gap).toBeLessThanOrEqual(10);

    await tab(page, 0).tap();
    await expect.poll(() => scrolledTo(page)).toBe(0);
    await bar.tap();
    await expect(page.locator("#prompt-card-host .prompt-card")).toBeVisible();
  });

  test("the chat sheet will not open over a question card", async ({ page }) => {
    await open(page, "main", { list_pending_prompts: PENDING });
    const dock = pane(page).locator(".cs-dock");
    // The question is up full screen: the icon is under it, and nothing opens behind it.
    await expect(page.locator("#prompt-card-host .prompt-card")).toBeVisible();
    await page.evaluate(() => document.querySelector<HTMLElement>(".composer-shell .cs-ib")!.click());
    await expect(dock).not.toHaveAttribute("data-open", "");
  });

  test("Autopilot picks join Needs you and its count, and a test run draws on Progress", async ({ page }) => {
    const picks = [{
      id: "P1", date: "2026-12-04T01:00:00+01:00", who: "Footer", sub: "sub-1",
      question: "Which header colour?", options: ["Teal", "Navy"], pick: "Teal",
      reason: "It matches the logo.", landed: "src/header.css", status: "unreviewed", instead: null, corrected_note: null,
    }];
    await open(page, "main", { picks_state: { owner: "main", picks } });
    await expect(pane(page).locator(".cdash-left .cdash-picks .pk-item")).toHaveCount(1);
    // The blocker and the unreviewed pick.
    await expect(tab(page, 0).locator(".cdp-count")).toHaveText("2");
    // The phone hears a run off its global stream. The harness closes that socket,
    // so this takes over from the next redial and pushes the daemon's own frame.
    const frame = JSON.stringify({ method: "test_progress", params: {
      session_id: "main",
      runs: [{ runner: "vitest", passed: 40, failed: 0, total: 100, failing: [], failing_more: 0, state: "running", at_ms: 1 }],
    } });
    await page.routeWebSocket(/\/api\/global\/stream/, (ws) => { ws.send(frame); });
    await tab(page, 1).tap();
    await expect.poll(() => scrolledTo(page)).toBe(1);
    const row = pane(page).locator('.cdash-right .cdash-tests .tp-run[data-tp="vitest"]');
    await expect(row.locator(".tp-pass")).toHaveText("40 passed", { timeout: 15_000 });
    await expect(row).toBeInViewport();
    await capture(page, "phone-dashboard-progress-tests");
    await tab(page, 0).tap();
    await pane(page).locator(".cdash-picks").scrollIntoViewIfNeeded();
    await expect(pane(page).locator(".cdash-picks .pk-item")).toBeInViewport();
    await capture(page, "phone-dashboard-picks");
  });

  test("a chat that is not a main chat keeps Messages and its header", async ({ page }) => {
    await open(page, "plain");
    await expect(pane(page).locator(".cdp-tabs")).toHaveCount(0);
    await expect(pane(page).locator(".session-messages")).toBeVisible();
  });
});
// Reviewed 2026-12-11 (the chat sheet status icon, behind the off-by-default chatSheet setting; the status line text moved into shared/chat/status-line.ts): nothing this spec asserts changed, and it passes.

// Reviewed 2026-12-11 (chat sheet round 2: the sheet and its icon open face leave this spec's contract unchanged)

// Reviewed 2026-12-11 (chat sheet round 3: the status line moves into the open sheet; assertions here unchanged)
// Reviewed 2026-12-11 (the sheet's transcript draws Started sub rows, sub-rows.ts): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-11: round 5 sub split touched chat-dashboard.ts, chat-sheet.* and sub-rows.ts; this spec's contract is unchanged.
// Reviewed 2026-12-11: the sub pane gained a step line; assertions unchanged.
// Reviewed 2026-12-11 (round 7: the chat sheet is on for every desktop chat, no setting, the 0.2.171 What's new entry): what this spec asserts is unchanged, and it passes.

// Reviewed 2026-12-11 (the phone draws no latest-message strip, and its Settings row is gone): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-12 (topic cards round 10, Drafts panel removed): the contract this spec asserts still holds.
// Reviewed 2026-12-12 (topic cards round 12, tiny yes/no): the contract this spec asserts still holds.
// Reviewed 2026-12-14 (round 13 reminders): the contract still holds; run green with the reminder card added.
// Re-run 2026-12-15 after the pc-1987 Feed fixes (rail close, marks revert, head signature, picks clamp): passes.
// Reviewed 2026-12-15: Feed gate without a timer, History pages of ten; this spec ran green or is red on HEAD.
// Reviewed 2026-12-15 (visual-review fixes: press class, edge fade on a swiped card, phone pane clip): the contract this spec asserts still holds.

// Reviewed 2026-12-15 (draft card Ask again: a bar button and a menu item): the contract this spec asserts still holds; run green, except the swipe and rodge-hold specs, which are red on pristine HEAD too.

// Reviewed 2026-12-15 (sub hover card gains job type and model words, Feed sub icons hover too): what this spec asserts is unchanged, run after it and passing.

// Reviewed 2026-12-16 (status icon hover lights the circle, the tip is two fixed rows, snapshot gained fields): the contract this spec asserts still holds; run green.

// Reviewed 2026-12-16 (Settings Feed page: the dashboard reads feed_kinds with its settings, a new Feed settings row and a phone set_feed_kind method): nothing this spec asserts changed, run after it and passing.

// Reviewed 2026-12-17 (the tiny yes/no card lost its inline reply field, Reply plus the bottom box answers it; chat-dashboard.ts and feed-card.ts gained an answer callback): the contract this spec asserts still holds, run after it.

// Reviewed 2026-12-17 (Plan card look round: one list, no tabs or header, queued lines keep their time column; the Plan card scene states in visual-review-scenes.ts): nothing this spec asserts changed, run after it and passing.
// Reviewed 2026-12-18 (a sub's Plan card line now comes from its row's plan_line): what this spec asserts is unchanged; run after the change, passing except the cases that already fail on HEAD (queued-section cases of sub-states and chat-dashboard-subs).

// Reviewed 2026-12-18 (a Plan card line opens its sub as a float window or one box under the line, Settings > Chat defaults > Open a sub as; the list is 324px): what this spec asserts is unchanged; run alone after the change, passing.
// Reviewed against the queued sub's box (plan under Steps, first message under Chat, Starts after foot): this spec's contract is unchanged.
// Reviewed 2026-12-18 (the header's project face fills its own icon after a repaint): what this spec asserts is unchanged.
// Reviewed 2026-12-21 (Feed kind icons: a card's mark carries a rich tip, a finish that only lists work left is a History note, Stop showing cards like this in the card menu): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-23 (Google provider mark on the model chip and phone header, provider-marked slash rows): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-23 (a missed question lapses after a week and a day-old line has a Dismiss): what this spec asserts is unchanged, run after it and passing.
// reviewed for the Jarvis screen zones (S4): the contract asserted here is unchanged
// Round C3 (Codex UI): the provider split of harness accounts was re-run against this spec, contract unchanged.
// Reviewed 2026-12-25 (never-blank loading states: Feed skeleton while loading, boot splash): 510/510 passed against the change.
// Reviewed 2026-12-26 (chat-dashboard.ts passes busy as unknown when the pane has no status line, which keeps the Feed's old end-of-turn reading; with a line, a turn with no report_turn_status ends at the next Joe message or wake or when idle): this spec's contract holds.
// Reviewed 2026-12-26 (the working light turns with transform only in a .cs-light child, and a hidden page pauses every animation): what this spec asserts is unchanged, run after it; a red here is also red or flaky on pristine HEAD.
// Reviewed 2026-12-26 (Jarvis home R5a: every project's asks are Feed cards on the Jarvis chat only, sorted above the news; its Needs you, tiles and Plan card are gone): nothing this spec asserts changed for a chat that is not Jarvis.
// Reviewed 2026-12-26 (Jarvis home R5b: project faces on the Jarvis chat's Feed cards, a four-card Feed skeleton, Jarvis's own message box text): passes unchanged.
// Reviewed 2026-12-27 for round R3b (one back arrow a level up, Jarvis's header reads Jarvis alone, header and chips on the grid's edge): passes unchanged.
// Reviewed 2026-12-27 (Jarvis home R6: a Usage card above Projects on desktop Jarvis, the phone's header dial row moved into Jarvis's header, one shared usage source): passes unchanged.
// Reviewed 2026-12-28 (going into a project from Jarvis, its Open, menu, phone line or Feed face, shows its dashboard page instead of one of its chats): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-28 (the Jarvis chat's desktop dashboard is parked, not disposed, while another chat or a project page is open, and its transcript is pinned in the pane cache; any other chat's dashboard still goes with its pane): what this spec asserts is unchanged, run after it and passing (or red on pristine HEAD too).
// Reviewed 2026-12-28 (the phone sheet leads with Settings and fits the chat kind: Jarvis drops its project rows and Todos): the History tile this spec taps is unchanged, run after it and passing.
// Reviewed 2026-12-29 (a project's page is Jarvis's dashboard scoped to the project, project-page.ts): what this spec asserts is unchanged, run after the change; failures that remain here reproduce without it.
// Reviewed 2026-12-29 (the phone Jarvis dashboard is kept while a project page has the pane, phone-pages.ts park/adopt): what this spec asserts is unchanged, run after the change.

// Reviewed 2026-12-30 (a sub's back control is the arrow and its project's face in one pill, subchat-view.ts): what this spec asserts is unchanged, run after the change and passing.
// Reviewed 2026-12-30 (pc-2095: Jarvis's phone header gets a mic in its lead slot only where the Android voice bridge exists; phone-nav's recorder paint moved to a shared helper): nothing this spec asserts changed (fixtures reviewed, not run: another chat held the Playwright lock).
// Reviewed 2026-12-30 (a draft a Jarvis sub wrote in another project reaches the Jarvis Feed, and a sub's turnless finish joins its draft as one card; dashboard-feed.ts joinSub, jarvis-feed.ts jarvisAskCandidates): what this spec asserts is unchanged, run after the change and passing.
// Reviewed 2026-12-30 (chat-dashboard.ts split into drafts-source, dashboard-nav, feed-reply-composer and dashboard-chat-info, pc-1986): what this spec asserts is unchanged, run after the change and passing (a timing flake in a rerun passed).
// Reviewed 2026-12-30 (the project page's right column gains a Todos chart card, todos zone + ProjectStatsSource): what this spec asserts is unchanged, run after the change; failures that remain here reproduce on HEAD without it.
// Reviewed 2026-12-30 (a project page's Previews card, `previews` zone in dashboard-model.ts and dashboard-zones.ts, a Settings switch in chat-defaults.ts): nothing this spec asserts changed; the zone draws only on a project's page; ran after the change, and failures that remain here (feed-blockers, chat-dashboard, jarvis-screen, jarvis-feed-faces phone) reproduce on pristine HEAD.
// Reviewed 2026-12-30 (the project page's Chat-made cards zone, chat-dashboard/custom-cards-card.ts, and dash-cards.ts/paging.ts taking a narrower ctx): what this spec asserts is unchanged, run after the change; the zone draws only on a project's page, which this spec does not open. Failures that remain here (status-single held-count, feed-blockers, jarvis-screen, feed-faces) are on cards this change does not touch.
