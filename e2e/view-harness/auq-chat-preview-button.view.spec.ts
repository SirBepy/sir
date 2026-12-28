// asserts: src/views/sessions/permission-modal/chat-preview-button.ts, src/views/sessions/permission-modal/question-ui-render.ts
import { test, expect, type Page } from "@playwright/test";
import { capture, mountView, mountViewPhone, SESSIONS_BASE_INVOKE, sessionInstance, waitForPaneSettled, openChat } from "./harness";

// Joe, 2026-12-21: a card that says "Plan is in the preview" showed no way to open it. A question draws its
// page tile only when the asker names preview_slug on it, so this card (it named none) had nothing. The
// header now carries one quiet Open preview button whenever the asker's chat has a page and no question
// carries its own tile; it opens the chat's panel and the card stays up.

const SESSION = sessionInstance();
const PAGE = { id: "pv1", slug: "upgrade-plan", title: "Upgrade plan", version: 1, session_id: "s1" };
const QUESTIONS = [{
  question: "Plan is in the preview: 7 steps, lock-only batch first.\n\nShould Claude queue steps 1 to 6 as upgrade jobs and leave Riverpod 3 parked?",
  header: "Plan",
  domain: "arch",
  options: [
    { label: "Queue steps 1-6, park Riverpod", description: "Step 1 first.", badges: ["recommended", "long_term"] },
    { label: "Queue only step 1 (lock-only)", description: "Smallest, no code change.", badges: ["short_term"] },
    { label: "Change something", description: "Say what in the reply." },
  ],
}];

const invoke = (previews: unknown[]) => ({
  ...SESSIONS_BASE_INVOKE,
  list_instances: [SESSION],
  get_active_sessions: [SESSION],
  list_previews: previews,
  load_history_page: { events: [], oldest_seq: 0, newest_seq: 0, has_more: false },
});

async function listenForOpen(page: Page): Promise<void> {
  await page.evaluate(() => {
    (window as unknown as { __opened: unknown[] }).__opened = [];
    window.addEventListener("cc-preview-open", (e) => (window as unknown as { __opened: unknown[] }).__opened.push((e as CustomEvent).detail));
  });
}

async function ask(page: Page): Promise<void> {
  await page.evaluate(async (q) => {
    const qm = await import("/views/sessions/permission-modal/index.ts");
    qm.handleQuestionRequested({ id: "q-1", session_id: "s1", questions: q as never });
  }, QUESTIONS);
  await page.locator(".prompt-card").waitFor();
  await page.waitForTimeout(600);
}

test("desktop: a chat with a page shows Open preview in the card header; a chat with none shows no button", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 760 });
  await mountView(page, { view: "sessions", chatView: "dashboard", invoke: invoke([PAGE]) });
  await openChat(page, "s1");
  await page.locator("#session-pane .session-composer").waitFor();
  await waitForPaneSettled(page);
  await listenForOpen(page);
  await ask(page);

  const btn = page.locator(".prompt-card__header [data-act='open-chat-preview']");
  await expect(btn).toBeVisible();
  await expect(btn).toHaveAttribute("aria-label", "Open preview");
  await capture(page.locator(".prompt-card"), "auq-chat-preview-button-desktop-after");

  await btn.click();
  expect(await page.evaluate(() => (window as unknown as { __opened: unknown[] }).__opened)).toEqual([{ slug: "", background: false }]);
  // The click opens the panel beside the card; it never minimizes or answers it.
  await expect(page.locator(".prompt-card")).toBeVisible();
});

test("desktop: no page in the chat, no button (the card as it was)", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 760 });
  await mountView(page, { view: "sessions", chatView: "dashboard", invoke: invoke([]) });
  await openChat(page, "s1");
  await page.locator("#session-pane .session-composer").waitFor();
  await waitForPaneSettled(page);
  await ask(page);
  await expect(page.locator("[data-act='open-chat-preview']")).toHaveCount(0);
  await capture(page.locator(".prompt-card"), "auq-chat-preview-button-desktop-before");
});

test.describe("phone 360px", () => {
  test.use({ hasTouch: true, viewport: { width: 360, height: 760 } });

  test("the header button is on the fullscreen page and a real touch on it opens the panel", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 760 });
    await mountViewPhone(page, { view: "sessions", invoke: invoke([PAGE]) });
    await openChat(page, SESSION.session_id);
    await waitForPaneSettled(page);
    await listenForOpen(page);
    await page.evaluate(async (q) => {
      const mod = await import("/views/sessions/permission-modal/question-ui.ts");
      mod.renderQuestionUI({
        questions: q as never, sessionId: "s1",
        submitLabel: "Submit", submitIcon: "ph-paper-plane-right", cancelLabel: "Skip",
        onSubmit: () => {}, onCancel: () => {},
      });
    }, QUESTIONS);
    await page.locator(".prompt-card").waitFor();
    const btn = page.locator(".prompt-card__header [data-act='open-chat-preview']");
    await expect(btn).toBeVisible();
    await page.waitForTimeout(500);
    await capture(page, "auq-chat-preview-button-phone-after");

    const box = (await btn.boundingBox())!;
    // Big enough to hit, and inside the viewport.
    expect(box.width).toBeGreaterThanOrEqual(28);
    expect(box.x + box.width).toBeLessThanOrEqual(360);
    const cdp = await page.context().newCDPSession(page);
    const point = { x: box.x + box.width / 2, y: box.y + box.height / 2, id: 1 };
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect.poll(() => page.evaluate(() => (window as unknown as { __opened: unknown[] }).__opened.length)).toBe(1);
    await expect(page.locator(".prompt-card")).toBeVisible();
  });
});
// Reviewed 2026-12-21 (clarify column on the question card, header control and sheet): run after the change and it passes.
// Reviewed 2026-12-24 (a question can carry a copy block and an option a sound play chip, pc-2027 and pc-2010): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-26 (phone idle reads: one pending-prompt read, phone read marks once a minute, nothing while hidden): what this spec asserts is unchanged, run after it.
// Reviewed 2026-12-28 (the question card's head is the asking chat's project icon with its chat type on the corner, then the card's title or the chat's name; it stays beside the askers picker): run after the change and it passes.
