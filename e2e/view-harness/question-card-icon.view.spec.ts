// Reviewed 2026-12-21 (a question card with no page tile gets an Open preview button in its header when the chat has a page): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-17 (the fullscreen view re-reads its local pictures on open and exit, retries a refused read, and has a Reload button in the top bar): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-10 (a question card draws a linked page only from that question's own preview_slug, never a card-wide guess, and the reply slide draws none): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-10 (the question card's Next arrow, footer Next and fullscreen Next work on an unanswered question; only the last position stops them): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-09 (a short plain reply sits above question 1 instead of being a slide): this spec's cards carry no reply, what it asserts is unchanged, and it passes.
// asserts: src/shared/question-icon.ts, src/views/sessions/permission-modal/question-ui-render.ts, src/views/sessions/permission-modal/permission-card.ts
// Reviewed 2026-12-07 (new card top): the corner icon is gone from the live card and from the replay; the transcript's question row keeps it.
// The stacked chat-bubble question mark marks a question row in the transcript. The
// card itself shows the question's type instead.
import { test, expect } from "@playwright/test";
import { mountView } from "./harness";

test("the live question card shows its type and no corner icon", async ({ page }) => {
  await mountView(page, { invoke: { list_slash_commands: [] } });
  await page.evaluate(async () => {
    const mod = await import("/views/sessions/permission-modal/question-ui.ts");
    mod.renderQuestionUI({
      questions: [{ question: "Which approach?", header: "Approach", options: [{ label: "A", description: "a" }, { label: "B", description: "b" }] }],
      submitLabel: "Submit",
      submitIcon: "ph-paper-plane-right",
      cancelLabel: "Skip",
      onSubmit: () => {},
      onCancel: () => {},
    });
  });
  await expect(page.locator(".prompt-card__header .prompt-who__type")).toHaveText("Question");
  await expect(page.locator(".prompt-card__header .q-icon")).toHaveCount(0);
});

test("the read-only replay card has the same top and the transcript summary icon is primary-coloured", async ({ page }) => {
  await mountView(page, { invoke: { list_slash_commands: [] } });
  await page.evaluate(async () => {
    const mod = await import("/views/sessions/permission-modal/permission-card.ts");
    mod.showQuestionReplay({
      kind: "question",
      input: { questions: [{ question: "Which approach?", header: "Approach", options: [{ label: "A", description: "a" }] }] },
    } as never);
  });
  await expect(page.locator(".prompt-card__header .prompt-who__type")).toHaveText("Question");
  await expect(page.locator(".prompt-card__header .q-icon")).toHaveCount(0);
  // The summary icon's colour comes from question-icon.css now that the old `.ph:first-child` rule is gone.
  const summary = page.locator(".question-card-summary > .q-icon");
  await expect(summary).toHaveCount(1);
  const [iconColor, primary] = await page.evaluate(() => {
    const probe = document.createElement("i");
    probe.style.color = "var(--color-primary)";
    document.body.appendChild(probe);
    const expected = getComputedStyle(probe).color;
    probe.remove();
    return [getComputedStyle(document.querySelector(".question-card-summary > .q-icon")!).color, expected];
  });
  expect(iconColor).toBe(primary);
});
// Reviewed 2026-12-15 (message box: removed chips narrow away, the box height follows its content, a live dictation is held across a card redraw): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-21 (clarify column on the question card, header control and sheet): run after the change and it passes.
// Reviewed 2026-12-24 (a question can carry a copy block and an option a sound play chip, pc-2027 and pc-2010): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-28 (the question card's head is the asking chat's project icon with its chat type on the corner, then the card's title or the chat's name; it stays beside the askers picker): run after the change and it passes.
