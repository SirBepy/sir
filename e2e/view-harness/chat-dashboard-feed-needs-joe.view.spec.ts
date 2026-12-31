// Reviewed 2026-12-30 (the Jarvis preview panel and Feed rows list and open every project's pages (preview-panel-selection.ts, shared-mockup-scope.ts, feed-html.ts)): contract unchanged, run after the change and passing.
// Reviewed 2026-12-24 (a sub answer joins its same-turn draft in dashboard-feed.ts and a sub card gains a turn field): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-18 (joinSameTurnNotes in dashboard-feed.ts folds a draft's same-turn note): what this spec asserts is unchanged, run after it and passing.
// asserts: src/shared/chat/dashboard/dashboard-feed.ts, src/shared/chat/dashboard/topic-model.ts, src/views/sessions/chat-dashboard/subs-source.ts, src/views/sessions/chat-dashboard/feed-card.ts, src/views/sessions/chat-dashboard/feed-html.ts
import { test, expect, type Page } from "@playwright/test";
import { capture, installFeedMarks, mountView, mountViewPhone, SESSIONS_BASE_INVOKE, sessionInstance, openChat } from "./harness";

// Joe, 2026-12-16: an important item "was already in the history, but I never even saw it in the feed". A finish that lists
// work left undone and a sub that died without finishing (an API error ended its first turn) are Feed cards that wait on him;
// a finish that only names a move of his, with clean facts, stays a History line. A finish is a live Feed card only when its facts
// show trouble (uncommitted files here), and even then it is never a Needs you row (2026-12-30).

const MAIN = sessionInstance({ session_id: "main", name: "Conductor", pid: 201, cwd: "C:/Projects/conductor", project_id: "p-cc" });
// Recent, not a fixed day: a finish that does not wait on Joe leaves the Feed for History after two days (topic-model.ts `olderThanCutoff`).
const T = Date.now() - 2 * 3_600_000;

const card = (id: string, ts: number, kind: string, over: Record<string, unknown>) => ({
  id, ts, parent_id: "main", kind, sub_id: `sub-${id}`, sub_name: `Job ${id}`, round: 1, tone: null, points: [],
  done: [], not_done: [], waiting_on: [], your_move: [], facts: null, sum: null, set_key: null, ...over,
});
const HISTORY = [{ type: "user_message", content: [{ type: "text", text: "run the release gate" }], timestamp: T / 1000 }];

function fixtures() {
  const idleSince = new Date(Date.now() - 10 * 60_000).toISOString();
  const dead = sessionInstance({
    session_id: "gate", name: "release-gate-dec16b", pid: 202, cwd: "C:/Projects/conductor", project_id: "p-cc", subchat_of: "main",
    busy: false, progress: { plan: null, state_since: idleSince },
  });
  const cards = [
    card("left", T + 1000, "finish", {
      verdict: "Gate passed, push left", text: "All checks are green.", not_done: ["Push to origin: the network was down"], your_move: ["Push it once the network is back"], facts: { merged: true, uncommitted: 2 },
    }),
    // Work left with no move named for Joe is only a note: History, never a card (Joe, 2026-12-21: "build committed, not pushed").
    card("notes", T + 3000, "finish", { verdict: "Built, committed, not pushed", text: "Done.", not_done: ["Push"], facts: { merged: true, uncommitted: 0 } }),
    card("look", T + 2000, "finish", { verdict: "Split done, committed", text: "Done.", your_move: ["Look at it"], facts: { merged: true, uncommitted: 0 } }),
  ];
  return { dead, cards };
}

const invokeFor = (dead: ReturnType<typeof sessionInstance>, cards: unknown[]) => ({
  ...SESSIONS_BASE_INVOKE,
  list_instances: [MAIN, dead], get_active_sessions: [MAIN, dead], list_subchats_on: ["main"],
  list_subchat_cards: cards,
  load_history_page: { events: HISTORY, oldest_seq: 0, newest_seq: HISTORY.length, has_more: false },
  load_dashboard_digest: { events: [], continues_from: null },
});

const verdicts = (page: Page) => page.locator("#session-pane .cdash-feed .fd-list .fd-row .fd-verdict");

test.describe("Feed shows what needs Joe", () => {
  test("a finish with work left and a dead sub are cards, a move-only clean finish is History", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 860 });
    const { dead, cards } = fixtures();
    await mountView(page, { view: "sessions", chatView: "dashboard", invoke: invokeFor(dead, cards) });
    await installFeedMarks(page);
    await openChat(page, "main");
    await expect(verdicts(page)).toHaveCount(2);
    expect((await verdicts(page).allTextContents()).sort()).toEqual(["Gate passed, push left", "Stopped without finishing"]);
    const rows = page.locator("#session-pane .cdash-feed .fd-list .fd-row");
    const deadRow = rows.filter({ hasText: "Stopped without finishing" });
    await expect(deadRow).toHaveAttribute("data-tone", "danger");
    await expect(deadRow).toHaveAttribute("data-topic-kind", "stuck");
    await expect(rows.filter({ hasText: "Gate passed, push left" })).toContainText("Push to origin");
    await capture(page.locator("#session-pane .cdash-feed"), "feed-needs-joe-desktop");
    await page.locator('#session-pane .cdash-feed .fd-tab[data-tab="history"]').click();
    await expect(page.locator("#session-pane .cdash-feed .fd-hl")).toHaveCount(2);
    await expect(page.locator("#session-pane .cdash-feed .fd-hl").filter({ hasText: "Split done" })).toHaveCount(1);
    await expect(page.locator("#session-pane .cdash-feed .fd-hl").filter({ hasText: "Built, committed, not pushed" })).toHaveCount(1);
  });
});

test.describe("Feed shows what needs Joe on a phone", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

  test("the same two cards stand on the Needs you page", async ({ page }) => {
    const { dead, cards } = fixtures();
    await mountViewPhone(page, { view: "sessions", invoke: { ...invokeFor(dead, cards), answers_state: { read: {}, threads: {}, questions: [], dismissed: {}, restored: {} } } });
    await openChat(page, "main");
    await page.locator("#session-pane .session-composer").waitFor();
    await expect(verdicts(page)).toHaveCount(2);
    expect((await verdicts(page).allTextContents()).sort()).toEqual(["Gate passed, push left", "Stopped without finishing"]);
    await capture(page.locator("#session-pane"), "feed-needs-joe-phone");
  });
});
// Reviewed 2026-12-16 (Feed contract round 5: a seen quiet card leaves for History at the day change, a shipped release card): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-17 (draft card Send, pc-2008 round 3): the contract this spec asserts still holds.

// Reviewed 2026-12-17 (the tiny yes/no card lost its inline reply field, Reply plus the bottom box answers it; chat-dashboard.ts and feed-card.ts gained an answer callback): the contract this spec asserts still holds, run after it.
// Reviewed 2026-12-18 (a sub's Plan card line now comes from its row's plan_line): what this spec asserts is unchanged; run after the change, passing except the cases that already fail on HEAD (queued-section cases of sub-states and chat-dashboard-subs).
// Reviewed against the queued sub's box (plan under Steps, first message under Chat, Starts after foot): this spec's contract is unchanged.
// Reviewed when a draft card gained its Draft and Note tabs (docs/design/feed-draft-one-card-tabs/): the contract asserted here still holds.
// Reviewed 2026-12-21 (a report that lists a move for Joe is an amber only-you card, plainOf keeps a section label's colon, a page thumbnail fixture): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-25 (never-blank loading states: Feed skeleton while loading, boot splash): 510/510 passed against the change.
// pc-2034 reviewed: a report counts once its turn ended, a "working" end too (dashboard-feed.ts turnEnded); this spec's contract holds.
// Reviewed 2026-12-26 (the Feed's Context fold reads a /compact as one quiet line with its hand-over behind a click and drops command stdout lines; contextLineOf added beside normalizeUserMessageText): the contract this spec asserts still holds, run green (auq-reply-slide's phone-page test is red on HEAD too).
// The Feed's two-day age rule (topic-model.ts `olderThanCutoff`) leaves this spec's contract as it was: its cards are fresh or of a kind that needs Joe.
// Reviewed 2026-12-26 (a turn with no report_turn_status ends where the next turn starts or once the chat is idle, dashboard-rows.ts turnEnded/reportClosed; only a chat that reports at all is affected): this spec's fixtures end each turn with a status call or never report, so its contract holds.
// Reviewed 2026-12-26 (Jarvis home R5a: every project's asks are Feed cards on the Jarvis chat only, sorted above the news; its Needs you, tiles and Plan card are gone): nothing this spec asserts changed for a chat that is not Jarvis.
// Reviewed 2026-12-26 (Jarvis home R5b: project faces on the Jarvis chat's Feed cards, a four-card Feed skeleton, Jarvis's own message box text): passes unchanged.
// Reviewed 2026-12-27 (a same-turn report that lists a move of Joe's joins its draft's card and the draft leads it, dashboard-feed.ts joinSameTurnNotes, topic-model.ts cardOf): this spec's contract holds, run green.
// Reviewed 2026-12-28 (going into a project from Jarvis, its Open, menu, phone line or Feed face, shows its dashboard page instead of one of its chats): nothing this spec asserts changed.
// Reviewed 2026-12-28 (Jarvis's subs list under the project they run in, chats-by-project-model.ts chatHome): contract unchanged, run and passing.
// Reviewed 2026-12-29 (a project's page is Jarvis's dashboard scoped to the project, project-page.ts): what this spec asserts is unchanged, run after the change; failures that remain here reproduce without it.
// Reviewed 2026-12-30 (the Jarvis Feed's question cards carry their options as answer buttons, askPickHtml and TinySource.answerPick): what this spec asserts is unchanged, run after the change (jarvis-screen's desktop Feed-order case is red on pristine HEAD too).
// Reviewed 2026-12-30 (a finish is never a Needs you row; the "left" finish now carries uncommitted files, the one trouble that keeps it a Feed card): contract otherwise unchanged.
// Reviewed 2026-12-30 (a draft a Jarvis sub wrote in another project reaches the Jarvis Feed, and a sub's turnless finish joins its draft as one card; dashboard-feed.ts joinSub, jarvis-feed.ts jarvisAskCandidates): what this spec asserts is unchanged, run after the change and passing.
// Reviewed 2026-12-31 (another project's permission and secret cards on the Jarvis Feed answer in place: AskPick kind permission or secret, a masked secret field, feed-yesno.css strip rules): what this spec asserts is unchanged, run after the change; failures that remain here (feed-blockers:288, feed-faces phone :208) reproduce on pristine HEAD.
