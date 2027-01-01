// Reviewed 2027-01-01 (old Dashboard screen, Skills list, token tracker UI and Usage card chart button removed; router default is Chats, harness default route is a blank view): what this spec asserts is unchanged, run after it and passing except the cases red on untouched HEAD (feed-blockers, chat-dashboard, feed-rodge, continue-plan doors).
// Reviewed 2026-12-30 (the Jarvis preview panel and Feed rows list and open every project's pages (preview-panel-selection.ts, shared-mockup-scope.ts, feed-html.ts)): contract unchanged, run after the change and passing.
// Reviewed 2026-12-29 (Ctrl+N has no default keys, Ctrl+O opens the project's main chat): this spec presses neither key nor reads either binding, so what it asserts is unchanged (fixtures reviewed, not run: another chat held the Playwright lock).
// asserts: src/views/sessions/subchat-view.ts, src/views/sessions/sub-list.css,src/views/sessions/session-header.ts, src/views/sessions/session-header.css, src/views/sessions/session-statusbar.css, src/views/sessions/chat-dashboard/phone-pages.css, src/views/sessions/sessions-dom-wiring.ts, src/views/sessions/sessions.ts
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

const box = async (page: Page, sel: string) => (await page.locator(sel).first().boundingBox())!;

test("desktop at 1280: Jarvis has no bars across the top, a project keeps both with its arrow to Jarvis, a sub's to its project, on the grid's edge", async ({ page }) => {
  await openJarvis(page, "desktop", { inChats: true });
  expect(page.viewportSize()?.width).toBe(1280);
  await onChat(page, "jarvis");
  const grid = await box(page, "#session-pane .cdash-grid");

  // Jarvis: no arrow, and nothing of the header shows (Joe, 2026-12-27: no top bars on Jarvis).
  await expect(page.locator(BACK)).toHaveCount(0);
  await expect(page.locator(`${HEADER} .title`)).toBeHidden();
  // The page starts at the top, and no chips bar is mounted under the message box (Joe, 2026-12-29: "the bottom bar needs to be removed").
  expect(grid.y).toBeLessThan(20);
  await expect(page.locator("#session-pane > .session-statusbar")).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath("desktop-jarvis.png") });

  // A project: its header bar and chips bar across the top, one arrow back to Jarvis, on the grid's edge.
  await openChat(page, "cc");
  await onChat(page, "cc");
  await expect(page.locator(BACK)).toHaveCount(1);
  await expect(page.locator(BACK)).toHaveAttribute("aria-label", "Back to Jarvis");
  await expect(page.locator(`${BACK}.sub-back-pill`)).toHaveCount(0);
  await expect(page.locator(`${HEADER} .meta-proj`)).toBeVisible();
  await page.locator("#session-pane .cdash-grid").first().waitFor();
  const projectGrid = await box(page, "#session-pane .cdash-grid");
  expect(Math.abs((await box(page, BACK)).x - projectGrid.x)).toBeLessThanOrEqual(1);
  const header = await box(page, HEADER);
  const chips = page.locator("#session-pane > .session-statusbar");
  const projectChips = await box(page, "#session-pane > .session-statusbar");
  expect(projectChips.y).toBeGreaterThanOrEqual(header.y + header.height - 1);
  expect(projectChips.y + projectChips.height).toBeLessThanOrEqual(projectGrid.y);
  const chipsLeft = await chips.evaluate((el) => el.getBoundingClientRect().left + parseFloat(getComputedStyle(el).paddingLeft));
  expect(Math.abs(chipsLeft - projectGrid.x)).toBeLessThanOrEqual(1);
  await page.waitForTimeout(500);
  await page.screenshot({ path: test.info().outputPath("desktop-one-project.png") });

  // A sub: its one arrow goes to its main chat.
  await openChat(page, "cc1");
  await onChat(page, "cc1");
  await expect(page.locator(BACK)).toHaveCount(1);
  await expect(page.locator(BACK)).toHaveAttribute("aria-label", "Back to conductor");
  // A sub's back is the arrow and its project's face in one pill (Joe, 2026-12-30); a project's own is the bare arrow.
  await expect(page.locator(`${BACK}.sub-back-pill .session-header-project-face .proj-face`)).toBeVisible();
  expect((await box(page, `${BACK} .session-header-project-face`)).width).toBeLessThanOrEqual(28);
  await expect(page.locator(`${HEADER} .title`)).toBeVisible();
  await expect(page.locator("#session-pane > .session-statusbar")).toBeVisible();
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
    await expect(page.locator(`${BACK}.sub-back-pill .proj-face`)).toBeVisible();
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
// Reviewed 2026-12-29 (a project's page is Jarvis's dashboard scoped to the project, project-page.ts): what this spec asserts is unchanged, run after the change; failures that remain here reproduce without it.
// Reviewed 2026-12-30 (openChatById switches in place on Chats, a new-chat draft's header leads with the arrow to Jarvis, the phone's back leaves a project page and a draft): nothing this spec asserts changed; run after the change and it passes (changelog-assets was not run: it rewrites its pictures).
// Reviewed 2026-12-30 (pc-2095: Jarvis's phone header gets a mic in its lead slot only where the Android voice bridge exists; phone-nav's recorder paint moved to a shared helper): nothing this spec asserts changed (fixtures reviewed, not run: another chat held the Playwright lock).
// Reviewed 2026-12-31 (pc-2125: the chat menu has no Pin to sidemenu, Instance.pinned_to_sidebar and the Ctrl-hold numbers hint are gone): what this spec asserts is unchanged, run after the change and passing (or red on pristine HEAD too).
// Reviewed 2026-12-31 (the characters feature is gone: no character pick, portrait or sounds item, Characters page or phone sounds toggle): what this spec asserts is unchanged, run after the change and passing (or red on pristine HEAD too).

// Reviewed for the phone's three tabs and no bottom bar or header dials (2026-12-31): contract holds.
