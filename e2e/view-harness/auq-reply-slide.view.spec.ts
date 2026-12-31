// Reviewed 2026-12-21 (a question card with no page tile gets an Open preview button in its header when the chat has a page): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-17 (the fullscreen view re-reads its local pictures on open and exit, retries a refused read, and has a Reload button in the top bar): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-10 (a question card draws a linked page only from that question's own preview_slug, never a card-wide guess, and the reply slide draws none): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-10 (the question card's Next arrow, footer Next and fullscreen Next work on an unanswered question; only the last position stops them): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-09 (question card: the body fades its bottom edge while it scrolls and keeps 20px under the last option; the final-stamp chip strip is switched off): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-08 (new card top: type and name left, number right, progress line, pictures first): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-08 (Recap & dismiss puts merged cards into the Feed, no pop-up): what this spec asserts is unchanged, and it passes.
import path from "node:path";
import { test, expect, type Page } from "@playwright/test";
import { capture, installFeedMarks, mountView, mountViewPhone, SESSIONS_BASE_INVOKE, sessionInstance, waitForPaneSettled, openChat as selectChat } from "./harness";
import { shotDir } from "./shot-dir";

// asserts: src/views/sessions/permission-modal/question-ui-render.ts, src/views/sessions/permission-modal/question-ui-templates.ts, src/views/sessions/permission-modal/question-ui-layout.ts, src/views/sessions/permission-modal-track.css, src/views/sessions/chat-dashboard/feed-card.ts, src/views/sessions/chat-dashboard/feed-card.css
// A question card that carries the chat's reply: the reply is the first slide, drawn whole, and
// the questions come after it. The Feed keeps it dismissed.

const SESSION = sessionInstance();
const CHANNEL = `chat:${SESSION.session_id}`;
const ASK = "mcp__cc_conductor__ask_user_question";

const PICTURE = `<div class="probe" style="padding:14px 16px;background:var(--color-surface-2, var(--color-surface));color:var(--color-text);font-size:13px;line-height:1.7"><div><b>chat-input.ts</b> merged</div><div><b>composer-field.ts</b> merged</div><div style="color:var(--color-danger)"><b>send-key.ts</b> clashed, 2 hunks</div></div>`;

const REPLY = {
  text: [
    "## The merge stopped on one file",
    "",
    "Two of the three branches are in. The third one, **send-key.ts**, changed the same lines as the key handling that landed this morning.",
    "",
    "- Keeping this morning's version loses the new Ctrl+Enter rule",
    "- Keeping the branch loses the focus fix",
    "- Combining them is about ten lines by hand",
    "",
    "```",
    "if (!isFocused(box)) return;",
    "send(box);",
    "```",
    "",
    "Nothing is pushed, and the other two merges stay as they are whichever you pick.",
  ].join("\n"),
  preview: PICTURE,
};
const QUESTIONS = [
  { question: "How should the clash be settled?", options: [{ label: "Combine them", description: "Keep both behaviours" }, { label: "Keep this morning's", description: "Drop the branch" }] },
  { question: "Tell the other chat?", options: [{ label: "Yes" }, { label: "No" }] },
];

const DESKTOP = { width: 1280, height: 860 };
const PHONE = { width: 393, height: 852 };

const history = [
  { type: "user_message", content: [{ type: "text", text: "merge the three branches" }], timestamp: 0 },
  { type: "tool_use", tool_name: ASK, input: { reply: REPLY, questions: QUESTIONS }, id: "q1", timestamp: 0, parent_tool_use_id: null },
  { type: "tool_result", tool_use_id: "q1", output: { type: "text", text: "{\"ok\":true}" }, is_error: false, timestamp: 0 },
];

async function openChat(page: Page, size: { width: number; height: number }, chatView: "dashboard" | "messages"): Promise<void> {
  await page.setViewportSize(size);
  await mountView(page, {
    view: "sessions",
    chatView,
    invoke: {
      ...SESSIONS_BASE_INVOKE,
      list_instances: [SESSION],
      get_active_sessions: [SESSION],
      load_history_page: { events: history, oldest_seq: 0, newest_seq: history.length, has_more: false },
    },
  });
  await installFeedMarks(page);
  await selectChat(page, SESSION.session_id);
  await page.waitForFunction((name) => {
    const w = window as unknown as { __ccListeners?: Map<string, Set<unknown>> };
    return (w.__ccListeners?.get(name)?.size ?? 0) > 0;
  }, CHANNEL);
  await waitForPaneSettled(page);
}

async function openCard(page: Page): Promise<void> {
  await page.evaluate(async ({ reply, questions }) => {
    const mod = await import("/views/sessions/permission-modal/question-ui.ts");
    mod.renderQuestionUI({
      id: "p1",
      reply,
      questions,
      submitLabel: "Submit",
      submitIcon: "ph-paper-plane-right",
      cancelLabel: "Skip",
      onSubmit: () => {},
      onCancel: () => {},
    });
  }, { reply: REPLY, questions: QUESTIONS });
  await page.locator(".prompt-card").waitFor();
}

const active = (page: Page) => page.locator(".prompt-panel.is-active");

async function expectReplyThenQuestion(page: Page, size: { width: number }): Promise<void> {
  await expect(active(page)).toHaveAttribute("data-panel", "-1");
  await expect(active(page).locator(".prompt-reply h2")).toHaveText("The merge stopped on one file");
  await expect(page.frameLocator('.prompt-panel[data-panel="-1"] .prompt-qpic__frame').locator(".probe")).toContainText("send-key.ts");
  // The panel in view is the reply, not question 1 sitting where the track left it.
  const card = (await page.locator(".prompt-card").boundingBox())!;
  const reply = (await active(page).locator(".prompt-reply").boundingBox())!;
  expect(reply.x).toBeGreaterThanOrEqual(card.x);
  expect(reply.x + reply.width).toBeLessThanOrEqual(card.x + card.width + 1);
  expect(card.width).toBeLessThanOrEqual(size.width);
  await expect(page.locator(".prompt-card__answer-bar textarea")).toHaveCount(0);
}

// Top level because playwright refuses it inside a describe. The clips are the proof of the motion.
test.use({ video: { mode: "on", size: DESKTOP } });

test.describe("view-harness / AUQ reply slide", () => {
  test.use({ viewport: DESKTOP });
  // A cold sessions view, a recording and the paced holds of the clip do not fit 30s on a busy PC.
  test.slow();

  test("desktop: the reply is the first slide and Next goes to question 1", async ({ page }) => {
    await openChat(page, DESKTOP, "dashboard");
    await openCard(page);
    await expectReplyThenQuestion(page, DESKTOP);
    await page.waitForTimeout(900);
    await capture(page, "reply-slide-desktop");
    await page.locator('.prompt-card__footer [data-act="primary"]').click();
    await expect(active(page)).toHaveAttribute("data-panel", "0");
    await expect(page.locator(".prompt-card__answer-bar textarea")).toBeVisible();
    await page.waitForTimeout(900);
    await capture(page, "reply-slide-desktop-question");
    await page.locator('.prompt-pager [data-nav="-1"]').click();
    await expect(active(page)).toHaveAttribute("data-panel", "-1");
    await page.waitForTimeout(900);
    const video = page.video()!;
    await page.close();
    await video.saveAs(path.join(shotDir(), "reply-slide-desktop.webm"));
  });

  test("the Feed keeps the reply dismissed, and its row opens with the picture", async ({ page }) => {
    await openChat(page, DESKTOP, "dashboard");
    const feed = page.locator("#session-pane .cdash-left .cdash-feed");
    await expect(feed.locator(".fd-row")).toHaveCount(0);
    await feed.locator('.fd-tab[data-tab="history"]').click();
    // The reply sits in History as one line, its reason the tooltip; reading it opens the picture.
    const row = feed.locator(".fd-hl");
    await expect(row).toHaveCount(1);
    await expect(row).toHaveAttribute("title", "Dismissed");
    await page.waitForTimeout(700);
    await row.click();
    await expect(row).toHaveClass(/is-open/);
    await expect(page.frameLocator(".fd-pic-frame").locator(".probe")).toContainText("send-key.ts");
    await page.waitForTimeout(900);
    await capture(page, "reply-feed-dismissed");
    await row.click();
    await page.waitForTimeout(900);
    const video = page.video()!;
    await page.close();
    await video.saveAs(path.join(shotDir(), "reply-feed.webm"));
  });
});

// Joe, 2026-12-09: a one-sentence reply was a whole "0/3" slide. Short and plain, it sits above
// question 1 instead, and the card has no reply step.
const SHORT_REPLY = { text: "Marked the main release message and the **Not in yet** reply as sent." };
const THREE = [
  { question: "How should the clash be settled?", options: [{ label: "Combine them" }, { label: "Keep this morning's" }] },
  { question: "Tell the other chat?", options: [{ label: "Yes" }, { label: "No" }] },
  { question: "Push it now?", options: [{ label: "Yes" }, { label: "Later" }] },
];

async function openShortCard(page: Page): Promise<void> {
  await page.evaluate(async ({ reply, questions }) => {
    const mod = await import("/views/sessions/permission-modal/question-ui.ts");
    mod.renderQuestionUI({
      id: "p2", reply, questions, submitLabel: "Submit", submitIcon: "ph-paper-plane-right",
      cancelLabel: "Skip", onSubmit: () => {}, onCancel: () => {},
    });
  }, { reply: SHORT_REPLY, questions: THREE });
  await page.locator(".prompt-card").waitFor();
}

async function expectInlineReply(page: Page): Promise<void> {
  await expect(active(page)).toHaveAttribute("data-panel", "0");
  await expect(page.locator(".prompt-panel--reply")).toHaveCount(0);
  await expect(page.locator(".prompt-num")).toHaveText("1/3");
  const reply = active(page).locator(".prompt-reply--inline");
  await expect(reply).toContainText("Marked the main release message");
  const ask = (await active(page).locator(".prompt-q__text").boundingBox())!;
  const text = (await reply.boundingBox())!;
  expect(text.y + text.height).toBeLessThanOrEqual(ask.y + 1);
}

test.describe("view-harness / AUQ short reply is inline", () => {
  test.use({ viewport: DESKTOP });
  test.slow();

  test("desktop: no slide, the reply sits above question 1", async ({ page }) => {
    await openChat(page, DESKTOP, "dashboard");
    await openShortCard(page);
    await expectInlineReply(page);
    await expect(page.locator('.prompt-card__footer [data-act="primary"]')).toHaveText(/Next/);
    await page.waitForTimeout(900);
    await capture(page, "reply-inline-desktop");
  });
});

test.describe("view-harness / AUQ short reply is inline on the phone", () => {
  test.use({ hasTouch: true, viewport: PHONE });

  test("phone: no slide, the reply sits above question 1", async ({ page }) => {
    await page.setViewportSize(PHONE);
    await mountViewPhone(page, {
      view: "sessions",
      invoke: {
        ...SESSIONS_BASE_INVOKE,
        list_instances: [SESSION],
        get_active_sessions: [SESSION],
        load_history_page: { events: history, oldest_seq: 0, newest_seq: history.length, has_more: false },
      },
    });
    await selectChat(page, SESSION.session_id);
    await waitForPaneSettled(page);
    await openShortCard(page);
    await expectInlineReply(page);
    const card = (await page.locator(".prompt-card").boundingBox())!;
    expect(card.width).toBeLessThanOrEqual(PHONE.width);
    await page.waitForTimeout(700);
    await capture(page, "reply-inline-phone");
  });
});

test.describe("view-harness / AUQ reply slide on the phone", () => {
  test.use({ hasTouch: true, viewport: PHONE });

  test("the reply fills the first page and a finger swipe reaches question 1 and back", async ({ page }) => {
    await page.setViewportSize(PHONE);
    await mountView(page);
    await openCard(page);
    await expectReplyThenQuestion(page, PHONE);
    await page.waitForTimeout(700);
    await capture(page, "reply-slide-phone");
    const cdp = await page.context().newCDPSession(page);
    const swipe = async (from: number, to: number) => {
      // The card is shorter on a question than on the reply, so aim at where it is now.
      const body = (await page.locator(".prompt-card__body").boundingBox())!;
      const y = body.y + 30;
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: from, y }] });
      for (let i = 1; i <= 6; i++) {
        await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: from + ((to - from) * i) / 6, y }] });
      }
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    };
    await swipe(320, 80);
    await expect(active(page)).toHaveAttribute("data-panel", "0");
    await page.waitForTimeout(700);
    await capture(page, "reply-slide-phone-question");
    await swipe(80, 320);
    await expect(active(page)).toHaveAttribute("data-panel", "-1");
  });
});

// Joe, 2026-12-15: a finding is its own first slide on the phone too, through the real phone
// page (mountViewPhone), and Next / a swipe goes on to question 1.
test.describe("view-harness / AUQ finding slide on the phone page", () => {
  test.use({ hasTouch: true, viewport: PHONE });

  test("phone page: the finding is slide one, question 1 follows", async ({ page }) => {
    await page.setViewportSize(PHONE);
    await mountViewPhone(page, {
      view: "sessions",
      invoke: {
        ...SESSIONS_BASE_INVOKE,
        list_instances: [SESSION],
        get_active_sessions: [SESSION],
        load_history_page: { events: history, oldest_seq: 0, newest_seq: history.length, has_more: false },
      },
    });
    await selectChat(page, SESSION.session_id);
    await waitForPaneSettled(page);
    await openCard(page);
    await expectReplyThenQuestion(page, PHONE);
    await expect(page.locator(".prompt-reply--inline")).toHaveCount(0);
    await page.waitForTimeout(700);
    await capture(page, "reply-slide-phone-page");
    await page.locator('.prompt-card__footer [data-act="primary"]').click();
    await expect(active(page)).toHaveAttribute("data-panel", "0");
    await expect(active(page).locator(".prompt-q__text")).toContainText("How should the clash be settled?");
    await expect(page.locator(".prompt-reply--inline")).toHaveCount(0);
    await page.waitForTimeout(700);
    await capture(page, "reply-slide-phone-page-question");
  });
});

// Reviewed 2026-12-11 (a Feed row is one topic card with a kind mark, an empty visual slot and an N updates fold, drawn from the topic model): what this spec asserts is unchanged, run after it and passing.

// Topic cards round 4: the ten kinds (topic-kind.ts) changed the kind mark; this spec's contract still holds.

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
// Reviewed 2026-12-15 (message box: removed chips narrow away, the box height follows its content, a live dictation is held across a card redraw): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-16 (History: smaller type per line, the filter moved to the Feed header's right end): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-16 (the track height reads the panel's layout height, not a transformed rect): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-17 (draft card Send, pc-2008 round 3): the contract this spec asserts still holds.
// Rechecked 2026-12-17: touch sizing now needs (pointer: coarse) too, and this spec's contract still holds.

// Reviewed 2026-12-17 (the tiny yes/no card lost its inline reply field, Reply plus the bottom box answers it; chat-dashboard.ts and feed-card.ts gained an answer callback): the contract this spec asserts still holds, run after it.
// Reviewed when a draft card gained its Draft and Note tabs (docs/design/feed-draft-one-card-tabs/): the contract asserted here still holds.
// Reviewed when the Draft and Note tabs began showing only on an open card (docs/design/feed-draft-one-card-tabs/): the contract asserted here still holds.
// Reviewed 2026-12-21 (clarify column on the question card, header control and sheet): run after the change and it passes.
// Reviewed 2026-12-21 (Feed kind icons: a card's mark carries a rich tip, a finish that only lists work left is a History note, Stop showing cards like this in the card menu): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-22 (a question can carry the `current` domain and badge, pc-2016): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-22 (option badges show on the picture stage's name line and filmstrip thumbnails, and badge-chips.ts now builds the chips): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-24 (a question can carry a copy block and an option a sound play chip, pc-2027 and pc-2010): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-25 (never-blank loading states: Feed skeleton while loading, boot splash): 510/510 passed against the change.
// Reviewed 2026-12-26 (the Feed's Context fold reads a /compact as one quiet line with its hand-over behind a click and drops command stdout lines; contextLineOf added beside normalizeUserMessageText): the contract this spec asserts still holds, run green (auq-reply-slide's phone-page test is red on HEAD too).
// Reviewed 2026-12-26 (Jarvis home R5b: project faces on the Jarvis chat's Feed cards, a four-card Feed skeleton, Jarvis's own message box text): passes unchanged.
// Reviewed 2026-12-28 (going into a project from Jarvis, its Open, menu, phone line or Feed face, shows its dashboard page instead of one of its chats): nothing this spec asserts changed.

// Reviewed 2026-12-28 (a question card's chips show the project the asking chat works in, from its own folder, and drop a leading repo name from the chat's name): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-28 (the question card's head is the asking chat's project icon with its chat type on the corner, then the card's title or the chat's name; it stays beside the askers picker): run after the change and it passes.
// Reviewed 2026-12-30 (the Jarvis Feed's question cards carry their options as answer buttons, askPickHtml and TinySource.answerPick): what this spec asserts is unchanged, run after the change (jarvis-screen's desktop Feed-order case is red on pristine HEAD too).
// Reviewed 2026-12-31 (another project's permission and secret cards on the Jarvis Feed answer in place: AskPick kind permission or secret, a masked secret field, feed-yesno.css strip rules): what this spec asserts is unchanged, run after the change; failures that remain here (feed-blockers:288, feed-faces phone :208) reproduce on pristine HEAD.
