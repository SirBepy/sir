// Reviewed 2026-12-21 (a question card with no page tile gets an Open preview button in its header when the chat has a page): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-17 (the fullscreen view re-reads its local pictures on open and exit, retries a refused read, and has a Reload button in the top bar): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-10 (a question card draws a linked page only from that question's own preview_slug, never a card-wide guess, and the reply slide draws none): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-09 (a short plain reply sits above question 1 instead of being a slide): this spec's cards carry no reply, what it asserts is unchanged, and it passes.
// Reviewed 2026-12-07 (a question card can carry the chat's reply as a first slide, and the Feed keeps it dismissed): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-04: a card header's asker is now the chat name alone, with the chat card on hover (from-hover.ts); nothing this spec asserts changed, and it passes (run of every dependent spec).
// Reviewed 2026-12-03 (shared message field: every box is one component, Send only sends, attachments sit inside the field): run after the change and it passes.
// Reviewed 2026-12-02 (merged Plan card): a main chat's finished features are the Plan card's Done tab and an answered question can be corrected; what this spec asserts is unchanged and it passes.
// asserts: src/views/sessions/permission-modal/question-ui-render.ts, src/views/sessions/permission-modal/question-ui-layout.ts
import { test, expect, type Page } from "@playwright/test";
import { mountView, SESSIONS_BASE_INVOKE, sessionInstance, waitForPaneSettled, openChat } from "./harness";

// Joe, 2026-11-19: clicking an answer in a question card scrolled him to the
// top. A pick rebuilds the card's innerHTML (and refocuses the picked option),
// so every scroller the pick does not mean to move must come out where it went
// in: the chat transcript or dashboard body behind the card, and the card's own
// scrolling body. A pick that pages to the next question is the one deliberate
// exception for the card body: the new question starts at its top. Measured on
// the desktop composer-mode card in both chat views and on the phone width.

const SESSION = sessionInstance();

const LONG_OPTIONS = Array.from({ length: 14 }, (_, i) => ({
  label: `Option ${i + 1}`,
  description: "A fairly long description line that pads each option out so the card body has to scroll on a short card.",
}));

// A multi-select pick stays on its question; a single-select pick on a card with a
// second question pages to it.
const STAYS = [{ question: "Which features?", header: "Features", multiSelect: true, options: LONG_OPTIONS }];
const ADVANCES = [
  { question: "Which of these many options fits best?", header: "Approach", options: LONG_OPTIONS },
  { question: "Which features?", header: "Features", multiSelect: true, options: LONG_OPTIONS },
];

type ChatView = "messages" | "dashboard";

async function mountSession(page: Page, size: { width: number; height: number }, chatView: ChatView): Promise<void> {
  await page.setViewportSize(size);
  await mountView(page, {
    view: "sessions",
    chatView,
    invoke: {
      ...SESSIONS_BASE_INVOKE,
      list_instances: [SESSION],
      get_active_sessions: [SESSION],
      load_history_page: { events: [], oldest_seq: 0, newest_seq: 0, has_more: false },
    },
  });
  await openChat(page, "s1");
  await page.locator("#session-pane .session-composer").waitFor();
  await waitForPaneSettled(page);
}

const scrollerSel = (chatView: ChatView): string => (chatView === "dashboard" ? ".cdash-body" : ".session-messages");

/** Gives the scroller behind the card something to scroll, then opens the card. */
async function openCard(page: Page, chatView: ChatView, questions: unknown[]): Promise<void> {
  await page.evaluate((sel) => {
    const el = document.querySelector<HTMLElement>(`#session-pane ${sel}`)!;
    const filler = document.createElement("div");
    filler.style.cssText = "height:4000px;flex:none";
    el.appendChild(filler);
  }, scrollerSel(chatView));
  await page.evaluate(async (q) => {
    const qm = await import("/views/sessions/permission-modal/index.ts");
    qm.handleQuestionRequested({ id: "q-1", session_id: "s1", questions: q as never });
  }, questions);
  await page.locator(".prompt-card").waitFor();
  await page.waitForTimeout(500);
}

interface Scrolls { chat: number; body: number }

async function readScrolls(page: Page, chatView: ChatView): Promise<Scrolls> {
  return page.evaluate((sel) => ({
    chat: document.querySelector<HTMLElement>(`#session-pane ${sel}`)!.scrollTop,
    body: document.querySelector<HTMLElement>(".prompt-card__body")!.scrollTop,
  }), scrollerSel(chatView));
}

async function scrollAll(page: Page, chatView: ChatView): Promise<Scrolls> {
  await page.evaluate((sel) => {
    document.querySelector<HTMLElement>(`#session-pane ${sel}`)!.scrollTop = 1500;
    document.querySelector<HTMLElement>(".prompt-card__body")!.scrollTop = 90;
  }, scrollerSel(chatView));
  const before = await readScrolls(page, chatView);
  // A scroller that cannot scroll would make every assert below vacuous.
  expect(before.chat).toBeGreaterThan(0);
  expect(before.body).toBeGreaterThan(0);
  return before;
}

const SURFACES: Array<{ name: string; size: { width: number; height: number }; view: ChatView }> = [
  { name: "desktop, Messages view", size: { width: 1280, height: 640 }, view: "messages" },
  { name: "desktop, Dashboard view", size: { width: 1280, height: 640 }, view: "dashboard" },
  { name: "phone width, Messages view", size: { width: 390, height: 700 }, view: "messages" },
];

for (const s of SURFACES) {
  test.describe(`view-harness / question card pick keeps scroll (${s.name})`, () => {
    test("a pick that stays on its question leaves the chat and the card body where they were", async ({ page }) => {
      await mountSession(page, s.size, s.view);
      await openCard(page, s.view, STAYS);
      const before = await scrollAll(page, s.view);

      await page.locator('.prompt-panel[data-panel="0"] .prompt-q__opts label').nth(4).click();
      await page.waitForTimeout(500);
      expect(await readScrolls(page, s.view)).toEqual(before);
    });

    test("a pick on a question reached with a pager dot keeps the card body scroll", async ({ page }) => {
      await mountSession(page, s.size, s.view);
      await openCard(page, s.view, ADVANCES);
      // Paging with a dot moves the track without rebuilding the card.
      await page.locator('.prompt-seg[data-seg="1"]').click();
      await page.waitForTimeout(500);
      const before = await scrollAll(page, s.view);

      await page.locator('.prompt-panel[data-panel="1"] .prompt-q__opts label').nth(4).click();
      await page.waitForTimeout(500);
      expect(await readScrolls(page, s.view)).toEqual(before);
    });

    test("a pick that pages to the next question leaves the chat alone and starts that question at its top", async ({ page }) => {
      await mountSession(page, s.size, s.view);
      await openCard(page, s.view, ADVANCES);
      const before = await scrollAll(page, s.view);

      await page.locator('.prompt-panel[data-panel="0"] .prompt-q__opts label').nth(4).click();
      await page.waitForTimeout(500);
      expect(await readScrolls(page, s.view)).toEqual({ chat: before.chat, body: 0 });
    });
  });
}
// Reviewed 2026-12-15 (message box: removed chips narrow away, the box height follows its content, a live dictation is held across a card redraw): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-16 (the track height reads the panel's layout height, not a transformed rect): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-21 (clarify column on the question card, header control and sheet): run after the change and it passes.
// Reviewed 2026-12-24 (a question can carry a copy block and an option a sound play chip, pc-2027 and pc-2010): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-26 (phone idle reads: one pending-prompt read, phone read marks once a minute, nothing while hidden): what this spec asserts is unchanged, run after it.
// Reviewed 2026-12-28 (the question card's head is the asking chat's project icon with its chat type on the corner, then the card's title or the chat's name; it stays beside the askers picker): run after the change and it passes.
