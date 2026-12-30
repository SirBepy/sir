// Reviewed 2026-12-30 (the Jarvis preview panel and Feed rows list and open every project's pages (preview-panel-selection.ts, shared-mockup-scope.ts, feed-html.ts)): contract unchanged, run after the change and passing.
// Reviewed 2026-12-24 (a sub answer joins its same-turn draft in dashboard-feed.ts and a sub card gains a turn field): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-21 (pc-2014: a swipe that throws lets go of both boxes, a slide ending inside another keeps its direction, the dashboard cache drops an account-less read, the release card names the newest version): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-18 (joinSameTurnNotes in dashboard-feed.ts folds a draft's same-turn note): what this spec asserts is unchanged, run after it and passing.
// asserts: src/shared/chat/dashboard/feed-release.ts, src/views/sessions/chat-dashboard/feed-release-lines.ts, src/shared/chat/dashboard/dashboard-feed.ts, src/views/sessions/chat-dashboard/feed-html.ts
import { test, expect, type Page } from "@playwright/test";
import { capture, installFeedMarks, mountView, mountViewPhone, SESSIONS_BASE_INVOKE, sessionInstance, openChat } from "./harness";

// pc-2006 round 5: the gate sub's published finish is a quiet Feed card, and a click on it shows that version's What's new lines
// (src/changelog/entries.ts, 0.2.172 here). It asks nothing of Joe, so it draws no status word and no warning edge.

const MAIN = sessionInstance({ session_id: "main", name: "Conductor", pid: 201, cwd: "C:/Projects/conductor", project_id: "p-cc" });
const T = Date.now() - 120_000;
const HISTORY = [{ type: "user_message", content: [{ type: "text", text: "ship the release" }], timestamp: T / 1000 }];
const SHIPPED = {
  id: "finish-gate", ts: T + 1000, parent_id: "main", kind: "finish", sub_id: "sub-gate", sub_name: "release-gate", round: 1, tone: "good",
  verdict: "Published 0.2.172", text: "The Windows and macOS builds are out.", points: [], done: [], not_done: [], waiting_on: [], your_move: [],
  facts: { pushed: true, merged: true, uncommitted: 0 }, sum: null, set_key: null,
};
const invoke = () => ({
  ...SESSIONS_BASE_INVOKE,
  list_instances: [MAIN], get_active_sessions: [MAIN], list_subchats_on: ["main"], list_subchat_cards: [SHIPPED],
  load_history_page: { events: HISTORY, oldest_seq: 0, newest_seq: HISTORY.length, has_more: false },
  load_dashboard_digest: { events: [], continues_from: null },
});
const feed = (page: Page) => page.locator("#session-pane .cdash-feed");

test.describe("shipped release card, desktop", () => {
  test("is a quiet card, and a click opens that version's What's new lines", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 860 });
    await mountView(page, { view: "sessions", chatView: "dashboard", invoke: invoke() });
    await installFeedMarks(page);
    await openChat(page, "main");
    const row = feed(page).locator(".fd-list .fd-row");
    await expect(row).toHaveCount(1);
    await expect(row.locator(".fd-verdict")).toHaveText("Published 0.2.172");
    await expect(row).toHaveAttribute("data-tone", "success");
    await expect(row).toContainText("builds are out");
    await expect(row).not.toContainText("One Feed card per job");
    await capture(feed(page), "feed-release-closed-desktop");
    await row.locator(".fd-body").click();
    await expect(row).toHaveClass(/is-open/);
    await expect(row).toContainText("One Feed card per job");
    await expect(row).not.toContainText("builds are out");
    await capture(feed(page), "feed-release-open-desktop");
  });
});

test.describe("shipped release card, phone", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 800 } });

  test("a tap opens the What's new lines and nothing overflows 390px", async ({ page }) => {
    await mountViewPhone(page, { view: "sessions", invoke: { ...invoke(), list_session_characters: {}, get_project_icon: null, get_project_tech: null } });
    await openChat(page, "main");
    await page.locator("#session-pane .session-composer").waitFor();
    const row = page.locator("#session-pane .cdash-left .fd-row");
    await expect(row).toHaveCount(1);
    await row.locator(".fd-body").tap();
    await expect(row).toContainText("One Feed card per job");
    const geo = await row.evaluate((el) => ({ right: el.getBoundingClientRect().right, scroll: el.scrollWidth - el.clientWidth }));
    expect(geo.right).toBeLessThanOrEqual(390);
    expect(geo.scroll).toBeLessThanOrEqual(1);
    await capture(page.locator("#session-pane"), "feed-release-open-phone");
  });
});
// Reviewed when a draft card gained its Draft and Note tabs (docs/design/feed-draft-one-card-tabs/): the contract asserted here still holds.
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
// Reviewed 2026-12-30 (a finish is never a Needs you row; a release finish stays the quiet release card): the contract this spec asserts still holds.
// Reviewed 2026-12-30 (a draft a Jarvis sub wrote in another project reaches the Jarvis Feed, and a sub's turnless finish joins its draft as one card; dashboard-feed.ts joinSub, jarvis-feed.ts jarvisAskCandidates): what this spec asserts is unchanged, run after the change and passing.
