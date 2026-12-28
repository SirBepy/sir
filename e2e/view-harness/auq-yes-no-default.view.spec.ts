// asserts: src/views/sessions/permission-modal/question-state.ts, src/views/sessions/permission-modal/question-ui-templates.ts
import { test, expect, type Page } from "@playwright/test";
import { capture, mountView, mountViewPhone, SESSIONS_BASE_INVOKE, sessionInstance, waitForPaneSettled, openChat as selectChat } from "./harness";

// Joe, 2026-12-21 (sc-52132): "Post the approved draft as the description of sc-52132 (no comment)?" drew only a
// "Type your own answer..." box. The asker sent the question with no `options` and no `kind`, which is the shape
// the daemon stores and every older card carries too. A question that ends in "?" and names no options is a
// yes/no, so the card shows Yes and No above the typed box; one that does not end in "?" stays a bare text box.

const SESSION = sessionInstance();
// The stored shape of that card, verbatim: no options, no kind, no domain.
const OLD_STORED = [{
  question: "Post the approved draft as the description of sc-52132 (no comment)?\n\nsc-52132 has no description today. Claude would put the approved QA test text there instead of as a comment.",
}];
const NOT_A_QUESTION = [{ question: "Describe the look you want, in your own words." }];

const invoke = {
  ...SESSIONS_BASE_INVOKE,
  list_instances: [SESSION],
  get_active_sessions: [SESSION],
  load_history_page: { events: [], oldest_seq: 0, newest_seq: 0, has_more: false },
};

async function ask(page: Page, questions: unknown): Promise<void> {
  await page.evaluate(async (q) => {
    const qm = await import("/views/sessions/permission-modal/index.ts");
    qm.handleQuestionRequested({ id: "q-1", session_id: "s1", questions: q as never });
  }, questions);
  await page.locator(".prompt-card").waitFor();
  await page.waitForTimeout(600);
}

async function openChat(page: Page, phone: boolean): Promise<void> {
  if (phone) await selectChat(page, SESSION.session_id);
  else await selectChat(page, "s1");
  await page.locator("#session-pane .session-composer").waitFor();
  await waitForPaneSettled(page);
}

test("desktop: a stored question with no options and a final ? shows Yes and No above the typed box", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 760 });
  await mountView(page, { view: "sessions", chatView: "dashboard", invoke });
  await openChat(page, false);
  await ask(page, OLD_STORED);

  const labels = page.locator(".prompt-panel.is-active .prompt-opt__label");
  await expect(labels).toHaveText(["Yes", "No"]);
  await expect(page.locator(".prompt-card .prompt-q__other-input")).toBeVisible();
  await capture(page.locator(".prompt-card"), "auq-yes-no-default-desktop-after");

  await page.locator(".prompt-panel.is-active .prompt-opt", { hasText: "Yes" }).click();
  await expect(page.locator(".prompt-panel.is-active .prompt-opt.is-selected .prompt-opt__label")).toHaveText("Yes");
});

test("desktop: a text with no question mark stays a bare text box", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 760 });
  await mountView(page, { view: "sessions", chatView: "dashboard", invoke });
  await openChat(page, false);
  await ask(page, NOT_A_QUESTION);
  await expect(page.locator(".prompt-panel.is-active .prompt-opt")).toHaveCount(0);
  await expect(page.locator(".prompt-card .prompt-q__other-input")).toBeVisible();
});

test("desktop: options the asker did send are never replaced", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 760 });
  await mountView(page, { view: "sessions", chatView: "dashboard", invoke });
  await openChat(page, false);
  await ask(page, [{ question: "Which one?", options: [{ label: "Alpha" }, { label: "Beta" }] }]);
  await expect(page.locator(".prompt-panel.is-active .prompt-opt__label")).toHaveText(["Alpha", "Beta"]);
});

test.describe("phone 360px", () => {
  test.use({ hasTouch: true, viewport: { width: 360, height: 760 } });

  test("the stored question shows Yes and No and a real touch on No picks it", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 760 });
    await mountViewPhone(page, { view: "sessions", invoke });
    await openChat(page, true);
    await ask(page, OLD_STORED);

    const labels = page.locator(".prompt-panel.is-active .prompt-opt__label");
    await expect(labels).toHaveText(["Yes", "No"]);
    await page.waitForTimeout(500);
    await capture(page, "auq-yes-no-default-phone-after");

    const row = page.locator(".prompt-panel.is-active .prompt-opt", { hasText: "No" });
    const box = (await row.boundingBox())!;
    const cdp = await page.context().newCDPSession(page);
    const point = { x: box.x + box.width / 2, y: box.y + box.height / 2, id: 1 };
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect(page.locator(".prompt-panel.is-active .prompt-opt.is-selected .prompt-opt__label")).toHaveText("No");
  });
});
// Reviewed 2026-12-21 (clarify column on the question card, header control and sheet): run after the change and it passes.
// Reviewed 2026-12-22 (a question can carry the `current` domain and badge, pc-2016): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-22 (option badges show on the picture stage's name line and filmstrip thumbnails, and badge-chips.ts now builds the chips): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-24 (a question can carry a copy block and an option a sound play chip, pc-2027 and pc-2010): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-26 (phone idle reads: one pending-prompt read, phone read marks once a minute, nothing while hidden): what this spec asserts is unchanged, run after it.

// Reviewed 2026-12-28 (a question card's chips show the project the asking chat works in, from its own folder, and drop a leading repo name from the chat's name): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-28 (the question card's head is the asking chat's project icon with its chat type on the corner, then the card's title or the chat's name; it stays beside the askers picker): run after the change and it passes.
