// asserts: src/views/sessions/chat-dashboard/projects-card-menu.ts, src/views/sessions/chat-dashboard/projects-card-menu.css, src/views/sessions/chat-dashboard/jarvis-zones.ts, src/views/sessions/chat-dashboard/projects-card-pops.ts
// Reviewed 2026-12-28 (git chip as grey arrow icons, faces one tile size): the count tooltips and the row menu are unchanged, run and passing.
import { test, expect, type Page } from "@playwright/test";
import { openJarvis } from "./visual-review-scenes";

// The Projects card: no column icons over the counts (each count cell says what it counts in its tooltip) and a
// right-click on a project row opens a menu with the project's actions, the editor, terminal and file manager in an
// "Open in" flyout.

const row = (page: Page, name: string) => page.locator(`#session-pane .jpc-row[aria-label^="${name}: "]`);
const SHOTS = ".for_bepy/screenshots/37784-134429400019924715";

test("desktop: no column icons, and every count cell says what it counts", async ({ page }) => {
  await openJarvis(page, "desktop", {});
  const card = page.locator("#session-pane .jv-projects");
  await expect(card.locator(".jpc-row")).toHaveCount(4);
  await expect(card.locator(".jpc-cols, .jpc-cols i")).toHaveCount(0);
  const cc = row(page, "conductor");
  await expect(cc.locator('.jpc-seg-n[data-kind="run"]')).toHaveAttribute("title", "5 running, 1 has a question");
  await expect(cc.locator('.jpc-seg-n[data-kind="queue"]')).toHaveAttribute("title", "4 queued");
  await expect(cc.locator('.jpc-seg-n[data-kind="done"]')).toHaveAttribute("title", /^\d+ done in the past 48 hours$/);
});

test("desktop: right-click on a row opens its menu, Open in is a flyout, Escape closes it", async ({ page }) => {
  await openJarvis(page, "desktop", {});
  await row(page, "conductor").click({ button: "right" });
  const menu = page.locator(".jpc-menu:not(.jpc-flyout)");
  await expect(menu).toHaveCount(1);
  await expect(menu).toHaveAttribute("aria-label", "conductor");
  await expect(menu.locator(".smore-item span")).toHaveText(["Open project", "New chat", "Project settings...", "Open in", "Copy path"]);
  // A right-click does not also open the row's Plan panel.
  await expect(page.locator(".jpc-pop")).toHaveCount(0);
  await expect(page.locator(".jpc-flyout")).toHaveCount(0);
  await menu.getByText("Open in").hover();
  const flyout = page.locator(".jpc-flyout");
  await expect(flyout.locator(".smore-item span")).toHaveText(["VS Code", "Terminal", "Explorer"]);
  await page.screenshot({ path: `${SHOTS}/projects-card-menu.png` });
  await page.keyboard.press("Escape");
  await expect(page.locator(".jpc-menu")).toHaveCount(0);
});

test("desktop: a right-click on another row replaces the menu, and a left click still opens the Plan panel", async ({ page }) => {
  await openJarvis(page, "desktop", {});
  await row(page, "conductor").click({ button: "right" });
  await expect(page.locator(".jpc-menu")).toHaveCount(1);
  // The open menu sits over the rows beside it, so the second right-click is sent to the row directly.
  await row(page, "rodge").dispatchEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: 40, clientY: 200 });
  await expect(page.locator(".jpc-menu")).toHaveCount(1);
  await expect(page.locator(".jpc-menu")).toHaveAttribute("aria-label", "rodge");
  await page.keyboard.press("Escape");
  await row(page, "conductor").click();
  await expect(page.locator(".jpc-pop.jpc-pop-plan")).toHaveCount(1);
});
// Reviewed 2026-12-28 (going into a project from Jarvis, its Open, menu, phone line or Feed face, shows its dashboard page instead of one of its chats): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-28 (Jarvis's subs list under the project they run in, chats-by-project-model.ts chatHome): contract unchanged, run and passing.
