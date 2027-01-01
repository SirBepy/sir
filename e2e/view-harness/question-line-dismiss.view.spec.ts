// Reviewed 2026-12-30 (the Jarvis preview panel and Feed rows list and open every project's pages (preview-panel-selection.ts, shared-mockup-scope.ts, feed-html.ts)): contract unchanged, not re-run: the change only widens the Jarvis chat's preview list.
// asserts: src/views/sessions/chat-dashboard/plan-card.ts, src/views/sessions/chat-dashboard/question-liveness.ts, src/views/sessions/chat-dashboard/chat-dashboard.ts, src/views/sessions/chat-dashboard/features-card.css, src/views/sessions/permission-modal/dismiss-open-questions.ts
import { test, expect, type Page } from "@playwright/test";
import { capture, invokeCalls, mountView, mountViewPhone, SESSIONS_BASE_INVOKE, sessionInstance, openChat } from "./harness";

// Joe, 2026-12-23: a chat's Plan card kept a missed-question line "32 days old" for good, and he could only reopen
// it and skip it. A card nothing holds a prompt for goes after a week; a stale line (a day) has a Dismiss. This
// spec has no phone link or daemon, so every card here is one no prompt backs.

const SESSION = sessionInstance();
const SID = SESSION.session_id;
const ASK = "mcp__cc_conductor__ask_user_question";
const RECEIPT = '{"acknowledged":true,"note":"The card is shown."}';
const DAY = 86_400_000;
// The shape of the line in Joe's screenshot: a long raw question text with markdown stars, 32 days old.
const QUESTION = "**10 todos cannot run without you: pc-1065 flutter e2e login** pick one";

const history = (ageDays: number) => {
  const at = Date.now() - ageDays * DAY;
  return [
    { type: "user_message", content: [{ type: "text", text: "run the todos" }], timestamp: at - 60_000 },
    { type: "tool_use", tool_name: ASK, id: "toolu_old", timestamp: at, parent_tool_use_id: null,
      input: { questions: [{ question: QUESTION, options: [{ label: "Yes" }, { label: "No" }] }] } },
    { type: "tool_result", tool_use_id: "toolu_old", output: { type: "text", text: RECEIPT }, is_error: false, timestamp: at },
  ];
};

const invoke = (ageDays: number, pending: unknown[], main = false) => ({
  ...SESSIONS_BASE_INVOKE,
  // The phone draws the dashboard's pages only for a project's main chat.
  ...(main ? { list_subchats_on: [SID], get_project_icon: null, get_project_tech: null } : {}),
  list_instances: [SESSION],
  get_active_sessions: [SESSION],
  list_pending_prompts: pending,
  get_skipped_question_marks: [],
  get_session_drafts: {},
  respond_question: false,
  load_history_page: { events: history(ageDays), oldest_seq: 0, newest_seq: 3, has_more: false },
});

const line = (page: Page) => page.locator("#session-pane .cdash-plan .pq-host .pf-row");
const skipIds = async (page: Page) => (await invokeCalls(page)).filter((c) => c.cmd === "respond_question" && (c.args as { skipped?: boolean })?.skipped).map((c) => (c.args as { id: string }).id);

test.describe("desktop", () => {
  async function open(page: Page, ageDays: number, pending: unknown[]): Promise<void> {
    await page.setViewportSize({ width: 1280, height: 860 });
    await mountView(page, { view: "sessions", chatView: "dashboard", invoke: invoke(ageDays, pending) });
    await openChat(page, SID);
    await page.locator("#session-pane .cdash").waitFor();
  }

  test("a 3 day old question nothing answers for offers Dismiss, which clears it and writes the Skip mark", async ({ page }) => {
    // Short of the week it lapses at: the line stays until Joe clears it. (A prompt the daemon holds is the floating card, never a line.)
    await open(page, 3, []);
    await expect(line(page)).toHaveCount(1);
    await expect(line(page).locator(".pf-title")).toContainText("10 todos cannot run without you");
    await line(page).hover();
    await expect(line(page).locator(".pq-x")).toBeVisible();
    await capture(page.locator("#session-pane .cdash-plan"), "question-line-dismiss-before-desktop");

    await line(page).locator(".pq-x").click();
    await expect(line(page)).toHaveCount(0);
    await expect.poll(() => skipIds(page)).toContain("toolu_old");
    await capture(page.locator("#session-pane"), "question-line-dismiss-after-desktop");
  });

  test("a 32 day old question nothing holds a prompt for never stays: it is skipped on its own", async ({ page }) => {
    await open(page, 32, []);
    await expect.poll(() => skipIds(page)).toEqual(["toolu_old"]);
    await expect(line(page)).toHaveCount(0);
  });

  test("a young question has no Dismiss and stays", async ({ page }) => {
    await open(page, 0.01, []);
    await expect(line(page)).toHaveCount(1);
    await line(page).hover();
    await expect(line(page).locator(".pq-x")).toHaveCount(0);
  });
});

test.describe("phone", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test("Dismiss is a finger-sized target and a real tap clears the line", async ({ page }) => {
    const calls: Array<{ method: string; params?: { request_id?: string; skipped?: boolean } }> = [];
    await mountViewPhone(page, { view: "sessions", chatView: "dashboard", invoke: invoke(3, [], true) });
    await page.route("**/api/rpc", async (route) => {
      const body = route.request().postDataJSON() as { method: string; params?: { request_id?: string; skipped?: boolean } };
      calls.push(body);
      await route.fallback();
    });
    await openChat(page, SID);
    await page.locator("#session-pane .session-composer").waitFor();
    await expect(line(page)).toHaveCount(1);
    const x = line(page).locator(".pq-x");
    await x.scrollIntoViewIfNeeded();
    const b = (await x.boundingBox())!;
    expect(b.width).toBeGreaterThanOrEqual(32);
    expect(b.height).toBeGreaterThanOrEqual(32);
    await capture(page.locator("#session-pane"), "question-line-dismiss-before-phone");

    const cdp = await page.context().newCDPSession(page);
    const point = { x: b.x + b.width / 2, y: b.y + b.height / 2, id: 1 };
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
    await page.waitForTimeout(60);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect(line(page)).toHaveCount(0);
    // The phone's rpc names the card `request_id`.
    await expect.poll(() => calls.some((c) => c.method === "respond_question" && c.params?.skipped === true && c.params.request_id === "toolu_old")).toBe(true);
    await capture(page.locator("#session-pane"), "question-line-dismiss-after-phone");
  });
});
// Reviewed 2026-12-25 (never-blank loading states: Feed skeleton while loading, boot splash): 510/510 passed against the change.
// Reviewed 2026-12-26 (chat-dashboard.ts passes busy as unknown when the pane has no status line, which keeps the Feed's old end-of-turn reading; with a line, a turn with no report_turn_status ends at the next Joe message or wake or when idle): this spec's contract holds.
// Reviewed 2026-12-26 (Jarvis home R5a: every project's asks are Feed cards on the Jarvis chat only, sorted above the news; its Needs you, tiles and Plan card are gone): nothing this spec asserts changed for a chat that is not Jarvis.
// Reviewed 2026-12-26 (pc-1986: features-card.css split into @import parts and a shared chatIn lookup, both pure moves; this spec's contract is unchanged and it passes).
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
// Reviewed for the phone's three tabs and no bottom bar or header dials (2026-12-31): contract holds.
// Reviewed 2027-01-01 (the Autopilot picks card, its settings row and its phone count are removed): nothing this spec asserts involves that card.

// Reviewed 2027-01-01 (a sub draws its own dashboard and the chat sheet icon, pc-2054): this spec opens no sub and no Changes card, so its contract is unchanged; not re-run.
