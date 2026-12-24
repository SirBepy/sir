// asserts: src/views/sessions/permission-modal/question-state.ts
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect, type Page } from "@playwright/test";
import { capture, mountView, mountViewPhone, SESSIONS_BASE_INVOKE, sessionInstance, waitForPaneSettled } from "./harness";

// Joe, 2026-12-15: a sub's question ended in the literal text <img src="file:///...">
// because the asker wrote the tag into the question's markdown, which the card escapes.
// The daemon now refuses that call; a card that still arrives with such a line (queued
// before the check, or from an older build) draws the picture as its own preview and
// never shows the tag.

const PHONE = { width: 390, height: 844 };
const PNG = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../../src-tauri/icons/128x128.png")).toString("base64");
const SHOT = "file:///C:/Users/tecno/Desktop/Projects/handy/.claude/worktrees/sub-17072894/tree/.for_bepy/screenshots/27508-1/real-fix-open.png";

const QUESTION = [
  "**Fix last dictation is built and tested, NOT installed.** Nothing was installed and your running app was never touched.",
  "",
  "- Hotkey: **Ctrl+Alt+F** opens a small always-on-top window with the newest dictation.",
  "- Saving learns like a History edit.",
  "",
  `<img src="${SHOT}">`,
  "",
  "Is this good to merge?",
].join("\n");

const OPTIONS = [{ label: "Good", description: "Merge it." }, { label: "Change something", description: "Tell Claude what to change." }];

async function openCard(page: Page, question: string, preview?: string): Promise<void> {
  await page.evaluate(async ({ question, options, preview }) => {
    const mod = await import("/views/sessions/permission-modal/question-ui.ts");
    const qs = mod.extractQuestions({ questions: [{ question, options, ...(preview ? { preview } : {}) }] })!;
    mod.renderQuestionUI({
      questions: qs,
      submitLabel: "Submit",
      submitIcon: "ph-paper-plane-right",
      cancelLabel: "Skip",
      onSubmit: () => {},
      onCancel: () => {},
    });
  }, { question, options: OPTIONS, preview });
  await page.locator(".prompt-card").waitFor();
  await page.waitForTimeout(500);
}

const invoke = { read_image_file: { mime: "image/png", base64: PNG } };
const active = ".prompt-panel.is-active";

async function expectPictureNotTag(page: Page): Promise<void> {
  // No escaped tag anywhere in the card's text.
  const text = await page.locator(".prompt-card").innerText();
  expect(text).not.toContain("<img");
  expect(text).not.toContain("file:///");
  // The picture is the card's own: one question picture whose frame holds the real image.
  await expect(page.locator(`${active} .prompt-qpic`)).toHaveCount(1);
  const img = page.frameLocator(`${active} .prompt-qpic__frame`).locator("img");
  await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0 && el.src.startsWith("data:image/png"))).toBe(true);
  // The ask is still its own highlighted line.
  await expect(page.locator(`${active} .prompt-q__text`)).toContainText("Is this good to merge?");
}

test.describe("view-harness / AUQ a lone <img> line in the question text becomes the card's picture (desktop)", () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await mountView(page, { invoke });
  });

  test("the tag is not shown as text and its picture is the card's own", async ({ page }) => {
    await openCard(page, QUESTION);
    await capture(page.locator(".prompt-card"), "question-img-line-desktop");
    await expectPictureNotTag(page);
  });

  test("a question that already has its own preview keeps it and the other line stays text-free of the tag", async ({ page }) => {
    await openCard(page, QUESTION, '<div class="probe" style="padding:10px">the question picture</div>');
    await expect(page.locator(`${active} .prompt-qpic`)).toHaveCount(1);
    const text = await page.locator(".prompt-card").innerText();
    expect(text).not.toContain("<img");
  });

  test("a remote or non-raster img line stays as the asker wrote it", async ({ page }) => {
    await openCard(page, 'Look.\n\n<img src="https://example.com/a.png">\n\nOk?');
    await expect(page.locator(`${active} .prompt-qpic`)).toHaveCount(0);
  });
});

test.describe("view-harness / AUQ a lone <img> line in the question text becomes the card's picture (phone)", () => {
  test.use({ hasTouch: true, viewport: PHONE });

  test("the tag is not shown as text and its picture is the card's own", async ({ page }) => {
    await page.setViewportSize(PHONE);
    const SESSION = sessionInstance();
    await mountViewPhone(page, {
      view: "sessions",
      invoke: { ...SESSIONS_BASE_INVOKE, ...invoke, list_instances: [SESSION], get_active_sessions: [SESSION] },
    });
    await page.locator(`#sessions-list li[data-session-id="${SESSION.session_id}"]`).click();
    await waitForPaneSettled(page);
    await openCard(page, QUESTION);
    await capture(page, "question-img-line-phone");
    await expectPictureNotTag(page);
    const card = (await page.locator(".prompt-card").boundingBox())!;
    expect(card.width).toBeLessThanOrEqual(PHONE.width);
  });
});
// Reviewed 2026-12-24 (a question can carry a copy block and an option a sound play chip, pc-2027 and pc-2010): nothing this spec asserts changed, and it passes.
