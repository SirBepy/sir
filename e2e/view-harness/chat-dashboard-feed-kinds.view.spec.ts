// Reviewed 2026-12-30 (the Jarvis preview panel and Feed rows list and open every project's pages (preview-panel-selection.ts, shared-mockup-scope.ts, feed-html.ts)): contract unchanged, run after the change and passing.
// Reviewed 2026-12-24 (a sub answer joins its same-turn draft in dashboard-feed.ts and a sub card gains a turn field): what this spec asserts is unchanged, run after it and passing.
// asserts: src/shared/chat/dashboard/dashboard-feed.ts, src/shared/chat/dashboard/topic-kind.ts, src/shared/chat/dashboard/topic-model.ts, src/shared/chat/dashboard/topic-feed.ts, src/views/sessions/chat-dashboard/feed-card-anatomy.ts, src/views/sessions/chat-dashboard/feed-html.ts, src/views/sessions/chat-dashboard/feed-card.css
// Reviewed 2026-12-11 (FeedRow gains an optional `muted`; the kinds are unchanged).
import { test, expect, type Page } from "@playwright/test";
import { capture, installFeedMarks, mountView, mountViewPhone, SESSIONS_BASE_INVOKE, sessionInstance, openChat } from "./harness";

// The kinds of a Feed card (PLAN-topic-cards.md round 4, frame q3-kinds-fade.png) in a real engine, on
// desktop and on a phone: each source the Feed has today draws its own kind (mark, words, edge), a
// blocker that waits on someone else is the quiet waiting card and not a stuck one, and no card says
// progress or draws a status word.

const SEND = "mcp__cc_conductor__send_message";
const STATUS = "mcp__cc_conductor__report_turn_status";
const NOW = Date.now();

let n = 0;
const tool = (tool_name: string, input: Record<string, unknown>, at: number, id = `t${++n}`) => [
  { type: "tool_use", tool_name, input, id, timestamp: at, parent_tool_use_id: null },
  { type: "tool_result", tool_use_id: id, output: { type: "text", text: "{\"ok\":true}" }, is_error: false, timestamp: at },
];
const user = (text: string, at: number) => ({ type: "user_message", content: [{ type: "text", text }], timestamp: at });

/** Answer, only-you-can-do, done and stuck: four kinds from one transcript. */
const HISTORY = [
  user("is the board id stored per project?", NOW - 600_000),
  ...tool(SEND, { kind: "answer", verdict: "Yes, per project", text: "Each project keeps its own board id." }, NOW - 590_000),
  ...tool(STATUS, { status: "done" }, NOW - 589_000),
  user("and the tunnel?", NOW - 400_000),
  ...tool(SEND, { kind: "do_this", verdict: "Add the Trello key", text: "Paste TRELLO_API_KEY in the key modal." }, NOW - 380_000),
  ...tool(SEND, { kind: "report", verdict: "Trello is in", tone: "good", text: "Trello works next to Shortcut and Linear.", done: ["Board id per project"] }, NOW - 370_000),
  ...tool(SEND, { kind: "blocker", verdict: "Stuck on auth", tone: "bad", text: "No token for the board." }, NOW - 60_000),
  ...tool(STATUS, { status: "done" }, NOW - 59_000),
];

/** A finish that still lists a move for Joe. */
const REPORT_WITH_MOVE = [
  user("how did the build go?", NOW - 600_000),
  ...tool(SEND, { kind: "report", verdict: "Built", tone: "good", text: "Done.\n\n**Your move**\n- Check it on the phone", your_move: ["Check it on the phone"] }, NOW - 60_000),
  ...tool(STATUS, { status: "done" }, NOW - 59_000),
];

/** A blocker that names what it waits on. */
const WAITING = [
  user("ship it?", NOW - 400_000),
  ...tool(SEND, { kind: "blocker", verdict: "Waiting on Airion", tone: "bad", text: "The link question blocks the ticket.", waiting_on: ["Airion's answer"] }, NOW - 60_000),
  ...tool(STATUS, { status: "done" }, NOW - 59_000),
];

const feed = (page: Page) => page.locator("#session-pane .cdash-left .cdash-feed");
const kinds = async (page: Page): Promise<string[]> =>
  feed(page).locator(".fd-row").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.topicKind ?? ""));

test.describe("Feed card kinds, desktop", () => {
  const SESSION = sessionInstance();

  async function open(page: Page, history: unknown[], count: number, settings?: Record<string, unknown>): Promise<void> {
    await page.setViewportSize({ width: 1280, height: 860 });
    await mountView(page, {
      view: "sessions",
      chatView: "dashboard",
      invoke: {
        ...SESSIONS_BASE_INVOKE,
        ...(settings ? { get_settings: { theme: "void", ...settings } } : {}),
        list_instances: [SESSION],
        get_active_sessions: [SESSION],
        load_history_page: { events: history, oldest_seq: 0, newest_seq: history.length, has_more: false },
      },
    });
    await installFeedMarks(page, {});
    await openChat(page, SESSION.session_id);
    await expect(feed(page).locator(".fd-row")).toHaveCount(count);
  }

  test("each source draws its own kind: mark, plain words and edge, and a stuck card is never done", async ({ page }) => {
    await open(page, HISTORY, 4);
    expect((await kinds(page)).sort()).toEqual(["answer", "done", "only_you", "stuck"]);
    const words: Record<string, string> = { answer: "Answer", done: "Done", only_you: "Only you can do this", stuck: "Stuck" };
    for (const [kind, word] of Object.entries(words)) {
      const row = feed(page).locator(`.fd-row[data-topic-kind="${kind}"]`);
      await expect(row.locator(".fd-top > .fd-kind")).toHaveAttribute("data-tip-name", word);
      await expect(row.locator(".fd-top > .fd-kind")).not.toHaveAttribute("title", /./);
    }
    // The stuck card is the blocker, and the done card is the report: the two never swap.
    await expect(feed(page).locator('.fd-row[data-topic-kind="stuck"]')).toHaveAttribute("data-kind", "blocker");
    await expect(feed(page).locator('.fd-row[data-topic-kind="done"]')).toHaveAttribute("data-kind", "report");
    const icons = await feed(page).locator(".fd-row .fd-kind .ph").evaluateAll((els) => els.map((e) => e.className));
    expect(new Set(icons).size).toBe(4);
    // Edges: stuck is red, only-you-can-do is amber, done is green.
    const edge = (kind: string) => feed(page).locator(`.fd-row[data-topic-kind="${kind}"]`).evaluate((e) => getComputedStyle(e).borderLeftColor);
    const colours = await Promise.all(["stuck", "only_you", "done"].map(edge));
    expect(new Set(colours).size).toBe(3);
    // No progress card and no status word anywhere.
    await expect(feed(page)).not.toContainText(/\b(Progress|Unread|Pending|steps)\b/i);
    await capture(feed(page), "feed-kinds-desktop");
  });

  test("a report that lists a move for Joe is a plain done card: no amber, no hand, never a Needs you row, its rows kept as text (Joe, 2026-12-30)", async ({ page }) => {
    await open(page, REPORT_WITH_MOVE, 1);
    expect(await kinds(page)).toEqual(["done"]);
    const report = '.fd-row[data-kind="report"]';
    const row = feed(page).locator(report);
    const edge = await row.evaluate((e) => getComputedStyle(e).borderLeftColor);
    expect(edge).not.toBe("rgb(229, 160, 64)");
    await expect(feed(page).locator(`${report} .fd-top .fd-kind .ph`)).not.toHaveClass(/ph-hand-pointing/);
    await expect(feed(page).locator(report)).toContainText("Your move: Check it on the phone");
  });

  test("a blocker that waits on someone else is the quiet waiting card, grey, not stuck", async ({ page }) => {
    // A waiting blocker is a "note from a chat", History's by default: Joe chose the Feed for the kind here so the card is drawn.
    await open(page, WAITING, 1, { feed_kinds: { update: "feed" } });
    expect(await kinds(page)).toEqual(["waiting"]);
    const row = feed(page).locator(".fd-row");
    await expect(row.locator(".fd-top > .fd-kind")).toHaveAttribute("data-tip-name", "Waiting on someone else");
    const [edge, border] = await row.evaluate((e) => [getComputedStyle(e).borderLeftColor, getComputedStyle(document.body).getPropertyValue("--color-border")]);
    expect(edge).not.toBe("rgb(229, 160, 64)");
    expect(border).not.toBe("");
    await capture(feed(page), "feed-kinds-waiting");
  });

  test("hovering a kind mark opens the app's own tip under it: the name, what it means and a real example, never a native title", async ({ page }) => {
    await open(page, HISTORY, 4);
    const mark = feed(page).locator('.fd-row[data-topic-kind="done"] .fd-top > .fd-kind');
    await mark.hover();
    const tip = page.locator(".cc-row-tip.is-rich");
    await expect(tip).toBeVisible();
    await expect(tip.locator(".tip-name")).toHaveText("Done");
    await expect(tip.locator(".tip-meaning")).toHaveText("A chat reports finished work.");
    await expect(tip.locator(".tip-example")).toContainText("For example");
    // Under the mark, left edges aligned, so it never covers the card's own title beside the mark.
    const [m, t] = await Promise.all([mark.boundingBox(), tip.boundingBox()]);
    expect(t!.y).toBeGreaterThanOrEqual(m!.y + m!.height);
    expect(Math.abs(t!.x - m!.x)).toBeLessThan(2);
    await capture(page, "feed-kinds-tooltip-desktop");
    await page.mouse.move(2, 2);
    await expect(tip).toBeHidden();
  });
});

test.describe("Feed card kinds, phone", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 800 } });
  const MAIN = sessionInstance({ session_id: "main", name: "Conductor", pid: 201, cwd: "C:/Projects/conductor", project_id: "p-cc" });

  test("the four kinds fit 390px with their marks and nothing overflows", async ({ page }) => {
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
    const got = await rows.evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.topicKind ?? "").sort());
    expect(got).toEqual(["answer", "done", "only_you", "stuck"]);
    for (let i = 0; i < 4; i++) {
      const geo = await rows.nth(i).evaluate((el) => ({ right: el.getBoundingClientRect().right, scroll: el.scrollWidth - el.clientWidth }));
      expect(geo.right).toBeLessThanOrEqual(390);
      expect(geo.scroll).toBeLessThanOrEqual(1);
    }
    await capture(page.locator("#session-pane"), "feed-kinds-phone");
    // A tap on a kind mark opens its tip, and the tip stays inside the 390px screen.
    await rows.filter({ has: page.locator('.fd-kind[data-tip-name="Done"]') }).locator(".fd-top > .fd-kind").tap();
    const tip = page.locator(".cc-row-tip.is-rich");
    await expect(tip).toBeVisible();
    await expect(tip.locator(".tip-name")).toHaveText("Done");
    const t = (await tip.boundingBox())!;
    expect(t.x).toBeGreaterThanOrEqual(0);
    expect(t.x + t.width).toBeLessThanOrEqual(390);
    await capture(page, "feed-kinds-tooltip-phone");
  });
});

// Round 5 (Feed | History tabs): re-run green, the contract above still holds with the History pane beside the Feed list.

// Reviewed 2026-12-11 (topic cards round 6: a card the user opened or tapped fades, a seen mark is written; this spec's contract still holds).
// Reviewed 2026-12-11: Feed round 7 (the card menu, pins, swipe, Clear all, showToast's close handle) leaves this spec's contract as it is.
// Reviewed for the Feed card menu on a right click (round 7 follow-up): this spec passes unchanged.
// Reviewed 2026-12-12: Feed round 8 (a checklist on a card, clearing with its reason, the answered-by-reply mark) leaves this spec's contract as it is.
// Reviewed 2026-12-12 (topic cards round 10, Drafts panel removed): the contract this spec asserts still holds.
// Reviewed 2026-12-12 (topic cards round 12, tiny yes/no): the contract this spec asserts still holds.
// Reviewed for round 14 (visual slot on the Feed card): the contract here still holds, run green 2026-12-13.

// Reviewed 2026-12-14 (round 15 deleted the Recap: Try again, the recap kind and the recap RPCs are gone; legacy cards still draw): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-14 (round 13 reminders): the contract still holds; run green with the reminder card added.
// Reviewed 2026-12-15 (visual-review fixes: press class, edge fade on a swiped card, phone pane clip): the contract this spec asserts still holds.

// Reviewed 2026-12-15 (draft card Ask again: a bar button and a menu item): the contract this spec asserts still holds; run green, except the swipe and rodge-hold specs, which are red on pristine HEAD too.

// Feed card now has Reply and Close buttons and day-header Clear (2026-12-15): this spec's contract still holds, run green.

// Reviewed 2026-12-15 (one card per job: a Close also writes the topic's gone mark, the Feed's rows fold by job and the phone count counts topics): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-16 (a stopped sub gets an idle-since stamp, a finish that lists not_done rows and a closed topic that needs Joe stay in the Feed): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-16 (Feed contract round 5: a seen quiet card leaves for History at the day change, a shipped release card): the contract this spec asserts still holds, run green.
// Rechecked 2026-12-17: touch sizing now needs (pointer: coarse) too, and this spec's contract still holds.
// Reviewed when a draft card gained its Draft and Note tabs (docs/design/feed-draft-one-card-tabs/): the contract asserted here still holds.
// Reviewed when the Draft and Note tabs began showing only on an open card (docs/design/feed-draft-one-card-tabs/): the contract asserted here still holds.
// Reviewed 2026-12-25 (never-blank loading states: Feed skeleton while loading, boot splash): 510/510 passed against the change.
// pc-2034 reviewed: a report counts once its turn ended, a "working" end too (dashboard-feed.ts turnEnded); this spec's contract holds.
// Reviewed 2026-12-26 (the Feed's Context fold reads a /compact as one quiet line with its hand-over behind a click and drops command stdout lines; contextLineOf added beside normalizeUserMessageText): the contract this spec asserts still holds, run green (auq-reply-slide's phone-page test is red on HEAD too).
// The Feed's two-day age rule (topic-model.ts `olderThanCutoff`) leaves this spec's contract as it was: its cards are fresh or of a kind that needs Joe.
// Reviewed 2026-12-26 (a turn with no report_turn_status ends where the next turn starts or once the chat is idle, dashboard-rows.ts turnEnded/reportClosed; only a chat that reports at all is affected): this spec's fixtures end each turn with a status call or never report, so its contract holds.
// Reviewed 2026-12-26 (Jarvis home R5a: every project's asks are Feed cards on the Jarvis chat only, sorted above the news; its Needs you, tiles and Plan card are gone): nothing this spec asserts changed for a chat that is not Jarvis.
// Reviewed 2026-12-26 (Jarvis home R5b: project faces on the Jarvis chat's Feed cards, a four-card Feed skeleton, Jarvis's own message box text): passes unchanged.
// Reviewed 2026-12-27 (a same-turn report that lists a move of Joe's joins its draft's card and the draft leads it, dashboard-feed.ts joinSameTurnNotes, topic-model.ts cardOf): this spec's contract holds, run green.
// Reviewed 2026-12-29 (a project's page is Jarvis's dashboard scoped to the project, project-page.ts): what this spec asserts is unchanged, run after the change; failures that remain here reproduce without it.
// Reviewed 2026-12-30 (the Jarvis Feed's question cards carry their options as answer buttons, askPickHtml and TinySource.answerPick): what this spec asserts is unchanged, run after the change (jarvis-screen's desktop Feed-order case is red on pristine HEAD too).
// Reviewed 2026-12-30 (a report that lists a move for Joe is a plain done card, never only-you or a Needs you row): the one case that asserted the amber hand was rewritten.
// Reviewed 2026-12-30 (a draft a Jarvis sub wrote in another project reaches the Jarvis Feed, and a sub's turnless finish joins its draft as one card; dashboard-feed.ts joinSub, jarvis-feed.ts jarvisAskCandidates): what this spec asserts is unchanged, run after the change and passing.
