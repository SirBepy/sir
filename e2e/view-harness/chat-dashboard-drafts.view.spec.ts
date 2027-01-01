// Reviewed 2027-01-01 (old Dashboard screen, Skills list, token tracker UI and Usage card chart button removed; router default is Chats, harness default route is a blank view): what this spec asserts is unchanged, run after it and passing except the cases red on untouched HEAD (feed-blockers, chat-dashboard, feed-rodge, continue-plan doors).
// Reviewed 2026-12-30 (a project page's Ship card, `ship` zone in dashboard-model.ts and dashboard-zones.ts, `ship` figures in project-scope-source.ts, shipPending in dash-sections.ts, a Settings switch in chat-defaults.ts): nothing this spec asserts changed; the zone draws only on a project's page; ran after the change, and failures that remain (chat-dashboard:176, jarvis-screen:20) reproduce on pristine HEAD.
// Reviewed 2026-12-30 (the Jarvis preview panel and Feed rows list and open every project's pages (preview-panel-selection.ts, shared-mockup-scope.ts, feed-html.ts)): contract unchanged, not re-run: the change only widens the Jarvis chat's preview list.
// Reviewed 2026-12-18 (a note sent in a draft's turn joins its card; the draft reply carries its turn): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-18 (a closed draft card has no Copy, and the opened card redraws without replacing its buttons): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-10 (a sub's do_this, correction and finish your_move/not_done rows reach the Feed, handoff rows leave it): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-08 (Recap & dismiss puts merged cards into the Feed, no pop-up): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-07 (the Feed's Dismiss all is now Recap & dismiss, which opens a recap window and then dismisses): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-07 (a question card can carry the chat's reply as a first slide, and the Feed keeps it dismissed): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-06 (the phone chat's controls: one bottom sheet, no FAB, the chat heads' buttons in a bottom bar, the desktop model chip in the statusline): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-05 (one Plan and Done line per named feature, features-model.ts): this spec names no feature, so nothing it asserts changed, and it passes.
// Reviewed 2026-12-05 (the old Done card, its sub avatars, the Plan card's sub-count foot and their test switch were deleted): nothing this spec asserts changed, run after it and passing.
// Reviewed 2026-12-05 (every put-away asks first, and the phone can reopen a put-away main chat): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-05 (the Plan card's folded Queued section and a sub's declared wait): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-05 (a failed Feed read no longer delays the next chat, and the card's own Done and brief reads are background ones): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-04 (the chat card's Chat view holds its chat's live feed with the pane, pages its own pictures, and is skipped by the dashboard's row passes): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-04 (the Plan card's chat card has a Chat view, selected while a chat has no steps; the pane's card handlers skip its rows): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-04 (the Feed's time sits at the row's right edge, Reply and x take its place on hover): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-04 (a resolved red sub message stays listed in the Feed until dismissed, dimmed and labelled Resolved only): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-04 (the unused Subchats card was deleted): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-04 (the phone latest-message card and its folded head stack, review fixes included): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-04 (phone reads for the dashboard: background re-reads and new phone transport rows): nothing asserted here changed, run after it and passing.
// Reviewed 2026-12-04 (the phone draws a main chat as three swipe pages under a name-and-menu header): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-02 (merged Plan card): a main chat's finished features are the Plan card's Done tab and an answered question can be corrected; what this spec asserts is unchanged and it passes.
// Reviewed 2026-11-29 (the Feed replaced the Drafts card): a write_draft draft is now a Feed row (kind draft) with an Open in Drafts button, so this spec reads those rows where it read the card's draft cards, Copy and Edit; the copied draft sits behind the eye as "Copied". Copy and Edit live in the Drafts panel, not here.
// asserts: src/views/sessions/chat-dashboard/feed-draft-card.ts, src/views/sessions/chat-dashboard/feed-draft-html.ts, src/shared/chat/dashboard/draft-card-model.ts, src/views/sessions/chat-dashboard/chat-dashboard.ts, src/views/sessions/chat-dashboard/dashboard-zones.ts, src/views/sessions/chat-dashboard/feed-card.ts, src/views/sessions/chat-dashboard/feed-html.ts, src/shared/chat/dashboard/dashboard-model.ts, src/shared/chat/dashboard/drafts-model.ts, src/shared/chat/chat-draft-card.ts
// Reviewed 2026-12-04 (the phone pages tidy up after a pane rebuild and keep focus and pinned cards in place): what this spec asserts is unchanged.
import { test, expect, type Page } from "@playwright/test";
import { capture, installFeedMarks, mountView, SESSIONS_BASE_INVOKE, sessionInstance, openChat as selectChat } from "./harness";

// Drafts in the real app shell (docs/chat-dashboard-feed-spec.md, "Drafts"): messages
// Claude wrote for Joe to send elsewhere (write_draft) are Feed rows. One row per
// draft, the draft's topic as its verdict and "For <recipient>." before its body; a
// copied draft leaves the list and waits in History; the card is the only place a draft
// is read and edited (the Drafts panel is gone).

const SESSION = sessionInstance();
const CHANNEL = `chat:${SESSION.session_id}`;
const DRAFT_TOOL = "mcp__cc_conductor__write_draft";

const variant = (recipient: string, body: string, n = 1, author = "ai") => ({
  recipient, handle_n: 1, current: n,
  versions: [{ n, body, author, note: "", created_at: "" }],
  person: null, platform: null, sent: false,
});
const stored = (id: string, topic: string, v: ReturnType<typeof variant>, state = "needs-you") => ({
  id, topic, brief: "", receipts: [], variants: [v], state, origin_session_id: SESSION.session_id, origin_label: "", created_at: "", updated_at: "", seen_by_origin: true,
});

const LIV = stored("c", "Weekly status", variant("Liv", "Hi Liv,\n\nThis week: Trello links are done and ship Thursday.", 2), "copied");
const BRUNO = stored("a", "When v0.2.150 lands", variant("Bruno", "Hey Bruno, v0.2.150 goes out **Thursday the 14th** around noon.\n\nIt carries the Trello links you asked about. I'll ping you when it's live."));
const SC = stored("b", "Fix shipped", variant("sc-1234", "Fixed in v0.2.150 (out Thursday the 14th).\n\nThe hover card now waits for the board to confirm the card id. Moving this to Ready for QA.", 2, "user"));

let n = 0;
const draft = (input: Record<string, unknown>, d: unknown, id = `w${++n}`) => [
  { type: "tool_use", tool_name: DRAFT_TOOL, input, id, timestamp: 0, parent_tool_use_id: null },
  { type: "tool_result", tool_use_id: id, output: { type: "text", text: JSON.stringify({ ok: true, draft: d }) }, is_error: false, timestamp: 0 },
];
const user = (text: string) => ({ type: "user_message", content: [{ type: "text", text }], timestamp: 0 });

const HISTORY = [
  user("draft liv's weekly status"),
  ...draft({ action: "add", topic: "Weekly status", recipient: "Liv", body: "Hi Liv" }, LIV),
  user("draft a slack reply to bruno about when the release lands, and a comment on sc-1234 saying it's fixed"),
  ...draft({ action: "add", topic: "When v0.2.150 lands", recipient: "Bruno", body: "Hey Bruno" }, BRUNO),
  ...draft({ action: "add", topic: "Fix shipped", recipient: "sc-1234", body: "Fixed" }, SC),
];

async function openChat(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 860 });
  await mountView(page, {
    view: "sessions",
    chatView: "dashboard",
    invoke: {
      ...SESSIONS_BASE_INVOKE,
      get_settings: { theme: "void", chatView: "dashboard" },
      list_instances: [SESSION],
      get_active_sessions: [SESSION],
      load_history_page: { events: HISTORY, oldest_seq: 0, newest_seq: HISTORY.length, has_more: false },
      ask_list_threads: [],
      list_previews: [],
      list_message_drafts: { drafts: [LIV, BRUNO, SC] },
      set_draft_state: null,
    },
  });
  await installFeedMarks(page);
  await selectChat(page, SESSION.session_id);
  await page.waitForFunction((name) => {
    const w = window as unknown as { __ccListeners?: Map<string, Set<unknown>> };
    return (w.__ccListeners?.get(name)?.size ?? 0) > 0;
  }, CHANNEL);
}

const feed = (page: Page) => page.locator("#session-pane .cdash-left .cdash-feed");

test.describe("chat dashboard Feed drafts", () => {
  test("lists each draft once as a row, newest first, and keeps the copied one in History", async ({ page }) => {
    await openChat(page);
    const f = feed(page);
    await expect(f).toBeVisible();
    const rows = f.locator(".fd-row[data-kind='draft']");
    await expect(rows).toHaveCount(2);
    // The verdict is the topic; the closed text leads with who it is for.
    await expect(rows.nth(0).locator(".fd-verdict")).toHaveText("Fix shipped");
    await expect(rows.nth(1).locator(".fd-verdict")).toHaveText("When v0.2.150 lands");
    await expect(rows.nth(0).locator(".fd-dr-for")).toContainText("sc-1234");
    // A copied draft is not something to send any more: it waits in History with its reason as the tooltip.
    await expect(f.locator(".fd-row", { hasText: "Weekly status" })).toHaveCount(0);
    await f.locator('.fd-tab[data-tab="history"]').click();
    const copied = f.locator(".fd-hl[data-topic-kind='draft']");
    await expect(copied.locator(".fd-hl-t")).toHaveText("Weekly status");
    await expect(copied).toHaveAttribute("title", "Copied");
    await capture(page.locator("#session-pane"), "chat-dashboard-feed-drafts");
  });

  test("a click opens a draft to its whole body, and no control on it points at a panel", async ({ page }) => {
    await openChat(page);
    const row = feed(page).locator(".fd-row[data-kind='draft']", { hasText: "When v0.2.150 lands" });
    await row.click();
    await expect(row).toHaveClass(/is-open/);
    // Opened, the draft is an editor in the card (feed-draft-card.ts) holding the whole body.
    await expect(row.locator(".fd-dr-body")).toContainText("I'll ping you when it's live.");
    await expect(row.locator("[data-act='fd-drafts']")).toHaveCount(0);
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

// Topic cards round 4: the ten kinds (topic-kind.ts) changed the kind mark; this spec's contract still holds.

// Reviewed 2026-12-11 (topic cards round 6: a card the user opened or tapped fades, a seen mark is written; this spec's contract still holds).

// pc-1953: dashboard-model do_this rule rechecked, contract holds.
// Reviewed 2026-12-11: Feed round 7 (the card menu, pins, swipe, Clear all, showToast's close handle) leaves this spec's contract as it is.
// Reviewed for the Feed card menu on a right click (round 7 follow-up): this spec passes unchanged.
// Reviewed 2026-12-12: Feed round 8 (a checklist on a card, clearing with its reason, the answered-by-reply mark) leaves this spec's contract as it is.
// Re-checked 2026-12-12 after the round 8 review fixes (History restore unticks, a failed clear lifts its reason): contract holds.
// Round 9 (the draft as a question card, feed-draft-card.ts): a draft row now draws its own "For <recipient>" and editor, so the row text and Open in Drafts assertions moved to .fd-dr-for, .fd-dr-body and the bar.
// Reviewed 2026-12-12 (topic cards round 10, Drafts panel removed): the contract this spec asserts still holds.
// Reviewed 2026-12-12 (topic cards round 12, tiny yes/no): the contract this spec asserts still holds.
// Reviewed for round 14 (visual slot on the Feed card): the contract here still holds, run green 2026-12-13.

// Reviewed 2026-12-14 (round 15 deleted the Recap: Try again, the recap kind and the recap RPCs are gone; legacy cards still draw): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-14 (the phone's chat is a sheet from the status icon, two pages, chat-sheet-gate.ts now on for the phone's pages): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-14 (round 13 reminders): the contract still holds; run green with the reminder card added.
// Reviewed for the brain cards (tiny choices): the contract here still holds, run 2026-12-15.
// Re-run unchanged after the Feed and dashboard model were split into sibling files (pc-1983).

// Reviewed 2026-12-15 (Feed swipe: one action per side, the card over a static row; the tray lost its More button): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-15 (Feed swipe review fixes: a press mid-slide, dead menu press-toggle removed): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-15: Feed gate without a timer, History pages of ten; this spec ran green or is red on HEAD.

// Reviewed 2026-12-15 (draft card Ask again: a bar button and a menu item): the contract this spec asserts still holds; run green, except the swipe and rodge-hold specs, which are red on pristine HEAD too.
// Reviewed 2026-12-15 (ask-again review fixes: per-card box id, send errors, focus after send): the contract this spec asserts still holds.
// Feed card now has Reply and Close buttons and day-header Clear (2026-12-15): this spec's contract still holds, run green.

// Reviewed 2026-12-15 (sub hover card gains job type and model words, Feed sub icons hover too): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-16 (History: smaller type per line, the filter moved to the Feed header's right end): the contract this spec asserts still holds, run green.

// Reviewed 2026-12-16 (Settings Feed page: the dashboard reads feed_kinds with its settings, a new Feed settings row and a phone set_feed_kind method): nothing this spec asserts changed, run after it and passing.
// Reviewed 2026-12-16 (Feed contract round 5: a seen quiet card leaves for History at the day change, a shipped release card): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-17 (draft card D2): the line under the title is now the ticket key and person, not "For ..."; the rest of this spec holds.
// Reviewed 2026-12-17 (draft card Send, pc-2008 round 3): the contract this spec asserts still holds.

// Reviewed 2026-12-17 (the tiny yes/no card lost its inline reply field, Reply plus the bottom box answers it; chat-dashboard.ts and feed-card.ts gained an answer callback): the contract this spec asserts still holds, run after it.

// Reviewed 2026-12-17 (Plan card look round: one list, no tabs or header, queued lines keep their time column; the Plan card scene states in visual-review-scenes.ts): nothing this spec asserts changed, run after it and passing.
// Reviewed 2026-12-18 (a sub's Plan card line now comes from its row's plan_line): what this spec asserts is unchanged; run after the change, passing except the cases that already fail on HEAD (queued-section cases of sub-states and chat-dashboard-subs).
// Re-run green after the Plan line state change (a stopped sub that finished and did not go idle later with a finish on record reads done; a line says what its chats do on hover): this spec asserts nothing that change moves.
// Reviewed 2026-12-18 (a Plan card line opens its sub as a float window or one box under the line, Settings > Chat defaults > Open a sub as; the list is 324px): what this spec asserts is unchanged; run alone after the change, passing.
// Reviewed against the queued sub's box (plan under Steps, first message under Chat, Starts after foot): this spec's contract is unchanged.
// Reviewed when a draft card gained its Draft and Note tabs (docs/design/feed-draft-one-card-tabs/): the contract asserted here still holds.
// Reviewed 2026-12-21 (a report that lists a move for Joe is an amber only-you card, plainOf keeps a section label's colon, a page thumbnail fixture): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-21 (Feed kind icons: a card's mark carries a rich tip, a finish that only lists work left is a History note, Stop showing cards like this in the card menu): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-23 (a missed question lapses after a week and a day-old line has a Dismiss): what this spec asserts is unchanged, run after it and passing.
// reviewed for the Jarvis screen zones (S4): the contract asserted here is unchanged
// Reviewed 2026-12-25 (never-blank loading states: Feed skeleton while loading, boot splash): 510/510 passed against the change.
// Reviewed 2026-12-26 (the Feed's Context fold reads a /compact as one quiet line with its hand-over behind a click and drops command stdout lines; contextLineOf added beside normalizeUserMessageText): the contract this spec asserts still holds, run green (auq-reply-slide's phone-page test is red on HEAD too).
// Reviewed 2026-12-26 (a turn with no report_turn_status ends where the next turn starts or once the chat is idle, dashboard-rows.ts turnEnded/reportClosed; only a chat that reports at all is affected): this spec's fixtures end each turn with a status call or never report, so its contract holds.
// Reviewed 2026-12-26 (Jarvis home R5a: every project's asks are Feed cards on the Jarvis chat only, sorted above the news; its Needs you, tiles and Plan card are gone): nothing this spec asserts changed for a chat that is not Jarvis.
// Reviewed 2026-12-26 (Jarvis home R5b: project faces on the Jarvis chat's Feed cards, a four-card Feed skeleton, Jarvis's own message box text): passes unchanged.
// Reviewed 2026-12-27 (Jarvis home R6: a Usage card above Projects on desktop Jarvis, the phone's header dial row moved into Jarvis's header, one shared usage source): passes unchanged.
// Reviewed 2026-12-28 (going into a project from Jarvis, its Open, menu, phone line or Feed face, shows its dashboard page instead of one of its chats): nothing this spec asserts changed.
// Reviewed 2026-12-28 (the Jarvis chat's desktop dashboard is parked, not disposed, while another chat or a project page is open, and its transcript is pinned in the pane cache; any other chat's dashboard still goes with its pane): what this spec asserts is unchanged, run after it and passing (or red on pristine HEAD too).
// Reviewed 2026-12-29 (a project's page is Jarvis's dashboard scoped to the project, project-page.ts): what this spec asserts is unchanged, run after the change; failures that remain here reproduce without it.
// Reviewed 2026-12-29 (the phone Jarvis dashboard is kept while a project page has the pane, phone-pages.ts park/adopt): what this spec asserts is unchanged, run after the change.
// Reviewed 2026-12-30 (the Jarvis Feed's question cards carry their options as answer buttons, askPickHtml and TinySource.answerPick): what this spec asserts is unchanged, run after the change (jarvis-screen's desktop Feed-order case is red on pristine HEAD too).
// Reviewed 2026-12-30 (chat-dashboard.ts split into drafts-source, dashboard-nav, feed-reply-composer and dashboard-chat-info, pc-1986): what this spec asserts is unchanged, run after the change and passing (a timing flake in a rerun passed).
// Reviewed 2026-12-30 (the project page's right column gains a Todos chart card, todos zone + ProjectStatsSource): what this spec asserts is unchanged, run after the change; failures that remain here reproduce on HEAD without it.
// Reviewed 2026-12-30 (a project page's Previews card, `previews` zone in dashboard-model.ts and dashboard-zones.ts, a Settings switch in chat-defaults.ts): nothing this spec asserts changed; the zone draws only on a project's page; ran after the change, and failures that remain here (feed-blockers, chat-dashboard, jarvis-screen, jarvis-feed-faces phone) reproduce on pristine HEAD.
// Reviewed 2026-12-30 (the project page's Chat-made cards zone, chat-dashboard/custom-cards-card.ts, and dash-cards.ts/paging.ts taking a narrower ctx): what this spec asserts is unchanged, run after the change; the zone draws only on a project's page, which this spec does not open. Failures that remain here (status-single held-count, feed-blockers, jarvis-screen, feed-faces) are on cards this change does not touch.
// Reviewed 2026-12-31 (another project's permission and secret cards on the Jarvis Feed answer in place: AskPick kind permission or secret, a masked secret field, feed-yesno.css strip rules): what this spec asserts is unchanged, run after the change; failures that remain here (feed-blockers:288, feed-faces phone :208) reproduce on pristine HEAD.
// Reviewed for the phone's three tabs and no bottom bar or header dials (2026-12-31): contract holds.
// Reviewed 2027-01-01 (the Autopilot picks card, its settings row and its phone count are removed): nothing this spec asserts involves that card.

// Reviewed 2027-01-01 (a sub draws its own dashboard and the chat sheet icon, pc-2054): this spec opens no sub and no Changes card, so its contract is unchanged; not re-run.
