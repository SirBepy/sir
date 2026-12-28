// asserts: src/views/sessions/permission-modal/question-clarify.ts, src/views/sessions/permission-modal/question-ui-render.ts, src/views/sessions/permission-modal/question-submit.ts, src/views/sessions/permission-modal-clarify.css
import { test, expect, type Locator, type Page } from "@playwright/test";
import { capture, invokeCalls, mountView, mountViewPhone, SESSIONS_BASE_INVOKE, sessionInstance, waitForPaneSettled, openChat as selectChat } from "./harness";

// The clarify column on a question card (docs/design/question-clarify-chat, variant E): a header
// control opens a column beside the card (a sheet on a phone) where Joe asks the chat that asked;
// the card is reworded in place when that chat answers. Each state below is shot and compared with
// the agreed picture of the same name.

const SESSION = sessionInstance();
const OPTIONS = [
  { label: "Keep the shim", description: "Gemini stays on the shim; a native driver can still be built later.", badges: ["recommended", "short_term"] },
  { label: "Build the native driver", description: "Move Gemini to the native driver as Decided 3 said.", badges: ["long_term"] },
];
const QUESTION = [{
  question: "Slice 1 runs Gemini through a **shim**: a small mode of the app that talks Claude's protocol to the app and agy's protocol to Gemini.\n\nShould Gemini keep the shim for good instead of moving to the native driver?",
  header: "Architecture",
  options: OPTIONS,
}];
const REWORDED = [{
  question: "Gemini talks to the app through a small translator called a shim. Keep the translator, or build a direct connection instead?",
  header: "Architecture",
  options: OPTIONS,
}];

const THREAD = [{ from: "joe", text: "what is a shim, in plain words?" }];
const ANSWERED = [...THREAD, { from: "claude", text: "A **shim** is a small translator. The app only speaks Claude's format and Gemini speaks its own, so the shim sits between them and converts both ways." }];
const SENT = { ok: true, gone: false, thread: THREAD, message: "About your open question card q-1: what is a shim, in plain words?" };

const invoke = (clarify: unknown) => ({
  ...SESSIONS_BASE_INVOKE,
  list_instances: [SESSION],
  get_active_sessions: [SESSION],
  load_history_page: { events: [], oldest_seq: 0, newest_seq: 0, has_more: false },
  clarify_question: clarify,
  send_message: null,
});

async function openChat(page: Page, clarify: unknown): Promise<void> {
  await mountView(page, { view: "sessions", chatView: "dashboard", invoke: invoke(clarify) });
  await selectChat(page, "s1");
  await page.locator("#session-pane .session-composer").waitFor();
  await waitForPaneSettled(page);
}

async function ask(page: Page, id: string, questions: unknown, extra: Record<string, unknown> = {}): Promise<void> {
  await page.evaluate(async ({ id, questions, extra }) => {
    const qm = await import("/views/sessions/permission-modal/index.ts");
    qm.handleQuestionRequested({ id, session_id: "s1", questions: questions as never, ...extra });
  }, { id, questions, extra });
  await page.locator(".prompt-card").waitFor();
  await page.waitForTimeout(500);
}

async function typeAndSend(page: Page, text: string): Promise<void> {
  const ta = page.locator(".prompt-clarify .composer-textarea");
  await ta.fill(text);
  await page.locator(".prompt-clarify .composer-send").click();
}

const box = async (loc: Locator) => (await loc.boundingBox())!;

test.describe("desktop", () => {
  test.beforeEach(async ({ page }) => { await page.setViewportSize({ width: 1100, height: 760 }); });

  test("rest: the control sits left of Minimize and the column is shut", async ({ page }) => {
    await openChat(page, SENT);
    await ask(page, "q-1", QUESTION);
    const header = page.locator(".prompt-card__header");
    const control = header.locator('[data-act="clarify"]');
    const minimize = header.locator('[data-act="minimize"]');
    await expect(control).toBeVisible();
    expect((await box(control)).x + (await box(control)).width).toBeLessThanOrEqual((await box(minimize)).x);
    await expect(page.locator(".prompt-clarify")).toBeHidden();
    await capture(page.locator(".prompt-card"), "clarify-desktop-rest");
  });

  test("open: a 340px column on the card's right edge, the card narrowed beside it", async ({ page }) => {
    await openChat(page, { ok: true, gone: false, thread: ANSWERED });
    await ask(page, "q-1", QUESTION);
    await page.locator('[data-act="clarify"]').click();
    const col = page.locator(".prompt-clarify");
    await expect(col).toBeVisible();
    await expect(col.locator(".pcl-title")).toHaveText("Ask about this");
    await expect(col.locator(".pcl-msg--claude strong")).toHaveText("shim");
    await page.waitForTimeout(400);
    const card = await box(page.locator(".prompt-card"));
    const c = await box(col);
    expect(Math.abs(c.x + c.width - (card.x + card.width))).toBeLessThanOrEqual(2);
    expect(Math.abs(c.width - 340)).toBeLessThanOrEqual(1);
    expect(Math.abs(c.y - card.y)).toBeLessThanOrEqual(2);
    expect(Math.abs(c.height - card.height)).toBeLessThanOrEqual(3);
    // The card's own header and footer end where the column starts.
    for (const part of [".prompt-card__header", ".prompt-card__footer"]) {
      const b = await box(page.locator(part));
      expect(b.x + b.width).toBeLessThanOrEqual(c.x + 1);
    }
    // The card stays answerable beside it.
    await page.locator('.prompt-panel.is-active input[data-label="Keep the shim"]').check();
    await capture(page.locator(".prompt-card"), "clarify-desktop-open");
  });

  test("working: Joe's line goes to the asking chat as one message and the column says Claude is replying", async ({ page }) => {
    await openChat(page, SENT);
    await ask(page, "q-1", QUESTION);
    await page.locator('[data-act="clarify"]').click();
    await typeAndSend(page, "what is a shim, in plain words?");
    await expect(page.locator(".pcl-line--working")).toContainText("Claude is replying");
    await expect(page.locator(".pcl-msg--joe")).toHaveText("what is a shim, in plain words?");
    const calls = await invokeCalls(page);
    const sent = calls.filter((c) => c.cmd === "send_message");
    expect(sent).toHaveLength(1);
    expect(sent[0]?.args).toMatchObject({ sessionId: "s1", blocks: [{ type: "text", text: SENT.message }] });
    expect(calls.find((c) => c.cmd === "clarify_question" && (c.args as { text?: string }).text)?.args).toMatchObject({ id: "q-1", sessionId: "s1" });
    // Still readable and answerable while the reply is awaited.
    await page.locator('.prompt-panel.is-active input[data-label="Build the native driver"]').check();
    await capture(page.locator(".prompt-card"), "clarify-desktop-working");
  });

  test("updated: the reworded card takes the old one's place with the thread, and says it was reworded", async ({ page }) => {
    // The daemon's thread after the asker's reply: the look a reopened column makes reads it back.
    await openChat(page, { ...SENT, thread: ANSWERED });
    await ask(page, "q-1", QUESTION);
    await page.locator('[data-act="clarify"]').click();
    await typeAndSend(page, "what is a shim, in plain words?");
    await expect(page.locator(".pcl-line--working")).toBeVisible();
    // The daemon takes the old card down, then the asker's new one arrives carrying the thread.
    await page.evaluate(async () => {
      const qm = await import("/views/sessions/permission-modal/index.ts");
      qm.handlePromptResolved("q-1", true);
    });
    await ask(page, "q-2", REWORDED, { replaces: "q-1", clarify_thread: ANSWERED });
    await expect(page.locator(".prompt-card--clarify")).toHaveCount(1);
    await expect(page.locator(".prompt-card__body")).toContainText("small translator called a shim");
    await expect(page.locator(".pcl-msg")).toHaveCount(2);
    await expect(page.locator(".pcl-line--note")).toContainText("Claude reworded the question");
    await expect(page.locator(".pcl-line--working")).toHaveCount(0);
    await page.waitForTimeout(400);
    await capture(page.locator(".prompt-card"), "clarify-desktop-updated");
  });

  test("gone: the thread stays, the field is off and says the chat that asked has finished", async ({ page }) => {
    await openChat(page, { ok: true, gone: true, thread: ANSWERED });
    await ask(page, "q-1", QUESTION);
    await page.locator('[data-act="clarify"]').click();
    await expect(page.locator(".prompt-clarify .composer-textarea")).toHaveAttribute("placeholder", "The chat that asked has finished, so it cannot reply.");
    await expect(page.locator(".prompt-clarify .composer-textarea")).toBeDisabled();
    await expect(page.locator(".pcl-msg")).toHaveCount(2);
    // The card's own answer path is untouched.
    await page.locator('.prompt-panel.is-active input[data-label="Keep the shim"]').check();
    await expect(page.locator('.prompt-card__footer [data-act="primary"], .prompt-card__answer-bar .prompt-answer-send').first()).toBeVisible();
    expect((await invokeCalls(page)).filter((c) => c.cmd === "send_message")).toHaveLength(0);
    await capture(page.locator(".prompt-card"), "clarify-desktop-gone");
  });
});

test.describe("phone", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  async function mountPhone(page: Page, clarify: unknown): Promise<void> {
    await page.setViewportSize({ width: 390, height: 844 });
    // The phone's send is its own REST route, not an rpc.
    await page.route("**/api/sessions/*/send", (route) => route.fulfill({ json: {} }));
    await mountViewPhone(page, { view: "sessions", invoke: invoke(clarify) });
    await selectChat(page, SESSION.session_id);
    await waitForPaneSettled(page);
    await page.evaluate(async (q) => {
      const mod = await import("/views/sessions/permission-modal/question-ui.ts");
      mod.renderQuestionUI({
        id: "q-1", sessionId: "s1", questions: q as never,
        submitLabel: "Submit", submitIcon: "ph-paper-plane-right", cancelLabel: "Skip",
        onSubmit: () => {}, onCancel: () => {},
        clarify: { promptId: "q-1", sessionId: "s1", cwd: null, thread: [], reworded: false },
      });
    }, QUESTION);
    await page.locator(".prompt-card").waitFor();
    await page.waitForTimeout(500);
  }

  async function tap(page: Page, loc: Locator): Promise<void> {
    const b = await box(loc);
    const cdp = await page.context().newCDPSession(page);
    const point = { x: b.x + b.width / 2, y: b.y + b.height / 2, id: 1 };
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  }

  test("rest: the control is a 44px target left of Minimize", async ({ page }) => {
    await mountPhone(page, { ok: true, gone: false, thread: [] });
    const control = page.locator('.prompt-card__header [data-act="clarify"]');
    await expect(control).toBeVisible();
    const b = await box(control);
    expect(b.width).toBeGreaterThanOrEqual(44);
    expect(b.x + b.width).toBeLessThanOrEqual((await box(page.locator('.prompt-card__header [data-act="minimize"]'))).x);
    await capture(page, "clarify-phone-rest");
  });

  test("open by a real touch: a sheet of about 64 percent rises from the bottom, and a touch on its close shuts it", async ({ page }) => {
    await mountPhone(page, { ok: true, gone: false, thread: ANSWERED });
    await tap(page, page.locator('.prompt-card__header [data-act="clarify"]'));
    const sheet = page.locator(".prompt-clarify");
    await expect(sheet).toBeVisible();
    await expect(sheet.locator(".pcl-grab")).toBeVisible();
    await page.waitForTimeout(500);
    const card = await box(page.locator(".prompt-card"));
    const s = await box(sheet);
    expect(Math.abs(s.y + s.height - (card.y + card.height))).toBeLessThanOrEqual(2);
    expect(s.height / card.height).toBeGreaterThan(0.6);
    expect(s.height / card.height).toBeLessThan(0.68);
    expect(Math.abs(s.width - card.width)).toBeLessThanOrEqual(2);
    await capture(page, "clarify-phone-open");
    const close = await box(sheet.locator(".pcl-close"));
    expect(close.width).toBeGreaterThanOrEqual(44);
    await tap(page, sheet.locator(".pcl-close"));
    await expect(sheet).toBeHidden();
  });

  test("a line typed in the sheet and sent by a real touch reaches the asking chat", async ({ page }) => {
    await mountPhone(page, SENT);
    await tap(page, page.locator('.prompt-card__header [data-act="clarify"]'));
    await page.locator(".prompt-clarify .composer-textarea").fill("what is a shim, in plain words?");
    await tap(page, page.locator(".prompt-clarify .composer-send"));
    await expect(page.locator(".pcl-line--working")).toContainText("Claude is replying");
  });
});
// Reviewed 2026-12-24 (a question can carry a copy block and an option a sound play chip, pc-2027 and pc-2010): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-26 (phone idle reads: one pending-prompt read, phone read marks once a minute, nothing while hidden): what this spec asserts is unchanged, run after it.
// Reviewed 2026-12-28 (the question card's head is the asking chat's project icon with its chat type on the corner, then the card's title or the chat's name; it stays beside the askers picker): run after the change and it passes.
