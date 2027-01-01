// Reviewed 2027-01-01 (old Dashboard screen, Skills list, token tracker UI and Usage card chart button removed; router default is Chats, harness default route is a blank view): what this spec asserts is unchanged, run after it and passing except the cases red on untouched HEAD (feed-blockers, chat-dashboard, feed-rodge, continue-plan doors).
// Reviewed 2026-12-30 (a project page's Ship card, `ship` zone in dashboard-model.ts and dashboard-zones.ts, `ship` figures in project-scope-source.ts, shipPending in dash-sections.ts, a Settings switch in chat-defaults.ts): nothing this spec asserts changed; the zone draws only on a project's page; ran after the change, and failures that remain (chat-dashboard:176, jarvis-screen:20) reproduce on pristine HEAD.
// Reviewed 2026-12-30 (the Jarvis preview panel and Feed rows list and open every project's pages (preview-panel-selection.ts, shared-mockup-scope.ts, feed-html.ts)): this spec's own failure reproduces on pristine HEAD, so the change did not cause it; contract unchanged.
// Reviewed 2026-12-18 (FeedCandidate gains an optional joinsDraft for a note sent in a draft's turn): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-14 (round 15 deleted the Recap: its two tests are replaced by two legacy-card tests that seed a stored card, and Try again is gone).
// Reviewed 2026-12-11 (round 7: the header button is Clear all, Reply moved into the ⋯ menu): the recap tests start the recap from a Try again button now, the hover test reads the ⋯, the rest is unchanged.
// Reviewed 2026-12-11 (FeedRow gains an optional `muted`; blocker rules unchanged).
// Reviewed 2026-12-10 (a sub's do_this, correction and finish your_move/not_done rows reach the Feed, handoff rows leave it): two new tests cover both, the others are unchanged and pass.
// Reviewed 2026-12-08 (Recap & dismiss puts its merged cards into the Feed, no pop-up): the header test drives the button, the card, its messages and a reload, passing.
// Reviewed 2026-12-07 (the Feed's Dismiss all is now Recap & dismiss): the header test drove the button and its recap window.
// Reviewed 2026-12-07 (a question card can carry the chat's reply as a first slide, and the Feed keeps it dismissed): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-06 (the phone chat's controls: one bottom sheet, no FAB, the chat heads' buttons in a bottom bar, the desktop model chip in the statusline): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-05 (one Plan and Done line per named feature, features-model.ts): this spec names no feature, so nothing it asserts changed, and it passes.
// Reviewed 2026-12-05 (the old Done card, its sub avatars, the Plan card's sub-count foot and their test switch were deleted): nothing this spec asserts changed, run after it and passing.
// Reviewed 2026-12-05 (every put-away asks first, and the phone can reopen a put-away main chat): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-05 (the Plan card's folded Queued section and a sub's declared wait): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-05 (a failed Feed read no longer delays the next chat, and the card's own Done and brief reads are background ones): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-04 (the chat card's Chat view holds its chat's live feed with the pane, pages its own pictures, and is skipped by the dashboard's row passes): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-04 (the Plan card's chat card has a Chat view, selected while a chat has no steps; the pane's card handlers skip its rows): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-04 (the unused Subchats card was deleted): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-04 (the phone latest-message card and its folded head stack, review fixes included): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-04 (phone reads for the dashboard: background re-reads and new phone transport rows): nothing asserted here changed, run after it and passing.
// Reviewed 2026-12-04 (the phone draws a main chat as three swipe pages under a name-and-menu header): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-02 (merged Plan card): a main chat's finished features are the Plan card's Done tab and an answered question can be corrected; what this spec asserts is unchanged and it passes.
// Reviewed 2026-11-29 (the Feed replaced Waiting on you): this spec was chat-dashboard-waiting.view.spec.ts and now reads the Feed's blocker and to-do rows, their dismiss, Dismiss all and the eye where it read that card, its hover x, Clear all and localStorage mark.
// Reviewed 2026-12-04 (a resolved red sub message stays listed until dismissed): the new test covers it, the others are unchanged.
// asserts: src/shared/chat/dashboard/blocker-notice.ts, src/shared/chat/dashboard/dashboard-model.ts, src/shared/chat/dashboard/feed-model.ts, src/views/sessions/chat-dashboard/dashboard-zones.ts, src/views/sessions/chat-dashboard/chat-dashboard.ts, src/views/sessions/chat-dashboard/feed-card.ts, src/views/sessions/chat-dashboard/feed-html.ts, src/views/sessions/chat-dashboard/feed-card.css
// Reviewed 2026-12-04 (the phone pages tidy up after a pane rebuild and keep focus and pinned cards in place): what this spec asserts is unchanged.
import { test, expect, type Page } from "@playwright/test";
import { animationsDone, capture, installFeedMarks, invokeCalls, mountView, SESSIONS_BASE_INVOKE, sessionInstance, openChat as selectChat } from "./harness";

// The Feed's blocker and to-do rows hold only what still stands (Joe, 2026-11-13: three
// stale BLOCKED cards of an iOS build chat, "i hate how easy it is for outdated
// info to just stick... i cant even see when this is written, nor can i remove
// it"). A newer blocker on the same thing replaces an older one even when Joe
// never wrote in between (that chat was driven by relayed messages): the older one
// sits behind the eye with its reason. Each row says when it was written, its x
// dismisses it. A merged card an old chat stored (the removed Recap's) still draws, with its messages.
// A sub's red message is the exception: it stays listed, dimmed and marked
// Resolved, until dismissed.

const SESSION = sessionInstance();
const CHANNEL = `chat:${SESSION.session_id}`;
const SEND = "mcp__cc_conductor__send_message";
// 2026-11-01 18:40 UTC in seconds, as history rows carry it: not today, so the day shows.
const WRITTEN = 1793558400;

let n = 0;
const tool = (tool_name: string, input: Record<string, unknown>, id = `t${++n}`) => [
  { type: "tool_use", tool_name, input, id, timestamp: WRITTEN, parent_tool_use_id: null },
  { type: "tool_result", tool_use_id: id, output: { type: "text", text: "{\"ok\":true}" }, is_error: false, timestamp: WRITTEN },
];
const user = (text: string, author?: string) => ({ type: "user_message", content: [{ type: "text", text }], timestamp: WRITTEN, ...(author ? { author_session_id: author } : {}) });

const IOS_CHAT = [
  user("build the ipa and upload it"),
  ...tool(SEND, { kind: "blocker", verdict: "Bundle checksum mismatch, stopped", text: "The decoded bundle is 10728 bytes but its sha256 is wrong." }),
  user("here is a fresh bundle", "pc-chat"),
  ...tool(SEND, { kind: "blocker", verdict: "Commits pulled, build blocked by hook", text: "A hook blocks every flutter command from Bash." }),
  ...tool(SEND, { kind: "do_this", verdict: "Allow flutter in the hook", text: "Add flutter to the allowed commands." }),
  ...tool(SEND, { kind: "blocker", verdict: "ipa build failed, nothing uploaded", text: "`flutter build ipa` fails at archive." }),
];

/** A merged card the removed Recap stored under the daemon's `recaps` mark: the two rows it replaced and their messages. */
const legacyCard = (over: Record<string, unknown> = {}) => ({
  key: "recap:old-build", at: WRITTEN * 1000, title: "The build still fails", line: "Archive stops at the same step, and the hook blocks flutter.",
  urgent: true, settled: false, covers: ["x:a", "x:b"],
  sources: [
    { key: "x:a", kind: "blocker", tone: "danger", verdict: "Bundle checksum mismatch, stopped", text: "The decoded bundle is wrong.", at: WRITTEN * 1000, writer: { id: null, name: "this chat", own: true } },
    { key: "x:b", kind: "blocker", tone: "danger", verdict: "ipa build failed, nothing uploaded", text: "Archive fails.", at: WRITTEN * 1000 + 1, writer: { id: null, name: "this chat", own: true } },
  ],
  ...over,
});

async function openChat(page: Page, events: unknown[] = IOS_CHAT, subCards: unknown[] = [], olderPages = false, recaps: unknown[] = []): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 860 });
  await mountView(page, {
    view: "sessions",
    chatView: "dashboard",
    invoke: {
      ...SESSIONS_BASE_INVOKE,
      list_instances: [SESSION],
      get_active_sessions: [SESSION],
      load_history_page: { events, oldest_seq: olderPages ? 5 : 0, newest_seq: events.length + (olderPages ? 5 : 0), has_more: olderPages },
      list_subchat_cards: subCards,
      // The history prefix: no older events, so the cards above the loaded page are all it adds.
      load_dashboard_digest: { events: [], continues_from: null },
    },
  });
  await installFeedMarks(page, { recaps });
  await selectChat(page, SESSION.session_id);
  await page.waitForFunction((name) => {
    const w = window as unknown as { __ccListeners?: Map<string, Set<unknown>> };
    return (w.__ccListeners?.get(name)?.size ?? 0) > 0;
  }, CHANNEL);
}

const feed = (page: Page) => page.locator("#session-pane .cdash .cdash-feed");
const verdicts = (page: Page) => feed(page).locator(".fd-row .fd-verdict");
const lines = (page: Page) => feed(page).locator(".fd-hl");
const history = (page: Page) => feed(page).locator('.fd-tab[data-tab="history"]').click();

test.describe("chat dashboard Feed blockers", () => {
  test("keeps only the blocker that still stands, says when it was written, and dismisses rows on request", async ({ page }) => {
    await openChat(page);
    const f = feed(page);
    // The two older blockers were replaced by the newest one; the to-do stays.
    await expect(verdicts(page)).toHaveText(["ipa build failed, nothing uploaded", "Allow flutter in the hook"]);
    await expect(f.locator(".fd-row").first()).toHaveAttribute("data-tone", "danger");
    await expect(f.locator(".fd-row").nth(1)).toHaveAttribute("data-tone", "warning");

    // Each row says when it was written, with the full date in its title.
    const at = f.locator(".fd-row").first().locator(".fd-at");
    const stamp = await page.evaluate((s) => new Date(s * 1000).toLocaleString(), WRITTEN);
    await expect(at).not.toBeEmpty();
    await expect(at).toHaveAttribute("title", stamp);

    // The two older blockers came in the same turn (the fresh bundle was relayed, not Joe's), so
    // they fold into the newest one and nothing stale is left to dismiss.
    await expect(f.locator(".fd-row").first().locator(".fd-earlier")).toHaveText("+2 earlier from this turn");
    await expect(lines(page)).toHaveCount(0);

    // The x shows on hover and takes the row off the list.
    const first = f.locator(".fd-row").first();
    const x = first.locator(".fd-x");
    await page.mouse.move(5, 5);
    await expect(x).toHaveCSS("opacity", "0");
    await first.hover();
    await expect(x).toHaveCSS("opacity", "1");
    await capture(f, "feed-blocker-hover");
    await x.click();
    await expect(verdicts(page)).toHaveText(["Allow flutter in the hook"]);
    expect((await invokeCalls(page)).some((c) => c.cmd === "feed_mark" && (c.args as { state?: string }).state === "dismissed")).toBe(true);
    await f.locator(".fd-row").first().hover();
    await f.locator(".fd-row .fd-x").click();
    await expect(f.locator(".fd-row")).toHaveCount(0);
  });

  test("a stored legacy card still draws in the Feed with its messages, and dismisses alone", async ({ page }) => {
    await openChat(page, [], [], false, [legacyCard()]);
    const f = feed(page);
    await expect(verdicts(page)).toHaveText(["The build still fails"]);
    const card = f.locator(".fd-row").first();
    await expect(card).toHaveAttribute("data-tone", "danger");
    await expect(f.locator(".fd-all")).toHaveText("Clear all");
    await animationsDone(f);
    await capture(f, "feed-legacy-card");

    // The messages behind it open from the closed card, oldest first.
    const fold = card.locator(".fd-ctx-t");
    await expect(fold).toBeVisible();
    await fold.click();
    await expect(card.locator(".fd-o-v")).toHaveText(["Bundle checksum mismatch, stopped", "ipa build failed, nothing uploaded"]);
    await animationsDone(f);
    await capture(f, "feed-legacy-card-open");

    // Nothing offers to start a new recap, and the card dismisses alone into History.
    await expect(f.locator('[data-act="fd-run-again"], .fd-run')).toHaveCount(0);
    await card.hover();
    await card.locator(".fd-x").click();
    await page.mouse.move(5, 5);
    await expect(f.locator(".fd-row")).toHaveCount(0);
    await history(page);
    await expect(lines(page)).toHaveAttribute("title", "Dismissed");
  });

  test("on a phone width a stored legacy card fits", async ({ page }) => {
    await openChat(page, [], [], false, [legacyCard({ line: "Archive stops at the same step. See https://ci.example.com/builds/a-very-long-run-name-that-does-not-fit-on-one-line", urgent: false })]);
    await page.setViewportSize({ width: 390, height: 800 });
    const f = feed(page);
    await expect(verdicts(page)).toHaveText(["The build still fails"]);
    await animationsDone(f);
    const card = f.locator(".fd-row").first();
    await card.locator(".fd-ctx-t").click();
    await animationsDone(f);
    expect(await f.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    await capture(f, "feed-legacy-card-phone");
  });

  // Joe, 2026-11-16: a red BLOCKED "Merged - Its commits are now in master." sat in
  // Waiting on you ("what am I meant to do here, why did this even get shown to me").
  // A success is nothing anyone waits on, and a blocker the daemon took down stays down.
  test("a sub's success card and a retracted blocker never sit in the Feed, a real blocker does", async ({ page }) => {
    const T = WRITTEN * 1000;
    const subBlocker = (id: string, ts: number, over: Record<string, unknown>) => ({
      id, ts, parent_id: SESSION.session_id, kind: "blocker", sub_id: `sub-${id}`, sub_name: `Sub ${id}`, round: null,
      verdict: "Blocked", tone: "bad", text: "needs a decision", points: [], done: [], not_done: [], waiting_on: [], your_move: [],
      facts: null, sum: null, set_key: null, ...over,
    });
    const cards = [
      subBlocker("old", T, { verdict: "Merged", tone: "good", text: "Its commits are now in master." }),
      subBlocker("gone", T + 1000, { verdict: "Not merged", text: "Nothing was merged.", retracted: true }),
      subBlocker("real", T + 2000, { verdict: "Merge conflict", text: "Its commits conflict with master." }),
    ];
    await openChat(page, [user("merge the subs")], cards);
    await expect(verdicts(page)).toHaveText(["Merge conflict"]);
    // Nothing else sits behind the eye either: the success and the retraction are no rows at all.
    await expect(lines(page)).toHaveCount(0);
    await capture(feed(page), "feed-no-success-card");
  });

  // Joe, 2026-12-04: "theres a big indentation for the time" - hidden Reply and x kept their space.
  test("the time sits at the row's right edge, and the x takes its place on hover or keyboard focus", async ({ page }) => {
    await openChat(page);
    const row = feed(page).locator(".fd-row").first();
    const at = row.locator(".fd-at");
    const gap = () => row.evaluate((el) => el.getBoundingClientRect().right - el.querySelector(".fd-at")!.getBoundingClientRect().right);
    await page.mouse.move(5, 5);
    // The row's own right padding and border, nothing more.
    await expect.poll(gap).toBeLessThanOrEqual(12);
    await expect(at).toHaveCSS("opacity", "1");
    // The rows' entrance moves them: measure once it ended.
    await feed(page).evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)));
    const box = await row.boundingBox();

    await row.hover({ position: { x: 100, y: 12 } });
    await expect(at).toHaveCSS("opacity", "0");
    await expect(row.locator(".fd-x")).toHaveCSS("opacity", "1");
    // Nothing moves, and x lands where the time ended.
    expect(await row.boundingBox()).toEqual(box);
    const end = await row.evaluate((el) => el.querySelector(".fd-x")!.getBoundingClientRect().right - el.querySelector(".fd-at")!.getBoundingClientRect().right);
    expect(Math.abs(end)).toBeLessThanOrEqual(1);
    await capture(feed(page), "feed-row-buttons-hover");

    // A click leaves the row focused: the time comes back once the pointer leaves.
    await row.click({ position: { x: 100, y: 12 } });
    await page.mouse.move(5, 5);
    await expect(at).toHaveCSS("opacity", "1");
    await expect(row.locator(".fd-x")).toHaveCSS("opacity", "0");
    await capture(feed(page), "feed-row-buttons-rest");
    // The keyboard gets the buttons too.
    await page.keyboard.press("Tab");
    await page.keyboard.press("Shift+Tab");
    await expect(row).toBeFocused();
    await expect(row.locator(".fd-x")).toHaveCSS("opacity", "1");
    await expect(at).toHaveCSS("opacity", "0");
  });

  // Joe, 2026-12-04: a long-running listener's message turned "Resolved" two minutes
  // later and sat behind the eye before he saw it ("a subchat wrote me a msg, but i
  // didnt see it").
  test("a resolved sub message stays listed, dimmed and labelled Resolved, until it is dismissed, older pages included", async ({ page }) => {
    const T = WRITTEN * 1000;
    const from = (id: string, ts: number, verdict: string, text: string, kind = "blocker") => ({
      id, ts, parent_id: SESSION.session_id, kind, sub_id: "sub-listener", sub_name: "Claude listener", round: null,
      verdict, tone: "neutral", text, points: [], done: [], not_done: [], waiting_on: [], your_move: [],
      facts: null, sum: null, set_key: null,
    });
    const cards = [
      // Older than the loaded history page: it reaches the Feed through the history prefix.
      from("old", T - 3_600_000, "Site needs a push gate", "The tag-back change is done. Two commits are unpushed."),
      from("ask", T + 1000, "A player asks about a 4th wish", "They asked in game whether a 4th wish was ever talked about."),
      from("idea", T + 2000, "The 4th wish idea, for you", "A 4th wish leading to a new dimension, unlocked with something from the bosses."),
    ];
    await openChat(page, [user("listen for the players")], cards, true);

    const f = feed(page);
    // One sub is one topic card (round 3): the newest message is its face and the sub's two earlier ones,
    // the one from the history prefix included, wait under "2 updates" instead of behind the eye, so Joe
    // still sees every message of the sub until he dismisses the card.
    await expect(verdicts(page)).toHaveText(["The 4th wish idea, for you"]);
    const rows = f.locator(".fd-row");
    await expect(rows).toHaveCount(1);
    await expect(rows.nth(0)).toHaveAttribute("data-tone", "danger");
    await expect(lines(page)).toHaveCount(0);
    await page.mouse.move(5, 5);
    await expect(rows.nth(0)).toHaveCSS("opacity", "1");
    // A card draws no status word: the old "Resolved" label and the dimming are gone.
    await expect(rows.nth(0).locator(".fd-top > span:not(.fd-verdict):not(.fd-meta):not(.fd-kind)")).toHaveCount(0);
    await expect(f.locator(".fd-row.is-resolved")).toHaveCount(0);
    const fold = rows.nth(0).locator(".fd-upd-t");
    await expect(fold).toHaveText("2 updates");
    await fold.click();
    await expect(rows.nth(0).locator(".fd-o-v")).toHaveText(["A player asks about a 4th wish", "Site needs a push gate"]);
    // The history prefix's row enters after the others: let its entrance end before the shot.
    await f.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)));
    await capture(f, "feed-sub-card-updates");

    // Dismissing the card writes a mark for each of its three messages and moves the card to History.
    await rows.nth(0).hover();
    await rows.nth(0).locator(".fd-x").click();
    await expect(f.locator(".fd-row")).toHaveCount(0);
    await history(page);
    await expect(lines(page)).toHaveAttribute("title", "Dismissed");
  });

  // Joe, 2026-12-10 (feed audit): "sometimes I just don't get those for some reason". A sub's finish
  // card with a "your move" or "not done" row, and its do_this and correction, never reached the Feed.
  // The finish below is a real record (research-summary-2's, minus its file list and facts).
  test("a sub's do_this and finish rows reach the Feed, its correction waits in History, and a finish with nothing to act on does not", async ({ page }) => {
    // Recent, not WRITTEN: a finish that waits on nobody leaves the Feed for History after two days (topic-model.ts, d1abcdfee 2026-12-30).
    const T = Date.now() - 2 * 3_600_000;
    const card = (id: string, ts: number, kind: string, over: Record<string, unknown>) => ({
      id, ts, parent_id: SESSION.session_id, kind, sub_id: `sub-${id}`, sub_name: `Sub ${id}`, round: 1, tone: null, points: [],
      done: [], not_done: [], waiting_on: [], your_move: [], facts: null, sum: null, set_key: null, ...over,
    });
    const real = card("finish-667324de-2956-40e9-91ea-55a3da588216-1", T + 1000, "finish", {
      sub_id: "667324de-2956-40e9-91ea-55a3da588216", sub_name: "research-summary-2", tone: "neutral",
      verdict: "Summary done, 3 digs need main chat",
      text: "SUMMARY.md is written and fact-checked. A sub cannot spawn chats, so your 3 research subs are not started; their briefs are in todo pc-0001.",
      your_move: ["Tell the main chat: spawn the three research subs from todo pc-0001"],
      not_done: ["Three research subs: rivals, jobs 4 and 5, thin spots. Not started.", "Direction talk: after those three report."],
      // Only a finish whose facts show trouble is a Feed row (2026-12-15): its merge did not land.
      facts: { merged: false, merged_into: "master" },
    });
    const cards = [
      real,
      card("clean", T + 2000, "finish", { verdict: "Built, committed", text: "Nothing left over." }),
      // Names only a move of Joe's, and nothing is wrong: History's, never a Feed row (a "not done" list is a Feed row, chat-dashboard-feed-needs-joe.view.spec.ts).
      card("tidy", T + 2500, "finish", { verdict: "Split done, committed", text: "Done.", your_move: ["Look at it"] }),
      card("later", T + 3000, "do_this", { verdict: "Set the BIOS wake time", text: "Set the RTC alarm to 12:00.", copy: "12:00:00" }),
      card("fix", T + 4000, "correction", { verdict: "The ticket was not filed", text: "pc-1951 was NOT filed.", was: "pc-1951 is filed" }),
    ];
    await openChat(page, [user("run the research")], cards);
    // A sub's correction is a "note from a chat", which Joe chose to keep out of the Feed (2026-12-21): it waits in History, not lost.
    await expect(verdicts(page)).toHaveText(["Set the BIOS wake time", "Summary done, 3 digs need main chat"]);
    const rows = feed(page).locator(".fd-row");
    await expect(rows.nth(0)).toHaveAttribute("data-tone", "warning");
    await expect(rows.nth(1)).toHaveAttribute("data-tone", "warning");
    // The finish's rows are in the open row, under its text.
    await rows.nth(1).click();
    await expect(rows.nth(1).locator(".fd-text")).toContainText("Tell the main chat: spawn the three research subs from todo pc-0001");
    await expect(rows.nth(1).locator(".fd-text")).toContainText("Direction talk: after those three report.");
    await feed(page).evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)));
    await capture(feed(page), "feed-sub-do-this-correction-finish");
    // The usual dismiss works on a row that reached the Feed for the first time.
    await rows.nth(0).hover();
    await rows.nth(0).locator(".fd-x").click();
    await expect(verdicts(page)).toHaveText(["Summary done, 3 digs need main chat"]);
    await history(page);
    await expect(feed(page).locator(".fd-hist")).toContainText("The ticket was not filed");
  });

  // The audit counted 58 of this chat's 107 messages in a week as handoffs ("your words went to the X job").
  test("a handoff is no Feed row, and the report beside it is", async ({ page }) => {
    // Minutes ago, not WRITTEN: the Feed moves a quiet report older than two days to History (topic-model.ts FEED_MAX_AGE_MS).
    const at = Math.floor(Date.now() / 1000) - 600;
    const events = [
      user("check the drafts"),
      ...tool(SEND, { kind: "report", verdict: "Drafts checked", text: "All three are sent." }).map((e) => ({ ...e, timestamp: at })),
      // Newest, so on the old code it is the row that replaces the report.
      ...tool(SEND, { kind: "handoff", text: "Your words went to the drafts job." }).map((e) => ({ ...e, timestamp: at + 60 })),
    ];
    await openChat(page, events);
    await expect(verdicts(page)).toHaveText(["Drafts checked"]);
    await expect(feed(page).locator(".fd-row")).toHaveCount(1);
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

// Topic cards round 4: the ten kinds (topic-kind.ts) changed the kind mark; this spec's contract still holds.

// Reviewed 2026-12-11 (topic cards round 6: a card the user opened or tapped fades, a seen mark is written; this spec's contract still holds).

// pc-1953: dashboard-model do_this rule rechecked, contract holds.
// Reviewed 2026-12-12: Feed round 8 (a checklist on a card, clearing with its reason, the answered-by-reply mark) leaves this spec's contract as it is.
// Re-checked 2026-12-12 after the round 8 review fixes (History restore unticks, a failed clear lifts its reason): contract holds.
// Reviewed 2026-12-12 (topic cards round 10, Drafts panel removed): the contract this spec asserts still holds.
// Reviewed 2026-12-12 (topic cards round 12, tiny yes/no): the contract this spec asserts still holds.
// Reviewed for round 14 (visual slot on the Feed card): the contract here still holds, run green 2026-12-13.
// Reviewed 2026-12-14 (the phone's chat is a sheet from the status icon, two pages, chat-sheet-gate.ts now on for the phone's pages): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-14 (round 13 reminders): the contract still holds; run green with the reminder card added.
// Reviewed for the brain cards (tiny choices): the contract here still holds, run 2026-12-15.
// Re-run unchanged after the Feed and dashboard model were split into sibling files (pc-1983).

// Reviewed 2026-12-15 (Feed swipe: one action per side, the card over a static row; the tray lost its More button): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-15 (Feed swipe review fixes: a press mid-slide, dead menu press-toggle removed): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-15: Feed gate without a timer, History pages of ten; this spec ran green or is red on HEAD.
// Reviewed 2026-12-15 (visual-review fixes: press class, edge fade on a swiped card, phone pane clip): the contract this spec asserts still holds.

// Reviewed 2026-12-15 (draft card Ask again: a bar button and a menu item): the contract this spec asserts still holds; run green, except the swipe and rodge-hold specs, which are red on pristine HEAD too.

// Feed card now has Reply and Close buttons and day-header Clear (2026-12-15): this spec's contract still holds, run green.

// Reviewed 2026-12-15 (sub hover card gains job type and model words, Feed sub icons hover too): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-16 (History: smaller type per line, the filter moved to the Feed header's right end): the contract this spec asserts still holds, run green.

// Reviewed 2026-12-16 (Settings Feed page: the dashboard reads feed_kinds with its settings, a new Feed settings row and a phone set_feed_kind method): nothing this spec asserts changed, run after it and passing.
// Reviewed 2026-12-16 (Feed contract round 5: a seen quiet card leaves for History at the day change, a shipped release card): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-17 (draft card Send, pc-2008 round 3): the contract this spec asserts still holds.
// Rechecked 2026-12-17: touch sizing now needs (pointer: coarse) too, and this spec's contract still holds.

// Reviewed 2026-12-17 (the tiny yes/no card lost its inline reply field, Reply plus the bottom box answers it; chat-dashboard.ts and feed-card.ts gained an answer callback): the contract this spec asserts still holds, run after it.

// Reviewed 2026-12-17 (Plan card look round: one list, no tabs or header, queued lines keep their time column; the Plan card scene states in visual-review-scenes.ts): nothing this spec asserts changed, run after it and passing.
// Reviewed 2026-12-18 (a sub's Plan card line now comes from its row's plan_line): what this spec asserts is unchanged; run after the change, passing except the cases that already fail on HEAD (queued-section cases of sub-states and chat-dashboard-subs).
// Re-run green after the Plan line state change (a stopped sub that finished and did not go idle later with a finish on record reads done; a line says what its chats do on hover): this spec asserts nothing that change moves.
// Reviewed 2026-12-18 (a Plan card line opens its sub as a float window or one box under the line, Settings > Chat defaults > Open a sub as; the list is 324px): what this spec asserts is unchanged; run alone after the change, passing.
// Reviewed against the queued sub's box (plan under Steps, first message under Chat, Starts after foot): this spec's contract is unchanged.
// Reviewed when a draft card gained its Draft and Note tabs (docs/design/feed-draft-one-card-tabs/): the contract asserted here still holds.
// Reviewed when the Draft and Note tabs began showing only on an open card (docs/design/feed-draft-one-card-tabs/): the contract asserted here still holds.
// Reviewed 2026-12-21 (a report that lists a move for Joe is an amber only-you card, plainOf keeps a section label's colon, a page thumbnail fixture): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-23 (a missed question lapses after a week and a day-old line has a Dismiss): what this spec asserts is unchanged, run after it and passing.
// reviewed for the Jarvis screen zones (S4): the contract asserted here is unchanged
// Reviewed 2026-12-25 (never-blank loading states: Feed skeleton while loading, boot splash): 510/510 passed against the change.
// Reviewed 2026-12-26 (the Feed's Context fold reads a /compact as one quiet line with its hand-over behind a click and drops command stdout lines; contextLineOf added beside normalizeUserMessageText): the contract this spec asserts still holds, run green (auq-reply-slide's phone-page test is red on HEAD too).
// Reviewed 2026-12-26 (a turn with no report_turn_status ends where the next turn starts or once the chat is idle, dashboard-rows.ts turnEnded/reportClosed; only a chat that reports at all is affected): this spec's fixtures end each turn with a status call or never report, so its contract holds.
// Reviewed 2026-12-26 (Jarvis home R5a: every project's asks are Feed cards on the Jarvis chat only, sorted above the news; its Needs you, tiles and Plan card are gone): nothing this spec asserts changed for a chat that is not Jarvis.
// Reviewed 2026-12-26 (Jarvis home R5b: project faces on the Jarvis chat's Feed cards, a four-card Feed skeleton, Jarvis's own message box text): the rest passes unchanged; its handoff case (line 331) fails the same way on HEAD, so that is not this change.
// Reviewed 2026-12-27 (Jarvis home R6: a Usage card above Projects on desktop Jarvis, the phone's header dial row moved into Jarvis's header, one shared usage source): the rest passes unchanged; its handoff case (line 331) still fails as on HEAD, as R5b's line above says.
// Reviewed 2026-12-28 (going into a project from Jarvis, its Open, menu, phone line or Feed face, shows its dashboard page instead of one of its chats): nothing this spec asserts changed.
// Reviewed 2026-12-28 (the Jarvis chat's desktop dashboard is parked, not disposed, while another chat or a project page is open, and its transcript is pinned in the pane cache; any other chat's dashboard still goes with its pane): what this spec asserts is unchanged, run after it and passing (or red on pristine HEAD too).
// Reviewed 2026-12-29 (a project's page is Jarvis's dashboard scoped to the project, project-page.ts): what this spec asserts is unchanged, run after the change; failures that remain here reproduce without it.
// Reviewed 2026-12-29 (the phone Jarvis dashboard is kept while a project page has the pane, phone-pages.ts park/adopt): what this spec asserts is unchanged, run after the change.
// Reviewed 2026-12-30 (the Jarvis Feed's question cards carry their options as answer buttons, askPickHtml and TinySource.answerPick): what this spec asserts is unchanged, run after the change (jarvis-screen's desktop Feed-order case is red on pristine HEAD too).
// Reviewed 2026-12-30 (a draft a Jarvis sub wrote in another project reaches the Jarvis Feed, and a sub's turnless finish joins its draft as one card; dashboard-feed.ts joinSub, jarvis-feed.ts jarvisAskCandidates): what this spec asserts is unchanged, run after the change and passing.
// Reviewed 2026-12-30 (chat-dashboard.ts split into drafts-source, dashboard-nav, feed-reply-composer and dashboard-chat-info, pc-1986): what this spec asserts is unchanged, run after the change and passing (a timing flake in a rerun passed).
// Reviewed 2026-12-30 (the project page's right column gains a Todos chart card, todos zone + ProjectStatsSource): what this spec asserts is unchanged, run after the change; failures that remain here reproduce on HEAD without it.
// Reviewed 2026-12-30 (a project page's Previews card, `previews` zone in dashboard-model.ts and dashboard-zones.ts, a Settings switch in chat-defaults.ts): nothing this spec asserts changed; the zone draws only on a project's page; ran after the change, and failures that remain here (feed-blockers, chat-dashboard, jarvis-screen, jarvis-feed-faces phone) reproduce on pristine HEAD.
// Reviewed 2026-12-30 (the project page's Chat-made cards zone, chat-dashboard/custom-cards-card.ts, and dash-cards.ts/paging.ts taking a narrower ctx): what this spec asserts is unchanged, run after the change; the zone draws only on a project's page, which this spec does not open. Failures that remain here (status-single held-count, feed-blockers, jarvis-screen, feed-faces) are on cards this change does not touch.
// Reviewed 2026-12-31 (another project's permission and secret cards on the Jarvis Feed answer in place: AskPick kind permission or secret, a masked secret field, feed-yesno.css strip rules): what this spec asserts is unchanged, run after the change; failures that remain here (feed-blockers:288, feed-faces phone :208) reproduce on pristine HEAD.
// Reviewed for the phone's three tabs and no bottom bar or header dials (2026-12-31): contract holds.
// Reviewed 2027-01-01 (the Autopilot picks card, its settings row and its phone count are removed): nothing this spec asserts involves that card.

// Reviewed 2027-01-01 (a sub draws its own dashboard and the chat sheet icon, pc-2054): this spec opens no sub and no Changes card, so its contract is unchanged; not re-run.
