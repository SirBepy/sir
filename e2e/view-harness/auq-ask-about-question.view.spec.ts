// Reviewed 2026-12-21 (a question card with no page tile gets an Open preview button in its header when the chat has a page): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-17 (the fullscreen view re-reads its local pictures on open and exit, retries a refused read, and has a Reload button in the top bar): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-11 (the phone's bottom bar is one global navigation bar on the top-level screens only, and the phone has no burger menu): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-10 (a question card draws a linked page only from that question's own preview_slug, never a card-wide guess, and the reply slide draws none): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-09 (question card: the body fades its bottom edge while it scrolls and keeps 20px under the last option; the final-stamp chip strip is switched off): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-09 (a short plain reply sits above question 1 instead of being a slide): this spec's cards carry no reply, what it asserts is unchanged, and it passes.
// Reviewed 2026-12-08 (new card top: type and name left, number right, progress line, pictures first): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-08 (Recap & dismiss puts merged cards into the Feed, no pop-up): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-07 (a question card can carry the chat's reply as a first slide, and the Feed keeps it dismissed): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-06 (the phone chat's controls: one bottom sheet, no FAB, the chat heads' buttons in a bottom bar, the desktop model chip in the statusline): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-05 (the old Done card, its sub avatars, the Plan card's sub-count foot and their test switch were deleted): nothing this spec asserts changed, run after it and passing.
// Reviewed 2026-12-05 (every put-away asks first, and the phone can reopen a put-away main chat): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-04 (the chat card's Chat view holds its chat's live feed with the pane, pages its own pictures, and is skipped by the dashboard's row passes): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-04 (the Plan card's chat card has a Chat view, selected while a chat has no steps; the pane's card handlers skip its rows): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-04 (the unused Subchats card was deleted): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-04: a card header's asker is now the chat name alone, with the chat card on hover (from-hover.ts); nothing this spec asserts changed, and it passes (run of every dependent spec).
// Reviewed 2026-12-04 (the phone latest-message card and its folded head stack, review fixes included): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-04 (phone reads for the dashboard: background re-reads and new phone transport rows): nothing asserted here changed, run after it and passing.
// Reviewed 2026-12-04 (the phone draws a main chat as three swipe pages under a name-and-menu header): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-03 (shared message field: every box is one component, Send only sends, attachments sit inside the field): run after the change and it passes.
// Reviewed 2026-12-02 (merged Plan card): a main chat's finished features are the Plan card's Done tab and an answered question can be corrected; what this spec asserts is unchanged and it passes.
// Reviewed 2026-11-29 (the Feed replaced the Answers card): the thread surface an Ask opened is gone, so this spec now pins that a question card offers no Ask button in either chat view while the private ask stays switched off (private-ask.ts); the old thread, reply and Back flow is deleted with the card.
// asserts: src/views/sessions/permission-modal/question-ui-render.ts, src/views/sessions/question-ask.ts, src/views/sessions/private-ask.ts, src/views/sessions/chat-dashboard/chat-dashboard.ts, src/views/sessions/permission-modal-shell.css
// Reviewed 2026-12-04 (the phone pages tidy up after a pane rebuild and keep focus and pinned cards in place): what this spec asserts is unchanged.
import { test, expect, type Page } from "@playwright/test";
import { mountView, SESSIONS_BASE_INVOKE, sessionInstance, waitForPaneSettled } from "./harness";

// A question card's Ask used to open a thread in the dashboard's Answers card. The Feed
// replaced that card and the private ask is switched off (docs/chat-dashboard-feed-spec.md,
// pc-1831 brings it back as a regular subchat), so no chat view draws an Ask button, and the
// dashboard's Feed does not stand in for a thread the card could minimize into.

const SESSION = sessionInstance();

const QUESTION = [{
  question: "Which cache layer should hold the session index?",
  options: [
    { label: "Memory", description: "Fast, lost on restart." },
    { label: "Disk", description: "Survives restart." },
  ],
}];

async function openCard(page: Page, chatView: "dashboard" | "messages"): Promise<void> {
  await mountView(page, {
    view: "sessions",
    chatView,
    invoke: {
      ...SESSIONS_BASE_INVOKE,
      list_instances: [SESSION],
      get_active_sessions: [SESSION],
      load_history_page: { events: [], oldest_seq: 0, newest_seq: 0, has_more: false },
      answers_state: { read: {}, threads: {}, questions: [], dismissed: {}, restored: {} },
    },
  });
  await page.locator(`#sessions-list li[data-session-id='${SESSION.session_id}']`).click();
  await page.locator("#session-pane .session-composer").waitFor();
  await waitForPaneSettled(page);
  await page.evaluate(async ([q, sid]) => {
    const qm = await import("/views/sessions/permission-modal/index.ts");
    qm.handleQuestionRequested({ id: "q-1", session_id: sid as string, questions: q as never });
  }, [QUESTION, SESSION.session_id] as const);
  await page.locator(".prompt-card").waitFor();
}

for (const view of ["dashboard", "messages"] as const) {
  test(`in ${view} view the question card has no Ask while the private ask is off`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 860 });
    await openCard(page, view);
    // Not rendered at all, not merely hidden by a layout rule.
    await expect(page.locator('.prompt-card [data-act="ask-inline"]')).toHaveCount(0);
    await expect(page.locator('.prompt-card [data-act="ask"]')).toHaveCount(0);
    // The card stays the way to answer: Ask never took it away.
    await expect(page.locator(".prompt-card")).toBeVisible();
  });
}
// Reviewed 2026-12-11 (the chat sheet status icon, behind the off-by-default chatSheet setting; the status line text moved into shared/chat/status-line.ts): nothing this spec asserts changed, and it passes.

// Reviewed 2026-12-11 (chat sheet round 2: the sheet and its icon open face leave this spec's contract unchanged)

// Reviewed 2026-12-11 (chat sheet round 3: the status line moves into the open sheet; assertions here unchanged)
// Reviewed 2026-12-11 (the sheet's transcript draws Started sub rows, sub-rows.ts): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-11: round 5 sub split touched chat-dashboard.ts, chat-sheet.* and sub-rows.ts; this spec's contract is unchanged.
// Reviewed 2026-12-11: the sub pane gained a step line; assertions unchanged.
// Reviewed 2026-12-11 (round 7: the chat sheet is on for every desktop chat, no setting, the 0.2.171 What's new entry): what this spec asserts is unchanged, and it passes.

// Reviewed 2026-12-11 (the phone draws no latest-message strip, and its Settings row is gone): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-12 (topic cards round 10, Drafts panel removed): the contract this spec asserts still holds.
// Reviewed 2026-12-12 (topic cards round 12, tiny yes/no): the contract this spec asserts still holds.
// Reviewed 2026-12-14 (the phone's chat is a sheet from the status icon, two pages, chat-sheet-gate.ts now on for the phone's pages): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-14 (round 13 reminders): the contract still holds; run green with the reminder card added.
// Re-run unchanged after the Feed and dashboard model were split into sibling files (pc-1983).
// Reviewed 2026-12-15: Feed gate without a timer, History pages of ten; this spec ran green or is red on HEAD.

// Reviewed 2026-12-15 (draft card Ask again: a bar button and a menu item): the contract this spec asserts still holds; run green, except the swipe and rodge-hold specs, which are red on pristine HEAD too.
// Reviewed 2026-12-15 (message box: removed chips narrow away, the box height follows its content, a live dictation is held across a card redraw): nothing this spec asserts changed, and it passes.

// Reviewed 2026-12-15 (sub hover card gains job type and model words, Feed sub icons hover too): what this spec asserts is unchanged, run after it and passing.

// Reviewed 2026-12-16 (Settings Feed page: the dashboard reads feed_kinds with its settings, a new Feed settings row and a phone set_feed_kind method): nothing this spec asserts changed, run after it and passing.
// Rechecked 2026-12-17: touch sizing now needs (pointer: coarse) too, and this spec's contract still holds.

// Reviewed 2026-12-17 (the tiny yes/no card lost its inline reply field, Reply plus the bottom box answers it; chat-dashboard.ts and feed-card.ts gained an answer callback): the contract this spec asserts still holds, run after it.

// Reviewed 2026-12-17 (Plan card look round: one list, no tabs or header, queued lines keep their time column; the Plan card scene states in visual-review-scenes.ts): nothing this spec asserts changed, run after it and passing.
// Rechecked 2026-12-18: the fullscreen question page now ends at the desktop rail (permission-modal-shell.css), and this spec's contract still holds.
// Reviewed 2026-12-18 (a sub's Plan card line now comes from its row's plan_line): what this spec asserts is unchanged; run after the change, passing except the cases that already fail on HEAD (queued-section cases of sub-states and chat-dashboard-subs).

// Reviewed 2026-12-18 (a Plan card line opens its sub as a float window or one box under the line, Settings > Chat defaults > Open a sub as; the list is 324px): what this spec asserts is unchanged; run alone after the change, passing.
// Reviewed against the queued sub's box (plan under Steps, first message under Chat, Starts after foot): this spec's contract is unchanged.
