// Reviewed 2026-12-30 (a project page's Ship card, `ship` zone in dashboard-model.ts and dashboard-zones.ts, `ship` figures in project-scope-source.ts, shipPending in dash-sections.ts, a Settings switch in chat-defaults.ts): nothing this spec asserts changed; the zone draws only on a project's page; ran after the change, and failures that remain (chat-dashboard:176, jarvis-screen:20) reproduce on pristine HEAD.
// Reviewed 2026-12-30 (the Jarvis preview panel and Feed rows list and open every project's pages (preview-panel-selection.ts, shared-mockup-scope.ts, feed-html.ts)): contract unchanged, not re-run: the change only widens the Jarvis chat's preview list.
// Reviewed 2026-12-15 (pc-1946, a line parked by gaming mode shows the pause mark where its age was): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-10 (a sub's do_this, correction and finish your_move/not_done rows reach the Feed, handoff rows leave it): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-08 (Recap & dismiss puts merged cards into the Feed, no pop-up): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-07 (the Feed's Dismiss all is now Recap & dismiss, which opens a recap window and then dismisses): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-07 (a question card can carry the chat's reply as a first slide, and the Feed keeps it dismissed): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-06 (the phone chat's controls: one bottom sheet, no FAB, the chat heads' buttons in a bottom bar, the desktop model chip in the statusline): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-05 (pc-1929, plain-chat look and the Detailed / Normal view): run in the full view-harness after the change and passes.
// Reviewed 2026-12-05 (one Plan and Done line per named feature, features-model.ts): this spec names no feature, so nothing it asserts changed, and it passes.
// Reviewed 2026-12-05 (the old Done card, its sub avatars, the Plan card's sub-count foot and their test switch were deleted): nothing this spec asserts changed, run after it and passing.
// Reviewed 2026-12-05 (every put-away asks first, and the phone can reopen a put-away main chat): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-05 (the Plan card's folded Queued section and a sub's declared wait): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-05 (a failed Feed read no longer delays the next chat, and the card's own Done and brief reads are background ones): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-04 (the chat card's Chat view holds its chat's live feed with the pane, pages its own pictures, and is skipped by the dashboard's row passes): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-04 (the Plan card's chat card has a Chat view, selected while a chat has no steps; the pane's card handlers skip its rows): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-04 (a resolved red sub message stays listed in the Feed until dismissed): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-04 (the unused Subchats card was deleted): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-04 (the phone latest-message card and its folded head stack, review fixes included): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-04 (phone reads for the dashboard: background re-reads and new phone transport rows): nothing asserted here changed, run after it and passing.
// Reviewed 2026-12-04 (the phone draws a main chat as three swipe pages under a name-and-menu header): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-03 (Joe's pause on Plan lines: a pause mark where the age was, and a queued sub Joe paused says so): what this spec asserts is unchanged and it passes.
// Reviewed 2026-12-02 (one shared scrollbar, src/styles/scrollbar.css, replaces the per-surface scrollbar rules): nothing this spec asserts changed, and it passes.
// Reviewed 2026-11-30 (the dashboard body loses its bottom fade while a question card is open): nothing this spec asserts changed, and it passes (run of every dependent spec).
// Reviewed 2026-11-29 (the Feed replaced the Answers and Result cards): the empty-chat, dismissed-report, ended-job and last-job tests read Feed rows (and the eye) where they read those cards; the Plan card's own tests are unchanged.
// Reviewed 2026-11-25 (model and effort are words, not battery glyphs; the desktop chat header is one line with one text chip): nothing this spec asserts changed, and it passes in the full view-suite run.
// Reviewed 2026-11-24 (running line of a main chat styled above the message box, dead pf-host rule gone, icon-only variant above the box): nothing this spec asserts changed, and it passes.
// Reviewed 2026-11-24 (main chat Plan card trimmed to the header and the lines, merged card always drawn, Done card always open): nothing this spec asserts changed, and it passes in the run of every dependent spec.
// Reviewed 2026-12-02 (merged Plan card): a main chat's finished features are the Plan card's Done tab and an answered question can be corrected; what this spec asserts is unchanged and it passes.
// Reviewed 2026-11-23 (Plan card follow-ups): a main chat counts as a main chat only while a sub has not finished (so an all-finished chat keeps its Attachments card), and the Plan card keeps the chat Joe is writing to only while its box has text or focus; nothing this spec asserts changed, and it passes (run of every dependent spec).
// Reviewed 2026-11-23 (merged Plan card): a main chat's Plan card now lists its subs as feature lines and drops the Subchats and Attachments cards, and SubCardItem gained a steps list; nothing this spec asserts changed, and it passes in the run of every dependent spec.
// Reviewed 2026-11-21 (bottom edge): .cdash-body trades its 18px bottom padding for a 24px sticky ::after that fades into the message box; nothing this spec asserts changed, and it passes (run of every dependent spec).
// Reviewed 2026-11-17: the chat dashboard's Finished subchats tray became the Done card (one row per task); nothing this spec asserts changed, and it passes (run of every dependent spec).
// Reviewed 2026-11-17 (chat heads replace the sidemenu, pc-1769): what this spec asserts holds with the heads in place of the chat list (at most it clicks a chat to open it), and it passes in the full view-harness run after the change.
// Reviewed 2026-11-15: the chat dashboard gained an Autopilot picks zone that draws only once a chat recorded a pick; nothing this spec asserts changed, and it passes (full run of the dependent specs).
// Reviewed 2026-11-14 (pc-1745, the Links and files card is a tabbed, scrollable list of rows with its tab kept in the dashboard's own state): nothing this spec asserts changed; run after the change and it passes.
// Reviewed 2026-11-14 (answer detail chips): the Answers card keeps the answer's data-details on its shell and thread bubble so a #d: link is a chip; nothing this spec asserts changed, and it passes.
// Reviewed 2026-11-13 (From subs): the dashboard gained a From subs zone in the left column that draws sub reports which are not answers; nothing this spec asserts changed, and it passes.
// Reviewed 2026-11-13 (stale blockers): Waiting on you drops an own blocker once the chat sends a later report, answer, plan or same-target blocker, each Waiting card gains a written time and a hover x (Clear all once two can go) kept per chat in localStorage, and the card copy button is hidden there; nothing this spec asserts changed, and it passes.
// Reviewed 2026-11-12 (shown badly): chat-dashboard.ts adds a contextmenu listener for the card menu's "Shown badly" item (chat-shown-badly.view.spec.ts covers it); nothing this spec asserts changed, and it passes.
// Reviewed 2026-11-12 (honest sub states): subs gained queued/paused/usage-limit/stopped kinds with a dim ring and glyph, an avatar hover card, the Plan foot's sub counts and a glowing main-chat ring; nothing this spec asserts changed, and it passes.
// Reviewed 2026-11-12 (forever chat B2): the dashboard adds rows rebuilt from the transcript digest above the loaded page, only when the page reports older history, and the drafts store read names those rows' drafts too; this spec loads its whole chat in one page, nothing it asserts changed, and it passes.
// Reviewed 2026-11-12 (per-chat previews): the Preview card lists only the previews this chat pushed (newest big, the rest as a thumbnail strip) and folds the family's others behind "N more by other chats"; nothing this spec asserts changed, and it passes.
// Reviewed 2026-11-11 (Send thread to chat): an Answers-card thread with a follow-up gains a hand-off button under its latest reply, the dashboard wires its send through sendRevision, and AnswerAuthor carries the sub's id; nothing this spec asserts changed, and it passes.
// Reviewed 2026-11-11 (answers pending row): answers-model.ts adds a row per question handed to a sub (spawn_chat, read-only, report_back) until its answer fills it, and the dashboard passes the sub list only once it holds this chat; this spec has no hand-off, nothing it asserts changed, and it passes.
// Reviewed 2026-11-11 (dashboard Drafts card): a new left-column zone draws write_draft drafts and the dashboard reads the drafts store; nothing this spec asserts changed, and it passes.
// asserts: src/views/sessions/chat-dashboard/plan-card.ts, src/views/sessions/chat-dashboard/chat-dashboard.ts, src/views/sessions/chat-dashboard/chat-dashboard.css, src/views/sessions/chat-dashboard/feed-card.ts, src/views/sessions/session-thinking-bar.ts, src/shared/chat/dashboard/dashboard-model.ts
// Reviewed 2026-12-04 (the phone pages tidy up after a pane rebuild and keep focus and pinned cards in place): what this spec asserts is unchanged.
import { test, expect, type Page } from "@playwright/test";
import { capture, installFeedMarks, mountView, SESSIONS_BASE_INVOKE, sessionInstance, openChat as selectChat } from "./harness";

// The Plan card across a chat's life (docs/chat-dashboard-design.md "Plan card
// across a chat's life"), one real chat per moment: a brand-new chat, a plan
// running, the job ended, the last job kept after a follow-up, a new plan with
// the old one a step back, an earlier plan open, the list of earlier plans, and
// the status line saying what Claude is doing. Each moment is captured.

const SESSION = sessionInstance();
const CHANNEL = `chat:${SESSION.session_id}`;
const SEND = "mcp__cc_conductor__send_message";
const PLAN = "mcp__cc_conductor__write_plan";
const STATUS = "mcp__cc_conductor__report_turn_status";

let n = 0;
// Hours before now, not a fixed date: the Feed moves a quiet card (a report) older than two days to History
// (topic-model.ts FEED_MAX_AGE_MS), so a fixed date hid the report row once the calendar passed it.
const T0 = Date.now() - 6 * 3_600_000;
const min = (m: number) => T0 + m * 60_000;
const tool = (tool_name: string, input: Record<string, unknown>, ts = 0, id = `t${++n}`) => [
  { type: "tool_use", tool_name, input, id, timestamp: ts, parent_tool_use_id: null },
  { type: "tool_result", tool_use_id: id, output: { type: "text", text: "{\"ok\":true}" }, is_error: false, timestamp: ts },
];
const user = (text: string, ts = 0) => ({ type: "user_message", content: [{ type: "text", text }], timestamp: ts });
const steps = (labels: string[], done: number) => labels.map((text, i) => ({ text, status: i < done ? "done" : i === done ? "active" : "pending" }));

/** One job: Joe asks at `at` minutes, Claude plans, ticks a step a minute, reports. */
function job(at: number, ask: string, lead: string, labels: string[], verdict: string, text: string): unknown[] {
  const out: unknown[] = [user(ask, min(at)), ...tool(SEND, { kind: "plan", text: lead }, min(at))];
  for (let d = 0; d <= labels.length; d++) out.push(...tool(PLAN, { steps: steps(labels, d) }, min(at + 1 + d)));
  out.push(...tool(SEND, { kind: "report", verdict, tone: "good", text }, min(at + labels.length + 2)));
  out.push(...tool(STATUS, { status: "done" }, min(at + labels.length + 2)));
  return out;
}

const TRELLO = job(0, "sync trello cards into the todo list", "Read the tracker code, add a Trello source, then test it.",
  ["Read the tracker code", "Add the Trello source", "Map labels to tags", "Write tests", "Commit"], "Built, not pushed", "Trello cards land in Todos every 5 minutes.");
const FOLLOW_UP = [
  user("does it skip archived cards?", min(12)),
  ...tool(SEND, { kind: "answer", verdict: "Yes", question: "Does the sync skip archived Trello cards?", text: "Archived cards never reach Todos." }, min(13)),
  ...tool(STATUS, { status: "done" }, min(13)),
];
const DUE_DATES = [
  user("also show each card's due date", min(25)),
  ...tool(SEND, { kind: "plan", text: "Add a due date chip to Trello todos." }, min(25)),
  ...tool(PLAN, { steps: steps(["Read the card fields", "Add the due date chip", "Test it"], 0) }, min(26)),
  ...tool(PLAN, { steps: steps(["Read the card fields", "Add the due date chip", "Test it"], 1) }, min(28)),
];
const MANY = Array.from({ length: 9 }, (_, i) => job(i * 20, `job number ${i + 1}`, i === 3 ? "Add the Trello board id." : `Plan number ${i + 1}.`, ["Read", "Change", "Test"], `Done ${i + 1}`, "ok")).flat();

async function openChat(page: Page, history: unknown[], session = SESSION): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 860 });
  await mountView(page, {
    view: "sessions",
    chatView: "dashboard",
    invoke: {
      ...SESSIONS_BASE_INVOKE,
      list_instances: [session],
      get_active_sessions: [session],
      load_history_page: { events: history, oldest_seq: 0, newest_seq: history.length, has_more: false },
    },
  });
  await installFeedMarks(page);
  await selectChat(page, SESSION.session_id);
  await page.waitForFunction((name) => {
    const w = window as unknown as { __ccListeners?: Map<string, Set<unknown>> };
    return (w.__ccListeners?.get(name)?.size ?? 0) > 0;
  }, CHANNEL);
}

const pane = (page: Page) => page.locator("#session-pane");
const plan = (page: Page) => page.locator("#session-pane .cdash-right .cdash-plan");

test.describe("the Plan card across a chat's life", () => {
  test("a brand-new chat: no Feed card and an empty Plan card", async ({ page }) => {
    await openChat(page, []);
    await expect(plan(page).locator(".cdash-pnone")).toHaveText("Nothing planned yet.");
    // The Feed draws only once Claude has sent something.
    await expect(page.locator("#session-pane .cdash-left .cdash-feed")).toHaveCount(0);
    await capture(pane(page), "plan-1-new-chat");
  });

  test("a plan running, then a step opened for when it ran", async ({ page }) => {
    await openChat(page, [...TRELLO.slice(0, 12)]);
    await expect(plan(page).locator(".cdash-h-t")).toHaveText("Plan");
    await expect(plan(page).locator(".cdash-step--active")).toHaveCount(1);
    await capture(pane(page), "plan-2-running");
    await plan(page).locator("button.cdash-step").first().click();
    await expect(plan(page).locator(".cdash-step-t")).toHaveText(/ to /);
    await expect(plan(page).locator(".cdash-step-len")).toHaveText("1 min");
    await capture(plan(page), "plan-3-step-opened");
  });

  test("dismissing the report row leaves the Plan card as it was, and the eye brings the report back", async ({ page }) => {
    await openChat(page, TRELLO);
    const left = page.locator("#session-pane .cdash-left");
    const report = left.locator(".fd-row[data-kind='report']");
    await expect(report.locator(".fd-verdict")).toHaveText("Built, not pushed");
    await report.click();
    await expect(report.locator(".fd-text")).toContainText("Trello cards land in Todos every 5 minutes.");
    await report.locator(".fd-x").click();
    await expect(report).toHaveCount(0);
    await expect(plan(page).locator(".cdash-step--done")).toHaveCount(5);
    await expect(plan(page).locator(".cdash-result")).toHaveCount(0);
    await capture(pane(page), "plan-14-report-dismissed");
    await left.locator('.fd-tab[data-tab="history"]').click();
    await expect(left.locator(".fd-hl .fd-hl-t")).toHaveText("Built, not pushed");
    await expect(left.locator(".fd-hl")).toHaveAttribute("title", "Dismissed");
    await capture(pane(page), "plan-15-report-behind-the-eye");
  });

  test("the job ended: the steps stay on the Plan card and the report is a Feed row", async ({ page }) => {
    await openChat(page, TRELLO);
    await expect(plan(page).locator(".cdash-h-t")).toHaveText("Plan");
    await expect(plan(page).locator(".cdash-result")).toHaveCount(0);
    await expect(page.locator("#session-pane .cdash-left .fd-row[data-kind='report'] .fd-verdict")).toHaveText("Built, not pushed");
    await expect(plan(page).locator(".cdash-step--done")).toHaveCount(5);
    await expect(plan(page).locator(".cdash-pstatus")).toContainText("Idle since");
    await capture(pane(page), "plan-4-result");
  });

  test("a job that ended with steps never ticked off draws them as left open, not running", async ({ page }) => {
    const labels = ["Read the tracker code", "Add the Trello source", "Map labels to tags", "Write tests", "Commit"];
    await openChat(page, [
      user("sync trello cards into the todo list", min(0)),
      ...tool(PLAN, { steps: steps(labels, 0) }, min(1)),
      ...tool(PLAN, { steps: steps(labels, 3) }, min(4)),
      ...tool(STATUS, { status: "done" }, min(6)),
    ]);
    await expect(plan(page).locator(".cdash-step--active")).toHaveCount(0);
    await expect(plan(page).locator(".cdash-step--left")).toHaveCount(2);
    await expect(plan(page).locator(".cdash-step--left i.ph-circle-dashed")).toHaveCount(2);
    await capture(pane(page), "plan-12-left-open");
  });

  test("a plan message's lines after its headline stay on the card, so a plan with no write_plan steps can be read", async ({ page }) => {
    await openChat(page, [
      user("build the Greek release", min(0)),
      ...tool(SEND, { kind: "plan", text: "Proposed plan for the Greek build:\n\n- Commit the signing-team change\n- Bump to +15 and upload to TestFlight" }, min(1)),
    ]);
    await expect(plan(page).locator(".cdash-plan-lead")).toHaveText("Proposed plan for the Greek build:");
    await expect(plan(page).locator(".cdash-plan-body li")).toHaveText(["Commit the signing-team change", "Bump to +15 and upload to TestFlight"]);
    await capture(plan(page), "plan-13-message-body");
  });

  test("a follow-up with no new plan keeps the job, dimmed, as the last job", async ({ page }) => {
    await openChat(page, [...TRELLO, ...FOLLOW_UP]);
    await expect(plan(page)).toHaveClass(/is-last/);
    await expect(plan(page).locator(".cdash-h-t")).toHaveText(/^Last job/);
    // Joe wrote since, so the report row went behind the eye with its reason; the answer to his follow-up stands.
    const left = page.locator("#session-pane .cdash-left");
    await expect(left.locator(".fd-row[data-kind='report']")).toHaveCount(0);
    await left.locator('.fd-tab[data-tab="history"]').click();
    await expect(left.locator(".fd-hl[data-topic-kind='done']")).toHaveAttribute("title", "You replied");
    await capture(pane(page), "plan-5-last-job");
  });

  test("a new plan takes the card; the old one is a step back, and the pager leads home", async ({ page }) => {
    await openChat(page, [...TRELLO, ...FOLLOW_UP, ...DUE_DATES]);
    await expect(plan(page).locator(".cdash-h-t")).toHaveText("Plan");
    await expect(plan(page).locator(".cdash-pnav-mid")).toHaveText("1");
    await capture(pane(page), "plan-6-new-plan");
    // The pager's three slots never move as Joe steps back.
    const before = (await plan(page).locator("[data-act='plan-prev']").boundingBox())!;
    await plan(page).locator("[data-act='plan-prev']").click();
    await expect(plan(page)).toHaveClass(/is-earlier/);
    await expect(plan(page).locator(".cdash-pnav-mid")).toHaveText("1 / 2");
    const after = (await plan(page).locator("[data-act='plan-prev']").boundingBox())!;
    expect(Math.abs(after.x - before.x)).toBeLessThan(1);
    // The Plan card has no status foot with the chat sheet: the pager's Newer arrow is the way back.
    await expect(plan(page).locator(".cdash-status.is-away")).toBeHidden();
    await page.waitForTimeout(500);
    await capture(pane(page), "plan-7-earlier-plan");
    await plan(page).locator("[data-act='plan-next']").click();
    await expect(plan(page).locator(".cdash-h-t")).toHaveText("Plan");
  });

  test("the list of earlier plans fills the card, searchable, with no scrollbar", async ({ page }) => {
    await openChat(page, [...MANY, user("one more", min(200)), ...tool(PLAN, { steps: steps(["Go"], 0) }, min(201))]);
    await plan(page).locator("[data-act='plan-list']").click();
    await expect(plan(page)).toHaveClass(/is-list/);
    await expect(plan(page).locator(".cdash-pl-row")).toHaveCount(9);
    await expect(plan(page).locator(".cdash-pl-search input")).toBeFocused();
    const bar = await plan(page).locator(".cdash-pl").evaluate((el) => (el as HTMLElement).offsetWidth - el.clientWidth);
    expect(bar).toBe(0);
    await page.waitForTimeout(500);
    await capture(pane(page), "plan-8-list");
    await page.keyboard.type("trello");
    await expect(plan(page).locator(".cdash-pl-row:visible")).toHaveCount(1);
    await capture(plan(page), "plan-9-list-search");
    await page.keyboard.press("Escape");
    await expect(plan(page)).not.toHaveClass(/is-list/);
  });

  test("a turn running: the icon and the open sheet's status line say what Claude is doing", async ({ page }) => {
    const running = [
      ...TRELLO, ...FOLLOW_UP,
      user("also show each card's due date"),
      ...tool(PLAN, { steps: steps(["Read the card fields", "Add the due date chip", "Test it"], 1) }),
      ...tool("Read", { file_path: "C:/repo/src/trello/card.ts" }),
      ...tool("Grep", { pattern: "dueDate" }),
      { type: "tool_use", tool_name: "Edit", input: { file_path: "C:/repo/src/trello/todo-chip.ts", old_string: "a", new_string: "b" }, id: "live-edit", timestamp: 0, parent_tool_use_id: null },
    ];
    await openChat(page, running, sessionInstance({ busy: true, awaiting: null }));
    // A main chat's status is the icon (its hover line) and, opened, the sheet's foot; the Plan card has no foot.
    const icon = page.locator("#session-pane .cs-ib");
    await expect(icon).toHaveAttribute("data-state", "busy");
    await expect(icon.locator(".cs-face-work")).toHaveClass(/ph-pencil-simple/);
    await expect(icon).toHaveAttribute("aria-label", /todo-chip.ts/);
    await expect(plan(page).locator("[data-slot='status'] .session-thinking")).toHaveCount(0);
    await icon.click();
    await expect(page.locator("#session-pane .cs-now .thinking-text")).toContainText("todo-chip.ts");
    await capture(pane(page), "plan-10-status-line");
  });
});
// Reviewed 2026-11-30 against the Feed's context change (a sub row's Joe message, Joe-only fold, list markers): this spec's contract is unchanged.
// Reviewed 2026-12-11 (the chat sheet status icon, behind the off-by-default chatSheet setting; the status line text moved into shared/chat/status-line.ts): nothing this spec asserts changed, and it passes.

// Reviewed 2026-12-11 (chat sheet round 2: the sheet and its icon open face leave this spec's contract unchanged)

// Reviewed 2026-12-11 (chat sheet round 3: the status line moves into the open sheet; assertions here unchanged)
// Reviewed 2026-12-11 (the sheet's transcript draws Started sub rows, sub-rows.ts): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-11: round 5 sub split touched chat-dashboard.ts, chat-sheet.* and sub-rows.ts; this spec's contract is unchanged.
// Reviewed 2026-12-11: the sub pane gained a step line; assertions unchanged.

// Reviewed 2026-12-11 (the phone draws no latest-message strip, and its Settings row is gone): what this spec asserts is unchanged, run after it and passing.

// Rechecked 2026-12-11 for the topic model round (feedCandidates and splitFeed extracted from deriveFeed and buildFeed, behaviour unchanged).

// Reviewed 2026-12-11 (a Feed row is one topic card with a kind mark, an empty visual slot and an N updates fold, drawn from the topic model): what this spec asserts is unchanged, run after it and passing.

// Reviewed 2026-12-11 (topic cards round 6: a card the user opened or tapped fades, a seen mark is written; this spec's contract still holds).

// pc-1953: dashboard-model do_this rule rechecked, contract holds.
// Reviewed 2026-12-11: Feed round 7 (the card menu, pins, swipe, Clear all, showToast's close handle) leaves this spec's contract as it is.
// Reviewed for the Feed card menu on a right click (round 7 follow-up): this spec passes unchanged.
// Reviewed 2026-12-12: Feed round 8 (a checklist on a card, clearing with its reason, the answered-by-reply mark) leaves this spec's contract as it is.
// Re-checked 2026-12-12 after the round 8 review fixes (History restore unticks, a failed clear lifts its reason): contract holds.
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
// Feed card now has Reply and Close buttons and day-header Clear (2026-12-15): this spec's contract still holds, run green.

// Reviewed 2026-12-15 (sub hover card gains job type and model words, Feed sub icons hover too): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-16 (History: smaller type per line, the filter moved to the Feed header's right end): the contract this spec asserts still holds, run green.

// Reviewed 2026-12-16 (status icon hover lights the circle, the tip is two fixed rows, snapshot gained fields): the contract this spec asserts still holds; run green.

// Reviewed 2026-12-16 (Settings Feed page: the dashboard reads feed_kinds with its settings, a new Feed settings row and a phone set_feed_kind method): nothing this spec asserts changed, run after it and passing.
// Reviewed 2026-12-17 (draft card Send, pc-2008 round 3): the contract this spec asserts still holds.

// Reviewed 2026-12-17 (the tiny yes/no card lost its inline reply field, Reply plus the bottom box answers it; chat-dashboard.ts and feed-card.ts gained an answer callback): the contract this spec asserts still holds, run after it.

// Reviewed 2026-12-17 (Plan card look round: one list, no tabs or header, queued lines keep their time column; the Plan card scene states in visual-review-scenes.ts): nothing this spec asserts changed, run after it and passing.
// Reviewed 2026-12-18 (a sub's Plan card line now comes from its row's plan_line): what this spec asserts is unchanged; run after the change, passing except the cases that already fail on HEAD (queued-section cases of sub-states and chat-dashboard-subs).
// Re-run green after the Plan line state change (a stopped sub that finished and did not go idle later with a finish on record reads done; a line says what its chats do on hover): this spec asserts nothing that change moves.
// Reviewed 2026-12-18 (a Plan card line opens its sub as a float window or one box under the line, Settings > Chat defaults > Open a sub as; the list is 324px): what this spec asserts is unchanged; run alone after the change, passing.
// Reviewed against the queued sub's box (plan under Steps, first message under Chat, Starts after foot): this spec's contract is unchanged.
// Reviewed when a draft card gained its Draft and Note tabs (docs/design/feed-draft-one-card-tabs/): the contract asserted here still holds.
// Reviewed 2026-12-21 (Feed kind icons: a card's mark carries a rich tip, a finish that only lists work left is a History note, Stop showing cards like this in the card menu): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-23 (a missed question lapses after a week and a day-old line has a Dismiss): what this spec asserts is unchanged, run after it and passing.
// reviewed for the Jarvis screen zones (S4): the contract asserted here is unchanged
// Reviewed 2026-12-25 (never-blank loading states: Feed skeleton while loading, boot splash): 510/510 passed against the change.
// Reviewed 2026-12-26 (a turn with no report_turn_status ends where the next turn starts or once the chat is idle, dashboard-rows.ts turnEnded/reportClosed; only a chat that reports at all is affected): this spec's fixtures end each turn with a status call or never report, so its contract holds.
// Reviewed 2026-12-26 (Jarvis home R5a: every project's asks are Feed cards on the Jarvis chat only, sorted above the news; its Needs you, tiles and Plan card are gone): nothing this spec asserts changed for a chat that is not Jarvis.
// Reviewed 2026-12-26 (pc-1988: the held list keeps the page's order over a re-push, and its busy check reads the chat the pane was mounted for, not the selection): nothing this spec asserts changed, run after it and passing (its two report-row cases fail on HEAD too).
// Reviewed 2026-12-26 (Round R3a: the chat heads are gone, syncChats replaces renderSidebar, Jarvis is the way into a chat): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-26 (Jarvis home R5b: project faces on the Jarvis chat's Feed cards, a four-card Feed skeleton, Jarvis's own message box text): the rest passes unchanged; its two report-row cases (lines 139 and 157) fail the same way on HEAD, so that is not this change.
// Reviewed 2026-12-27 (Jarvis home R6: a Usage card above Projects on desktop Jarvis, the phone's header dial row moved into Jarvis's header, one shared usage source): the rest passes unchanged; its two report-row cases (lines 139 and 157) still fail as on HEAD, as R5b's line above says.

// Reviewed 2026-12-27 (Jarvis home R8: a pending Plan card draws five shimmer lines at the list's height instead of nothing): what this spec asserts is unchanged; its two report-row tests fail the same way on pristine HEAD (the Feed draws no report row), the rest pass.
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
