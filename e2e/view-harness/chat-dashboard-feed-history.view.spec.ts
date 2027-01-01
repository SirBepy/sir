// Reviewed 2026-12-30 (the Jarvis preview panel and Feed rows list and open every project's pages (preview-panel-selection.ts, shared-mockup-scope.ts, feed-html.ts)): contract unchanged, run after the change and passing.
// asserts: src/shared/chat/dashboard/history-lines.ts, src/views/sessions/chat-dashboard/feed-history.ts, src/views/sessions/chat-dashboard/feed-history.css, src/views/sessions/chat-dashboard/feed-tabs.ts, src/views/sessions/chat-dashboard/feed-html.ts, src/views/sessions/chat-dashboard/feed-card.ts
import { test, expect, type Page } from "@playwright/test";
import { capture, installFeedMarks, invokeCalls, mountView, mountViewPhone, SESSIONS_BASE_INVOKE, sessionInstance, openChat } from "./harness";

// The Feed | History tabs and the one-line History (PLAN-topic-cards.md round 5, frames feed-tabs.png,
// h1-tabs.png, q5-hist.png and phone-tabs.png) in a real engine: a topic Joe dismissed is one quiet line
// in History (kind mark, title, time, no status word), tapping it reads it open in place, and the way back
// puts it in the Feed. Desktop and phone width.

const SEND = "mcp__cc_conductor__send_message";
const NOW = Date.now();

const tool = (tool_name: string, input: Record<string, unknown>, at: number, id: string) => [
  { type: "tool_use", tool_name, input, id, timestamp: at, parent_tool_use_id: null },
  { type: "tool_result", tool_use_id: id, output: { type: "text", text: "{\"ok\":true}" }, is_error: false, timestamp: at },
];
const user = (text: string, at: number) => ({ type: "user_message", content: [{ type: "text", text }], timestamp: at });

/** Three topics: e1 and e2 are dismissed in the daemon's marks below, e3 stands. */
const HISTORY = [
  user("is the board id stored per project?", NOW - 600_000),
  ...tool(SEND, { kind: "answer", verdict: "Yes, per project", text: "Each project keeps its own **board id**." }, NOW - 590_000, "e1"),
  ...tool(SEND, { kind: "do_this", verdict: "Add the Trello key", text: "Paste TRELLO_API_KEY in the key modal." }, NOW - 380_000, "e2"),
  ...tool(SEND, { kind: "blocker", verdict: "Stuck on auth", tone: "bad", text: "No token for the board." }, NOW - 60_000, "e3"),
];
const DISMISSED = { e1: NOW - 5_000, e2: NOW - 4_000 };

const feed = (page: Page) => page.locator("#session-pane .cdash-left .cdash-feed");
const tab = (page: Page, id: "feed" | "history") => feed(page).locator(`.fd-tab[data-tab="${id}"]`);
const lines = (page: Page) => feed(page).locator(".fd-hl");

/** The chat pane is not a sideways scroller: the closed sub-chat pane waits to the right of the visible width, and a
 *  pane that CAN scroll (overflow hidden is scrollable by a focus or a scrollIntoView) shows History about 20px
 *  sideways, its left border and the composer cut and an empty strip on the right (visual review, 2026-12-15). */
async function paneStaysPut(page: Page): Promise<void> {
  const geo = await page.evaluate(() => {
    const pane = document.querySelector<HTMLElement>("#session-pane")!;
    const left = document.querySelector<HTMLElement>("#session-pane .cdash-left")!.getBoundingClientRect().left;
    const scrollerEl = document.querySelector<HTMLElement>("#session-pane .cdp-scroller")!;
    // Feed is the second of three pages (Dashboard, Feed, Progress), so it stands one page width along.
    const scroller = scrollerEl.scrollLeft - scrollerEl.clientWidth;
    const at = pane.scrollLeft;
    pane.scrollLeft = 40; // what a focus or scrollIntoView toward the waiting sub pane does
    const moved = pane.scrollLeft;
    pane.scrollLeft = 0;
    return { at, moved, left, scroller };
  });
  expect(geo.left, "the Feed page's left edge sits at the screen edge").toBe(0);
  expect(geo.scroller, "the page scroller stays on the Feed page").toBe(0);
  expect(geo.at, "the pane is not scrolled sideways").toBe(0);
  expect(geo.moved, "the pane cannot be scrolled sideways").toBe(0);
}

test.describe("Feed History tab, desktop", () => {
  const SESSION = sessionInstance();

  test("a dismissed topic is one quiet line: read it open, put it back, and the Feed keeps its own card", async ({ page }) => {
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
    await installFeedMarks(page, { dismissed: DISMISSED });
    await openChat(page, SESSION.session_id);
    const f = feed(page);
    await expect(f.locator(".fd-row")).toHaveCount(1);

    // Two tabs in the Plan card's own switch; the Feed is the pressed one and History stays out of sight.
    await expect(tab(page, "feed")).toHaveAttribute("aria-pressed", "true");
    await expect(tab(page, "history")).toHaveAttribute("aria-pressed", "false");
    await expect(tab(page, "feed")).toHaveClass(/pf-tab/);
    await expect(f.locator(".fd-hist")).toBeHidden();
    await expect(f.locator(".fd-all")).toBeVisible();
    await capture(f, "feed-history-1-feed-tab");

    await tab(page, "history").click();
    await expect(tab(page, "history")).toHaveAttribute("aria-pressed", "true");
    await expect(f.locator(".fd-list")).toBeHidden();
    // Clear all belongs to the Feed: it fades out while the tabs stay where they are.
    await expect(f.locator(".fd-all")).toBeHidden();
    await expect(lines(page)).toHaveCount(2);
    await expect(lines(page).locator(".fd-hl-t")).toHaveText(["Add the Trello key", "Yes, per project"]);
    // The kind is the icon (a plain-word tooltip), the reason is the line's tooltip, and no word says either.
    await expect(lines(page).nth(0).locator(".fd-hl-mark")).toHaveAttribute("data-tip-name", "Only you can do this");
    await expect(lines(page).nth(1).locator(".fd-hl-mark")).toHaveAttribute("data-tip-name", "Answer");
    await expect(lines(page).nth(0)).toHaveAttribute("title", "Dismissed");
    await expect(lines(page).nth(0).locator(".fd-hl-top")).not.toContainText(/Dismissed|Read|Resolved/);
    // Nothing fades here: a line is as bright as any text.
    await expect(lines(page).nth(0)).toHaveCSS("opacity", "1");
    await capture(f, "feed-history-2-lines");

    // A tap reads it open in place; its body is the message as written.
    const answer = lines(page).nth(1);
    await answer.click();
    await expect(answer).toHaveClass(/is-open/);
    await expect(answer.locator(".fd-hl-text strong")).toHaveText("board id");
    await expect(answer.locator(".fd-hl-back")).toBeVisible();
    await expect.poll(() => answer.locator(".fd-hl-in").evaluate((el) => el.getBoundingClientRect().height)).toBeGreaterThan(20);
    await capture(f, "feed-history-3-open");

    // The way back: the line leaves History, the topic is back in the Feed, and a restored mark is written.
    await answer.locator(".fd-hl-back").click();
    await expect(lines(page)).toHaveCount(1);
    expect((await invokeCalls(page)).some((c) => c.cmd === "feed_mark" && (c.args as { state?: string }).state === "restored")).toBe(true);
    await tab(page, "feed").click();
    await expect(f.locator(".fd-list")).toBeVisible();
    await expect(f.locator(".fd-row .fd-verdict")).toHaveText(["Stuck on auth", "Yes, per project"]);
  });

  test("dismissing a card adds its line to History and the Feed cards never lose their nodes to a tab round trip", async ({ page }) => {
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
    await installFeedMarks(page, { dismissed: DISMISSED });
    await openChat(page, SESSION.session_id);
    const f = feed(page);
    const card = f.locator(".fd-row");
    await expect(card).toHaveCount(1);
    await card.evaluate((el) => { (el as HTMLElement).dataset.probe = "same node"; });
    await tab(page, "history").click();
    await tab(page, "feed").click();
    await expect(card).toHaveAttribute("data-probe", "same node");
    await card.hover();
    await card.locator(".fd-x").click();
    await expect(f.locator(".fd-row")).toHaveCount(0);
    await tab(page, "history").click();
    await expect(lines(page)).toHaveCount(3);
    await expect(lines(page).first().locator(".fd-hl-t")).toHaveText("Stuck on auth");
  });

  test("the filter row narrows History to one kind and clearing it brings every line back (round 5b)", async ({ page }) => {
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
    await installFeedMarks(page, { dismissed: DISMISSED });
    await openChat(page, SESSION.session_id);
    const f = feed(page);
    await tab(page, "history").click();
    await expect(lines(page)).toHaveCount(2);
    const btn = f.locator(".fd-hf-btn");
    await expect(f.locator(".fd-hf-opt").first()).toBeHidden();
    // The filter sits at the header's right end where Clear all sits on the Feed, beside the tabs and above the lines.
    const hb = await btn.boundingBox();
    const hd = await f.locator(".fd-head").boundingBox();
    const tb = await f.locator(".fd-tabs").boundingBox();
    expect(hb!.x + hb!.width, "right end of the header").toBeGreaterThan(hd!.x + hd!.width - 14);
    expect(hb!.y, "on the tabs' row").toBeLessThan(tb!.y + tb!.height);
    expect(Math.abs((hb!.y + hb!.height / 2) - (tb!.y + tb!.height / 2)), "centred with the tabs").toBeLessThanOrEqual(2);
    // On the Feed tab the filter is gone and Clear all is back.
    await tab(page, "feed").click();
    await expect(btn).toBeHidden();
    await expect(f.locator(".fd-all")).toBeVisible();
    await tab(page, "history").click();
    await expect(btn).toBeVisible();
    // Smaller type per line than the Feed's body text.
    expect(await lines(page).first().locator(".fd-hl-t").evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeLessThanOrEqual(12);
    await btn.click();
    await expect(btn).toHaveAttribute("aria-expanded", "true");
    // Escape folds the panel and hands focus back to the button.
    await page.keyboard.press("Escape");
    await expect(btn).toHaveAttribute("aria-expanded", "false");
    await expect(btn).toBeFocused();
    await btn.click();
    await expect(f.locator(".fd-hf-opt").first()).toBeVisible();
    await capture(f, "feed-history-4-filter-open");
    const kept = lines(page).first();
    await kept.evaluate((el) => { (el as HTMLElement).dataset.probe = "same node"; });
    await f.locator('.fd-hf-opt[data-opt="kind:only_you"]').click();
    await expect(lines(page)).toHaveCount(1);
    await expect(lines(page).first().locator(".fd-hl-t")).toHaveText("Add the Trello key");
    await expect(kept).toHaveAttribute("data-probe", "same node");
    await expect(f.locator(".fd-hf-n")).toHaveText("1");
    await f.locator(".fd-hf-clear").click();
    await expect(lines(page)).toHaveCount(2);
    await expect(f.locator(".fd-hf-n")).toBeHidden();
  });
});

test.describe("Feed History tab, phone", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 800 } });
  const MAIN = sessionInstance({ session_id: "main", name: "Conductor", pid: 201, cwd: "C:/Projects/conductor", project_id: "p-cc" });

  test("the tabs and the lines fit 390px, a tap reads a line, and the way back is a real touch target", async ({ page }) => {
    await mountViewPhone(page, {
      view: "sessions",
      invoke: {
        ...SESSIONS_BASE_INVOKE,
        list_instances: [MAIN], get_active_sessions: [MAIN],
        list_subchats_on: ["main"], get_project_icon: null, get_project_tech: null,
        // The phone's rpc mock is static: the marks it reads, and what putting e1 back answers.
        answers_state: { read: {}, threads: {}, questions: [], dismissed: DISMISSED, restored: {} },
        feed_mark: { dismissed: { e2: DISMISSED.e2 }, restored: { e1: NOW } },
        load_history_page: { events: HISTORY, oldest_seq: 0, newest_seq: HISTORY.length, has_more: false },
      },
    });
    await openChat(page, "main");
    await page.locator("#session-pane .session-composer").waitFor();
    await expect(feed(page).locator(".fd-row")).toHaveCount(1);
    await tab(page, "history").tap();
    await expect(lines(page)).toHaveCount(2);
    const fits = async (sel: string) => {
      const geo = await feed(page).locator(sel).evaluateAll((els) => els.map((el) => ({ right: el.getBoundingClientRect().right, over: el.scrollWidth - el.clientWidth })));
      for (const g of geo) {
        expect(g.right).toBeLessThanOrEqual(390);
        expect(g.over).toBeLessThanOrEqual(1);
      }
    };
    await fits(".fd-tabs");
    await fits(".fd-hl");
    // A line is a comfortable row to tap.
    const h = await lines(page).first().evaluate((el) => el.getBoundingClientRect().height);
    expect(h).toBeGreaterThanOrEqual(30);
    // No hover on touch: the arrow is not drawn over the time, the open line's button is the way back.
    await expect(lines(page).first().locator(".fd-hl-undo")).toBeHidden();
    await lines(page).nth(1).tap();
    await expect(lines(page).nth(1)).toHaveClass(/is-open/);
    const back = lines(page).nth(1).locator(".fd-hl-back");
    await expect(back).toBeVisible();
    expect((await back.boundingBox())!.height).toBeGreaterThanOrEqual(32);
    await fits(".fd-hl");
    await paneStaysPut(page);
    await capture(page.locator("#session-pane"), "feed-history-phone");
    // The picture itself (an element screenshot scrolls what it can) must not have moved the pane either.
    await paneStaysPut(page);
    await back.tap();
    await expect(lines(page)).toHaveCount(1);
  });

  for (const width of [360, 320]) {
    test(`the header holds tabs and the filter on one line at ${width}px, also with a filter on`, async ({ page }) => {
      await page.setViewportSize({ width, height: 700 });
      await mountViewPhone(page, {
        view: "sessions",
        invoke: {
          ...SESSIONS_BASE_INVOKE,
          list_instances: [MAIN], get_active_sessions: [MAIN],
          list_subchats_on: ["main"], get_project_icon: null, get_project_tech: null,
          answers_state: { read: {}, threads: {}, questions: [], dismissed: DISMISSED, restored: {} },
          feed_mark: { dismissed: { e2: DISMISSED.e2 }, restored: { e1: NOW } },
          load_history_page: { events: HISTORY, oldest_seq: 0, newest_seq: HISTORY.length, has_more: false },
        },
      });
      await openChat(page, "main");
      await page.locator("#session-pane .session-composer").waitFor();
      await tab(page, "history").tap();
      await expect(lines(page)).toHaveCount(2);
      const head = async () => feed(page).locator(".fd-head").evaluate((h) => {
        const hr = h.getBoundingClientRect();
        const box = (sel: string) => { const r = h.querySelector(sel)!.getBoundingClientRect(); return { l: r.left, r2: r.right, t: r.top, b: r.bottom }; };
        return { hr: { l: hr.left, r: hr.right, h: hr.height }, tabs: box(".fd-tabs"), row: box(".fd-hf-row"), over: h.scrollWidth - h.clientWidth };
      });
      const check = async () => {
        const g = await head();
        expect(g.over).toBeLessThanOrEqual(1);
        expect(g.row.r2, "the filter ends at the header's right edge").toBeGreaterThan(g.hr.r - 12);
        expect(g.row.r2).toBeLessThanOrEqual(g.hr.r + 1);
        expect(g.row.l, "no overlap with the tabs").toBeGreaterThanOrEqual(g.tabs.r2);
        expect(g.hr.h, "one line, not wrapped").toBeLessThan(48);
        expect(Math.abs((g.row.t + g.row.b) / 2 - (g.tabs.t + g.tabs.b) / 2), "vertically centred with the tabs").toBeLessThanOrEqual(2);
      };
      await check();
      await feed(page).locator(".fd-hf-btn").tap();
      await feed(page).locator('.fd-hf-opt[data-opt="kind:answer"]').tap();
      await expect(feed(page).locator(".fd-hf-clear")).toBeVisible();
      await check();
      await paneStaysPut(page);
    });
  }

  test("the filter row and its options fit 390px and are touch-sized (round 5b)", async ({ page }) => {
    await mountViewPhone(page, {
      view: "sessions",
      invoke: {
        ...SESSIONS_BASE_INVOKE,
        list_instances: [MAIN], get_active_sessions: [MAIN],
        list_subchats_on: ["main"], get_project_icon: null, get_project_tech: null,
        answers_state: { read: {}, threads: {}, questions: [], dismissed: DISMISSED, restored: {} },
        feed_mark: { dismissed: { e2: DISMISSED.e2 }, restored: { e1: NOW } },
        load_history_page: { events: HISTORY, oldest_seq: 0, newest_seq: HISTORY.length, has_more: false },
      },
    });
    await openChat(page, "main");
    await page.locator("#session-pane .session-composer").waitFor();
    await tab(page, "history").tap();
    await expect(lines(page)).toHaveCount(2);
    await feed(page).locator(".fd-hf-btn").tap();
    await expect(feed(page).locator(".fd-hf-opt").first()).toBeVisible();
    // The panel opens over a height transition: measure once it has settled, not mid-way.
    await page.waitForTimeout(450);
    const geo = await feed(page).locator(".fd-hf-opt").evaluateAll((els) => els.map((el) => { const r = el.getBoundingClientRect(); return { right: r.right, h: r.height }; }));
    for (const g of geo) {
      expect(g.right).toBeLessThanOrEqual(390);
      expect(g.h).toBeGreaterThanOrEqual(32);
    }
    await paneStaysPut(page);
    await capture(page.locator("#session-pane"), "feed-history-phone-filter");
    await paneStaysPut(page);
    await feed(page).locator('.fd-hf-opt[data-opt="kind:answer"]').tap();
    await expect(lines(page)).toHaveCount(1);
  });
});

// Reviewed 2026-12-11 (topic cards round 6: a card the user opened or tapped fades, a seen mark is written; this spec's contract still holds).
// Reviewed 2026-12-11: Feed round 7 (the card menu, pins, swipe, Clear all, showToast's close handle) leaves this spec's contract as it is.
// Reviewed for the Feed card menu on a right click (round 7 follow-up): this spec passes unchanged.
// Reviewed 2026-12-12: Feed round 8 (a checklist on a card, clearing with its reason, the answered-by-reply mark) leaves this spec's contract as it is.
// Re-checked 2026-12-12 after the round 8 review fixes (History restore unticks, a failed clear lifts its reason): contract holds.
// Reviewed 2026-12-12 (topic cards round 10, Drafts panel removed): the contract this spec asserts still holds.
// Reviewed 2026-12-12 (topic cards round 12, tiny yes/no): the contract this spec asserts still holds.
// Reviewed for round 14 (visual slot on the Feed card): the contract here still holds, run green 2026-12-13.
// Reviewed 2026-12-14 (round 13 reminders): the contract still holds; run green with the reminder card added.
// Reviewed for the brain cards (tiny choices): the contract here still holds, run 2026-12-15.
// Re-run unchanged after the Feed and dashboard model were split into sibling files (pc-1983).

// Reviewed 2026-12-15 (Feed swipe: one action per side, the card over a static row; the tray lost its More button): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-15 (Feed swipe review fixes: a press mid-slide, dead menu press-toggle removed): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-15: Feed gate without a timer, History pages of ten; this spec ran green or is red on HEAD.

// Reviewed 2026-12-15 (draft card Ask again: a bar button and a menu item): the contract this spec asserts still holds; run green, except the swipe and rodge-hold specs, which are red on pristine HEAD too.
// Feed card now has Reply and Close buttons and day-header Clear (2026-12-15): this spec's contract still holds, run green.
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
