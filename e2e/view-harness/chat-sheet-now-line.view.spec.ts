// Reviewed 2026-12-30 (the Jarvis preview panel and Feed rows list and open every project's pages (preview-panel-selection.ts, shared-mockup-scope.ts, feed-html.ts)): contract unchanged, not re-run: the change only widens the Jarvis chat's preview list.
// asserts: src/views/sessions/chat-dashboard/sheet-now-line.ts, src/views/sessions/chat-dashboard/chat-sheet.ts, src/views/sessions/chat-dashboard/chat-sheet.css, src/views/sessions/session-thinking-bar.ts, src/views/sessions/chat-dashboard/chat-dashboard.ts
import { test, expect, type Page } from "@playwright/test";
import { capture, invokeCalls, mountView, SESSIONS_BASE_INVOKE, sessionInstance, waitForPaneSettled, openChat } from "./harness";

// Round 3 of the desktop chat sheet: the open sheet's foot holds the thinking bar's own node as
// the status line (lit call icon, text, elapsed time, red Stop square); the detail block is gone
// there and a plain chat keeps it.

const COMMAND = "rg -n prompt-card src";
const STAMP = "2026-12-11T10:00:00Z";
const history = (withCall: boolean) => ({
  events: [
    { type: "user_message", content: [{ type: "text", text: "Check the modal." }], timestamp: 0, remote_echo: false, is_meta: false },
    ...(withCall ? [{ type: "tool_use", tool_name: "PowerShell", input: { command: COMMAND }, id: "tu-1", timestamp: 0, parent_tool_use_id: null }] : []),
  ],
  oldest_seq: 0,
  newest_seq: 1,
  has_more: false,
});

async function open(page: Page, opts: { busy: boolean; sheet?: boolean }): Promise<void> {
  await page.setViewportSize({ width: 1000, height: 700 });
  const sess = sessionInstance({ busy: opts.busy, awaiting: null });
  await mountView(page, {
    view: "sessions",
    chatView: opts.sheet === false ? "messages" : "dashboard",
    invoke: {
      ...SESSIONS_BASE_INVOKE,
      get_settings: { theme: "void", chatView: opts.sheet === false ? "messages" : "dashboard" },
      list_instances: [sess],
      get_active_sessions: [sess],
      load_history_page: history(opts.busy),
      cancel_turn: null,
      get_session_drafts: { composer: null, auq: null, held: [], held_updated_at: null },
      add_held_message: { id: 1, updated_at: STAMP },
      update_held_message: { updated_at: STAMP },
      remove_held_message: { updated_at: STAMP },
      clear_held_messages: { updated_at: STAMP },
    },
  });
  await openChat(page, "s1");
  await page.locator("#session-pane .session-composer").first().waitFor();
  await waitForPaneSettled(page);
  if (opts.sheet !== false) await expect(page.locator("#session-pane .cdash")).toBeVisible();
}

const lead = (page: Page) => page.locator("#session-pane .cs-ib");
const now = (page: Page) => page.locator("#session-pane .cs-panel > .cs-now");
const bar = (page: Page) => page.locator("#session-pane .session-thinking");
const stop = (page: Page) => page.locator("#session-pane .cs-now .thinking-pause-btn");
const cancels = async (page: Page) => (await invokeCalls(page)).filter((c) => c.cmd === "cancel_turn").length;

test.describe("chat sheet / status line", () => {
  test("working: the bar's own node moves into the sheet's foot and says what runs, with the time and a red Stop", async ({ page }) => {
    await open(page, { busy: true });
    await lead(page).click();
    await expect(page.locator("#session-pane[data-sheet-open]")).toHaveCount(1);
    // The same node as the pane's one bar, not a copy.
    await expect(bar(page)).toHaveCount(1);
    await expect(now(page).locator(".session-thinking")).toBeVisible();
    await expect(now(page).locator(".thinking-text")).toHaveText(`Running: ${COMMAND}`);
    await expect(now(page).locator(".thinking-elapsed")).toHaveText(/^\d+:\d{2}$/);
    const row = (await now(page).boundingBox())!;
    expect(row.height).toBeGreaterThanOrEqual(32);
    expect(row.height).toBeLessThan(40);
    expect(await now(page).evaluate((el) => getComputedStyle(el).borderTopStyle)).toBe("dashed");
    // The lit call icon: a 24px cell with the circling light.
    const icon = now(page).locator(".thinking-icon");
    await expect(icon).toBeVisible();
    expect((await icon.boundingBox())!.width).toBe(24);
    const light = icon.locator(":scope > .cs-light");
    expect(await light.getAttribute("data-g")).toBeTruthy();
    expect(await light.evaluate((el) => getComputedStyle(el).animationName)).toBe("cs-turn");
    expect(await light.locator(".cs-light-g").evaluate((el) => getComputedStyle(el).animationName)).toBe("cs-turn");
    // Stop: a 24px target, red, titled Stop, with no hover needed.
    await expect(stop(page)).toHaveAttribute("title", "Stop");
    await expect(stop(page)).toHaveCSS("opacity", "1");
    expect((await stop(page).boundingBox())!.width).toBe(24);
    expect(await stop(page).evaluate((el) => getComputedStyle(el).color)).toBe(await page.evaluate(() => {
      const probe = document.createElement("i");
      probe.style.color = "var(--color-danger)";
      document.body.append(probe);
      const c = getComputedStyle(probe).color;
      probe.remove();
      return c;
    }));
    await capture(page.locator("#session-pane"), "chat-sheet-now-working");
  });

  test("Stop cancels the turn from the open sheet; there is none while the sheet is shut", async ({ page }) => {
    await open(page, { busy: true });
    await expect(stop(page)).toHaveCount(0);
    await expect(bar(page).locator(".thinking-row")).toBeHidden();
    await lead(page).click();
    await stop(page).click();
    await expect.poll(() => cancels(page)).toBe(1);
  });

  test("the elapsed time ticks in place: the row and its nodes are never rebuilt", async ({ page }) => {
    await open(page, { busy: true });
    await lead(page).click();
    const el = now(page).locator(".thinking-elapsed").first();
    await el.evaluate((n) => { (n as HTMLElement & { __keep?: boolean }).__keep = true; });
    const first = await el.textContent();
    await expect.poll(async () => await el.textContent(), { timeout: 5000 }).not.toBe(first);
    expect(await el.evaluate((n) => (n as HTMLElement & { __keep?: boolean }).__keep === true)).toBe(true);
  });

  test("the opened detail block is unreachable in the sheet and the bar returns home after the close", async ({ page }) => {
    await open(page, { busy: true });
    await lead(page).click();
    await expect(now(page).locator(".thinking-caret")).toBeHidden();
    await now(page).locator(".thinking-main").evaluate((el) => (el as HTMLElement).click());
    // A beat for a wrongly opened block to show up before asserting its absence.
    await page.waitForTimeout(150);
    await expect(bar(page)).not.toHaveClass(/is-open/);
    await expect(now(page).locator(".thinking-detail")).toBeHidden();
    await lead(page).click();
    await expect(page.locator("#session-pane[data-sheet-open]")).toHaveCount(0);
    await expect(page.locator("#session-pane .composer-shell > .session-thinking")).toHaveCount(1);
    await expect(now(page).locator(".session-thinking")).toHaveCount(0);
  });

  test("idle: the foot says when the chat went idle", async ({ page }) => {
    await open(page, { busy: false });
    await lead(page).click();
    await expect(now(page).locator(".cs-idle")).toBeVisible();
    await expect(now(page).locator(".cs-idle-text")).toHaveText(/^Idle( since .+)?$/);
    await expect(now(page).locator(".cs-idle .ph-chats-teardrop")).toBeVisible();
    await capture(page.locator("#session-pane"), "chat-sheet-now-idle");
  });

  test("a held message keeps anchoring to the same node inside the open sheet, and Stop steps aside for it", async ({ page }) => {
    await open(page, { busy: true });
    const box = page.locator("#session-pane .session-composer .composer-textarea");
    await box.fill("and the config files");
    await box.press("Enter");
    await expect(page.locator("#session-pane .held-count")).toHaveText("1");
    await lead(page).click();
    // The chip stays in the message box; its list opens out of the bar, which now sits in the sheet.
    await page.locator("#session-pane .held-chip").click();
    await expect(now(page).locator(".held-dropdown")).toBeVisible();
    await expect(now(page).locator(".held-send-now")).toBeVisible();
    await expect(stop(page)).toBeHidden();
    await expect(bar(page)).toHaveCount(1);
  });

  test("Messages view keeps today's bar and its detail block (a main chat's sheet drops the block)", async ({ page }) => {
    await open(page, { busy: true, sheet: false });
    await expect(page.locator("#session-pane .cs-now")).toHaveCount(0);
    await bar(page).locator(".thinking-main").click();
    await expect(bar(page)).toHaveClass(/is-open/);
    await expect(bar(page).locator(".thinking-detail")).toBeVisible();
  });
});
// Reviewed 2026-12-11 (the sheet's transcript draws Started sub rows, sub-rows.ts): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-11: round 5 sub split touched chat-dashboard.ts, chat-sheet.* and sub-rows.ts; this spec's contract is unchanged.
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

// Reviewed 2026-12-16 (status icon hover lights the circle, the tip is two fixed rows, snapshot gained fields): the contract this spec asserts still holds; run green.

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
// Reviewed 2026-12-26 (a glyph read that misses puts the sheet line's light out): a real browser reads the glyph, so what this spec asserts is unchanged.
// Reviewed 2026-12-26 (Jarvis home R5a: every project's asks are Feed cards on the Jarvis chat only, sorted above the news; its Needs you, tiles and Plan card are gone): nothing this spec asserts changed for a chat that is not Jarvis.
// Reviewed 2026-12-26 (pc-1988: the held list keeps the page's order over a re-push, and its busy check reads the chat the pane was mounted for, not the selection): nothing this spec asserts changed, run after it and passing.
// Reviewed 2026-12-26 (Round R3a: the chat heads are gone, syncChats replaces renderSidebar, Jarvis is the way into a chat): what this spec asserts is unchanged, run after it and passing.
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
