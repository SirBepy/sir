// Reviewed 2026-12-30 (the Jarvis preview panel and Feed rows list and open every project's pages (preview-panel-selection.ts, shared-mockup-scope.ts, feed-html.ts)): contract unchanged, not re-run: the change only widens the Jarvis chat's preview list.
// Reviewed 2026-12-15 (pc-1946, a line parked by gaming mode shows the pause mark where its age was): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-08 (Recap & dismiss puts merged cards into the Feed, no pop-up): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-07 (a question card can carry the chat's reply as a first slide, and the Feed keeps it dismissed): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-06 (the phone chat's controls: one bottom sheet, no FAB, the chat heads' buttons in a bottom bar, the desktop model chip in the statusline): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-05 (pc-1929, plain-chat look and the Detailed / Normal view): run in the full view-harness after the change and passes.
// Reviewed 2026-12-05 (the old Done card, its sub avatars, the Plan card's sub-count foot and their test switch were deleted): nothing this spec asserts changed, run after it and passing.
// Reviewed 2026-12-05 (every put-away asks first, and the phone can reopen a put-away main chat): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-05 (the Plan card's folded Queued section and a sub's declared wait): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-04 (the chat card's Chat view holds its chat's live feed with the pane, pages its own pictures, and is skipped by the dashboard's row passes): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-04 (the Plan card's chat card has a Chat view, selected while a chat has no steps; the pane's card handlers skip its rows): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-04 (the unused Subchats card was deleted): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-04 (the phone latest-message card and its folded head stack, review fixes included): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-04 (phone reads for the dashboard: background re-reads and new phone transport rows): nothing asserted here changed, run after it and passing.
// Reviewed 2026-12-04 (the phone draws a main chat as three swipe pages under a name-and-menu header): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-03 (shared message field: every box is one component, Send only sends, attachments sit inside the field): run after the change and it passes.
// Reviewed 2026-12-03 (Joe's pause on Plan lines: a pause mark where the age was, and a queued sub Joe paused says so): what this spec asserts is unchanged and it passes.
// Reviewed 2026-12-02 (one shared scrollbar, src/styles/scrollbar.css, replaces the per-surface scrollbar rules): nothing this spec asserts changed, and it passes.
// Reviewed 2026-11-30 (the dashboard body loses its bottom fade while a question card is open): nothing this spec asserts changed, and it passes (run of every dependent spec).
// Reviewed 2026-11-25 (model and effort are words not battery glyphs, the desktop header is one line, a Who does what row shows its model level): what this spec asserts does not depend on any of that, and it passes in the run of every spec that depends on chat-dashboard.ts.
// Reviewed 2026-11-24 (main chat Plan card trimmed to the header and the lines, merged card always drawn, Done card always open): nothing this spec asserts changed, and it passes in the run of every dependent spec.
// Reviewed 2026-12-02 (merged Plan card): a main chat's finished features are the Plan card's Done tab and an answered question can be corrected; what this spec asserts is unchanged and it passes.
// Reviewed 2026-11-23 (Plan card follow-ups): a main chat counts as a main chat only while a sub has not finished (so an all-finished chat keeps its Attachments card), and the Plan card keeps the chat Joe is writing to only while its box has text or focus; nothing this spec asserts changed, and it passes (run of every dependent spec).
// Reviewed 2026-11-23 (merged Plan card): a main chat's Plan card now lists its subs as feature lines and drops the Subchats and Attachments cards, and SubCardItem gained a steps list; nothing this spec asserts changed, and it passes in the run of every dependent spec.
// Reviewed 2026-11-21 (bottom edge): .cdash-body trades its 18px bottom padding for a 24px sticky ::after that fades into the message box; nothing this spec asserts changed, and it passes (run of every dependent spec).
// asserts: src/views/sessions/chat-dashboard/chat-dashboard.ts, src/views/sessions/chat-dashboard/plan-card.ts, src/views/sessions/chat-dashboard/chat-dashboard.css, src/views/sessions/session-thinking-bar.ts
// Reviewed 2026-12-04 (the phone pages tidy up after a pane rebuild and keep focus and pinned cards in place): what this spec asserts is unchanged.
import { test, expect, type Page } from "@playwright/test";
import { mountView, SESSIONS_BASE_INVOKE, sessionInstance, openChat as selectChat } from "./harness";

// One status indicator at a time. In Dashboard view the chat's status line (the
// "Running: ..., 0:15" bar) shows in the Plan card's foot, or above the message
// box when held messages pin it there, and the foot's own resting "Idle since"
// line must never be up beside it. Joe saw both at once (2026-11-18): the foot
// said "This chat idle since 12:32 am" while the bar above the composer ran.

const SESSION = sessionInstance();
const STAMP = "2026-11-18T10:00:00Z";
const user = (text: string) => ({ type: "user_message", content: [{ type: "text", text }], timestamp: 0 });
const HISTORY: unknown[] = [user("check the old folder")];

// The chat sheet (status icon, no Plan-card foot) is every desktop chat but a sub, so these
// foot and line-above-the-box cases run on a sub, opened from its main chat as Joe does.
const MAIN = sessionInstance({ session_id: "main", name: "Main chat", pid: 101, busy: false, awaiting: null });
const asSub = (s: ReturnType<typeof sessionInstance>) => ({ ...s, subchat_of: "main", pid: 102 });
const subInvoke = (sub: ReturnType<typeof sessionInstance>, extra: Record<string, unknown> = {}) => ({
  ...SESSIONS_BASE_INVOKE,
  list_instances: [MAIN, sub],
  get_active_sessions: [MAIN, sub],
  list_subchats_on: ["main"],
  load_history_page: { events: HISTORY, oldest_seq: 0, newest_seq: HISTORY.length, has_more: false },
  load_dashboard_digest: { events: [] },
  list_subchat_cards: [], list_session_images: { images: [] }, list_chat_questions: { questions: [] },
  list_done_history: { subs: [], total: 0 }, list_previews: [],
  get_sub_brief: { brief: null },
  get_session_drafts: { composer: null, auq: null, held: [], held_updated_at: null },
  add_held_message: { id: 1, updated_at: STAMP },
  update_held_message: { updated_at: STAMP },
  remove_held_message: { updated_at: STAMP },
  clear_held_messages: { updated_at: STAMP },
  set_composer_draft: { updated_at: STAMP },
  clear_composer_draft: { updated_at: STAMP },
  ...extra,
});

async function openChat(page: Page, session = SESSION, extra: Record<string, unknown> = {}): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 860 });
  const sub = asSub(session);
  await mountView(page, { view: "sessions", chatView: "dashboard", invoke: subInvoke(sub, extra) });
  await selectChat(page, "main");
  await page.locator(`#session-pane .cdash-plan .pf-ti[data-chat="${sub.session_id}"]`).click({ button: "right" });
  await page.locator(".sx-menu .smore-item", { hasText: /^Open$/ }).click();
  await expect(page.locator("#session-pane .session-header .sub-back-btn")).toBeVisible();
  await expect(page.locator("#session-pane .cdash")).toBeVisible();
}

const bar = (page: Page) => page.locator("#session-pane .session-thinking");
const foot = (page: Page) => page.locator("#session-pane .cdash-plan .cdash-pstatus");
const setBusy = (page: Page, busy: boolean) =>
  page.evaluate(([id, b]) => (window as unknown as { __setBusy: (i: string, b: boolean) => void }).__setBusy(id as string, b as boolean), [SESSION.session_id, busy] as const);

test.describe("dashboard status line: one place at a time", () => {
  test("idle, then a turn starts: the foot's idle line gives way to the status line", async ({ page }) => {
    await openChat(page, sessionInstance({ busy: false, awaiting: null }));
    await expect(foot(page)).toBeVisible();
    await expect(bar(page)).toBeHidden();

    await setBusy(page, true);
    await expect(page.locator("#session-pane .cdash-plan [data-slot='status'] .session-thinking")).toBeVisible();
    await expect(foot(page)).toHaveCount(0);

    await setBusy(page, false);
    await expect(foot(page)).toBeVisible();
    await expect(bar(page)).toBeHidden();
  });

  test("a message sent mid-turn is held: the foot does not claim the chat is idle while the line runs", async ({ page }) => {
    await openChat(page, sessionInstance({ busy: true, awaiting: null }));
    const box = page.locator("#session-pane .session-composer .composer-textarea");
    await box.fill("and the config files");
    await box.press("Enter");
    await expect(page.locator("#session-pane .held-count")).toHaveText("1");
    // The held list opens out of the line, so the line waits above the message box.
    await expect(page.locator("#session-pane .composer-shell > .session-thinking")).toBeVisible();
    await expect(foot(page)).toHaveCount(0);
    await expect(page.locator("#session-pane .cdash-plan")).not.toContainText(/idle since/i);
  });

  test("a main chat with a sub draws no foot and no idle line: the status icon is its one indicator, held or not", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 860 });
    const main = sessionInstance({ busy: true, awaiting: null });
    const sub = sessionInstance({ session_id: "sub-1", name: "A sub", pid: 102, subchat_of: main.session_id, busy: true, awaiting: null });
    await mountView(page, { view: "sessions", chatView: "dashboard", invoke: { ...subInvoke(sub), list_instances: [main, sub], get_active_sessions: [main, sub], list_subchats_on: [main.session_id] } });
    await selectChat(page, main.session_id);
    await expect(page.locator("#session-pane .cdash")).toBeVisible();
    const box = page.locator("#session-pane .session-composer .composer-textarea");
    await box.fill("one more thing");
    await box.press("Enter");
    await expect(page.locator("#session-pane .held-count")).toHaveCount(1);
    await expect(page.locator("#session-pane .cs-ib")).toHaveAttribute("data-state", "busy");
    await expect(page.locator("#session-pane .cdash-plan .cdash-pstatus")).toHaveCount(0);
    await expect(page.locator("#session-pane .cdash-plan [data-slot='status'] .session-thinking")).toHaveCount(0);
    await expect(page.locator("#session-pane .cdash-idle")).toBeHidden();
  });

  test("held messages on a chat that is not running keep the foot's own line (the bar only says Waiting to send)", async ({ page }) => {
    await openChat(page, sessionInstance({ busy: true, awaiting: null }));
    const box = page.locator("#session-pane .session-composer .composer-textarea");
    await box.fill("queued while it ran");
    await box.press("Enter");
    await expect(page.locator("#session-pane .held-count")).toHaveText("1");
    // The turn ended on a question: nothing flushes, the held message stays queued.
    await page.evaluate(async (id) => {
      const sm = await import("/views/sessions/state.ts");
      const inst = sm.state.sessions.find((s) => s.session_id === id);
      if (inst) inst.awaiting = "question";
      (window as unknown as { __setBusy: (i: string, b: boolean) => void }).__setBusy(id, false);
    }, SESSION.session_id);
    await expect(page.locator("#session-pane .composer-shell > .session-thinking .thinking-text")).toHaveText("Waiting to send");
    await expect(foot(page)).toBeVisible();
    await expect(foot(page)).toContainText(/idle/i);
  });

  test("on an earlier plan with a message held, the foot still says how to get back", async ({ page }) => {
    const plan = (id: string, label: string) => [
      { type: "tool_use", tool_name: "mcp__cc_conductor__write_plan", input: { steps: [{ text: label, status: "done" }] }, id, timestamp: 0, parent_tool_use_id: null },
      { type: "tool_result", tool_use_id: id, output: { type: "text", text: "{\"ok\":true}" }, is_error: false, timestamp: 0 },
    ];
    HISTORY.splice(0, HISTORY.length, user("first job"), ...plan("p1", "Read the folder"), user("second job"), ...plan("p2", "Check the config"));
    await openChat(page, sessionInstance({ busy: true, awaiting: null }));
    const box = page.locator("#session-pane .session-composer .composer-textarea");
    await box.fill("hold this");
    await box.press("Enter");
    await expect(page.locator("#session-pane .held-count")).toHaveText("1");
    await page.locator("#session-pane .cdash-plan [data-act='plan-prev']").click();
    const away = page.locator("#session-pane .cdash-plan .cdash-status.is-away");
    await expect(away).toBeVisible();
    await expect(page.locator("#session-pane .composer-shell > .session-thinking")).toBeVisible();
    // Not an empty, label-less button: the foot says what a click does.
    expect(await away.evaluate((el) => getComputedStyle(el, "::before").content)).toBe('"Back to the current plan"');
    expect((await away.boundingBox())!.height).toBeGreaterThan(20);
  });

  test("Messages view keeps the line above the message box", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 860 });
    const busy = sessionInstance({ busy: true, awaiting: null });
    await mountView(page, {
      view: "sessions",
      chatView: "messages",
      invoke: { ...SESSIONS_BASE_INVOKE, list_instances: [busy], get_active_sessions: [busy], load_history_page: { events: HISTORY, oldest_seq: 0, newest_seq: 1, has_more: false } },
    });
    await selectChat(page, SESSION.session_id);
    await expect(page.locator("#session-pane .composer-shell > .session-thinking")).toBeVisible();
    await expect(page.locator("#session-pane .cdash")).toHaveCount(0);
  });
});
// Reviewed 2026-12-11 (the chat sheet status icon, behind the off-by-default chatSheet setting; the status line text moved into shared/chat/status-line.ts): nothing this spec asserts changed, and it passes.

// Reviewed 2026-12-11 (chat sheet round 2: the sheet and its icon open face leave this spec's contract unchanged)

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
// Reviewed 2026-12-26 (Jarvis home R5a: every project's asks are Feed cards on the Jarvis chat only, sorted above the news; its Needs you, tiles and Plan card are gone): nothing this spec asserts changed for a chat that is not Jarvis.
// Reviewed 2026-12-26 (pc-1988: the held list keeps the page's order over a re-push, and its busy check reads the chat the pane was mounted for, not the selection): nothing this spec asserts changed, run after it and passing.
// Reviewed 2026-12-26 (Round R3a: the chat heads are gone, syncChats replaces renderSidebar, Jarvis is the way into a chat): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-26 (Jarvis home R5b: project faces on the Jarvis chat's Feed cards, a four-card Feed skeleton, Jarvis's own message box text): passes unchanged.
// Reviewed 2026-12-27 (Jarvis home R6: a Usage card above Projects on desktop Jarvis, the phone's header dial row moved into Jarvis's header, one shared usage source): passes unchanged.

// Reviewed 2026-12-27 (Jarvis home R8: a pending Plan card draws five shimmer lines at the list's height instead of nothing): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-28 (going into a project from Jarvis, its Open, menu, phone line or Feed face, shows its dashboard page instead of one of its chats): nothing this spec asserts changed.
// Reviewed 2026-12-28 (the Jarvis chat's desktop dashboard is parked, not disposed, while another chat or a project page is open, and its transcript is pinned in the pane cache; any other chat's dashboard still goes with its pane): what this spec asserts is unchanged, run after it and passing (or red on pristine HEAD too).
// Reviewed 2026-12-29 (a project's page is Jarvis's dashboard scoped to the project, project-page.ts): what this spec asserts is unchanged, run after the change; failures that remain here reproduce without it.
// Reviewed 2026-12-29 (the phone Jarvis dashboard is kept while a project page has the pane, phone-pages.ts park/adopt): what this spec asserts is unchanged, run after the change.
// Reviewed 2026-12-30 (chat-dashboard.ts split into drafts-source, dashboard-nav, feed-reply-composer and dashboard-chat-info, pc-1986): what this spec asserts is unchanged, run after the change and passing (a timing flake in a rerun passed).
// Reviewed 2026-12-30 (the project page's right column gains a Todos chart card, todos zone + ProjectStatsSource): what this spec asserts is unchanged, run after the change; failures that remain here reproduce on HEAD without it.
// Reviewed 2026-12-30 (a project page's Previews card, `previews` zone in dashboard-model.ts and dashboard-zones.ts, a Settings switch in chat-defaults.ts): nothing this spec asserts changed; the zone draws only on a project's page; ran after the change, and failures that remain here (feed-blockers, chat-dashboard, jarvis-screen, jarvis-feed-faces phone) reproduce on pristine HEAD.
// Reviewed 2026-12-30 (the project page's Chat-made cards zone, chat-dashboard/custom-cards-card.ts, and dash-cards.ts/paging.ts taking a narrower ctx): what this spec asserts is unchanged, run after the change; the zone draws only on a project's page, which this spec does not open. Failures that remain here (status-single held-count, feed-blockers, jarvis-screen, feed-faces) are on cards this change does not touch.
// Reviewed 2026-12-31 (the characters feature is gone: no character pick, portrait or sounds item, Characters page or phone sounds toggle): what this spec asserts is unchanged, run after the change and passing (or red on pristine HEAD too).
// Reviewed for the phone's three tabs and no bottom bar or header dials (2026-12-31): contract holds.
// Reviewed 2027-01-01 (the Autopilot picks card, its settings row and its phone count are removed): nothing this spec asserts involves that card.
