// Reviewed 2026-12-30 (a project page's Ship card, `ship` zone in dashboard-model.ts and dashboard-zones.ts, `ship` figures in project-scope-source.ts, shipPending in dash-sections.ts, a Settings switch in chat-defaults.ts): nothing this spec asserts changed; the zone draws only on a project's page; ran after the change, and failures that remain (chat-dashboard:176, jarvis-screen:20) reproduce on pristine HEAD.
// Reviewed 2026-12-30 (the Jarvis preview panel and Feed rows list and open every project's pages (preview-panel-selection.ts, shared-mockup-scope.ts, feed-html.ts)): contract unchanged, not re-run: the change only widens the Jarvis chat's preview list.
// Reviewed 2026-12-23 (a missed question lapses after a week and a day-old line has a Dismiss): the fixtures' cards were stamped seconds after 1970, so they now carry a stamp a few days back; what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-12 (a Feed-only tiny yes/no still counts as a card the daemon holds when dismissing open questions): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-10 (a question card draws a linked page only from that question's own preview_slug, never a card-wide guess, and the reply slide draws none): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-10 (a sub's do_this, correction and finish your_move/not_done rows reach the Feed, handoff rows leave it): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-08 (new card top: type and name left, number right, progress line, pictures first): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-08 (Recap & dismiss puts merged cards into the Feed, no pop-up): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-07 (a question card can carry the chat's reply as a first slide, and the Feed keeps it dismissed): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-06 (the phone chat's controls: one bottom sheet, no FAB, the chat heads' buttons in a bottom bar, the desktop model chip in the statusline): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-05 (pc-1929, plain-chat look and the Detailed / Normal view): run in the full view-harness after the change and passes.
// Reviewed 2026-12-05 (one Plan and Done line per named feature, features-model.ts): this spec names no feature, so nothing it asserts changed, and it passes.
// Reviewed 2026-12-05 (the old Done card, its sub avatars, the Plan card's sub-count foot and their test switch were deleted): nothing this spec asserts changed, run after it and passing.
// Reviewed 2026-12-05 (every put-away asks first, and the phone can reopen a put-away main chat): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-05 (the Plan card's folded Queued section and a sub's declared wait): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-04 (the chat card's Chat view holds its chat's live feed with the pane, pages its own pictures, and is skipped by the dashboard's row passes): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-04 (the Plan card's chat card has a Chat view, selected while a chat has no steps; the pane's card handlers skip its rows): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-04 (a resolved red sub message stays listed in the Feed until dismissed): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-04 (the unused Subchats card was deleted): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-04 (a main chat is titled by its project, and Change character is now Change sounds, which a sub does not have): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-04 (character portraits, initials and the model battery gave way to the chat type icon, and the sub count line left the hover card): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-04 (the phone latest-message card and its folded head stack, review fixes included): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-04 (Turn into main chat): chat-menu-items.ts offers it where no main chat covers the project and keeps Use subchats only on a main chat; nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-04 (phone reads for the dashboard: background re-reads and new phone transport rows): nothing asserted here changed, run after it and passing.
// Reviewed 2026-12-04 (the phone draws a main chat as three swipe pages under a name-and-menu header): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-02: a question card that arrives while Joe is typing mounts as its bar (startMinimized) and opens on send, after 10 s of quiet or on a click, and the desktop card covers the composer again; nothing this spec asserts changed, and it passes (run of every dependent spec).
// Reviewed 2026-11-26 (a missed question is a line of the Plan card, the dashboard draws no question card): the waiting-card assertions now read the Plan card's `.pq-host` lines.
// Reviewed 2026-11-25 (model and effort are words, not battery glyphs; the desktop chat header is one line with one text chip): nothing this spec asserts changed, and it passes in the full view-suite run.
// Reviewed 2026-11-24 (main chat Plan card trimmed to the header and the lines, merged card always drawn, Done card always open): nothing this spec asserts changed, and it passes in the run of every dependent spec.
// Reviewed 2026-12-02 (merged Plan card): a main chat's finished features are the Plan card's Done tab and an answered question can be corrected; what this spec asserts is unchanged and it passes.
// Reviewed 2026-11-23 (Plan card follow-ups): a main chat counts as a main chat only while a sub has not finished (so an all-finished chat keeps its Attachments card), and the Plan card keeps the chat Joe is writing to only while its box has text or focus; nothing this spec asserts changed, and it passes (run of every dependent spec).
// Reviewed 2026-11-23 (merged Plan card): a main chat's Plan card now lists its subs as feature lines and drops the Subchats and Attachments cards, and SubCardItem gained a steps list; nothing this spec asserts changed, and it passes in the run of every dependent spec.
// Reviewed 2026-11-22 (Turn into a project, pc-1806 step 8): chat-menu-items.ts gained one menu item, shown only for a No project chat; nothing this spec asserts changed, and it passes in the run of every spec that depends on that file.
// Reviewed 2026-11-21 (put away, pc-1806 step 5): a project's main chat that the daemon put away (hidden_at) joins the Hidden view with a Paused badge, opens read-only, and its Close reads Put away; nothing this spec asserts changed (its chats carry no hidden_at), and it passes in the run of every spec that depends on those files.
// Reviewed 2026-11-17: the chat dashboard's Finished subchats tray became the Done card (one row per task); nothing this spec asserts changed, and it passes (run of every dependent spec).
// Reviewed 2026-11-17 (chat heads replace the sidemenu, pc-1769): what this spec asserts holds with the heads in place of the chat list (at most it clicks a chat to open it), and it passes in the full view-harness run after the change.
// Reviewed 2026-11-15: the chat dashboard gained an Autopilot picks zone that draws only once a chat recorded a pick; the question card gained an `ordered` question type (tap options in sequence to number them); nothing this spec asserts changed, and it passes (full run of the dependent specs).
// Reviewed 2026-11-14 (pc-1745, the Links and files card is a tabbed, scrollable list of rows with its tab kept in the dashboard's own state): nothing this spec asserts changed; run after the change and it passes.
// Reviewed 2026-11-14 (Result card, finished tray): the Result is its own card under Plan, finished subs sit in a tray under it and the From subs card is gone; nothing this spec asserts changed, and it passes.
// Reviewed 2026-11-13 (From subs): the dashboard gained a From subs zone in the left column that draws sub reports which are not answers; nothing this spec asserts changed, and it passes.
// Reviewed 2026-11-13 (stale blockers): Waiting on you drops an own blocker once the chat sends a later report, answer, plan or same-target blocker, each Waiting card gains a written time and a hover x (Clear all once two can go) kept per chat in localStorage, and the card copy button is hidden there; nothing this spec asserts changed, and it passes.
// Reviewed 2026-11-12 (shown badly): chat-dashboard.ts adds a contextmenu listener for the card menu's "Shown badly" item (chat-shown-badly.view.spec.ts covers it); nothing this spec asserts changed, and it passes.
// Reviewed 2026-11-12: the sub menu's Close handler is now an async wrapper around closeChat; nothing this spec asserts changed (not run here).
// Reviewed 2026-11-12 (the /close quick-reply chip and the close-failed state are removed from the sessions list, hover card and chat chrome): nothing this spec asserts changed. It passes.
// Reviewed 2026-11-12 (forever chat B2): the dashboard adds rows rebuilt from the transcript digest above the loaded page, only when the page reports older history, and the drafts store read names those rows' drafts too; this spec loads its whole chat in one page, nothing it asserts changed, and it passes.
// Reviewed 2026-11-12 (Compact now): the chat menu gained a Compact now item; Dismiss open questions is unchanged and this spec passes.
// Reviewed 2026-11-12: the card header's asker chip became an avatar for a sub and a "Main chat" chip for a main chat (C5, asker-face.ts); this spec's contract is unchanged and it passes.
// Reviewed 2026-11-12 (honest sub states): subs gained queued/paused/usage-limit/stopped kinds with a dim ring and glyph, an avatar hover card, the Plan foot's sub counts and a glowing main-chat ring; nothing this spec asserts changed, and it passes.
// Reviewed 2026-11-12 (per-chat previews): the Preview card lists only the previews this chat pushed (newest big, the rest as a thumbnail strip) and folds the family's others behind "N more by other chats"; nothing this spec asserts changed, and it passes.
// Reviewed 2026-11-11 (Send thread to chat): an Answers-card thread with a follow-up gains a hand-off button under its latest reply, the dashboard wires its send through sendRevision, and AnswerAuthor carries the sub's id; nothing this spec asserts changed, and it passes.
// Reviewed 2026-11-11: the Undo hold on sends and card answers is gone (a send or answer goes out at once); nothing this spec asserts depends on it, and it passes.
// Reviewed 2026-11-11 (plan-close): dashboard-model.ts's jobs gained an `ended` flag the Plan card uses to draw never-ticked steps as left open; nothing this spec asserts changed, and it passes.
// Reviewed 2026-11-11 (answers pending row): answers-model.ts adds a row per question handed to a sub (spawn_chat, read-only, report_back) until its answer fills it, and the dashboard passes the sub list only once it holds this chat; this spec has no hand-off, nothing it asserts changed, and it passes.
// Reviewed 2026-11-11 (dashboard Drafts card): a new left-column zone draws write_draft drafts, the draft card takes an optional version and Edit form, and the dashboard reads the drafts store; nothing this spec asserts changed, and it passes.
// Reviewed 2026-11-11 (question-card-ask): the dashboard gained the question card's Ask thread (answersThreadOpen draws the Answers zone for it) and listens for cc-question-ask; nothing this spec asserts changed, and it passes.
// asserts: src/shared/chat/dashboard/dashboard-model.ts, src/views/sessions/chat-dashboard/chat-dashboard.ts, src/views/sessions/permission-modal/question-state.ts, src/views/sessions/permission-modal/question-submit.ts, src/views/sessions/permission-modal/resurface.ts, src/views/sessions/permission-modal/dismiss-open-questions.ts, src/views/sessions/chat-menu-items.ts, src/shared/chat/chat-question-card.ts, src/shared/chat/question-texts.ts
// Reviewed 2026-12-04 (the phone pages tidy up after a pane rebuild and keep focus and pinned cards in place): what this spec asserts is unchanged.
import { test, expect, type Page } from "@playwright/test";
import { capture, mountView, runPaletteCommand, SESSIONS_BASE_INVOKE, sessionInstance, openChat as selectChat } from "./harness";

// Question cards that stayed "awaiting answer" after Joe answered or skipped
// them (2026-11-10). The daemon's prompt id was a random uuid while the
// transcript keys a card by Claude's tool_use id, so every Skip mark named an id
// no card carries and a reload brought the card back; a card the daemon lost
// (an app update before cards were saved) took no mark at all. And the question
// open in the answer card by the message box was drawn a second time in the
// Plan card's missed questions.

const SESSION = sessionInstance();
const SID = SESSION.session_id;
const ASK = "mcp__cc_conductor__ask_user_question";
const RECEIPT = '{"acknowledged":true,"note":"The card is shown."}';
const OLD_DAEMON_ID = "799df8a4-9d30-4294-bbb1-36b05a4b6949";

const PUSH_Q = "Push the 2 commits without the full pipeline?";
const DELETE_Q = "Delete the wedding_dj folder now?";

const ask = (id: string, question: string, ts: number) => [
  { type: "tool_use", tool_name: ASK, id, timestamp: ts, parent_tool_use_id: null,
    input: { questions: [{ question, options: [{ label: "Yes" }, { label: "No" }] }] } },
  { type: "tool_result", tool_use_id: id, output: { type: "text", text: RECEIPT }, is_error: false, timestamp: ts },
];
const user = (text: string, ts: number) => ({ type: "user_message", content: [{ type: "text", text }], timestamp: ts });

// A few days old: past the grace a card is judged after, short of the week it lapses at (a lapsed card no prompt holds is skipped on its own).
const BASE = Date.now() - 3 * 86_400_000;
const HISTORY = [
  user("clean up the old projects", BASE + 1_000),
  ...ask("toolu_delete", DELETE_Q, BASE + 2_000),
  ...ask("toolu_push", PUSH_Q, BASE + 3_000),
];

const prompt = (id: string, question: string) => ({
  id, event: "question-requested", durable: true,
  payload: { id, session_id: SID, seq: 4, questions: [{ question, options: [{ label: "Yes" }, { label: "No" }] }] },
});

async function openChat(page: Page, over: { pending?: unknown[]; marks?: unknown[]; history?: unknown[] } = {}): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 860 });
  const history = over.history ?? HISTORY;
  await mountView(page, {
    view: "sessions",
    chatView: "dashboard",
    invoke: {
      ...SESSIONS_BASE_INVOKE,
      list_instances: [SESSION],
      get_active_sessions: [SESSION],
      list_pending_prompts: over.pending ?? [],
      get_skipped_question_marks: over.marks ?? [],
      get_session_drafts: {},
      respond_question: false,
      load_history_page: { events: history, oldest_seq: 0, newest_seq: history.length, has_more: false },
    },
  });
  await selectChat(page, SID);
  await page.locator("#session-pane .cdash").waitFor();
}

// A missed question is a line of the Plan card (the dashboard draws no question card), keyed `q:<card id>`.
const waiting = (page: Page) => page.locator("#session-pane .cdash-plan .pq-host");
const LINE = ".pf-row";

async function skipCalls(page: Page): Promise<Array<{ id?: string; sessionId?: string }>> {
  return page.evaluate(() =>
    ((window as unknown as { __ccInvokeCalls: Array<{ cmd: string; args?: { id?: string; sessionId?: string; skipped?: boolean } }> }).__ccInvokeCalls)
      .filter((c) => c.cmd === "respond_question" && c.args?.skipped === true)
      .map((c) => c.args ?? {}));
}

test.describe("view-harness / stale and doubled question cards", () => {
  test("the question open by the message box is not drawn again in the Plan card", async ({ page }) => {
    await openChat(page, { pending: [prompt("toolu_push", PUSH_Q)] });
    await expect(page.locator(".prompt-card")).toContainText(PUSH_Q);

    await expect(waiting(page).locator(LINE)).toHaveCount(1);
    await expect(waiting(page)).toContainText(DELETE_Q);
    await expect(waiting(page)).not.toContainText(PUSH_Q);
    await capture(page.locator("#session-pane"), "auq-open-card-not-doubled");

    // Minimized to its bar the question is not shown there, so the dashboard
    // lists it again.
    await page.locator('.prompt-card [data-act="minimize"]').click();
    await expect(waiting(page).locator(LINE)).toHaveCount(2);
    await expect(waiting(page)).toContainText(PUSH_Q);
  });

  test("a prompt from before the ids matched is found by what it asks", async ({ page }) => {
    await openChat(page, { pending: [prompt(OLD_DAEMON_ID, PUSH_Q)] });
    await expect(page.locator(".prompt-card")).toContainText(PUSH_Q);
    await expect(waiting(page).locator(LINE)).toHaveCount(1);
    await expect(waiting(page)).not.toContainText(PUSH_Q);
  });

  test("a question asked twice keeps its older copy in the Plan card", async ({ page }) => {
    const twice = [user("clean up", BASE + 1_000), ...ask("toolu_first", PUSH_Q, BASE + 2_000), ...ask("toolu_again", PUSH_Q, BASE + 3_000)];
    await openChat(page, { history: twice, pending: [prompt("toolu_again", PUSH_Q)] });
    await expect(page.locator(".prompt-card")).toContainText(PUSH_Q);
    // Only the card the popover stands for leaves, never every card asking the same.
    await expect(waiting(page).locator(LINE)).toHaveCount(1);
    await expect(waiting(page).locator(LINE)).toHaveAttribute("data-feat", "q:toolu_first");

    // Clicking that older copy opens it, so Skip settles it and not the newer one.
    await waiting(page).locator(LINE).click();
    await page.locator('.prompt-card [data-act="minimize"]').click();
    await page.locator('.prompt-collapsed [data-act="cancel"]').click();
    await expect.poll(async () => (await skipCalls(page)).map((c) => c.id)).toEqual(["toolu_first"]);
  });

  test("Skip on a card the daemon no longer holds clears it and names the card", async ({ page }) => {
    await openChat(page);
    await expect(waiting(page).locator(LINE)).toHaveCount(2);

    await waiting(page).locator(LINE, { hasText: DELETE_Q }).click();
    const card = page.locator(".prompt-card");
    await expect(card).toContainText(DELETE_Q);
    await card.locator('[data-act="minimize"]').click();
    await page.locator('.prompt-collapsed [data-act="cancel"]').click();

    await expect.poll(() => skipCalls(page)).toEqual([expect.objectContaining({ id: "toolu_delete", sessionId: SID })]);
    await expect(waiting(page).locator(LINE)).toHaveCount(1);
    await expect(waiting(page)).not.toContainText(DELETE_Q);
  });

  test("clicking a stale card opens that card, not the daemon's other question", async ({ page }) => {
    await openChat(page, { pending: [prompt(OLD_DAEMON_ID, PUSH_Q)] });
    await expect(page.locator(".prompt-card")).toContainText(PUSH_Q);
    await waiting(page).locator(LINE, { hasText: DELETE_Q }).click();
    await expect(page.locator(".prompt-card")).toContainText(DELETE_Q);
  });

  test("Skip on a prompt from before the ids matched also marks the card under its own id", async ({ page }) => {
    await openChat(page, { pending: [prompt(OLD_DAEMON_ID, PUSH_Q)] });
    await expect(page.locator(".prompt-card")).toContainText(PUSH_Q);
    await page.locator('.prompt-card [data-act="minimize"]').click();
    await page.locator('.prompt-collapsed [data-act="cancel"]').click();

    // The daemon's own id settles its prompt; the card's id leaves the mark a
    // reload can match, since no card carries the daemon's id.
    await expect.poll(async () => (await skipCalls(page)).map((c) => c.id)).toEqual([OLD_DAEMON_ID, "toolu_push"]);
    await expect(waiting(page).locator(LINE)).toHaveCount(1);
    await expect(waiting(page)).not.toContainText(PUSH_Q);
  });

  test("an old Skip mark naming a random daemon id hides no card", async ({ page }) => {
    // Matching it by time could hide a question that is still open; such a
    // card is cleared from the chat menu instead.
    await openChat(page, { marks: [{ timestamp: BASE + 3_500, question_id: OLD_DAEMON_ID }] });
    await expect(waiting(page).locator(LINE)).toHaveCount(2);
  });

  test("a Skip mark naming the card hides that card, not the newest one", async ({ page }) => {
    await openChat(page, { marks: [{ timestamp: BASE + 3_500, question_id: "toolu_delete" }] });
    await expect(waiting(page).locator(LINE)).toHaveCount(1);
    await expect(waiting(page)).toContainText(PUSH_Q);
  });

  test("Dismiss open questions in the chat menu clears every waiting card", async ({ page }) => {
    await openChat(page, { pending: [prompt(OLD_DAEMON_ID, PUSH_Q)] });
    await expect(page.locator(".prompt-card")).toContainText(PUSH_Q);

    await runPaletteCommand(page, "Dismiss 2 open questions");

    await expect(page.locator(".prompt-card")).toHaveCount(0);
    await expect(waiting(page)).toHaveCount(0);
    const calls = await skipCalls(page);
    // The held prompt under the daemon's own id (which drops it from the
    // daemon) and under its card id, the lost one under its card id: each card
    // id leaves the durable mark.
    expect(calls.map((c) => c.id).sort()).toEqual([OLD_DAEMON_ID, "toolu_delete", "toolu_push"].sort());
    await capture(page.locator("#session-pane"), "auq-dismissed-all");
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
// Reviewed 2026-12-15 (a lone local <img> line in a question's text is drawn as the card's picture, not as the tag): what this spec asserts is unchanged, and it passes.

// Reviewed 2026-12-16 (Settings Feed page: the dashboard reads feed_kinds with its settings, a new Feed settings row and a phone set_feed_kind method): nothing this spec asserts changed, run after it and passing.

// Reviewed 2026-12-17 (the tiny yes/no card lost its inline reply field, Reply plus the bottom box answers it; chat-dashboard.ts and feed-card.ts gained an answer callback): the contract this spec asserts still holds, run after it.

// Reviewed 2026-12-17 (Plan card look round: one list, no tabs or header, queued lines keep their time column; the Plan card scene states in visual-review-scenes.ts): nothing this spec asserts changed, run after it and passing.
// Reviewed 2026-12-18 (a sub's Plan card line now comes from its row's plan_line): what this spec asserts is unchanged; run after the change, passing except the cases that already fail on HEAD (queued-section cases of sub-states and chat-dashboard-subs).
// Re-run green after the Plan line state change (a stopped sub that finished and did not go idle later with a finish on record reads done; a line says what its chats do on hover): this spec asserts nothing that change moves.
// Reviewed 2026-12-18 (a Plan card line opens its sub as a float window or one box under the line, Settings > Chat defaults > Open a sub as; the list is 324px): what this spec asserts is unchanged; run alone after the change, passing.
// Reviewed against the queued sub's box (plan under Steps, first message under Chat, Starts after foot): this spec's contract is unchanged.
// S1f: re-checked, a Google (Harness) account changes none of this spec's contract.
// Reviewed 2026-12-21 (clarify column on the question card, header control and sheet): run after the change and it passes.
// Reviewed 2026-12-21 (Feed kind icons: a card's mark carries a rich tip, a finish that only lists work left is a History note, Stop showing cards like this in the card menu): the contract this spec asserts still holds, run green.
// reviewed for the Jarvis screen zones (S4): the contract asserted here is unchanged
// Reviewed 2026-12-24 (a question can carry a copy block and an option a sound play chip, pc-2027 and pc-2010): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-25 (never-blank loading states: Feed skeleton while loading, boot splash): 510/510 passed against the change.
// Reviewed 2026-12-26 (a turn with no report_turn_status ends where the next turn starts or once the chat is idle, dashboard-rows.ts turnEnded/reportClosed; only a chat that reports at all is affected): this spec's fixtures end each turn with a status call or never report, so its contract holds.
// Reviewed 2026-12-26 (Jarvis home R5a: every project's asks are Feed cards on the Jarvis chat only, sorted above the news; its Needs you, tiles and Plan card are gone): nothing this spec asserts changed for a chat that is not Jarvis.
// Reviewed 2026-12-26 (Jarvis home R5b: project faces on the Jarvis chat's Feed cards, a four-card Feed skeleton, Jarvis's own message box text): passes unchanged.
// Reviewed 2026-12-27 (Jarvis home R6: a Usage card above Projects on desktop Jarvis, the phone's header dial row moved into Jarvis's header, one shared usage source): passes unchanged.
// Reviewed 2026-12-28 (going into a project from Jarvis, its Open, menu, phone line or Feed face, shows its dashboard page instead of one of its chats): nothing this spec asserts changed.
// Reviewed 2026-12-28 (the Jarvis chat's desktop dashboard is parked, not disposed, while another chat or a project page is open, and its transcript is pinned in the pane cache; any other chat's dashboard still goes with its pane): what this spec asserts is unchanged, run after it and passing (or red on pristine HEAD too).
// Reviewed 2026-12-28 (the question card's head is the asking chat's project icon with its chat type on the corner, then the card's title or the chat's name; it stays beside the askers picker): run after the change and it passes.
// Reviewed 2026-12-29 (a project's page is Jarvis's dashboard scoped to the project, project-page.ts): what this spec asserts is unchanged, run after the change; failures that remain here reproduce without it.
// Reviewed 2026-12-29 (the phone Jarvis dashboard is kept while a project page has the pane, phone-pages.ts park/adopt): what this spec asserts is unchanged, run after the change.
// Reviewed 2026-12-30 (chat-dashboard.ts split into drafts-source, dashboard-nav, feed-reply-composer and dashboard-chat-info, pc-1986): what this spec asserts is unchanged, run after the change and passing (a timing flake in a rerun passed).
// Reviewed 2026-12-30 (the project page's right column gains a Todos chart card, todos zone + ProjectStatsSource): what this spec asserts is unchanged, run after the change; failures that remain here reproduce on HEAD without it.
// Reviewed 2026-12-30 (a project page's Previews card, `previews` zone in dashboard-model.ts and dashboard-zones.ts, a Settings switch in chat-defaults.ts): nothing this spec asserts changed; the zone draws only on a project's page; ran after the change, and failures that remain here (feed-blockers, chat-dashboard, jarvis-screen, jarvis-feed-faces phone) reproduce on pristine HEAD.
// Reviewed 2026-12-30 (the project page's Chat-made cards zone, chat-dashboard/custom-cards-card.ts, and dash-cards.ts/paging.ts taking a narrower ctx): what this spec asserts is unchanged, run after the change; the zone draws only on a project's page, which this spec does not open. Failures that remain here (status-single held-count, feed-blockers, jarvis-screen, feed-faces) are on cards this change does not touch.
// Reviewed 2026-12-31 (pc-2125: the chat menu has no Pin to sidemenu, Instance.pinned_to_sidebar and the Ctrl-hold numbers hint are gone): what this spec asserts is unchanged, run after the change and passing (or red on pristine HEAD too).
// Reviewed 2026-12-31 (the characters feature is gone: no character pick, portrait or sounds item, Characters page or phone sounds toggle): what this spec asserts is unchanged, run after the change and passing (or red on pristine HEAD too).
// Reviewed for the phone's three tabs and no bottom bar or header dials (2026-12-31): contract holds.
// Reviewed 2027-01-01 (the Autopilot picks card, its settings row and its phone count are removed): nothing this spec asserts involves that card.

// Reviewed 2027-01-01 (a sub draws its own dashboard and the chat sheet icon, pc-2054): this spec opens no sub and no Changes card, so its contract is unchanged; not re-run.
