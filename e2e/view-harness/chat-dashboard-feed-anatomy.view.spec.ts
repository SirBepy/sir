// Reviewed 2026-12-30 (the Jarvis preview panel and Feed rows list and open every project's pages (preview-panel-selection.ts, shared-mockup-scope.ts, feed-html.ts)): contract unchanged, run after the change and passing.
// asserts: src/views/sessions/chat-dashboard/feed-card-anatomy.ts, src/views/sessions/chat-dashboard/feed-html.ts, src/views/sessions/chat-dashboard/feed-card.css, src/views/sessions/chat-dashboard/feed-card.ts, src/shared/chat/dashboard/topic-feed.ts
// Reviewed 2026-12-11 (FeedRow gains an optional `muted`; the card's anatomy is unchanged).
import { test, expect, type Page } from "@playwright/test";
import { capture, fireEvent, installFeedMarks, mountView, mountViewPhone, SESSIONS_BASE_INVOKE, sessionInstance, openChat } from "./harness";

// The card anatomy every Feed row shares (PLAN-topic-cards.md round 3, frame q-anat.png), in a real
// engine on desktop and on a phone: the kind mark, the title, one line of body, the empty visual slot
// that takes no room, the time at the right edge, quiet actions. A hover moves nothing, the "N updates"
// fold opens with a transition, and a card is one node across an update.

const SEND = "mcp__cc_conductor__send_message";
const STATUS = "mcp__cc_conductor__report_turn_status";
const NOW = Date.now();

let n = 0;
const tool = (tool_name: string, input: Record<string, unknown>, at: number, id = `t${++n}`) => [
  { type: "tool_use", tool_name, input, id, timestamp: at, parent_tool_use_id: null },
  { type: "tool_result", tool_use_id: id, output: { type: "text", text: "{\"ok\":true}" }, is_error: false, timestamp: at },
];
const user = (text: string, at: number) => ({ type: "user_message", content: [{ type: "text", text }], timestamp: at });

/** Four kinds, and the answer topic twice (a turn apart) so its card carries one update. */
const HISTORY = [
  user("is the board id stored per project?", NOW - 600_000),
  ...tool(SEND, { kind: "answer", verdict: "Yes, per project", text: "Each project keeps its own board id, so a second project never shares one." }, NOW - 590_000),
  ...tool(STATUS, { status: "done" }, NOW - 589_000),
  user("and the tunnel?", NOW - 400_000),
  ...tool(SEND, { kind: "answer", verdict: "The tunnel is a separate row", text: "It has its own key." }, NOW - 390_000),
  ...tool(SEND, { kind: "do_this", verdict: "Add the Trello key", text: "Paste TRELLO_API_KEY in the key modal." }, NOW - 380_000),
  ...tool(SEND, { kind: "report", verdict: "Trello is in", tone: "good", text: "Trello works next to Shortcut and Linear.", done: ["Board id per project"] }, NOW - 370_000),
  ...tool(SEND, { kind: "blocker", verdict: "Stuck on auth", tone: "bad", text: "No token for the board." }, NOW - 60_000),
  // A report counts once the turn that sent it closed.
  ...tool(STATUS, { status: "done" }, NOW - 59_000),
];

const feed = (page: Page) => page.locator("#session-pane .cdash-left .cdash-feed");
const card = (page: Page, topic: string) => feed(page).locator(`.fd-list .fd-item[data-fd-item="${topic}"]`);

test.describe("Feed card anatomy, desktop", () => {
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
    await expect(feed(page).locator(".fd-row")).toHaveCount(4);
    await expect(feed(page).locator(".fd-item.is-new")).toHaveCount(0);
  }

  test("every card draws the mark, the title, a clamped body and the time, and the empty slot takes no room", async ({ page }) => {
    await open(page);
    const rows = feed(page).locator(".fd-row");
    for (let i = 0; i < 4; i++) {
      const r = rows.nth(i);
      await expect(r.locator(".fd-top > .fd-kind .ph")).toHaveCount(1);
      await expect(r.locator(".fd-verdict")).toBeVisible();
      await expect(r.locator(".fd-meta .fd-at")).toBeVisible();
      await expect(r.locator(".fd-mid .fd-vis")).toHaveCount(1);
      const slot = await r.locator(".fd-vis").boundingBox();
      expect(slot === null || (slot.width === 0 && slot.height === 0)).toBe(true);
      // The body is clamped to the two lines q-anat.png draws until the card is opened.
      const lines = await r.locator(".fd-mid .fd-text").evaluate((el) => {
        const cs = getComputedStyle(el);
        return { overflow: cs.overflow, clamp: cs.getPropertyValue("-webkit-line-clamp") };
      });
      expect(lines.overflow).toBe("hidden");
      expect(lines.clamp).toBe("2");
    }
    // No status word, no New dot, nothing but the kind mark, the title, the time and the actions in the top line.
    await expect(feed(page).locator(".fd-new, .fd-dot, .fd-badge, .fd-status")).toHaveCount(0);
    await expect(feed(page)).not.toContainText(/\b(Unread|Waiting|Pending)\b/);
    await capture(page.locator("#session-pane"), "feed-anatomy-desktop");
  });

  test("a hover shifts no card, the actions fade in beside the time without moving it", async ({ page }) => {
    await open(page);
    const r = card(page, "own:blocker").locator(".fd-row");
    const boxes = () => feed(page).locator(".fd-row").evaluateAll((els) => els.map((el) => { const b = el.getBoundingClientRect(); return [b.x, b.y, b.width, b.height]; }));
    const at = () => r.locator(".fd-at").evaluate((el) => el.getBoundingClientRect().right);
    await page.mouse.move(5, 5);
    const before = await boxes();
    const atBefore = await at();
    await r.hover();
    await expect(r.locator(".fd-x")).toHaveCSS("opacity", "1");
    expect(await boxes()).toEqual(before);
    expect(Math.abs((await at()) - atBefore)).toBeLessThanOrEqual(0);
    await capture(feed(page), "feed-anatomy-desktop-hover");
  });

  test("N updates is folded, opens with a transition and grows only that card", async ({ page }) => {
    await open(page);
    const c = card(page, "own:answer");
    const t = c.locator(".fd-upd-t");
    await expect(t).toHaveText("1 update");
    const w = c.locator(".fd-upd-w");
    const style = await w.evaluate((el) => { const cs = getComputedStyle(el); return { prop: cs.transitionProperty, dur: cs.transitionDuration }; });
    expect(style.prop).toContain("grid-template-rows");
    expect(parseFloat(style.dur)).toBeGreaterThan(0);
    const closed = await w.evaluate((el) => el.getBoundingClientRect().height);
    expect(closed).toBe(0);
    const other = card(page, "own:blocker");
    await page.mouse.move(5, 5);
    const topBefore = await other.evaluate((el) => el.getBoundingClientRect().top);
    await t.click();
    await expect(c.locator(".fd-upd")).toHaveClass(/is-open/);
    await expect(c.locator(".fd-o-v")).toHaveText(["Yes, per project"]);
    await expect.poll(() => w.evaluate((el) => el.getBoundingClientRect().height)).toBeGreaterThan(10);
    // The card above it does not move; only what is under it travels.
    expect(await other.evaluate((el) => el.getBoundingClientRect().top)).toBe(topBefore);
    await capture(feed(page), "feed-anatomy-desktop-updates-open");
    await t.click();
    await expect(c.locator(".fd-upd")).not.toHaveClass(/is-open/);
  });

  test("a message landing on a topic patches its card: the same node, no entrance replayed", async ({ page }) => {
    await open(page);
    const handle = await card(page, "own:answer").elementHandle();
    const blocker = await card(page, "own:blocker").elementHandle();
    await expect(card(page, "own:answer").locator(".fd-upd-t")).toHaveText("1 update");
    await fireEvent(page, `chat:${SESSION.session_id}`, tool(SEND, { kind: "answer", verdict: "Both are separate rows", text: "Each has its own key." }, Date.now()));
    await expect(card(page, "own:answer").locator(".fd-verdict")).toHaveText("Both are separate rows");
    await expect(card(page, "own:answer").locator(".fd-upd-t")).toHaveText("2 updates");
    // The same nodes: the answer card was patched (and rose above the blocker), the blocker was not rebuilt.
    expect(await handle!.evaluate((el, now) => el === now, await card(page, "own:answer").elementHandle())).toBe(true);
    expect(await blocker!.evaluate((el, now) => el === now, await card(page, "own:blocker").elementHandle())).toBe(true);
    const replays = await feed(page).evaluate((el) => el.getAnimations({ subtree: true }).filter((a) => (a as CSSAnimation).animationName === "fd-in").length);
    expect(replays).toBe(0);
    await expect(feed(page).locator(".fd-item.is-new")).toHaveCount(0);
  });
});

test.describe("Feed card anatomy, phone", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 800 } });
  const MAIN = sessionInstance({ session_id: "main", name: "Conductor", pid: 201, cwd: "C:/Projects/conductor", project_id: "p-cc" });

  test("the same anatomy fits 390px: nothing overflows and the time stays at the right edge", async ({ page }) => {
    await mountViewPhone(page, {
      view: "sessions",
      invoke: {
        ...SESSIONS_BASE_INVOKE,
        list_instances: [MAIN], get_active_sessions: [MAIN],
        list_subchats_on: ["main"], list_session_characters: {}, get_project_icon: null, get_project_tech: null,
        load_history_page: { events: HISTORY, oldest_seq: 0, newest_seq: HISTORY.length, has_more: false },
      },
    });
    await openChat(page, "main");
    await page.locator("#session-pane .session-composer").waitFor();
    const rows = page.locator("#session-pane .cdash-left .fd-row");
    await expect(rows).toHaveCount(4);
    await expect(page.locator("#session-pane .cdash-left .fd-item.is-new")).toHaveCount(0);
    for (let i = 0; i < 4; i++) {
      const r = rows.nth(i);
      await expect(r.locator(".fd-top > .fd-kind .ph")).toHaveCount(1);
      const geo = await r.evaluate((el) => {
        const b = el.getBoundingClientRect();
        const at = el.querySelector(".fd-at")!.getBoundingClientRect();
        return { right: b.right, left: b.left, atRight: at.right, scroll: el.scrollWidth - el.clientWidth };
      });
      expect(geo.right).toBeLessThanOrEqual(390);
      expect(geo.left).toBeGreaterThanOrEqual(0);
      expect(geo.atRight).toBeLessThanOrEqual(geo.right);
      expect(geo.scroll).toBeLessThanOrEqual(1);
      const slot = await r.locator(".fd-vis").boundingBox();
      expect(slot === null || slot.width === 0).toBe(true);
    }
    await capture(page.locator("#session-pane"), "feed-anatomy-phone");
  });
});

// Topic cards round 4: the ten kinds (topic-kind.ts) changed the kind mark; this spec's contract still holds.

// Reviewed 2026-12-11 (topic cards round 6: a card the user opened or tapped fades, a seen mark is written; this spec's contract still holds).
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
