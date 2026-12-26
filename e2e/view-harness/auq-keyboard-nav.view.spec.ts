// Reviewed 2026-12-10 (the card's arrows work with no text field focused, and while the chat composer or the answer box is empty; the pager's Back and Next tooltips name the arrow keys): the existing tests are unchanged and pass, five new ones cover the focus rules.
// Reviewed 2026-12-10 (a question card draws a linked page only from that question's own preview_slug, never a card-wide guess, and the reply slide draws none): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-10 (the question card's Next arrow, footer Next and fullscreen Next work on an unanswered question; only the last position stops them): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-09 (a short plain reply sits above question 1 instead of being a slide): this spec's cards carry no reply, what it asserts is unchanged, and it passes.
// Reviewed 2026-12-08 (new card top: type and name left, number right, progress line, pictures first): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-07 (a question card can carry the chat's reply as a first slide, and the Feed keeps it dismissed): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-11-15: the question card gained an `ordered` question type (tap options in sequence to number them); nothing this spec asserts changed, and it passes (full run of the dependent specs).
// Reviewed 2026-11-11: the Undo hold on sends and card answers is gone (a send or answer goes out at once); nothing this spec asserts depends on it, and it passes.
// Reviewed 2026-11-10 (stale question cards): the answer card announces itself so the dashboard leaves the question open by the message box out of Waiting on you, Skip settles its transcript card in place, a reopen swaps to the daemon prompt only when it asks the same, and Skip marks naming an old daemon id fall back to time matching; nothing this spec asserts changed, and it passes.
// Reviewed 2026-11-10: the question card pads the scroller cardPaddedScroller picks (this pane's transcript as before, or the chat dashboard's body while it shows), active-session.ts detaches the chat dashboard on dismount, and a read-only session keeps Messages; nothing this spec asserts changed, and it passes.
// Reviewed 2026-10-29: question cards now re-expand from their collapsed bar on re-open/re-announce, a parked question is shown only while the daemon still lists it, and an already-answered one is dropped (answered-gate.ts) - this spec's contract is unchanged and it passes.
// Reviewed 2026-10-22: the phone question card became a fullscreen page (header back arrow + "Question" label and an answer-box send arrow, all hidden on desktop; back collapses the card to its bar instead of falling through) - this spec's contract is unchanged and it passes.
// Reviewed 2026-10-08: question-ui.ts's confirmQuestionRendered now also threads the prompt's sessionId to confirm_question_rendered (multi-machine prompt routing, docs/multi-machine.md) - additive, no UI-behavior change for this spec's contract.
import { test, expect } from "@playwright/test";
import { mountView } from "./harness";

// Keyboard answering for the AUQ card (question-keyboard.ts): Tab from a text
// box enters the options, Up/Down move, Space toggles without advancing,
// Enter mirrors the Next/Submit button (picking the highlighted option first
// on an unanswered single-select), Left/Right page freely (Alt+Left/Right from
// any text box too), and typing a letter on an option lands it in the answer box.

declare global {
  interface Window {
    // Must stay identical to auq-flow.view.spec.ts's declaration (TS2717).
    __auqResult?: { submitted?: Record<string, string | string[]>; cancelled?: boolean; extra?: string };
  }
}

async function openCard(page: import("@playwright/test").Page): Promise<void> {
  await page.evaluate(async () => {
    const mod = await import("/views/sessions/permission-modal/question-ui.ts");
    window.__auqResult = {};
    mod.renderQuestionUI({
      questions: [
        { question: "Which approach?", header: "Approach", options: [{ label: "A" }, { label: "B" }, { label: "C" }] },
        { question: "Which features?", header: "Features", multiSelect: true, options: [{ label: "X" }, { label: "Y" }] },
      ],
      submitLabel: "Submit",
      submitIcon: "ph-paper-plane-right",
      cancelLabel: "Skip",
      onSubmit: (answers) => { window.__auqResult!.submitted = answers; },
      onCancel: () => { window.__auqResult!.cancelled = true; },
    });
  });
}

const focusedLabel = (page: import("@playwright/test").Page) =>
  page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.label ?? null);
const activeTab = (page: import("@playwright/test").Page) =>
  page.evaluate(() => Number(document.querySelector<HTMLElement>(".prompt-panel.is-active")?.dataset.panel));
const focusedIsAnswerField = (page: import("@playwright/test").Page) =>
  page.evaluate(() => document.activeElement?.matches(".prompt-card__answer-bar textarea") ?? false);

test.describe("view-harness / AUQ keyboard navigation", () => {
  test("Tab, arrows, Space and Enter answer the whole card", async ({ page }) => {
    await mountView(page);
    await openCard(page);
    const card = page.locator(".prompt-card");
    await expect(card).toBeVisible();

    await card.locator(".prompt-card__answer-bar textarea").focus();
    await page.keyboard.press("Tab");
    expect(await focusedLabel(page)).toBe("A");

    await page.keyboard.press("ArrowDown");
    expect(await focusedLabel(page)).toBe("B");

    // Space picks without advancing, and focus survives the re-render.
    await page.keyboard.press(" ");
    await expect(card.locator('.prompt-panel.is-active input[data-label="B"]')).toBeChecked();
    expect(await activeTab(page)).toBe(0);
    expect(await focusedLabel(page)).toBe("B");

    // Enter = Next, focus follows into the next question's options.
    await page.keyboard.press("Enter");
    await expect.poll(() => activeTab(page)).toBe(1);
    expect(await focusedLabel(page)).toBe("X");

    await page.keyboard.press(" ");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press(" ");
    await expect(card.locator('.prompt-panel.is-active input[data-label="X"]')).toBeChecked();
    await expect(card.locator('.prompt-panel.is-active input[data-label="Y"]')).toBeChecked();

    // Enter to review lands on Submit, so the next Enter sends.
    await page.keyboard.press("Enter");
    await expect.poll(() => activeTab(page)).toBe(2);
    expect(await page.evaluate(() => document.activeElement?.getAttribute("data-act"))).toBe("primary");
    await page.keyboard.press("Enter");

    const result = await page.evaluate(() => window.__auqResult?.submitted);
    expect(result).toEqual({ "Which approach?": "B", "Which features?": ["X", "Y"] });
  });

  test("Enter on an unanswered single-select picks the highlighted option", async ({ page }) => {
    await mountView(page);
    await openCard(page);
    const card = page.locator(".prompt-card");
    await card.locator(".prompt-card__answer-bar textarea").focus();
    await page.keyboard.press("Tab");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");

    await expect.poll(() => activeTab(page)).toBe(1);
    await expect(card.locator('.prompt-panel[data-panel="0"] input[data-label="C"]')).toBeChecked();
  });

  test("Left/Right page freely, even past unanswered questions and out of review", async ({ page }) => {
    await mountView(page);
    await openCard(page);
    const card = page.locator(".prompt-card");
    await card.locator(".prompt-card__answer-bar textarea").focus();
    await page.keyboard.press("Tab");

    await page.keyboard.press("ArrowRight");
    await expect.poll(() => activeTab(page)).toBe(1);
    expect(await focusedLabel(page)).toBe("X");

    await page.keyboard.press("ArrowRight");
    await expect.poll(() => activeTab(page)).toBe(2);
    expect(await page.evaluate(() => document.activeElement?.getAttribute("data-act"))).toBe("primary");

    await page.keyboard.press("ArrowRight");
    expect(await activeTab(page)).toBe(2);

    await page.keyboard.press("ArrowLeft");
    await expect.poll(() => activeTab(page)).toBe(1);
    await page.keyboard.press("ArrowLeft");
    await expect.poll(() => activeTab(page)).toBe(0);
    expect(await focusedLabel(page)).toBe("A");
    await expect(card.locator('.prompt-panel[data-panel="0"] input:checked')).toHaveCount(0);
  });

  test("Alt+Left/Right page from the answer box, where plain arrows move the caret", async ({ page }) => {
    await mountView(page);
    await openCard(page);
    const card = page.locator(".prompt-card");
    const field = card.locator(".prompt-card__answer-bar textarea");
    await field.fill("note");
    await field.focus();

    await page.keyboard.press("Alt+ArrowRight");
    await expect.poll(() => activeTab(page)).toBe(1);
    await page.keyboard.press("Alt+ArrowRight");
    await expect.poll(() => activeTab(page)).toBe(2);
    await page.keyboard.press("Alt+ArrowRight");
    expect(await activeTab(page)).toBe(2);

    await page.keyboard.press("Alt+ArrowLeft");
    await expect.poll(() => activeTab(page)).toBe(1);
    await page.keyboard.press("Alt+ArrowLeft");
    await expect.poll(() => activeTab(page)).toBe(0);
    await page.keyboard.press("Alt+ArrowLeft");
    expect(await activeTab(page)).toBe(0);
  });

  test("arrows do nothing while the card is minimized", async ({ page }) => {
    await mountView(page);
    await openCard(page);
    await page.locator('.prompt-card [data-act="minimize"]').click();
    await page.locator('.prompt-collapsed [data-act="restore"]').focus();
    await page.keyboard.press("ArrowRight");
    await page.locator('.prompt-collapsed [data-act="restore"]').click();
    expect(await activeTab(page)).toBe(0);
  });

  test("Down off the last option reaches the answer box, Up from its start returns", async ({ page }) => {
    await mountView(page);
    await openCard(page);
    const card = page.locator(".prompt-card");
    await card.locator(".prompt-card__answer-bar textarea").focus();
    await page.keyboard.press("Tab");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    expect(await focusedLabel(page)).toBe("C");

    await page.keyboard.press("ArrowDown");
    expect(await focusedIsAnswerField(page)).toBe(true);

    await page.keyboard.press("ArrowUp");
    expect(await focusedLabel(page)).toBe("C");
  });

  test("typing on the review step goes into its box", async ({ page }) => {
    await mountView(page);
    await page.evaluate(async () => {
      const mod = await import("/views/sessions/permission-modal/question-ui.ts");
      mod.renderQuestionUI({
        questions: [
          { question: "Which approach?", header: "Approach", options: [{ label: "A" }, { label: "B" }] },
          { question: "Which features?", header: "Features", options: [{ label: "X" }, { label: "Y" }] },
        ],
        submitLabel: "Submit",
        submitIcon: "ph-paper-plane-right",
        cancelLabel: "Skip",
        supportsExtras: true,
        onSubmit: () => {},
        onCancel: () => {},
      });
    });
    const card = page.locator(".prompt-card");
    await card.locator(".prompt-card__answer-bar textarea").focus();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await expect.poll(() => activeTab(page)).toBe(1);
    await page.keyboard.press("Enter");
    await expect.poll(() => activeTab(page)).toBe(2);
    await expect(card.locator(".prompt-card__answer-bar .composer-send")).toBeFocused();

    // composer-stray-input.ts owns type-anywhere: the card sits over a composer.
    await page.evaluate(async () => {
      const mod = await import("/shared/chat/composer-stray-input.ts");
      const box = document.createElement("textarea");
      box.id = "fake-composer";
      document.body.appendChild(box);
      new mod.ComposerStrayInput({
        getTextarea: () => box,
        isDisabled: () => false,
        handlePaste: () => {},
      }).mount();
      (document.activeElement as HTMLElement | null)?.blur();
    });

    await page.keyboard.type("hello");
    const note = card.locator(".prompt-extra-input");
    await expect(note).toHaveValue("hello");
    await expect(page.locator("#fake-composer")).not.toHaveValue(/hello/);
  });

  test("Space on the review step's focused Submit still submits with the composer relay mounted", async ({ page }) => {
    await mountView(page);
    await page.evaluate(async () => {
      const mod = await import("/views/sessions/permission-modal/question-ui.ts");
      (window as unknown as { __submitted: number }).__submitted = 0;
      mod.renderQuestionUI({
        questions: [
          { question: "Which approach?", header: "Approach", options: [{ label: "A" }, { label: "B" }] },
          { question: "Which features?", header: "Features", options: [{ label: "X" }, { label: "Y" }] },
        ],
        submitLabel: "Submit",
        submitIcon: "ph-paper-plane-right",
        cancelLabel: "Skip",
        supportsExtras: true,
        onSubmit: () => { (window as unknown as { __submitted: number }).__submitted++; },
        onCancel: () => {},
      });
      const relay = await import("/shared/chat/composer-stray-input.ts");
      const box = document.createElement("textarea");
      box.id = "fake-composer";
      document.body.appendChild(box);
      new relay.ComposerStrayInput({ getTextarea: () => box, isDisabled: () => false, handlePaste: () => {} }).mount();
    });
    const card = page.locator(".prompt-card");
    await card.locator(".prompt-card__answer-bar textarea").focus();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await expect.poll(() => activeTab(page)).toBe(1);
    await page.keyboard.press("Enter");
    await expect.poll(() => activeTab(page)).toBe(2);
    await expect(card.locator(".prompt-card__answer-bar .composer-send")).toBeFocused();

    await page.keyboard.press(" ");
    await expect.poll(() => page.evaluate(() => (window as unknown as { __submitted: number }).__submitted)).toBe(1);
    await expect(page.locator("#fake-composer")).toHaveValue("");
  });

  test("with no text field focused the arrows work at once, no click on the card first", async ({ page }) => {
    await mountView(page);
    await openCard(page);
    const card = page.locator(".prompt-card");
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);

    // Up/Down step into the options first, then walk them.
    await page.keyboard.press("ArrowDown");
    expect(await focusedLabel(page)).toBe("A");
    await page.keyboard.press("ArrowDown");
    expect(await focusedLabel(page)).toBe("B");

    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press("ArrowRight");
    await expect.poll(() => activeTab(page)).toBe(1);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press("ArrowLeft");
    await expect.poll(() => activeTab(page)).toBe(0);

    // A click on the card's plain text leaves focus on the page, and the arrows still work.
    await card.locator(".prompt-panel.is-active .prompt-q__text").first().click();
    await page.keyboard.press("ArrowRight");
    await expect.poll(() => activeTab(page)).toBe(1);
  });

  test("Escape out of the answer box gives the arrows back", async ({ page }) => {
    await mountView(page);
    await openCard(page);
    const field = page.locator(".prompt-card .prompt-card__answer-bar textarea");
    await field.fill("note");
    await field.focus();
    await page.keyboard.press("ArrowRight");
    expect(await activeTab(page)).toBe(0);

    await page.keyboard.press("Escape");
    await page.keyboard.press("ArrowRight");
    await expect.poll(() => activeTab(page)).toBe(1);
  });

  test("an empty answer box lets Left/Right page, a typed character takes them back", async ({ page }) => {
    await mountView(page);
    await openCard(page);
    const field = page.locator(".prompt-card .prompt-card__answer-bar textarea");
    await field.focus();
    await page.keyboard.press("ArrowRight");
    await expect.poll(() => activeTab(page)).toBe(1);
    await page.keyboard.press("ArrowLeft");
    await expect.poll(() => activeTab(page)).toBe(0);

    await page.keyboard.type("ab");
    await field.focus();
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowRight");
    expect(await activeTab(page)).toBe(0);
    expect(await field.evaluate((el: HTMLTextAreaElement) => el.selectionStart)).toBe(2);
  });

  test("the chat composer: empty lets all four arrows through, any text keeps them", async ({ page }) => {
    await mountView(page);
    await openCard(page);
    await page.evaluate(() => {
      const wrap = document.createElement("div");
      wrap.className = "session-composer";
      const box = document.createElement("textarea");
      box.id = "fake-composer";
      wrap.appendChild(box);
      document.body.appendChild(wrap);
    });
    const box = page.locator("#fake-composer");

    await box.focus();
    await page.keyboard.press("ArrowRight");
    await expect.poll(() => activeTab(page)).toBe(1);
    await box.focus();
    await page.keyboard.press("ArrowLeft");
    await expect.poll(() => activeTab(page)).toBe(0);
    await box.focus();
    await page.keyboard.press("ArrowDown");
    expect(await focusedLabel(page)).toBe("A");

    // One typed character and the composer owns every arrow again.
    await box.focus();
    await page.keyboard.type("x");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowDown");
    expect(await activeTab(page)).toBe(0);
    expect(await page.evaluate(() => document.activeElement?.id)).toBe("fake-composer");
    await expect(box).toHaveValue("x");
  });

  test("another page field with focus keeps its arrows, even when empty", async ({ page }) => {
    await mountView(page);
    await openCard(page);
    await page.evaluate(() => {
      const other = document.createElement("input");
      other.id = "other-field";
      document.body.appendChild(other);
    });
    await page.locator("#other-field").focus();
    await page.keyboard.press("ArrowRight");
    expect(await activeTab(page)).toBe(0);
  });

  test("typing on an option writes into the answer box", async ({ page }) => {
    await mountView(page);
    await openCard(page);
    const card = page.locator(".prompt-card");
    const field = card.locator(".prompt-card__answer-bar textarea");
    await field.fill("Also ");
    await field.focus();
    await page.keyboard.press("Tab");
    expect(await focusedLabel(page)).toBe("A");

    await page.keyboard.type("hi");
    expect(await focusedIsAnswerField(page)).toBe(true);
    await expect(field).toHaveValue("Also hi");
  });
});
// Reviewed 2026-12-15 (message box: removed chips narrow away, the box height follows its content, a live dictation is held across a card redraw): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-26 (pc-2055: the composer relay leaves Space on any focused button, summary or [role=button]; the card's own exemptions are unchanged): run after it and passing.
