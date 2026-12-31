// Reviewed 2026-12-30 (the Jarvis preview panel and Feed rows list and open every project's pages (preview-panel-selection.ts, shared-mockup-scope.ts, feed-html.ts)): contract unchanged, run after the change and passing.
// Reviewed 2026-12-18 (FeedCandidate gains an optional joinsDraft for a note sent in a draft's turn): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-08 (Recap & dismiss puts merged cards into the Feed, no pop-up): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-11 (FeedRow gains an optional `muted`; the Feed's rows are unchanged).
// Reviewed 2026-12-07 (the Feed's Dismiss all is now Recap & dismiss, which opens a recap window and then dismisses): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-07 (a question card can carry the chat's reply as a first slide, and the Feed keeps it dismissed): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-05 (a failed Feed read no longer delays the next chat, and the card's own Done and brief reads are background ones): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-04 (the Feed's time sits at the row's right edge, Reply and x take its place on hover): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-04 (a resolved red sub message stays listed in the Feed until dismissed, dimmed and labelled Resolved only): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-04 (the unused Subchats card was deleted): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-04 (phone reads for the dashboard: background re-reads and new phone transport rows): nothing asserted here changed, run after it and passing.
// asserts: src/views/sessions/chat-dashboard/feed-card.ts, src/views/sessions/chat-dashboard/feed-html.ts, src/views/sessions/chat-dashboard/feed-card.css, src/views/sessions/chat-dashboard/feed-api.ts, src/shared/chat/dashboard/feed-model.ts
import { test, expect, type Page } from "@playwright/test";
import { capture, installFeedMarks, invokeCalls, mountView, mountViewPhone, SESSIONS_BASE_INVOKE, sessionInstance, openChat as selectChat } from "./harness";

// The Feed (docs/chat-dashboard-feed-spec.md) in the real app shell: Claude's messages to
// Joe as rows with a kind-coloured edge. Every row starts closed on one line, a click opens
// the whole message, x or Delete dismisses with Ctrl+Z to undo, and the Context fold reads
// what led up to the row through feed_context.

const SESSION = sessionInstance();
const CHANNEL = `chat:${SESSION.session_id}`;
const SEND = "mcp__cc_conductor__send_message";

let n = 0;
const tool = (tool_name: string, input: Record<string, unknown>, id = `t${++n}`) => [
  { type: "tool_use", tool_name, input, id, timestamp: 0, parent_tool_use_id: null },
  { type: "tool_result", tool_use_id: id, output: { type: "text", text: "{\"ok\":true}" }, is_error: false, timestamp: 0 },
];
const user = (text: string) => ({ type: "user_message", content: [{ type: "text", text }], timestamp: 0 });

const HISTORY = [
  user("is the board id stored per project?"),
  ...tool(SEND, { kind: "answer", verdict: "Yes, per project", text: "Each project keeps its own board id.\n\n- Shortcut next to it\n- Trello in the same row" }),
  ...tool(SEND, { kind: "do_this", verdict: "Add the Trello key", text: "Paste TRELLO_API_KEY in the key modal." }),
  ...tool(SEND, { kind: "report", verdict: "Trello is in", tone: "good", text: "Trello works next to Shortcut and Linear.", done: ["Board id per project"] }),
];

const CONTEXT = {
  started_by: { role: "user", text: "is the board id stored per project?", at_ms: 0, brief: false },
  earlier: [{ role: "user", text: "Also check how the trackers are set up.", at_ms: 0, brief: false }],
  has_more: false,
};

async function openChat(page: Page, history: unknown[] = HISTORY, context: unknown = CONTEXT): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 860 });
  await mountView(page, {
    view: "sessions",
    chatView: "dashboard",
    invoke: {
      ...SESSIONS_BASE_INVOKE,
      list_instances: [SESSION],
      get_active_sessions: [SESSION],
      load_history_page: { events: history, oldest_seq: 0, newest_seq: history.length, has_more: false },
    },
  });
  await installFeedMarks(page, { context });
  await selectChat(page, SESSION.session_id);
  await page.waitForFunction((name) => {
    const w = window as unknown as { __ccListeners?: Map<string, Set<unknown>> };
    return (w.__ccListeners?.get(name)?.size ?? 0) > 0;
  }, CHANNEL);
}

const feed = (page: Page) => page.locator("#session-pane .cdash-left .cdash-feed");
const row = (page: Page, verdict: string) => feed(page).locator(".fd-row", { has: page.locator(".fd-verdict", { hasText: verdict }) });

// Joe's screenshot (2026-12-26): the fold quoted a /compact's raw command tags, its whole hand-over and the
// hook output line as his own bubbles. The three shapes as the transcript holds them.
const COMPACTED = {
  started_by: { role: "user", text: "Okay, I need you to open up my Gmail and just mass download all of these files, all of these RFA files, and then try to use them.", at_ms: 0, brief: false },
  earlier: [
    { role: "user", text: "<command-name>/compact</command-name>\n            <command-message>compact</command-message>\n            <command-args>This is a long-running main chat that hands jobs to sub chats. Keep everything listed below in the summary.\n\nOpen jobs (subs of this chat that are running or queued):\n\n- \"push-gate-2\" (running): Gate and push\n\nNewest decisions, newest first:\n\n- D216 (2026-12-23): Joe answered: Run code-check first\n- D214 (2026-12-23): Joe answered: Yes, write access</command-args>", at_ms: 0, brief: false },
    { role: "user", text: "<local-command-stdout>Compacted PreCompact [python \"C:\\Users\\tecno\\.claude\\hooks\\precompact-backup.py\"] completed successfully PostCompact [python3 -I -B \"${CLAUDE_PLUGIN_ROOT}/scripts/brain.py\" post-compact] completed successfully</local-command-stdout>", at_ms: 0, brief: false },
  ],
  has_more: true,
};

test.describe("chat dashboard Feed", () => {
  test("each kind is a row with its own edge colour, closed on one line, newest first", async ({ page }) => {
    await openChat(page);
    const rows = feed(page).locator(".fd-row");
    await expect(rows.locator(".fd-verdict")).toHaveText(["Trello is in", "Add the Trello key", "Yes, per project"]);
    await expect(rows.nth(0)).toHaveAttribute("data-kind", "report");
    await expect(rows.nth(0)).toHaveAttribute("data-tone", "success");
    await expect(rows.nth(1)).toHaveAttribute("data-kind", "do_this");
    await expect(rows.nth(1)).toHaveAttribute("data-tone", "warning");
    await expect(rows.nth(2)).toHaveAttribute("data-kind", "answer");
    await expect(rows.nth(2)).toHaveAttribute("data-tone", "primary");
    // The edge takes its colour from --fd-tone: the three kinds do not share one.
    const edges = await rows.evaluateAll((els) => els.map((el) => getComputedStyle(el).getPropertyValue("--fd-tone").trim()));
    expect(edges.every(Boolean)).toBe(true);
    expect(new Set(edges).size).toBe(3);
    await expect(feed(page).locator(".fd-row.is-open")).toHaveCount(0);
    await capture(page.locator("#session-pane"), "chat-dashboard-feed-rows");
  });

  test("a click opens the whole message and a second click closes it", async ({ page }) => {
    await openChat(page);
    const r = row(page, "Yes, per project");
    // Closed: the text is one plain line, no list.
    await expect(r.locator(".fd-text li")).toHaveCount(0);
    await r.click();
    await expect(r).toHaveClass(/is-open/);
    await expect(r.locator(".fd-text li")).toHaveText(["Shortcut next to it", "Trello in the same row"]);
    await capture(page.locator("#session-pane"), "chat-dashboard-feed-open");
    await r.click();
    await expect(r).not.toHaveClass(/is-open/);
    await expect(r.locator(".fd-text li")).toHaveCount(0);
  });

  test("Delete dismisses the focused row and Ctrl+Z brings it back", async ({ page }) => {
    await openChat(page);
    const r = row(page, "Add the Trello key");
    await r.focus();
    await page.keyboard.press("Delete");
    await expect(row(page, "Add the Trello key")).toHaveCount(0);
    await expect(feed(page).locator(".fd-row")).toHaveCount(2);
    await expect.poll(async () => (await invokeCalls(page)).filter((c) => c.cmd === "feed_mark").map((c) => (c.args as { state: string }).state)).toEqual(["dismissed", "gone"]);
    await page.mouse.move(5, 5);
    await page.keyboard.press("Control+z");
    await expect(row(page, "Add the Trello key")).toHaveCount(1);
    await expect.poll(async () => (await invokeCalls(page)).filter((c) => c.cmd === "feed_mark").map((c) => (c.args as { state: string }).state)).toEqual(expect.arrayContaining(["dismissed", "gone", "restored", "ungone"]));
  });

  test("the Context fold reads what led up to the row and says which chat wrote it", async ({ page }) => {
    await openChat(page);
    const r = row(page, "Yes, per project");
    // The fold's button shows once the row is open.
    await r.click();
    await r.locator(".fd-ctx-t").click();
    await expect(r.locator(".fd-ctx")).toHaveClass(/is-open/);
    // Oldest first: Joe's earlier message, then the one that started the turn, then who wrote the row.
    await expect(r.locator(".fd-ctx-in .fd-q")).toHaveCount(2);
    await expect(r.locator(".fd-ctx-in .fd-q").first()).toContainText("Also check how the trackers are set up.");
    await expect(r.locator(".fd-ctx-in .fd-q").nth(1)).toContainText("is the board id stored per project?");
    await expect(r.locator(".fd-ctx-in .fd-from")).toHaveText("From this chat");
    expect((await invokeCalls(page)).filter((c) => c.cmd === "feed_context")).toHaveLength(1);
    await capture(page.locator("#session-pane"), "chat-dashboard-feed-context");
    // A second click on the fold's button closes it.
    await r.locator(".fd-ctx-t").click();
    await expect(r.locator(".fd-ctx")).not.toHaveClass(/is-open/);
  });

  test("numbered lists in the context's quote bubbles keep their numbers, and the fold shows only Joe's messages", async ({ page }) => {
    const list = ["Which of these do you want?", "", "1. Yes, one challenge", "2. No, old code is out", "3. Unknown, ask in the channel", "4. Close to your own setup"].join("\n");
    await openChat(page, HISTORY, {
      started_by: { role: "user", text: list, at_ms: 0, brief: false },
      earlier: [{ role: "user", text: "and the rules?", at_ms: 0, brief: false }],
      has_more: false,
    });
    const r = row(page, "Yes, per project");
    await r.click();
    await r.locator(".fd-ctx-t").click();
    const ol = r.locator(".fd-ctx-in .fd-q ol");
    await expect(ol.locator("li")).toHaveCount(4);
    // The markers hang left of the list's box: the padding keeps them inside the bubble instead of under its clip.
    const box = await ol.evaluate((el) => {
      const q = el.closest("blockquote")!.getBoundingClientRect();
      const li = el.querySelector("li")!.getBoundingClientRect();
      return { pad: parseFloat(getComputedStyle(el).paddingLeft), marker: getComputedStyle(el).listStyleType, gap: li.left - q.left };
    });
    expect(box.marker).toBe("decimal");
    expect(box.pad).toBeGreaterThanOrEqual(22);
    expect(box.gap).toBeGreaterThanOrEqual(22);
    // Only Joe is quoted: no quote bubble is written by Claude.
    await expect(r.locator(".fd-ctx-in .fd-q")).toHaveCount(2);
    await expect(r.locator(".fd-ctx-in")).not.toContainText("Claude");
    // The fold opens over --motion-slow: shoot it settled.
    await page.waitForTimeout(600);
    await capture(page.locator("#session-pane"), "chat-dashboard-feed-context-list");
  });

  test("a /compact in the Context fold is one quiet line with its hand-over behind a click, never Joe's bubble", async ({ page }) => {
    await openChat(page, HISTORY, COMPACTED);
    const r = row(page, "Yes, per project");
    await r.click();
    await r.locator(".fd-ctx-t").click();
    await page.waitForTimeout(600);
    await capture(page.locator("#session-pane"), "chat-dashboard-feed-context-compact");
    const inner = r.locator(".fd-ctx-in");
    await expect(inner).not.toContainText("command-name");
    await expect(inner).not.toContainText("local-command-stdout");
    await expect(inner.locator(".fd-q")).toHaveCount(1);
    await expect(inner.locator(".fd-q")).toContainText("mass download");
    const ev = inner.locator("details.fd-ctx-ev");
    await expect(ev.locator("summary")).toHaveText("Compacted the chat");
    await expect(ev.locator(".fd-ctx-ev-b")).toBeHidden();
    await ev.locator("summary").click();
    await expect(ev.locator(".fd-ctx-ev-b")).toContainText("Gate and push");
    // The click opened the hand-over, not the row's fold or the row itself.
    await expect(r).toHaveClass(/is-open/);
    await expect(r.locator(".fd-ctx")).toHaveClass(/is-open/);
    await page.waitForTimeout(400);
    await capture(page.locator("#session-pane"), "chat-dashboard-feed-context-compact-open");
    // Show earlier redraws the fold: the hand-over Joe opened stays open.
    await inner.locator(".fd-more").click();
    await expect.poll(async () => (await invokeCalls(page)).filter((c) => c.cmd === "feed_context").length).toBe(2);
    await expect(inner.locator("details.fd-ctx-ev").last()).toHaveAttribute("open", "");
  });
});

test.describe("chat dashboard Feed, phone", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

  test("the same fold reads the /compact as one quiet line", async ({ page }) => {
    const main = sessionInstance({ session_id: "main", name: "Conductor", pid: 201, cwd: "C:/Projects/conductor", project_id: "p-cc" });
    const marks = { read: {}, threads: {}, questions: [], dismissed: {}, restored: {}, seen: {}, pinned: {}, muted: {}, ticked: {}, gone: {}, recaps: [] };
    await mountViewPhone(page, {
      view: "sessions",
      invoke: {
        ...SESSIONS_BASE_INVOKE,
        list_instances: [main],
        get_active_sessions: [main],
        list_subchats_on: ["main"],
        list_session_characters: {},
        get_project_icon: null,
        get_project_tech: null,
        load_history_page: { events: HISTORY, oldest_seq: 0, newest_seq: HISTORY.length, has_more: false },
        answers_state: marks,
        feed_mark: { dismissed: {}, restored: {} },
        feed_context: COMPACTED,
      },
    });
    await selectChat(page, "main");
    const r = page.locator("#session-pane .cdash-left .fd-row", { has: page.locator(".fd-verdict", { hasText: "Yes, per project" }) });
    await r.tap();
    await r.locator(".fd-ctx-t").tap();
    await page.waitForTimeout(600);
    await r.locator(".fd-ctx").scrollIntoViewIfNeeded();
    await capture(page, "chat-dashboard-feed-context-compact-phone");
    await expect(r.locator(".fd-ctx-in")).not.toContainText("command-name");
    await expect(r.locator(".fd-ctx-in .fd-q")).toHaveCount(1);
    await expect(r.locator(".fd-ctx-in summary")).toHaveText("Compacted the chat");
  });
});

// Rechecked 2026-12-11 for the topic model round (feedCandidates and splitFeed extracted from deriveFeed and buildFeed, behaviour unchanged).

// Reviewed 2026-12-11 (a Feed row is one topic card with a kind mark, an empty visual slot and an N updates fold, drawn from the topic model): what this spec asserts is unchanged, run after it and passing.

// Topic cards round 4: the ten kinds (topic-kind.ts) changed the kind mark; this spec's contract still holds.

// Round 5 (Feed | History tabs): re-run green, the contract above still holds with the History pane beside the Feed list.

// Reviewed 2026-12-11 (topic cards round 6: a card the user opened or tapped fades, a seen mark is written; this spec's contract still holds).
// Reviewed 2026-12-11: Feed round 7 (the card menu, pins, swipe, Clear all, showToast's close handle) leaves this spec's contract as it is.
// Reviewed for the Feed card menu on a right click (round 7 follow-up): this spec passes unchanged.
// Reviewed 2026-12-12: Feed round 8 (a checklist on a card, clearing with its reason, the answered-by-reply mark) leaves this spec's contract as it is.
// Re-checked 2026-12-12 after the round 8 review fixes (History restore unticks, a failed clear lifts its reason): contract holds.
// Reviewed 2026-12-12 (topic cards round 10, Drafts panel removed): the contract this spec asserts still holds.
// Reviewed 2026-12-12 (topic cards round 12, tiny yes/no): the contract this spec asserts still holds.
// Reviewed for round 14 (visual slot on the Feed card): the contract here still holds, run green 2026-12-13.

// Reviewed 2026-12-14 (round 15 deleted the Recap: Try again, the recap kind and the recap RPCs are gone; legacy cards still draw): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-14 (round 13 reminders): the contract still holds; run green with the reminder card added.
// Reviewed for the brain cards (tiny choices): the contract here still holds, run 2026-12-15.
// Re-run unchanged after the Feed and dashboard model were split into sibling files (pc-1983).

// Reviewed 2026-12-15 (Feed swipe: one action per side, the card over a static row; the tray lost its More button): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-15 (Feed swipe review fixes: a press mid-slide, dead menu press-toggle removed): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-15: Feed gate without a timer, History pages of ten; this spec ran green or is red on HEAD.
// Reviewed 2026-12-15 (visual-review fixes: press class, edge fade on a swiped card, phone pane clip): the contract this spec asserts still holds.

// Reviewed 2026-12-15 (draft card Ask again: a bar button and a menu item): the contract this spec asserts still holds; run green, except the swipe and rodge-hold specs, which are red on pristine HEAD too.

// Feed card now has Reply and Close buttons and day-header Clear (2026-12-15): this spec's contract still holds, run green.

// Reviewed 2026-12-15 (one card per job: a Close also writes the topic's gone mark, the Feed's rows fold by job and the phone count counts topics): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-16 (History: smaller type per line, the filter moved to the Feed header's right end): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-16 (a stopped sub gets an idle-since stamp, a finish that lists not_done rows and a closed topic that needs Joe stay in the Feed): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-16 (Feed contract round 5: a seen quiet card leaves for History at the day change, a shipped release card): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-17 (draft card Send, pc-2008 round 3): the contract this spec asserts still holds.
// Rechecked 2026-12-17: touch sizing now needs (pointer: coarse) too, and this spec's contract still holds.

// Reviewed 2026-12-17 (the tiny yes/no card lost its inline reply field, Reply plus the bottom box answers it; chat-dashboard.ts and feed-card.ts gained an answer callback): the contract this spec asserts still holds, run after it.
// Reviewed when a draft card gained its Draft and Note tabs (docs/design/feed-draft-one-card-tabs/): the contract asserted here still holds.
// Reviewed when the Draft and Note tabs began showing only on an open card (docs/design/feed-draft-one-card-tabs/): the contract asserted here still holds.
// Reviewed 2026-12-21 (a report that lists a move for Joe is an amber only-you card, plainOf keeps a section label's colon, a page thumbnail fixture): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-21 (Feed kind icons: a card's mark carries a rich tip, a finish that only lists work left is a History note, Stop showing cards like this in the card menu): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-25 (never-blank loading states: Feed skeleton while loading, boot splash): 510/510 passed against the change.
// Reviewed 2026-12-26 (Jarvis home R5a: every project's asks are Feed cards on the Jarvis chat only, sorted above the news; its Needs you, tiles and Plan card are gone): nothing this spec asserts changed for a chat that is not Jarvis.
// Reviewed 2026-12-26 (Jarvis home R5b: project faces on the Jarvis chat's Feed cards, a four-card Feed skeleton, Jarvis's own message box text): passes unchanged.
// Reviewed 2026-12-28 (going into a project from Jarvis, its Open, menu, phone line or Feed face, shows its dashboard page instead of one of its chats): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-30 (the Jarvis Feed's question cards carry their options as answer buttons, askPickHtml and TinySource.answerPick): what this spec asserts is unchanged, run after the change (jarvis-screen's desktop Feed-order case is red on pristine HEAD too).
// Reviewed 2026-12-30 (a draft a Jarvis sub wrote in another project reaches the Jarvis Feed, and a sub's turnless finish joins its draft as one card; dashboard-feed.ts joinSub, jarvis-feed.ts jarvisAskCandidates): what this spec asserts is unchanged, run after the change and passing.
// Reviewed 2026-12-31 (another project's permission and secret cards on the Jarvis Feed answer in place: AskPick kind permission or secret, a masked secret field, feed-yesno.css strip rules): what this spec asserts is unchanged, run after the change; failures that remain here (feed-blockers:288, feed-faces phone :208) reproduce on pristine HEAD.
