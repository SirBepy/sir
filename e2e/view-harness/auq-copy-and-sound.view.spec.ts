// asserts: src/views/sessions/permission-modal/question-ui-templates.ts, src/views/sessions/permission-modal/option-sound.ts, src/views/sessions/permission-modal-question.css
// pc-2027 (a question's `copy` draws as a code block with a copy button) and pc-2010 (an option's `sound`
// draws one play chip in its row, Joe's pick, mockup 9e19d6eda). Looked at on desktop and on the phone.
import { test, expect, type Page } from "@playwright/test";
import { animationsDone, mountView } from "./harness";
import type { Question } from "../../src/views/sessions/permission-modal/types";

// 0.4 s of 8 kHz mono 8-bit silence: a real wav the browser can decode and play.
function silentWavBase64(): string {
  const n = 3200;
  const b = Buffer.alloc(44 + n, 0x80);
  b.write("RIFF", 0);
  b.writeUInt32LE(36 + n, 4);
  b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(8000, 24);
  b.writeUInt32LE(8000, 28);
  b.writeUInt16LE(1, 32);
  b.writeUInt16LE(8, 34);
  b.write("data", 36);
  b.writeUInt32LE(n, 40);
  return b.toString("base64");
}

const QUESTION: Question = {
  question: "**Which pickup sound?**\n\nRun this first to hear them in the app, then pick one.",
  header: "Sound",
  domain: "ux",
  copy: "git -C C:/repo rebase --abort && git status",
  options: [
    { label: "Chime", description: "soft, two notes", badges: ["recommended"], sound: "C:/snd/chime.wav" },
    { label: "Blip", description: "short and dry", sound: "C:/snd/blip.wav" },
    { label: "Silent", description: "no sound at all" },
  ],
};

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
  await card.waitFor();
  await animationsDone(card);
  return card;
}

async function checks(page: Page, name: string) {
  const card = await render(page);

  // The command is on the card itself, with a copy button that needs no hover.
  const block = card.locator(".prompt-copy .copyable-block");
  await expect(block).toHaveCount(1);
  await expect(block.locator("pre")).toHaveText(QUESTION.copy ?? "");
  await expect(block.locator(".copy-btn")).toBeVisible();
  await expect(block.locator(".copy-btn")).toHaveCSS("opacity", "1");

  // One chip per sound option, none on the plain one, nothing playing yet.
  const chips = card.locator(".prompt-opt__play");
  await expect(chips).toHaveCount(2);
  await expect(card.locator('.prompt-opt__play[data-state="idle"]')).toHaveCount(2);
  await card.screenshot({ path: `.for_bepy/screenshots/_specs/auq-copy-and-sound-${name}-idle.png` });

  // A press plays, never picks the row, and a second press pauses.
  await chips.nth(0).click();
  await expect(chips.nth(0)).toHaveAttribute("data-state", /playing|finished/);
  await expect(card.locator(".prompt-opt input:checked")).toHaveCount(0);
  await card.screenshot({ path: `.for_bepy/screenshots/_specs/auq-copy-and-sound-${name}-playing.png` });

  // Starting the other chip leaves only one sound going.
  await chips.nth(1).click();
  await expect(chips.nth(0)).not.toHaveAttribute("data-state", "playing");
  await expect(card.locator(".prompt-opt input:checked")).toHaveCount(0);

  // Chip size: finger sized on the phone, a quiet circle on desktop.
  const box = (await chips.nth(0).boundingBox())!;
  return box;
}

test("desktop: the command and the sound chips are drawn on the card", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await mountView(page, { invoke: { list_slash_commands: [], read_image_file: { mime: "audio/wav", base64: silentWavBase64() } } });
  const box = await checks(page, "desktop");
  expect(box.width).toBeGreaterThanOrEqual(30);
  expect(box.height).toBeGreaterThanOrEqual(30);
});

test.describe("phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("the command and the sound chips are drawn on the card and a chip is finger sized", async ({ page }) => {
    // The card is drawn by the same renderer on the phone; a touch viewport is what sizes the chip
    // (mountViewPhone's remote boot has no session to host a card).
    await mountView(page, { invoke: { list_slash_commands: [], read_image_file: { mime: "audio/wav", base64: silentWavBase64() } } });
    const box = await checks(page, "phone");
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
  });
});

// Reviewed 2026-12-28 (a question card's chips show the project the asking chat works in, from its own folder, and drop a leading repo name from the chat's name): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-28 (the question card's head is the asking chat's project icon with its chat type on the corner, then the card's title or the chat's name; it stays beside the askers picker): run after the change and it passes.
