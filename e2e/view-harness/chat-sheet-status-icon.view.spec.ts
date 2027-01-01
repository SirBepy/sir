// Reviewed 2026-12-30 (the Jarvis preview panel and Feed rows list and open every project's pages (preview-panel-selection.ts, shared-mockup-scope.ts, feed-html.ts)): contract unchanged, not re-run: the change only widens the Jarvis chat's preview list.
// asserts: src/views/sessions/chat-dashboard/status-icon.ts, src/views/sessions/chat-dashboard/status-icon.css, src/views/sessions/chat-dashboard/chat-sheet-pref.ts, src/views/sessions/chat-dashboard/chat-dashboard.ts, src/shared/chat/status-line.ts, src/views/sessions/session-thinking-bar.ts
import { test, expect, type Page } from "@playwright/test";
import { capture, mountView, SESSIONS_BASE_INVOKE, sessionInstance, waitForPaneSettled, openChat } from "./harness";

// Round 1 of the desktop chat sheet: a status icon
// sits at the left inside the message box and the status line above it is gone.

const COMMAND = "rg -n prompt-card src";
const history = (withCall: boolean) => ({
  events: [
    { type: "user_message", content: [{ type: "text", text: "Check the modal." }], timestamp: 0, remote_echo: false, is_meta: false },
    ...(withCall ? [{ type: "tool_use", tool_name: "PowerShell", input: { command: COMMAND }, id: "tu-1", timestamp: 0, parent_tool_use_id: null }] : []),
  ],
  oldest_seq: 0,
  newest_seq: 1,
  has_more: false,
});

// `sheet: false` opens the same chat in Messages view, the one place a desktop chat has no icon.
async function open(page: Page, opts: { busy: boolean; sheet: boolean }): Promise<void> {
  await page.setViewportSize({ width: 1000, height: 700 });
  const sess = sessionInstance({ busy: opts.busy, awaiting: null });
  await mountView(page, {
    view: "sessions",
    chatView: opts.sheet ? "dashboard" : "messages",
    invoke: {
      ...SESSIONS_BASE_INVOKE,
      get_settings: { theme: "void", chatView: opts.sheet ? "dashboard" : "messages" },
      list_instances: [sess],
      get_active_sessions: [sess],
      load_history_page: history(opts.busy),
      get_session_drafts: { composer: null, auq: null, held: [], held_updated_at: null },
    },
  });
  await openChat(page, "s1");
  await page.locator("#session-pane .session-composer").first().waitFor();
  await waitForPaneSettled(page);
  if (opts.sheet) await expect(page.locator("#session-pane .cdash")).toBeVisible();
}

const icon = (page: Page) => page.locator("#session-pane .composer-shell > .cs-lead");
const field = (page: Page) => page.locator("#session-pane .composer-shell .composer-input-wrap");

test.describe("chat sheet / status icon", () => {
  test("idle: the chat icon sits inside the box, the hover line says Idle, and nothing moves", async ({ page }) => {
    await open(page, { busy: false, sheet: true });
    await expect(page.locator("#session-pane[data-chat-sheet]")).toHaveCount(1);
    const ib = icon(page).locator(".cs-ib");
    await expect(ib).toHaveAttribute("data-state", "idle");
    const box = (await ib.boundingBox())!;
    expect([box.width, box.height]).toEqual([24, 24]);
    const wrap = (await field(page).boundingBox())!;
    // Empty box: the badge is inside the field at its left end, centred on it (it moves to the top edge
    // once something is typed, see composer-status-badge.view.spec.ts).
    expect(box.x).toBeGreaterThanOrEqual(wrap.x);
    expect(box.x + box.width).toBeLessThan(wrap.x + 60);
    expect(Math.abs(box.y + box.height / 2 - (wrap.y + wrap.height / 2))).toBeLessThanOrEqual(0.5);
    await expect(icon(page).locator(".cs-face-idle")).toHaveClass(/ph-chats-teardrop/);
    // Nothing is left of the status line above the box.
    await expect(page.locator("#session-pane .composer-shell > .session-thinking .thinking-row")).toBeHidden();
    await expect(page.locator("#session-pane .cdash-idle")).toBeHidden();

    const tip = icon(page).locator(".cs-tip");
    await expect(tip).toHaveCSS("opacity", "0");
    await ib.hover();
    await expect(tip).toHaveCSS("opacity", "1");
    await expect(tip.locator(".cs-tip-action")).toHaveText("Idle");
    await expect(tip.locator(".cs-tip-body")).toHaveText(/^(Since .+|Nothing is running)$/);
    await expect(tip).not.toContainText(/click to open/i);
    // The tip sits above the box and is left aligned with the icon.
    const t = (await tip.boundingBox())!;
    expect(t.y + t.height).toBeLessThan(wrap.y);
    expect(Math.abs(t.x - box.x)).toBeLessThanOrEqual(1);
    // Hovering reserves no space.
    expect(await field(page).boundingBox()).toEqual(wrap);
    await capture(page.locator("#session-pane"), "chat-sheet-icon-idle");
  });

  test("working: the call's icon with the light, the tip repeats the status line with the time", async ({ page }) => {
    await open(page, { busy: true, sheet: true });
    const ib = icon(page).locator(".cs-ib");
    await expect(ib).toHaveAttribute("data-state", "busy");
    const work = icon(page).locator(".cs-face-work");
    await expect(work).toHaveCSS("opacity", "1");
    await expect(icon(page).locator(".cs-face-idle")).toHaveCSS("opacity", "0");
    const light = work.locator(":scope > .cs-light");
    expect(await light.evaluate((el) => getComputedStyle(el).animationName)).toBe("cs-turn");
    const copy = light.locator(":scope > .cs-light-g");
    expect(await copy.evaluate((el) => getComputedStyle(el).animationName)).toBe("cs-turn");
    expect(await light.getAttribute("data-g")).toBeTruthy();
    await expect(copy).toHaveText(/./);
    // Only transform turns (the compositor runs it): the spot is a static mask, the glyph copy turns back.
    expect(await light.evaluate((el) => getComputedStyle(el).maskImage)).toContain("radial-gradient");
    expect(await copy.evaluate((el) => getComputedStyle(el).animationDirection)).toBe("reverse");

    const rest = (await field(page).boundingBox())!;
    await ib.hover();
    const tip = icon(page).locator(".cs-tip");
    await expect(tip.locator(".cs-tip-action")).toHaveText("Running a command");
    await expect(tip.locator(".cs-tip-time")).toHaveText(/^\d+:\d{2}$/);
    await expect(tip.locator(".cs-tip-body")).toHaveText(COMMAND);
    await expect(tip).not.toContainText(/click to open/i);
    expect(await field(page).boundingBox()).toEqual(rest);
    await capture(page.locator("#session-pane"), "chat-sheet-icon-working");
  });

  test("a new call patches the icon class without restarting the light", async ({ page }) => {
    await open(page, { busy: true, sheet: true });
    const work = icon(page).locator(".cs-face-work");
    const light = work.locator(":scope > .cs-light");
    await light.evaluate((el) => { (el as HTMLElement & { __keep?: boolean }).__keep = true; });
    await page.evaluate(() => (window as unknown as { __setBusy: (i: string, b: boolean) => void }).__setBusy("", true));
    expect(await light.evaluate((el) => (el as HTMLElement & { __keep?: boolean }).__keep === true)).toBe(true);
    expect(await light.evaluate((el) => getComputedStyle(el).animationName)).toBe("cs-turn");
  });

  test("Messages view keeps today's status line and draws no icon", async ({ page }) => {
    await open(page, { busy: true, sheet: false });
    await expect(page.locator("#session-pane[data-chat-sheet]")).toHaveCount(0);
    await expect(page.locator("#session-pane .cs-lead")).toHaveCount(0);
    await expect(page.locator("#session-pane .session-thinking .thinking-row")).toBeVisible();
  });

  test("a sub has its own dashboard and the same icon, which opens its chat (pc-2054)", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const cwd = "C:/Projects/cv-site";
    const main = sessionInstance({ session_id: "main", name: "CV redesign", pid: 101, cwd, busy: false, awaiting: null });
    const sub = sessionInstance({ session_id: "sub-work", name: "Footer", pid: 102, cwd, subchat_of: "main", busy: true, awaiting: null });
    const sessions = [main, sub];
    await mountView(page, {
      view: "sessions",
      chatView: "dashboard",
      invoke: {
        ...SESSIONS_BASE_INVOKE,
        get_settings: { theme: "void", chatView: "dashboard" },
        list_instances: sessions,
        get_active_sessions: sessions,
        list_subchats_on: ["main"],
        load_history_page: history(false),
        load_dashboard_digest: { events: [] },
        list_subchat_cards: [], list_session_images: { images: [] }, list_chat_questions: { questions: [] },
        list_done_history: { subs: [], total: 0 }, list_previews: [],
        get_sub_brief: { brief: null },
        get_session_drafts: { composer: null, auq: null, held: [], held_updated_at: null },
      },
    });
    await openChat(page, "main");
    await expect(page.locator("#session-pane .cs-lead")).toHaveCount(1);
    await page.locator('#session-pane .cdash-plan .pf-ti[data-chat="sub-work"]').click({ button: "right" });
    await page.locator(".sx-menu .smore-item", { hasText: /^Open$/ }).click();
    await expect(page.locator("#session-pane .session-header .sub-back-btn")).toBeVisible();
    await expect(page.locator("#session-pane .cs-lead")).toHaveCount(1);
    await expect(page.locator("#session-pane[data-chat-sheet]")).toHaveCount(1);
    await expect(page.locator("#session-pane .cdash")).toBeVisible();
  });
});

// Reviewed 2026-12-11 (chat sheet round 2 adds the open face to the icon; the idle, working and sub assertions here are unchanged)

// Reviewed 2026-12-11 (chat sheet round 3: the status line moves into the open sheet; assertions here unchanged)
// Reviewed 2026-12-11 (the sheet's transcript draws Started sub rows, sub-rows.ts): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-11: round 5 sub split touched chat-dashboard.ts, chat-sheet.* and sub-rows.ts; this spec's contract is unchanged.
// Reviewed 2026-12-11: the sub pane gained a step line; assertions unchanged.

// Reviewed 2026-12-11 (the phone draws no latest-message strip, and its Settings row is gone): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-12 (topic cards round 10, Drafts panel removed): the contract this spec asserts still holds.
// Reviewed 2026-12-12 (topic cards round 12, tiny yes/no): the contract this spec asserts still holds.
// Reviewed 2026-12-14 (the phone's chat is a sheet from the status icon, two pages, chat-sheet-gate.ts now on for the phone's pages): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-14 (round 13 reminders): the contract still holds; run green with the reminder card added.
// Reviewed 2026-12-15: Feed gate without a timer, History pages of ten; this spec ran green or is red on HEAD.

// Reviewed 2026-12-15 (draft card Ask again: a bar button and a menu item): the contract this spec asserts still holds; run green, except the swipe and rodge-hold specs, which are red on pristine HEAD too.

// Reviewed 2026-12-15 (sub hover card gains job type and model words, Feed sub icons hover too): what this spec asserts is unchanged, run after it and passing.

// Reviewed 2026-12-16 (status icon tip is two fixed rows, hover lights the circle): idle and working assertions updated for the rows; the rest unchanged and passing.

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
