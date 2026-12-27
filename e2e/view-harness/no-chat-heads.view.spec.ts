// asserts: src/views/sessions/template.ts, src/views/sessions/sidebar.ts, src/views/sessions/sessions.ts, src/views/sessions/sessions-dom-wiring.ts, src/shared/shortcuts.ts
import { test, expect, type Page } from "@playwright/test";
import { bootChatsWindow, openJarvis } from "./visual-review-scenes";

// Round R3a of .for_bepy/jarvis-home-build/plan.md: no chat head is drawn anywhere, and Jarvis is the only way into a
// chat. Agreed pictures: docs/design/jarvis-home/1-desktop-all-projects.png, 2-desktop-one-project.png,
// 11-desktop-sub-chat.png, 6-phone-all-projects.png, 9-phone-one-project.png, 13-phone-sub-chat.png.

const HEADS = "#chat-heads, .chat-heads, #sessions-list, .chat-head, #sessionsFab";

async function noHeads(page: Page): Promise<void> {
  await expect(page.locator(HEADS)).toHaveCount(0);
}

/** Desktop: the first Projects card row opens its Plan list beside the card, whose Open button opens the project's chat. */
async function openFirstProjectDesktop(page: Page): Promise<void> {
  const pane = page.locator("#session-pane");
  const title = pane.locator(".session-header .title").first();
  await expect(title).toHaveAttribute("data-chat-menu-id", "jarvis");
  await pane.locator(".jpc-row").first().click({ position: { x: 200, y: 10 } });
  await page.locator('.jpc-pop.jpc-pop-plan [data-jpc="open"]').click();
  await expect(title).not.toHaveAttribute("data-chat-menu-id", "jarvis");
  await expect(title).toHaveAttribute("data-chat-menu-id", /.+/);
}

/** Phone: the first project on the Projects card, then its main chat through the "open chat" line. */
async function openFirstProject(page: Page, tap: boolean): Promise<string> {
  const pane = page.locator("#session-pane");
  const icon = pane.locator('.jv-row .jv-ic[data-act="jv-open"]').first();
  if (tap) await icon.tap(); else await icon.click();
  const main = pane.locator(".jv-open .jv-line-main");
  await expect(main).toHaveCount(1);
  const id = await main.getAttribute("data-id");
  expect(id).toBeTruthy();
  if (tap) await main.tap(); else await main.click();
  await expect(pane.locator(".session-header .title").first()).toHaveAttribute("data-chat-menu-id", id!);
  return id!;
}

test("desktop at 1280: Jarvis draws no chat head, and a project opens from the Projects card", async ({ page }) => {
  await bootChatsWindow(page);
  await expect(page.locator("#session-pane .jv-projects")).toBeVisible();
  expect(page.viewportSize()?.width).toBe(1280);
  await noHeads(page);
  await page.waitForTimeout(700);
  await page.screenshot({ path: test.info().outputPath("desktop-all-projects.png") });
  await openFirstProjectDesktop(page);
  await noHeads(page);
  await page.waitForTimeout(500);
  await page.screenshot({ path: test.info().outputPath("desktop-one-project.png") });
});

test("desktop: Ctrl+1 opens no chat", async ({ page }) => {
  await bootChatsWindow(page);
  const title = page.locator("#session-pane .session-header .title").first();
  await expect(title).toHaveAttribute("data-chat-menu-id", "jarvis");
  await page.keyboard.press("Control+1");
  await page.waitForTimeout(400);
  await expect(title).toHaveAttribute("data-chat-menu-id", "jarvis");
});

test.describe("phone", () => {
  test.use({ hasTouch: true, isMobile: true });

  test("Jarvis draws no chat head, and a project opens from the Projects card", async ({ page }) => {
    await openJarvis(page, "phone", {});
    await noHeads(page);
    await page.screenshot({ path: test.info().outputPath("phone-all-projects.png") });
    await openFirstProject(page, true);
    await noHeads(page);
    await page.waitForTimeout(500);
    await page.screenshot({ path: test.info().outputPath("phone-one-project.png") });
  });
});
// Reviewed 2026-12-27 for round R3b (one back arrow a level up, Jarvis's header reads Jarvis alone, header and chips on the grid's edge): passes unchanged.
// Reviewed 2026-12-27 (Jarvis home R4: the desktop has no top bar, the rail is Jarvis / Schedule / Settings with the when-done countdown at its foot, the phone bar is recorder / Jarvis / Settings and stands over Jarvis, go-home opens Jarvis): what this spec asserts is unchanged, run after it and passing.
