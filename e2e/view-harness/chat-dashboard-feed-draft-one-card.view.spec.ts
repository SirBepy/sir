// Reviewed 2026-12-30 (the Jarvis preview panel and Feed rows list and open every project's pages (preview-panel-selection.ts, shared-mockup-scope.ts, feed-html.ts)): contract unchanged, run after the change and passing.
// Reviewed 2026-12-24 (a sub answer joins its same-turn draft in dashboard-feed.ts and a sub card gains a turn field): what this spec asserts is unchanged, run after it and passing.
// asserts: src/shared/chat/dashboard/dashboard-feed.ts, src/shared/chat/dashboard/topic-keys.ts, src/shared/chat/dashboard/topic-model.ts, src/shared/chat/chat-draft-card.ts, src/views/sessions/chat-dashboard/feed-html.ts, src/views/sessions/chat-dashboard/feed-card-anatomy.ts, src/views/sessions/chat-dashboard/feed-card-folds.ts, src/views/sessions/chat-dashboard/feed-card.css
import { test, expect, type Page } from "@playwright/test";
import { installFeedMarks, mountView, mountViewPhone, SESSIONS_BASE_INVOKE, sessionInstance, openChat } from "./harness";

// Variant T (docs/design/feed-draft-one-card-tabs/): a note a chat sends in the same turn as its draft is ONE Feed card with a
// Draft tab and a Note tab, the Draft tab showing; a report that lists a move of Joe's joins too. An old reply or draft without
// the daemon's turn stamp, a note of another turn, a blocker and an only-you-can-do stay their own cards. The join itself is covered on the function in
// tests/chat-dashboard-feed-draft-one-card.test.mjs.

const DRAFT_TOOL = "mcp__cc_conductor__write_draft";
const SEND_TOOL = "mcp__cc_conductor__send_message";
const STATUS_TOOL = "mcp__cc_conductor__report_turn_status";
const NOTE = "Draft for Tena is ready: it answers her question about the Revenue and Funnel design nudge.";

const draftOf = (session: string, turn: number | undefined) => ({
  id: "t1", topic: "Reply to Tena", brief: "", receipts: [], state: "needs-you", origin_session_id: session, origin_label: "",
  created_at: "", updated_at: "2026-12-18T09:00:00Z", seen_by_origin: true, ...(turn === undefined ? {} : { turn }),
  variants: [{
    recipient: "Tena Golem", handle_n: 1, current: 1, person: null, platform: "Slack", sent: false, target: null, person_name: "Tena Golem",
    versions: [{ n: 1, body: "Hi Tena, thanks for the nudge. The Revenue and Funnel design is in review and I will post the link in the thread today.", author: "ai", note: "First wording", created_at: "" }],
  }],
});

const user = (text: string) => ({ type: "user_message", content: [{ type: "text", text }], timestamp: 0 });
const use = (tool: string, input: Record<string, unknown>, id: string) => ({ type: "tool_use", tool_name: tool, input, id, timestamp: 0, parent_tool_use_id: null });
const res = (id: string, out: unknown) => ({ type: "tool_result", tool_use_id: id, output: { type: "text", text: JSON.stringify(out) }, is_error: false, timestamp: 0 });

/** One turn: the note first, then the draft, then the turn's end. `noteTurn` and `draftTurn` are what the daemon stamped. */
function history(session: string, noteTurn: number | undefined, draftTurn: number | undefined, kind = "answer") {
  const draft = draftOf(session, draftTurn);
  if (kind === "report_move") {
    // Joe, 2026-12-27: the draft first, another tool call, then a report whose move for Joe is sending that draft, ending "working".
    return [
      user("ask Dane for access"),
      use(DRAFT_TOOL, { action: "add", topic: "Reply to Tena", recipient: "Tena Golem", body: "Hi Tena" }, "w1"),
      res("w1", { ok: true, draft }),
      use("mcp__cc_conductor__file_todo", { title: "Review the repo" }, "f1"),
      res("f1", { ok: true }),
      use(SEND_TOOL, { kind: "report", verdict: "Waiting on Tena", text: NOTE, your_move: ["Send Tena the draft"] }, "s1"),
      res("s1", { ok: true, message: 1, turn: noteTurn }),
      use(STATUS_TOOL, { status: "working" }, "st1"),
      res("st1", { ok: true }),
    ];
  }
  return [
    user("answer tena about the nudge"),
    use(SEND_TOOL, { kind, verdict: "Draft ready", text: NOTE, ...(kind === "do_this" ? { copy: "x" } : {}) }, "s1"),
    res("s1", noteTurn === undefined ? { ok: true, message: 1 } : { ok: true, message: 1, turn: noteTurn }),
    use(DRAFT_TOOL, { action: "add", topic: "Reply to Tena", recipient: "Tena Golem", body: "Hi Tena" }, "w1"),
    res("w1", { ok: true, draft }),
    use(STATUS_TOOL, { status: "done" }, "st1"),
    res("st1", { ok: true }),
  ];
}

const feed = (page: Page) => page.locator("#session-pane .cdash-left .cdash-feed");
const rows = (page: Page) => feed(page).locator(".fd-row");

const DESKTOP = sessionInstance();
async function openDesktop(page: Page, noteTurn: number | undefined, draftTurn: number | undefined, kind = "answer"): Promise<void> {
  const events = history(DESKTOP.session_id, noteTurn, draftTurn, kind);
  await mountView(page, {
    view: "sessions", chatView: "dashboard",
    invoke: {
      ...SESSIONS_BASE_INVOKE,
      get_settings: { theme: "void", chatView: "dashboard" },
      list_instances: [DESKTOP], get_active_sessions: [DESKTOP],
      load_history_page: { events, oldest_seq: 0, newest_seq: events.length, has_more: false },
      ask_list_threads: [], list_previews: [],
      list_message_drafts: { drafts: [draftOf(DESKTOP.session_id, draftTurn)] },
    },
  });
  await installFeedMarks(page);
  await openChat(page, DESKTOP.session_id);
  await page.waitForFunction((name) => {
    const w = window as unknown as { __ccListeners?: Map<string, Set<unknown>> };
    return (w.__ccListeners?.get(name)?.size ?? 0) > 0;
  }, `chat:${DESKTOP.session_id}`);
}

const draftCard = (page: Page) => feed(page).locator(".fd-row[data-kind='draft']");
const tab = (page: Page, which: "draft" | "note") => draftCard(page).locator(`.fd-ctabs .fd-tab[data-ctab="${which}"]`);
const press = (page: Page, which: "draft" | "note", touch: boolean) => (touch ? tab(page, which).tap() : tab(page, which).click());

/** The closed card is the plain draft: one card, the wording showing, the tab strip and the note out of sight. */
async function expectClosedCard(page: Page): Promise<void> {
  await expect(rows(page)).toHaveCount(1);
  await expect(draftCard(page)).toHaveCount(1);
  await expect(draftCard(page)).not.toHaveClass(/is-open/);
  await expect(draftCard(page).locator(".fd-ctabs")).toBeHidden();
  await expect(draftCard(page).locator(".fd-dr-text").first()).toBeVisible();
  await expect(draftCard(page).locator(".fd-cnote")).toBeHidden();
  await expect(draftCard(page).locator(".fd-upd-t")).toHaveCount(0);
}

/** Opening the card (the wording is the control) shows the strip: Draft pressed, an unread dot on Note. */
async function openCard(page: Page, touch: boolean): Promise<void> {
  const words = draftCard(page).locator(".fd-dr-text").first();
  await (touch ? words.tap() : words.click());
  await expect(draftCard(page)).toHaveClass(/is-open/);
  await expect(draftCard(page).locator(".fd-ctabs .fd-tab")).toHaveText(["Draft", "Note"]);
  await expect(tab(page, "draft")).toHaveAttribute("aria-pressed", "true");
  await expect(tab(page, "note")).toHaveAttribute("aria-pressed", "false");
}

/** Note tab: only Claude's words, the draft's wording and buttons out of sight, and the dot gone for good. */
async function expectNoteTab(page: Page): Promise<void> {
  await expect(tab(page, "note")).toHaveAttribute("aria-pressed", "true");
  await expect(draftCard(page).locator(".fd-cnote")).toBeVisible();
  await expect(draftCard(page).locator(".fd-cnote")).toContainText(NOTE);
  await expect(draftCard(page).locator(".fd-dr-text")).toBeHidden();
  await expect(tab(page, "note").locator(".fd-ctab-dot")).toHaveCount(0);
}

test.describe("Feed: a draft and its note are one card with a Draft and a Note tab, on a desktop", () => {
  test.beforeEach(async ({ page }) => { await page.setViewportSize({ width: 1280, height: 860 }); });

  test("the note sent in the same turn is one card: closed it is the plain draft with no tabs, open it shows Draft and Note", async ({ page }) => {
    await openDesktop(page, 4, 4);
    await expectClosedCard(page);
    await expect(draftCard(page).locator(".fd-cnote")).toHaveText(NOTE);
    await openCard(page, false);
    await expect(tab(page, "note").locator(".fd-ctab-dot")).toHaveCount(1);
  });

  test("Note shows only Claude's words, Draft brings the wording and its buttons back, and the dot stays gone", async ({ page }) => {
    await openDesktop(page, 4, 4);
    await openCard(page, false);
    await press(page, "note", false);
    await expectNoteTab(page);
    await press(page, "draft", false);
    await expect(tab(page, "draft")).toHaveAttribute("aria-pressed", "true");
    await expect(draftCard(page).locator(".fd-dr-ed")).toBeVisible();
    await expect(draftCard(page).locator(".fd-cnote")).toBeHidden();
    await expect(tab(page, "note").locator(".fd-ctab-dot")).toHaveCount(0);
    await expect(rows(page)).toHaveCount(1);
  });

  test("pressing a tab does not close the open card, and a card closed on its Note tab is the plain draft again", async ({ page }) => {
    await openDesktop(page, 4, 4);
    await openCard(page, false);
    await press(page, "note", false);
    await expect(draftCard(page)).toHaveClass(/is-open/);
    await press(page, "draft", false);
    await expect(draftCard(page)).toHaveClass(/is-open/);
    await press(page, "note", false);
    await draftCard(page).locator(".fd-top").click({ position: { x: 300, y: 12 } });
    await expect(draftCard(page)).not.toHaveClass(/is-open/);
    await expect(draftCard(page).locator(".fd-ctabs")).toBeHidden();
    await expect(draftCard(page).locator(".fd-cnote")).toBeHidden();
    await expect(draftCard(page).locator(".fd-dr-text").first()).toBeVisible();
  });

  test("an opened card keeps the draft's Copy on the Draft tab and hides it on the Note tab", async ({ page }) => {
    await openDesktop(page, 4, 4);
    await openCard(page, false);
    await expect(draftCard(page).locator(".fd-dr-ed")).toHaveCount(1);
    await press(page, "note", false);
    await expect(draftCard(page).locator(".fd-dr-ed")).toBeHidden();
    await expect(draftCard(page).locator(".fd-cnote")).toBeVisible();
    await press(page, "draft", false);
    await expect(draftCard(page).locator(".fd-dr-ed")).toBeVisible();
    await expect(draftCard(page).locator(".fd-dr-btn", { hasText: "Copy" })).toBeVisible();
  });

  test("a note and a draft with no turn (the old shape) are two cards and no tabs", async ({ page }) => {
    await openDesktop(page, undefined, undefined);
    await expect(rows(page)).toHaveCount(2);
    await expect(draftCard(page)).toHaveCount(1);
    await expect(feed(page).locator(".fd-ctabs")).toHaveCount(0);
  });

  test("a note of another turn stays its own card beside the draft", async ({ page }) => {
    await openDesktop(page, 3, 4);
    await expect(rows(page)).toHaveCount(2);
    await expect(feed(page).locator(".fd-ctabs")).toHaveCount(0);
  });

  test("a same-turn report that lists a move of Joe's is the draft card's note, not a second card", async ({ page }) => {
    await openDesktop(page, 119, 119, "report_move");
    await expectClosedCard(page);
    await openCard(page, false);
    await page.screenshot({ path: test.info().outputPath("joined-report-desktop.png") });
    await press(page, "note", false);
    await expectNoteTab(page);
    await page.screenshot({ path: test.info().outputPath("joined-report-desktop-note.png") });
  });

  test("an only-you-can-do note sent in the same turn never hides behind the draft", async ({ page }) => {
    // An only-you note draws in its own zone, not as a Feed row: what matters is the draft card carries no Note tab for it.
    await openDesktop(page, 4, 4, "do_this");
    await expect(draftCard(page)).toHaveCount(1);
    await expect(feed(page).locator(".fd-ctabs")).toHaveCount(0);
    await expect(draftCard(page).locator(".fd-cnote")).toHaveCount(0);
  });
});

// Joe, 2026-12-30: a sub's "Yes, reply; draft ready" finish said "Draft in Drafts" and the draft was nowhere on the row. A finish card carries
// no turn, so it joins the draft its sub wrote just before it (dashboard-feed.ts joinSub): one card, Draft and Note tabs, Copy on the Draft tab.
test.describe("Feed: a sub's finish and the draft it announces are one card (the Lenar row)", () => {
  const SUB = "sub-lenar";
  const finish = (ts: number) => ({
    id: "finish-1", ts, parent_id: DESKTOP.session_id, kind: "finish", sub_id: SUB, sub_name: "lenar-earnin-reply", round: 1,
    verdict: "Yes, reply; draft ready", question: "Should Joe reply to Lenar's sc-57137 EarnIn testing notes on Slack, and with what?",
    text: "Reply to Lenar: the placeholder text waits on Airion. Draft in Drafts; no todo needed.",
  });
  async function openLenar(page: Page): Promise<void> {
    const now = Date.now();
    const events = history(DESKTOP.session_id, undefined, undefined, "none").slice(0, 1);
    const draft = { ...draftOf(SUB, 1), created_at: new Date(now - 60_000).toISOString(), updated_at: new Date(now - 45_000).toISOString(), origin_main_session_id: DESKTOP.session_id };
    await mountView(page, {
      view: "sessions", chatView: "dashboard",
      invoke: {
        ...SESSIONS_BASE_INVOKE,
        get_settings: { theme: "void", chatView: "dashboard" },
        list_instances: [DESKTOP], get_active_sessions: [DESKTOP],
        load_history_page: { events, oldest_seq: 0, newest_seq: events.length, has_more: false },
        ask_list_threads: [], list_previews: [],
        list_subchat_cards: [finish(now - 45_000)],
        list_message_drafts: { drafts: [draft] },
      },
    });
    await installFeedMarks(page);
    await openChat(page, DESKTOP.session_id);
  }
  test("one card: the draft with its Copy, the finish as its Note tab", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 860 });
    await openLenar(page);
    await expect(rows(page)).toHaveCount(1);
    await expect(draftCard(page)).toHaveCount(1);
    await expect(draftCard(page).locator(".fd-cnote")).toContainText("Draft in Drafts");
    await openCard(page, false);
    await expect(draftCard(page).locator(".fd-dr-btn", { hasText: "Copy" })).toBeVisible();
    await page.screenshot({ path: test.info().outputPath("lenar-finish-desktop.png") });
    await press(page, "note", false);
    await expect(draftCard(page).locator(".fd-cnote")).toContainText("Draft in Drafts");
    await page.screenshot({ path: test.info().outputPath("lenar-finish-desktop-note.png") });
  });
});

test.describe("Feed: a draft and its note are one card with a Draft and a Note tab, on a phone", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  const MAIN = sessionInstance({ session_id: "main", name: "Conductor", pid: 201, cwd: "C:/Projects/conductor", project_id: "p-cc" });

  for (const [title, kind] of [["one card with both tabs that fits the phone, Note opens by a touch", "answer"], ["a same-turn report that lists a move of Joe's is the same one card on the phone", "report_move"]] as const) test(title, async ({ page }) => {
    const events = history("main", 4, 4, kind);
    await mountViewPhone(page, {
      view: "sessions",
      invoke: {
        ...SESSIONS_BASE_INVOKE,
        list_instances: [MAIN], get_active_sessions: [MAIN],
        list_subchats_on: ["main"], list_session_characters: {}, get_project_icon: null, get_project_tech: null,
        answers_state: { read: {}, threads: {}, questions: [], dismissed: {}, restored: {} },
        load_history_page: { events, oldest_seq: 0, newest_seq: events.length, has_more: false },
        list_message_drafts: { drafts: [draftOf("main", 4)] },
      },
    });
    await openChat(page, "main");
    await page.locator("#session-pane .session-composer").waitFor();
    await expectClosedCard(page);
    await openCard(page, true);
    await expect(tab(page, "note").locator(".fd-ctab-dot")).toHaveCount(1);
    for (const which of ["note", "draft"] as const) {
      await press(page, which, true);
      const box = (await draftCard(page).boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(390);
      const strip = (await draftCard(page).locator(".fd-ctabs").boundingBox())!;
      expect(strip.x + strip.width).toBeLessThanOrEqual(390);
      if (which === "note") {
        await expectNoteTab(page);
        await page.screenshot({ path: test.info().outputPath(`phone-${kind}-note.png`) });
      }
    }
    await expect(draftCard(page).locator(".fd-dr-ed")).toBeVisible();
  });
});
// Reviewed 2026-12-21 (a report that lists a move for Joe is an amber only-you card, plainOf keeps a section label's colon, a page thumbnail fixture): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-21 (Feed kind icons: a card's mark carries a rich tip, a finish that only lists work left is a History note, Stop showing cards like this in the card menu): the contract this spec asserts still holds, run green.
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
// Reviewed 2026-12-30 (a report is never a Needs you row: its move rows stay text on the joined Note tab): the contract this spec asserts still holds.
