// asserts: src/views/sessions/subchat-view.ts, src/views/sessions/session-header.ts, src/views/sessions/session-header.css, src/views/sessions/session-statusbar.css, src/views/sessions/chat-dashboard/phone-pages.css, src/views/sessions/sessions-dom-wiring.ts, src/views/sessions/sessions.ts
import { test, expect, type Page } from "@playwright/test";
import { openChat } from "./harness";
import { openJarvis } from "./visual-review-scenes";

// Round R3b of .for_bepy/jarvis-home-build/plan.md: every chat but Jarvis has one back arrow a level up (a sub to its
// main chat, a project to Jarvis), never a breadcrumb; Jarvis's header is the word "Jarvis" alone; the desktop header
// and chips start on the dashboard grid's left edge now the heads' column is gone, and the phone's arrow sits in the
// corner. Agreed pictures: docs/design/jarvis-home/1-desktop-all-projects.png, 2-desktop-one-project.png,
// 11-desktop-sub-chat.png, 9-phone-one-project.png, 13-phone-sub-chat.png.

const HEADER = "#session-pane > .session-header";
const BACK = `${HEADER} .session-header-lead .sub-back-btn`;

const left = async (page: Page, sel: string): Promise<number> => (await page.locator(sel).first().boundingBox())!.x;

async function onChat(page: Page, id: string): Promise<void> {
  await expect(page.locator(`${HEADER} .title`)).toHaveAttribute("data-chat-menu-id", id);
}

/** The phone's back button, through the page's own hook (back-button.ts), as MainActivity.kt calls it. */
async function pressBack(page: Page): Promise<void> {
  await page.evaluate(async () => (await import("/shared/back-button.ts")).handleBack());
}

test("desktop at 1280: Jarvis reads Jarvis alone, a project's arrow goes to Jarvis, a sub's to its project, all on the grid's edge", async ({ page }) => {
  await openJarvis(page, "desktop", { inChats: true });
  expect(page.viewportSize()?.width).toBe(1280);
  await onChat(page, "jarvis");
  const grid = await left(page, "#session-pane .cdash-grid");

  // Jarvis: no arrow, no avatar, no project chip, and the title is the header's first item, on the grid's edge.
  await expect(page.locator(BACK)).toHaveCount(0);
  await expect(page.locator(`${HEADER} .title`)).toHaveText("Jarvis");
  await expect(page.locator(`${HEADER} .session-header-avatar-wrap`)).toBeHidden();
  await expect(page.locator(`${HEADER} .meta-proj`)).toBeHidden();
  expect(Math.abs(await left(page, `${HEADER} .title`) - grid)).toBeLessThanOrEqual(1);
  // The chips row starts on the same edge.
  const chips = await page.locator("#session-pane > .session-statusbar").evaluate((el) =>
    el.getBoundingClientRect().left + parseFloat(getComputedStyle(el).paddingLeft));
  expect(Math.abs(chips - grid)).toBeLessThanOrEqual(1);
  const jarvisHeight = (await page.locator(HEADER).boundingBox())!.height;
  await page.screenshot({ path: test.info().outputPath("desktop-jarvis.png") });

  // A project: one arrow, back to Jarvis, its box on the grid's edge.
  await openChat(page, "cc");
  await onChat(page, "cc");
  await expect(page.locator(BACK)).toHaveCount(1);
  await expect(page.locator(BACK)).toHaveAttribute("aria-label", "Back to Jarvis");
  await page.locator("#session-pane .cdash-grid").first().waitFor();
  expect(Math.abs(await left(page, BACK) - await left(page, "#session-pane .cdash-grid"))).toBeLessThanOrEqual(1);
  // Jarvis's header, its title alone, is as tall as a project's with its arrow: nothing below moves.
  expect(Math.abs((await page.locator(HEADER).boundingBox())!.height - jarvisHeight)).toBeLessThanOrEqual(1);
  await page.waitForTimeout(500);
  await page.screenshot({ path: test.info().outputPath("desktop-one-project.png") });

  // A sub: its one arrow goes to its main chat.
  await openChat(page, "cc1");
  await onChat(page, "cc1");
  await expect(page.locator(BACK)).toHaveCount(1);
  await expect(page.locator(BACK)).toHaveAttribute("aria-label", "Back to conductor");
  await page.waitForTimeout(500);
  await page.screenshot({ path: test.info().outputPath("desktop-sub-chat.png") });
  await page.locator(BACK).click();
  await onChat(page, "cc");
  await page.locator(BACK).click();
  await onChat(page, "jarvis");
  await expect(page.locator(BACK)).toHaveCount(0);
});

test.describe("phone", () => {
  test.use({ hasTouch: true, isMobile: true });

  test("Jarvis's title starts at the edge, a project's arrow sits in the corner, and back steps sub to project to Jarvis", async ({ page }) => {
    await openJarvis(page, "phone", {});
    await onChat(page, "jarvis");
    const header = page.locator(HEADER);
    const hx = (await header.boundingBox())!.x;
    await expect(page.locator(BACK)).toHaveCount(0);
    await expect(page.locator(`${HEADER} .title`)).toHaveText("Jarvis");
    expect(await left(page, `${HEADER} .title`) - hx).toBeLessThanOrEqual(17);
    await page.screenshot({ path: test.info().outputPath("phone-jarvis.png") });

    await openChat(page, "cc");
    await onChat(page, "cc");
    await expect(page.locator(BACK)).toBeVisible();
    const arrow = (await page.locator(BACK).boundingBox())!;
    expect(arrow.x - hx).toBeLessThanOrEqual(5);
    expect(arrow.width).toBeGreaterThanOrEqual(44);
    await page.waitForTimeout(500);
    await page.screenshot({ path: test.info().outputPath("phone-one-project.png") });

    await openChat(page, "cc1");
    await onChat(page, "cc1");
    await expect(page.locator(BACK)).toBeVisible();
    expect((await page.locator(BACK).boundingBox())!.x - hx).toBeLessThanOrEqual(5);
    await page.waitForTimeout(500);
    await page.screenshot({ path: test.info().outputPath("phone-sub-chat.png") });

    // Back: the sub to its project, the project to Jarvis, and on Jarvis it opens no other chat.
    await pressBack(page);
    await onChat(page, "cc");
    await pressBack(page);
    await onChat(page, "jarvis");
    await pressBack(page);
    await page.waitForTimeout(300);
    await onChat(page, "jarvis");
  });
});
