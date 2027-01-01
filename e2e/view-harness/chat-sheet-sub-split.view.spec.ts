// Reviewed 2026-12-30 (the Jarvis preview panel and Feed rows list and open every project's pages (preview-panel-selection.ts, shared-mockup-scope.ts, feed-html.ts)): contract unchanged, not re-run: the change only widens the Jarvis chat's preview list.
// asserts: src/views/sessions/chat-dashboard/sub-pane.ts, src/views/sessions/chat-dashboard/sub-pane.css, src/views/sessions/chat-dashboard/sub-split.ts, src/views/sessions/chat-dashboard/chat-sheet.ts, src/views/sessions/chat-dashboard/chat-sheet.css, src/views/sessions/chat-dashboard/sub-rows.ts, src/views/sessions/chat-dashboard/chat-dashboard.ts
import { test, expect, type Page } from "@playwright/test";
import { capture, invokeCalls, mountView, SESSIONS_BASE_INVOKE, sessionInstance, waitForPaneSettled, openChat } from "./harness";

// Round 5 of the desktop chat sheet: a click on a "Started sub" row opens that sub beside the chat, in a
// pane with its own transcript, status line and message box. Another row switches it, the X, Escape or the
// same row closes it, "Full sub" opens the sub the old way, and a narrow window never splits.

const MAIN = sessionInstance();
const work = sessionInstance({ session_id: "sub-work", pid: 202, name: "todo-pick-20", subchat_of: "s1", busy: true, awaiting: null });
const ask = sessionInstance({ session_id: "sub-ask", pid: 203, name: "needs-an-answer", subchat_of: "s1", busy: true, awaiting: "question" });
// A sub between turns takes a message at once (a working one holds it for when its turn ends).
const idle = sessionInstance({ session_id: "sub-idle", pid: 204, name: "between-turns", subchat_of: "s1", busy: false, awaiting: "done" });
const SESSIONS = [MAIN, work, ask, idle];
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
const user = (text: string, ts: number) => ({ type: "user_message", content: [{ type: "text", text }], timestamp: ts });
const MAIN_HISTORY = {
  events: [
    ...Array.from({ length: 14 }, (_, i) => user(`main filler line number ${i + 1} to make the chat scroll`, T0 + i)),
    ...spawn("todo-pick-20", "sub-work", T0 + 1000),
    ...spawn("needs-an-answer", "sub-ask", T0 + 2000),
    ...spawn("between-turns", "sub-idle", T0 + 2500),
    user("MAIN-LAST-MESSAGE", T0 + 3000),
  ],
  oldest_seq: 0, newest_seq: 100, has_more: false,
};
const subHistory = (marker: string) => ({ events: [user(marker, T0 + 10)], oldest_seq: 0, newest_seq: 10, has_more: false });

async function open(page: Page, width = 1500): Promise<void> {
  await page.setViewportSize({ width, height: 800 });
  await mountView(page, {
    view: "sessions",
    chatView: "dashboard",
    invoke: {
      ...SESSIONS_BASE_INVOKE,
      get_settings: { theme: "void", chatView: "dashboard" },
      list_instances: SESSIONS,
      get_active_sessions: SESSIONS,
      load_history_page: MAIN_HISTORY,
      get_session_drafts: { composer: null, auq: null, held: [], held_updated_at: null },
      send_message: null,
      cancel_turn: null,
    },
  });
  // Each chat's transcript carries a marker only that chat may show.
  await page.evaluate(([a, b]) => {
    const w = window as unknown as { __TAURI__: { core: { invoke: (cmd: string, args?: { sessionId?: string }) => Promise<unknown> } } };
    const orig = w.__TAURI__.core.invoke;
    w.__TAURI__.core.invoke = (cmd, args) => {
      if (cmd !== "load_history_page" || args?.sessionId === "s1") return orig(cmd, args);
      return Promise.resolve(JSON.parse(args?.sessionId === "sub-work" ? a! : b!));
    };
  }, [JSON.stringify(subHistory("WORK-ONLY-MARKER")), JSON.stringify(subHistory("ASK-ONLY-MARKER"))]);
  await openChat(page, "s1");
  await page.locator("#session-pane .session-composer").first().waitFor();
  await waitForPaneSettled(page);
  await page.locator("#session-pane .cs-ib").click();
  await expect(page.locator("#session-pane .cs-panel .submark")).toHaveCount(3);
}

const rows = (page: Page) => page.locator("#session-pane .cs-panel .submark");
const sub = (page: Page) => page.locator("#session-pane .cs-sub");
const split = (page: Page) => page.locator("#session-pane[data-sheet-split]");
const settle = (page: Page) => page.waitForTimeout(450);
const watchers = (page: Page, id: string) =>
  page.evaluate((sid) => (window as unknown as { __ccListeners: Map<string, Set<unknown>> }).__ccListeners.get(`chat-watch:${sid}`)?.size ?? 0, id);
const rect = (page: Page, sel: string) => page.locator(sel).first().evaluate((el) => {
  const r = el.getBoundingClientRect();
  return { left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom), width: Math.round(r.width) };
});

test.describe("chat sheet / the sub split", () => {
  test("a row opens the sub beside the chat: sheet narrows, header, its own transcript, status line and box", async ({ page }) => {
    await open(page);
    expect((await rect(page, "#session-pane .cdash")).width).toBeGreaterThanOrEqual(900);
    const before = await rect(page, "#session-pane .cs-panel");
    await rows(page).nth(0).click();
    await expect(split(page)).toHaveCount(1);
    await expect(sub(page)).toBeVisible();
    await settle(page);
    const main = await rect(page, "#session-pane .cs-panel");
    const pane = await rect(page, "#session-pane .cs-sub");
    expect(main.width).toBe(500);
    expect(main.left).toBeLessThan(before.left);
    expect(pane.left).toBeGreaterThanOrEqual(main.right + 9);
    expect(pane.top).toBe(main.top);
    await expect(sub(page).locator(".sbp-name")).toHaveText("todo-pick-20");
    await expect(sub(page).locator(".sbp-state")).toHaveText("· working");
    await expect(sub(page).locator(".sbp-btn")).toHaveText("Full sub");
    await expect(sub(page).locator(".pf-msgs")).toContainText("WORK-ONLY-MARKER");
    await expect(sub(page).locator(".sbp-now")).toBeVisible();
    await expect(sub(page).locator(".sbp-stop")).toBeVisible();
    await expect(sub(page).locator(".sbp-box .composer-textarea")).toBeVisible();
    await expect(rows(page).nth(0)).toHaveClass(/sel/);
    // The chat's own box narrowed with the sheet and still sits under it.
    const box = await rect(page, "#session-pane .composer-shell .composer-row");
    expect(Math.abs(box.left - main.left)).toBeLessThanOrEqual(8);
    expect(Math.abs(box.right - main.right)).toBeLessThanOrEqual(8);
    // The sub's box ends level with the chat's.
    const subBox = await rect(page, "#session-pane .cs-sub .sbp-box");
    expect(Math.abs(subBox.bottom - box.bottom)).toBeLessThanOrEqual(8);
    // The main transcript kept its newest message in view while it narrowed.
    const m = await page.locator("#session-pane .cs-panel > .session-messages").evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
    expect(m).toBeLessThan(40);
    await capture(page.locator("#session-pane"), "chat-sheet-sub-split");
  });

  test("another row switches in place (same frame node, new content); the sheet never re-slides", async ({ page }) => {
    await open(page);
    await rows(page).nth(0).click();
    await expect(sub(page).locator(".pf-msgs")).toContainText("WORK-ONLY-MARKER");
    await settle(page);
    await page.evaluate(() => {
      const el = document.querySelector("#session-pane .cs-sub")!;
      (window as unknown as { __frame: Element }).__frame = el;
      (window as unknown as { __head: Element }).__head = el.querySelector(".sbp-head")!;
    });
    const at = await rect(page, "#session-pane .cs-panel");
    await rows(page).nth(1).click();
    await expect(sub(page).locator(".sbp-name")).toHaveText("needs-an-answer");
    await expect(sub(page).locator(".pf-msgs")).toContainText("ASK-ONLY-MARKER");
    await expect(sub(page).locator(".pf-msgs")).not.toContainText("WORK-ONLY-MARKER");
    await expect(sub(page).locator(".sbp-state")).toHaveText("· asking you");
    expect(await page.evaluate(() => (window as unknown as { __frame: Element }).__frame === document.querySelector("#session-pane .cs-sub"))).toBe(true);
    expect(await page.evaluate(() => (window as unknown as { __head: Element }).__head === document.querySelector("#session-pane .cs-sub .sbp-head"))).toBe(true);
    expect(await rect(page, "#session-pane .cs-panel")).toEqual(at);
    await expect(rows(page).nth(1)).toHaveClass(/sel/);
    await expect(rows(page).nth(0)).not.toHaveClass(/sel/);
    // The first sub's feed was released, the second one's is held.
    await expect.poll(() => watchers(page, "sub-work")).toBe(0);
    expect(await watchers(page, "sub-ask")).toBe(1);
  });

  test("the X, the open row's twin and Escape (pane first, then the sheet) close it", async ({ page }) => {
    await open(page);
    const shut = async () => { await expect(split(page)).toHaveCount(0); await expect(sub(page)).toBeHidden(); };
    await rows(page).nth(0).click();
    await expect(sub(page)).toBeVisible();
    await sub(page).locator(".sbp-x").click();
    await shut();
    await expect(rows(page).nth(0)).not.toHaveClass(/sel/);
    await expect(page.locator("#session-pane[data-sheet-open]")).toHaveCount(1);

    await rows(page).nth(0).click();
    await expect(sub(page)).toBeVisible();
    await rows(page).nth(0).click();
    await shut();

    await rows(page).nth(1).click();
    await expect(sub(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await shut();
    await expect(page.locator("#session-pane[data-sheet-open]")).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(page.locator("#session-pane[data-sheet-open]")).toHaveCount(0);
  });

  test("shutting the pane hands focus back to the chat's own box, never the body or the sub's box", async ({ page }) => {
    await open(page);
    const ownBox = () => page.evaluate(() => {
      const a = document.activeElement as HTMLElement | null;
      return !!a && a.matches(".composer-textarea") && !a.closest(".cs-sub");
    });
    await rows(page).nth(2).click();
    await expect(sub(page)).toBeVisible();
    await sub(page).locator(".sbp-box .composer-textarea").focus();
    await page.keyboard.press("Escape");
    await expect(split(page)).toHaveCount(0);
    expect(await ownBox()).toBe(true);
    await rows(page).nth(0).click();
    await expect(sub(page)).toBeVisible();
    await sub(page).locator(".sbp-x").click();
    await expect(split(page)).toHaveCount(0);
    expect(await ownBox()).toBe(true);
    // The sheet is still open, and the next Escape closes it.
    await expect(page.locator("#session-pane[data-sheet-open]")).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(page.locator("#session-pane[data-sheet-open]")).toHaveCount(0);
  });

  test("closing the sheet closes the pane first; a re-open starts with no pane", async ({ page }) => {
    await open(page);
    await rows(page).nth(0).click();
    await expect(sub(page)).toBeVisible();
    await page.locator("#session-pane .cs-ib").click();
    await expect(page.locator("#session-pane[data-sheet-open]")).toHaveCount(0);
    await expect(split(page)).toHaveCount(0);
    await expect(sub(page)).toBeHidden();
    await expect.poll(() => watchers(page, "sub-work")).toBe(0);
    await page.locator("#session-pane .cs-ib").click();
    await expect(sub(page)).toBeHidden();
  });

  test("the sub's box is its own: typing never reaches the chat's box, and a send goes to the sub", async ({ page }) => {
    await open(page);
    await rows(page).nth(2).click();
    const subBox = sub(page).locator(".sbp-box .composer-textarea");
    const mainBox = page.locator("#session-pane .composer-shell > .session-composer .composer-textarea").first();
    await expect(subBox).toBeVisible();
    await mainBox.fill("draft for the main chat");
    await subBox.fill("hello sub");
    expect(await mainBox.inputValue()).toBe("draft for the main chat");
    expect(await subBox.inputValue()).toBe("hello sub");
    await expect(subBox).toHaveAttribute("placeholder", /./);
    await subBox.focus();
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await invokeCalls(page)).filter((c) => c.cmd === "send_message").length).toBe(1);
    const sent = (await invokeCalls(page)).find((c) => c.cmd === "send_message")!.args as { sessionId: string };
    expect(sent.sessionId).toBe("sub-idle");
    expect(await mainBox.inputValue()).toBe("draft for the main chat");
  });

  test("Stop on the pane cancels the sub's turn, not the chat's", async ({ page }) => {
    await open(page);
    await rows(page).nth(0).click();
    await sub(page).locator(".sbp-stop").click();
    const calls = (await invokeCalls(page)).filter((c) => c.cmd === "cancel_turn");
    expect(calls.map((c) => (c.args as { sessionId: string }).sessionId)).toEqual(["sub-work"]);
  });

  test("Full sub closes the sheet and swaps the window to the sub with its back arrow", async ({ page }) => {
    await open(page);
    await rows(page).nth(0).click();
    await sub(page).locator(".sbp-btn").click();
    await expect(page.locator("#session-pane .sub-back-btn")).toBeVisible();
    await expect(page.locator("#session-pane[data-sheet-open]")).toHaveCount(0);
  });

  test("a window too narrow for the split opens the sub the old way", async ({ page }) => {
    await open(page, 900);
    expect((await rect(page, "#session-pane .cdash")).width).toBeLessThan(900);
    await rows(page).nth(0).click();
    await expect(page.locator("#session-pane .sub-back-btn")).toBeVisible();
    await expect(split(page)).toHaveCount(0);
  });

  test("five open, switch and close cycles leave no second renderer or feed behind", async ({ page }) => {
    await open(page);
    for (let i = 0; i < 5; i++) {
      await rows(page).nth(0).click();
      await expect(sub(page).locator(".pf-msgs")).toContainText("WORK-ONLY-MARKER");
      await rows(page).nth(1).click();
      await expect(sub(page).locator(".pf-msgs")).toContainText("ASK-ONLY-MARKER");
      expect(await watchers(page, "sub-ask")).toBe(1);
      await sub(page).locator(".sbp-x").click();
      await expect(split(page)).toHaveCount(0);
    }
    await expect.poll(() => page.locator("#session-pane .cs-sub .pf-chatview").count(), { timeout: 3000 }).toBe(0);
    await expect.poll(() => page.locator("#session-pane .cs-sub .composer-textarea").count()).toBe(0);
    expect(await watchers(page, "sub-work")).toBe(0);
    expect(await watchers(page, "sub-ask")).toBe(0);
    // One chat's own transcript only: the pane and the dashboard hold no second `.session-messages`.
    await expect(page.locator("#session-pane .session-messages")).toHaveCount(1);
  });
});
// Reviewed 2026-12-11: the sub pane gained a step line; assertions unchanged.

// Reviewed 2026-12-11 (the phone draws no latest-message strip, and its Settings row is gone): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-12 (topic cards round 10, Drafts panel removed): the contract this spec asserts still holds.
// Reviewed 2026-12-12 (topic cards round 12, tiny yes/no): the contract this spec asserts still holds.
// Reviewed 2026-12-14 (the phone's chat is a sheet from the status icon, two pages, chat-sheet-gate.ts now on for the phone's pages): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-14 (round 13 reminders): the contract still holds; run green with the reminder card added.

// Reviewed 2026-12-15 (the status icon is a 24px badge on the box top edge, no padding in the box; the now line indents 40px): the contract this spec asserts still holds, run after it and passing.
// Reviewed 2026-12-15 (the status icon sits inside an empty box and lifts to the top edge once typed): the contract this spec asserts still holds, run after it and passing.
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
