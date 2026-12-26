// Reviewed 2026-12-26 (no small icon on an avatar corner: the header, head and sub-row badges are gone, and an unnamed chat's header is its project alone): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-11 (the phone draws no latest-message strip or earlier-messages list): the strip tests are replaced by one asserting its absence; the head-stack tests are unchanged except the fan-close tap no longer aims at the strip.
// Reviewed 2026-12-11 (the phone's bottom bar is one global navigation bar on the top-level screens only, and the phone has no burger menu): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-08 (chats by project: the shutdown pill splits into two buttons, the phone header gains a list button, the sidebar announces each render): nothing this spec asserts changed, run after it and passing.
// Reviewed 2026-12-08 (a group's chat head has no corner badge): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-08 (a repo group's face is its home repo's icon, the stack icon without one): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-07 (the phone's Hidden chats and New chat stand under the stack behind a divider, and the bottom bar is navigation): nothing this spec asserts changed, run after it and passing.
// Reviewed 2026-12-06 (a switch to main chat that waits for the chat's work to end, and the open header following it in place): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-06 (the phone chat's controls: one bottom sheet, no FAB, the chat heads' buttons in a bottom bar, the desktop model chip in the statusline): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-05 (the phone's lone head in the header wears no ring at rest, and Back closes the chat's menu): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-05 (a hidden sub's background flush now asks the PC what it already sent before sending): nothing this spec asserts changed, run after it and passing.
// Reviewed 2026-12-05 (every put-away asks first, and the phone can reopen a put-away main chat): what this spec asserts is unchanged, run after it and passing.
// asserts: src/views/sessions/chat-dashboard/phone-pages.ts, src/views/sessions/chat-dashboard/chat-dashboard.ts, src/views/sessions/chat-heads.ts, src/views/sessions/chat-heads.css, src/views/sessions/chat-heads-drag.ts, src/views/sessions/sessions-dom-wiring.ts, src/views/sessions/sidebar.ts
import { test, expect, type Page } from "@playwright/test";
import { capture, mountViewPhone, SESSIONS_BASE_INVOKE, sessionInstance } from "./harness";

// The phone's main chat (two pages now), steps 4 and 5 (docs/design/phone-dashboard/): the
// absence of a latest-message strip on the two column pages, and a head stack
// folded down to the open chat's head.

const chat = (id: string, name: string, pid: number, extra: Record<string, unknown> = {}) =>
  sessionInstance({ session_id: id, name, pid, cwd: "C:/Projects/conductor", project_id: "p-cc", awaiting: "done", ...extra });
const SESSIONS = [chat("main", "Conductor", 201), chat("b", "Fix the footer", 202), chat("c", "Release notes", 203)];

const user = (text: string) => ({ type: "user_message", content: [{ type: "text", text }], timestamp: 1_764_800_000_000 });
const LONG = "do it, and tell me what you need from me before the pass starts: which phone to use, whether the Wi-Fi can go off for the test, and who reads the pairing code back to you afterwards";
const blocker = [
  { type: "tool_use", tool_name: "mcp__cc_conductor__send_message", input: { kind: "blocker", verdict: "Needs a pairing code", tone: "bad", text: "The test phone is not paired yet." }, id: "t1", timestamp: 0, parent_tool_use_id: null },
  { type: "tool_result", tool_use_id: "t1", output: { type: "text", text: "{\"ok\":true}" }, is_error: false, timestamp: 0 },
];
const HISTORY = [user("can the phone show the dashboard?"), user(LONG), ...blocker];

const INVOKE = {
  ...SESSIONS_BASE_INVOKE,
  list_instances: SESSIONS, get_active_sessions: SESSIONS,
  list_subchats_on: ["main"],
  list_session_characters: {},
  get_project_icon: null,
  get_project_tech: null,
  load_history_page: { events: HISTORY, oldest_seq: 0, newest_seq: HISTORY.length, has_more: false },
};

test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 800 } });

const pane = (page: Page) => page.locator("#session-pane");
const head = (page: Page, id: string) => page.locator(`#sessions-list li[data-session-id="${id}"]:not(.row-exiting)`);
const heads = (page: Page) => page.locator("#sessions-list li.chat-head:not(.row-exiting)");
const fanHead = (page: Page) => page.locator("#sessions-list li[data-heads-fan]:not(.row-exiting)");
const settled = (page: Page) => expect(page.locator("#sessions-list li:is(.row-entering, .row-exiting)")).toHaveCount(0);
const back = (page: Page) => page.evaluate(() => {
  const ev = new CustomEvent("chat-heads-back", { detail: { handled: false } });
  document.dispatchEvent(ev);
  return ev.detail.handled;
});

async function open(page: Page, extra: Record<string, unknown> = {}): Promise<void> {
  await mountViewPhone(page, { view: "sessions", invoke: { ...INVOKE, ...extra } });
  await head(page, "main").first().tap();
  await pane(page).locator(".cdp-tabs").waitFor();
  await pane(page).locator(".cdash-left > *").first().waitFor();
  await settled(page);
}

test.describe("view-harness / the phone has no latest-message strip", () => {
  test("neither column page draws the strip or its earlier-messages list, and nothing is left in their place", async ({ page }) => {
    await open(page);
    // Joe's message is in the history, so a strip would have had something to show.
    await expect(pane(page).locator(".cdash-strip-msg, .cdash-strip-hist, .cdash-pop")).toHaveCount(0);
    for (const i of [0, 1]) {
      const col = pane(page).locator(`.cdp-col[data-page="${i}"]`);
      await expect(col.locator(".cdash-strip")).toHaveCount(0);
      // The page's first child is the column itself, so no empty band sits above the cards.
      expect(await col.evaluate((el) => (el.firstElementChild as HTMLElement).classList.contains("cdash-col"))).toBe(true);
    }
    // The strip element the dashboard keeps for the desktop never takes room on the phone.
    await expect(pane(page).locator(".cdash > .cdash-strip")).toBeHidden();
    const dash = (await pane(page).locator(".cdp-dash").boundingBox())!;
    const first = (await pane(page).locator(".cdash-left > *").first().boundingBox())!;
    expect(first.y - dash.y).toBeLessThanOrEqual(24);
    await capture(page, "phone-no-strip");
  });
});

test.describe("view-harness / the phone's folded head stack", () => {
  const cardWidth = (page: Page) => pane(page).locator(".cdash-left > *").first().evaluate((el) => Math.round(el.getBoundingClientRect().width));

  test("only the open chat's head shows; a tap fans the others over the page without moving it", async ({ page }) => {
    await open(page);
    await expect(heads(page)).toHaveCount(1);
    await expect(fanHead(page)).toHaveAttribute("aria-expanded", "false");
    await expect(fanHead(page)).toHaveAttribute("data-session-id", "main");
    const closed = await cardWidth(page);
    await capture(page, "phone-heads-closed");

    await fanHead(page).tap();
    await expect(fanHead(page)).toHaveAttribute("aria-expanded", "true");
    await expect(head(page, "b")).toBeVisible();
    await expect(head(page, "c")).toBeVisible();
    await settled(page);
    expect(await cardWidth(page)).toBe(closed);
    console.log(`[phone-heads] card width ${closed}px closed and open`);
    await page.waitForTimeout(350);
    await capture(page, "phone-heads-fanned");

    // A tap beside the heads closes the fan.
    await page.touchscreen.tap(20, 700);
    await expect(heads(page)).toHaveCount(1);

    await fanHead(page).tap();
    await expect(head(page, "b")).toBeVisible();
    await fanHead(page).tap();
    await expect(heads(page)).toHaveCount(1);
  });

  test("tapping a fanned head opens that chat, with the fan folded onto its head", async ({ page }) => {
    await open(page);
    await fanHead(page).tap();
    await settled(page);
    await head(page, "b").tap();
    await expect(fanHead(page)).toHaveAttribute("data-session-id", "b");
    await expect(fanHead(page)).toHaveAttribute("aria-expanded", "false");
    await expect(heads(page)).toHaveCount(1);
    // The head that was folding the stack is an ordinary one again.
    await fanHead(page).tap();
    await settled(page);
    await expect(head(page, "main")).not.toHaveAttribute("data-heads-fan", "1");
    await expect(head(page, "main")).not.toHaveAttribute("aria-expanded", /.*/);
  });

  test("back closes an open fan; from a folded one it opens the list, and the next back leaves", async ({ page }) => {
    await open(page);
    await fanHead(page).tap();
    await expect(head(page, "b")).toBeVisible();
    expect(await back(page)).toBe(true);
    await expect(heads(page)).toHaveCount(1);
    expect(await back(page)).toBe(true);
    await expect(head(page, "b")).toBeVisible();
    expect(await back(page)).toBe(false);
  });

  test("a head tap that picks nothing new still folds the fan", async ({ page }) => {
    await open(page);
    await fanHead(page).tap();
    await settled(page);
    // A tap that no handler turns into a chat switch: the row has lost its id.
    await head(page, "b").evaluate((li) => li.removeAttribute("data-session-id"));
    await page.locator('#sessions-list li[data-row-key="s:b"]').tap();
    await expect(fanHead(page)).toHaveAttribute("aria-expanded", "false");
    await expect(heads(page)).toHaveCount(1);
  });

  test("a long press on a fanned head still shows its card, and one on the folding head does too", async ({ page }) => {
    await open(page);
    for (const id of ["main", "b"]) {
      if (id === "b") { await fanHead(page).tap(); await settled(page); }
      const at = (await head(page, id).boundingBox())!;
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: at.x + at.width / 2, y: at.y + at.height / 2 }] });
      await page.waitForTimeout(700);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await expect(page.locator(".cc-row-card")).toBeVisible();
      // The long press opened the card, not the chat or the fan.
      await expect(fanHead(page)).toHaveAttribute("aria-expanded", id === "b" ? "true" : "false");
      await page.touchscreen.tap(300, 700);
      await expect(page.locator(".cc-row-card")).toBeHidden();
    }
  });

  test("a long press that wanders off the folding head shows no card and opens no fan", async ({ page }) => {
    await open(page);
    const at = (await fanHead(page).boundingBox())!;
    const x = at.x + at.width / 2;
    const y = at.y + at.height / 2;
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    await page.waitForTimeout(700);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y + 14 }] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await page.waitForTimeout(300);
    await expect(page.locator(".cc-row-card")).toBeHidden();
    await expect(fanHead(page)).toHaveAttribute("aria-expanded", "false");
    // The next tap is an ordinary one again.
    await fanHead(page).tap();
    await expect(fanHead(page)).toHaveAttribute("aria-expanded", "true");
  });

  test("a drag among the fanned heads saves an order that keeps the folding head in its place", async ({ page }) => {
    const saved: unknown[] = [];
    await open(page, { set_chat_heads_order: null });
    page.on("request", (r) => {
      const body = r.postData();
      if (body?.includes("set_chat_heads_order")) saved.push(JSON.parse(body).params);
    });
    // Open the second chat, so the folding head's place is not the front of the stack.
    await fanHead(page).tap();
    await settled(page);
    await head(page, "b").tap();
    await expect(fanHead(page)).toHaveAttribute("data-session-id", "b");
    await fanHead(page).tap();
    await settled(page);
    await expect(fanHead(page)).toHaveAttribute("data-heads-home", "1");
    const keys = await heads(page).evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.sessionId));
    const others = keys.filter((k): k is string => !!k && k !== "b");
    expect(others).toEqual(["main", "c"]);
    const want = ["c", "b", "main"];
    const from = (await head(page, others[1]!).boundingBox())!;
    const to = (await head(page, others[0]!).boundingBox())!;
    const cdp = await page.context().newCDPSession(page);
    const touch = (type: string, y?: number) => cdp.send("Input.dispatchTouchEvent", { type: type as "touchStart", touchPoints: y === undefined ? [] : [{ x: from.x + from.width / 2, y }] });
    await touch("touchStart", from.y + from.height / 2);
    await page.waitForTimeout(550);
    for (let i = 1; i <= 8; i++) await touch("touchMove", from.y + from.height / 2 - ((from.y - to.y + 14) * i) / 8);
    await page.waitForTimeout(200);
    await touch("touchEnd");
    await expect.poll(() => saved.length).toBeGreaterThan(0);
    expect((saved.at(-1) as { order: string[] }).order).toEqual(want.map((id) => `s:${id}`));
    expect(await heads(page).first().getAttribute("data-session-id")).toBe("b");
  });
});

// Rechecked after the phone bar Chats button closed a stack with no fold (pc-1949).

// Reviewed 2026-12-12 (chats-by-project header button removed): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-12 (topic cards round 10, Drafts panel removed): the contract this spec asserts still holds.
// Reviewed 2026-12-12 (topic cards round 12, tiny yes/no): the contract this spec asserts still holds.

// Reviewed 2026-12-14 (a question for the open chat folds the phone's fanned stack): nothing this spec asserts changed, run after it and passing.
// Reviewed 2026-12-14 (round 13 reminders): the contract still holds; run green with the reminder card added.
// Re-run 2026-12-15 after the pc-1987 Feed fixes (rail close, marks revert, head signature, picks clamp): passes.
// Reviewed 2026-12-15: Feed gate without a timer, History pages of ten; this spec ran green or is red on HEAD.

// Reviewed 2026-12-15 (draft card Ask again: a bar button and a menu item): the contract this spec asserts still holds; run green, except the swipe and rodge-hold specs, which are red on pristine HEAD too.

// Reviewed 2026-12-15 (sub hover card gains job type and model words, Feed sub icons hover too): what this spec asserts is unchanged, run after it and passing.

// Reviewed 2026-12-16 (Settings Feed page: the dashboard reads feed_kinds with its settings, a new Feed settings row and a phone set_feed_kind method): nothing this spec asserts changed, run after it and passing.
// pc-2007 round 2: reviewed and rerun after the router's render-failure and late-teardown fixes; this spec's contract holds.

// Reviewed 2026-12-16 (pc-2007 round 4: the recorder is a screen of the app, the voice change hook fans out to every listener): nothing this spec asserts changed, run after it and passing.

// Reviewed 2026-12-17 (the tiny yes/no card lost its inline reply field, Reply plus the bottom box answers it; chat-dashboard.ts and feed-card.ts gained an answer callback): the contract this spec asserts still holds, run after it.

// Reviewed 2026-12-17 (Plan card look round: one list, no tabs or header, queued lines keep their time column; the Plan card scene states in visual-review-scenes.ts): nothing this spec asserts changed, run after it and passing.
// Reviewed 2026-12-18 (a sub's Plan card line now comes from its row's plan_line): what this spec asserts is unchanged; run after the change, passing except the cases that already fail on HEAD (queued-section cases of sub-states and chat-dashboard-subs).

// Reviewed 2026-12-18 (a Plan card line opens its sub as a float window or one box under the line, Settings > Chat defaults > Open a sub as; the list is 324px): what this spec asserts is unchanged; run alone after the change, passing.
// Reviewed against the queued sub's box (plan under Steps, first message under Chat, Starts after foot): this spec's contract is unchanged.
// Reviewed 2026-12-21 (Feed kind icons: a card's mark carries a rich tip, a finish that only lists work left is a History note, Stop showing cards like this in the card menu): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-23 (a missed question lapses after a week and a day-old line has a Dismiss): what this spec asserts is unchanged, run after it and passing.
// reviewed for the Jarvis screen zones (S4): the contract asserted here is unchanged
// Reviewed 2026-12-25 (never-blank loading states: Feed skeleton while loading, boot splash): 510/510 passed against the change.
// Contract re-checked 2026-12-26 after F1: background reads queue 4 at a time and the heads read drafts per shown project.
// Reviewed 2026-12-26 (chat-dashboard.ts passes busy as unknown when the pane has no status line, which keeps the Feed's old end-of-turn reading; with a line, a turn with no report_turn_status ends at the next Joe message or wake or when idle): this spec's contract holds.
// Reviewed 2026-12-26 (Jarvis home R5a: every project's asks are Feed cards on the Jarvis chat only, sorted above the news; its Needs you, tiles and Plan card are gone): nothing this spec asserts changed for a chat that is not Jarvis.
// Reviewed 2026-12-26 (phone idle reads: one pending-prompt read, phone read marks once a minute, nothing while hidden): what this spec asserts is unchanged, run after it.
