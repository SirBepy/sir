// Reviewed 2026-12-30 (a project page's Ship card, `ship` zone in dashboard-model.ts and dashboard-zones.ts, `ship` figures in project-scope-source.ts, shipPending in dash-sections.ts, a Settings switch in chat-defaults.ts): nothing this spec asserts changed; the zone draws only on a project's page; ran after the change, and failures that remain (chat-dashboard:176, jarvis-screen:20) reproduce on pristine HEAD.
// Reviewed 2026-12-30 (the Jarvis preview panel and Feed rows list and open every project's pages (preview-panel-selection.ts, shared-mockup-scope.ts, feed-html.ts)): contract unchanged, not re-run: the change only widens the Jarvis chat's preview list.
// Reviewed 2026-12-24 (a sub answer joins its same-turn draft in dashboard-feed.ts and a sub card gains a turn field): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-10 (a sub's do_this, correction and finish your_move/not_done rows reach the Feed, handoff rows leave it): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-08 (Recap & dismiss puts merged cards into the Feed, no pop-up): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-07 (a question card can carry the chat's reply as a first slide, and the Feed keeps it dismissed): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-06 (the phone chat's controls: one bottom sheet, no FAB, the chat heads' buttons in a bottom bar, the desktop model chip in the statusline): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-05 (one Plan and Done line per named feature, features-model.ts): this spec names no feature, so nothing it asserts changed, and it passes.
// Reviewed 2026-12-05 (every put-away asks first, and the phone can reopen a put-away main chat): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-05 (the Plan card's folded Queued section and a sub's declared wait): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-04 (the chat card's Chat view holds its chat's live feed with the pane, pages its own pictures, and is skipped by the dashboard's row passes): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-04 (the Plan card's chat card has a Chat view, selected while a chat has no steps; the pane's card handlers skip its rows): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-04 (a resolved red sub message stays listed in the Feed until dismissed): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-04 (the unused Subchats card was deleted): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-04 (the phone latest-message card and its folded head stack, review fixes included): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-04 (phone reads for the dashboard: background re-reads and new phone transport rows): nothing asserted here changed, run after it and passing.
// Reviewed 2026-12-04 (the phone draws a main chat as three swipe pages under a name-and-menu header): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-11-25 (model and effort are words, not battery glyphs; the desktop chat header is one line with one text chip): nothing this spec asserts changed, and it passes in the full view-suite run.
// Reviewed 2026-11-23 (Plan card follow-ups): a main chat counts as a main chat only while a sub has not finished (so an all-finished chat keeps its Attachments card), and the Plan card keeps the chat Joe is writing to only while its box has text or focus; nothing this spec asserts changed, and it passes (run of every dependent spec).
// Reviewed 2026-11-23 (merged Plan card): a main chat's Plan card now lists its subs as feature lines and drops the Subchats and Attachments cards, and SubCardItem gained a steps list; nothing this spec asserts changed, and it passes in the run of every dependent spec.
// Reviewed 2026-11-23 (merged Plan card, tracker marks): dashboard-zones.ts draws a ticket link row with its tracker's outline mark; nothing this spec asserts changed, and it passes (run of every dependent spec).
// asserts: src/shared/chat/dashboard/dashboard-model.ts, src/views/sessions/chat-dashboard/chat-dashboard.ts, src/shared/chat/subchat-cards.ts
// Reviewed 2026-12-04 (the phone pages tidy up after a pane rebuild and keep focus and pinned cards in place): what this spec asserts is unchanged.
import { test, expect, type Page } from "@playwright/test";
import { mountView, SESSIONS_BASE_INVOKE, sessionInstance, openChat } from "./harness";

// A main chat's subs report back with finish cards. One that answers Joe's question is a row of the
// Feed, and Messages view draws each card in the transcript.

const CWD = "C:/Projects/conductor";
const MIN = 60_000;
const NOW = Date.now();
const MAIN = sessionInstance({ session_id: "main", name: "App polish batch", pid: 101, cwd: CWD });
const sub = (id: string, name: string, pid: number, startedAt = "2026-11-17T08:00:00Z") =>
  sessionInstance({ session_id: id, name, pid, cwd: CWD, subchat_of: "main", subchat_finished: true, awaiting: "done", busy: false, started_at: startedAt });
// Two chats carry the id pc-0031: the build, then a review. The other two stand alone.
const SUBS = [
  sub("sub-a", "pc-0031-dup-subchat-toggle", 102, "2026-11-17T08:00:00Z"),
  sub("sub-c", "pc-0031-review", 105, "2026-11-17T09:00:00Z"),
  sub("sub-b", "hide-chips-on-input", 103),
  sub("sub-q", "why-slow", 104),
];

const finish = (id: string, subId: string, name: string, ts: number, verdict: string, text: string, over: Record<string, unknown> = {}) => ({
  id, ts, parent_id: "main", kind: "finish", sub_id: subId, sub_name: name, round: 1, model: "sonnet", effort: "high",
  verdict, tone: "good", text, points: [], done: ["Root cause found"], not_done: [], waiting_on: [], your_move: [],
  facts: null, sum: null, set_key: null, ...over,
});

const SEND = "mcp__cc_conductor__send_message";
const T_FIRST = NOW - 30 * MIN;
const HISTORY = [
  { type: "user_message", content: [{ type: "text", text: "fix these three things" }], timestamp: T_FIRST, remote_echo: false, is_meta: false, author_session_id: null },
  { type: "tool_use", tool_name: SEND, input: { kind: "report", verdict: "3 jobs handed to subs", text: "All three run as subs." }, id: "m1", timestamp: T_FIRST + 1000, parent_tool_use_id: null },
  { type: "tool_result", tool_use_id: "m1", output: { type: "text", text: "{\"ok\":true}" }, is_error: false, timestamp: 0 },
];

const CARDS = [
  // Older than the loaded page: the dashboard hides the transcript, so no older page ever loads.
  finish("f-old", "sub-b", "hide-chips-on-input", T_FIRST - 60 * MIN, "Chips hide while typing", "The draft screen's chip row hides with text in the box."),
  finish("f-a", "sub-a", "pc-0031-dup-subchat-toggle", NOW - 10 * MIN, "pc-0031: Not two toggles", "Use subchats and Plain chat instead are separate cards; a CSS tie painted the hidden one."),
  finish("f-c", "sub-c", "pc-0031-review", NOW - 3 * MIN, "pc-0031: review fixes in, still a go", "Review found no blockers."),
  finish("f-q", "sub-q", "why-slow", NOW - 5 * MIN, "The history read is not it", "Chat open spends its time in the bulk load.", { question: "Why is chat open slow?" }),
];

async function openMain(page: Page, chatView: "dashboard" | "messages"): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 900 });
  await mountView(page, {
    view: "sessions",
    chatView,
    invoke: {
      ...SESSIONS_BASE_INVOKE,
      list_instances: [MAIN, ...SUBS],
      get_active_sessions: [MAIN, ...SUBS],
      list_subchats_on: ["main"],
      load_history_page: { events: HISTORY, oldest_seq: 10, newest_seq: 12, has_more: true },
      list_subchat_cards: CARDS,
      list_session_images: { images: [] },
      get_sub_brief: { brief: null },
      list_previews: [],
    },
  });
  await openChat(page, "main");
}

test.describe("chat dashboard / sub reports", () => {
  test("a finish carrying Joe's question is a Feed answer", async ({ page }) => {
    await openMain(page, "dashboard");
    await expect(page.locator("#session-pane .cdash .cdash-feed .fd-row[data-kind='answer']")).toContainText("The history read is not it");
    await expect(page.locator("#session-pane .cdash-left .cdash-feed .fd-row[data-kind='report']")).toContainText("3 jobs handed to subs");
  });

  test("Messages view draws the same finish cards in the transcript", async ({ page }) => {
    await openMain(page, "messages");
    const subCard = page.locator('#session-pane .session-messages .mc-root[data-sub-card="1"]');
    // The page has an older one unloaded, so only cards from its first row on are placed here.
    await expect(subCard.filter({ hasText: "Not two toggles" })).toHaveCount(1);
    await expect(subCard.filter({ hasText: "The history read is not it" })).toHaveCount(1);
    await expect(subCard.filter({ hasText: "Chips hide while typing" })).toHaveCount(0);
  });
});
// Reviewed 2026-11-30 against the Feed's context change (a sub row's Joe message, Joe-only fold, list markers): this spec's contract is unchanged.
// Reviewed 2026-12-11 (the chat sheet status icon, behind the off-by-default chatSheet setting; the status line text moved into shared/chat/status-line.ts): nothing this spec asserts changed, and it passes.

// Reviewed 2026-12-11 (chat sheet round 2: the sheet and its icon open face leave this spec's contract unchanged)

// Reviewed 2026-12-11 (chat sheet round 3: the status line moves into the open sheet; assertions here unchanged)
// Reviewed 2026-12-11 (the sheet's transcript draws Started sub rows, sub-rows.ts): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-11: round 5 sub split touched chat-dashboard.ts, chat-sheet.* and sub-rows.ts; this spec's contract is unchanged.
// Reviewed 2026-12-11: the sub pane gained a step line; assertions unchanged.
// Reviewed 2026-12-11 (round 7: the chat sheet is on for every desktop chat, no setting, the 0.2.171 What's new entry): what this spec asserts is unchanged, and it passes.

// Reviewed 2026-12-11 (the phone draws no latest-message strip, and its Settings row is gone): what this spec asserts is unchanged, run after it and passing.

// Rechecked 2026-12-11 for the topic model round (feedCandidates and splitFeed extracted from deriveFeed and buildFeed, behaviour unchanged).

// Reviewed 2026-12-11 (a Feed row is one topic card with a kind mark, an empty visual slot and an N updates fold, drawn from the topic model): what this spec asserts is unchanged, run after it and passing.

// pc-1953: dashboard-model do_this rule rechecked, contract holds.
// Reviewed 2026-12-12: Feed round 8 (a checklist on a card, clearing with its reason, the answered-by-reply mark) leaves this spec's contract as it is.
// Reviewed 2026-12-12 (topic cards round 10, Drafts panel removed): the contract this spec asserts still holds.
// Reviewed 2026-12-12 (topic cards round 12, tiny yes/no): the contract this spec asserts still holds.
// Reviewed for round 14 (visual slot on the Feed card): the contract here still holds, run green 2026-12-13.
// Reviewed 2026-12-14 (the phone's chat is a sheet from the status icon, two pages, chat-sheet-gate.ts now on for the phone's pages): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-14 (round 13 reminders): the contract still holds; run green with the reminder card added.
// Re-run unchanged after the Feed and dashboard model were split into sibling files (pc-1983).
// Reviewed 2026-12-15: Feed gate without a timer, History pages of ten; this spec ran green or is red on HEAD.

// Reviewed 2026-12-15 (draft card Ask again: a bar button and a menu item): the contract this spec asserts still holds; run green, except the swipe and rodge-hold specs, which are red on pristine HEAD too.

// Reviewed 2026-12-15 (sub hover card gains job type and model words, Feed sub icons hover too): what this spec asserts is unchanged, run after it and passing.

// Reviewed 2026-12-16 (Settings Feed page: the dashboard reads feed_kinds with its settings, a new Feed settings row and a phone set_feed_kind method): nothing this spec asserts changed, run after it and passing.

// Reviewed 2026-12-17 (the tiny yes/no card lost its inline reply field, Reply plus the bottom box answers it; chat-dashboard.ts and feed-card.ts gained an answer callback): the contract this spec asserts still holds, run after it.

// Reviewed 2026-12-17 (Plan card look round: one list, no tabs or header, queued lines keep their time column; the Plan card scene states in visual-review-scenes.ts): nothing this spec asserts changed, run after it and passing.
// Reviewed 2026-12-18 (a sub's Plan card line now comes from its row's plan_line): what this spec asserts is unchanged; run after the change, passing except the cases that already fail on HEAD (queued-section cases of sub-states and chat-dashboard-subs).
// Re-run green after the Plan line state change (a stopped sub that finished and did not go idle later with a finish on record reads done; a line says what its chats do on hover): this spec asserts nothing that change moves.
// Reviewed 2026-12-18 (a Plan card line opens its sub as a float window or one box under the line, Settings > Chat defaults > Open a sub as; the list is 324px): what this spec asserts is unchanged; run alone after the change, passing.
// Reviewed against the queued sub's box (plan under Steps, first message under Chat, Starts after foot): this spec's contract is unchanged.
// Reviewed 2026-12-21 (Feed kind icons: a card's mark carries a rich tip, a finish that only lists work left is a History note, Stop showing cards like this in the card menu): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-23 (a missed question lapses after a week and a day-old line has a Dismiss): what this spec asserts is unchanged, run after it and passing.
// reviewed for the Jarvis screen zones (S4): the contract asserted here is unchanged
// Reviewed 2026-12-25 (never-blank loading states: Feed skeleton while loading, boot splash): 510/510 passed against the change.
// Reviewed 2026-12-26 (a turn with no report_turn_status ends where the next turn starts or once the chat is idle, dashboard-rows.ts turnEnded/reportClosed; only a chat that reports at all is affected): this spec's fixtures end each turn with a status call or never report, so its contract holds.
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
