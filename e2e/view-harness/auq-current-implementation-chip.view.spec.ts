// asserts: src/views/sessions/permission-modal/types.ts, src/views/sessions/permission-modal/question-ui-templates.ts, src/views/sessions/permission-modal/question-ui-header.ts, src/views/sessions/permission-modal-badges.css
// A question can carry the `current` domain (header type) and option badge: the
// header names "Current implementation" and the option already built wears the
// same-named chip, in the warning colour of the existing badge palette (pc-2016).
import { test, expect, type Page } from "@playwright/test";
import { animationsDone, mountView, mountViewPhone } from "./harness";
import type { Question } from "../../src/views/sessions/permission-modal/types";

const QUESTION = {
  question: "Tabs or spaces for indentation?",
  header: "Indent",
  domain: "current",
  options: [
    { label: "Tabs", description: "what the repo does today", badges: ["current"] },
    { label: "Spaces", description: "what most of the team prefers", badges: ["recommended"] },
  ],
} satisfies Question;

async function render(page: Page) {
  await page.evaluate(async (q) => {
    const mod = await import("/views/sessions/permission-modal/question-ui.ts");
    mod.renderQuestionUI({
      questions: [q],
      submitLabel: "Submit",
      submitIcon: "ph-paper-plane-right",
      cancelLabel: "Skip",
      onSubmit: () => {},
      onCancel: () => {},
    });
  }, QUESTION);
  const card = page.locator(".prompt-card");
  await animationsDone(card);
  return card;
}

async function assertChip(card: ReturnType<Page["locator"]>) {
  await expect(card.locator(".prompt-card__header .prompt-who__type")).toHaveText("Current implementation");
  const chip = card.locator(".prompt-badge--current");
  await expect(chip).toHaveCount(1);
  await expect(chip).toHaveText("Current implementation");
  await expect(card.locator(".prompt-badge--rec")).toHaveCount(1);
  // The existing palette: the chip takes the app's warning colour.
  const [chipColor, warning] = await chip.evaluate((el) => {
    const probe = document.createElement("i");
    probe.style.color = "var(--color-warning)";
    document.body.appendChild(probe);
    const w = getComputedStyle(probe).color;
    probe.remove();
    return [getComputedStyle(el).color, w];
  });
  expect(chipColor).toBe(warning);
}

test("desktop: the current-implementation type and chip render", async ({ page }) => {
  await mountView(page, { invoke: { list_slash_commands: [] } });
  const card = await render(page);
  await assertChip(card);
  await card.screenshot({ path: ".for_bepy/screenshots/_specs/auq-current-chip-desktop.png" });
});

test("phone: the current-implementation type and chip render", async ({ page }) => {
  await mountViewPhone(page, { invoke: { list_slash_commands: [] } });
  const card = await render(page);
  await assertChip(card);
  await page.screenshot({ path: ".for_bepy/screenshots/_specs/auq-current-chip-phone.png" });
});
// Reviewed 2026-12-22 (option badges show on the picture stage's name line and filmstrip thumbnails, and badge-chips.ts now builds the chips): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-24 (a question can carry a copy block and an option a sound play chip, pc-2027 and pc-2010): nothing this spec asserts changed, and it passes.

// Reviewed 2026-12-28 (a question card's chips show the project the asking chat works in, from its own folder, and drop a leading repo name from the chat's name): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-28 (the question card's head is the asking chat's project icon with its chat type on the corner, then the card's title or the chat's name; it stays beside the askers picker): run after the change and it passes.
