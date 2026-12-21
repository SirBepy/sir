// asserts: src/views/sessions/group-git-popover.ts, src/views/sessions/group-git-popover.css, src/views/sessions/commits-pane.ts, src/views/sessions/group-git-resolve.ts, src/views/sessions/more-sheet/sheet-chips.ts
import { test, expect, type Page } from "@playwright/test";
import { capture, mountViewPhone } from "./harness";
import { GROUP_INVOKE } from "./group-git-fixture";

// The phone's chat menu gains the group's git chip on a group's main chat, and it opens the same
// window stacked: the repos on top, the picked repo's commits under them. Agreed picture:
// docs/design/repo-popover-commits/phone-C-1-rest.jpg and phone-C-2-click.jpg.

test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 800 } });

async function open(page: Page): Promise<void> {
  await mountViewPhone(page, { view: "sessions", invoke: GROUP_INVOKE });
  await page.locator('#sessions-list li[data-session-id="main-1"]').first().tap();
  await page.locator("#session-pane .session-composer textarea").waitFor();
  await page.locator("#viewMoreBtn").tap();
  await page.locator('.msheet[data-state="open"]').waitFor();
  await expect.poll(() => page.locator(".msheet").evaluate((el) => (el as HTMLElement).style.getPropertyValue("--msheet-at"))).toBe("1");
  await page.locator('.msheet-chip[data-chip="git"]').tap();
  await page.locator(".gg-split .gg-rrow").first().waitFor();
}

const shas = (page: Page) => page.locator(".gg-main .cp-row").evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.sha));

test.describe("view-harness / the group git popover on a phone", () => {
  test("the menu's git chip is the group's and opens the repos over the picked repo's commits", async ({ page }) => {
    await open(page);
    const view = page.viewportSize()!;
    const pop = (await page.locator(".gg-split").boundingBox())!;
    // Edge to edge (the shell leaves its 8 px margin each side), and stacked: the commits start under the last repo row.
    expect(Math.round(pop.width)).toBeGreaterThanOrEqual(view.width - 20);
    expect(Math.round(pop.width)).toBeLessThanOrEqual(view.width);
    const rows = page.locator(".gg-rrow");
    await expect(rows).toHaveCount(3);
    const last = (await rows.last().boundingBox())!;
    const main = (await page.locator(".gg-main").boundingBox())!;
    expect(main.y).toBeGreaterThanOrEqual(last.y + last.height - 1);
    await expect(page.locator(".gg-rrow.is-on .gg-repo")).toHaveText("zng-app");
    await expect.poll(() => shas(page)).toEqual(["app0a1b", "app0c2d", "app0e3f"]);
    // Nothing runs off the screen sideways.
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await capture(page, "group-popover-phone-rest");
  });

  test("a tap on another repo swaps the commits under it", async ({ page }) => {
    await open(page);
    await page.locator('.gg-rrow[data-repo="p-api"]').tap();
    await expect(page.locator(".gg-rrow.is-on .gg-repo")).toHaveText("zng-api");
    await expect.poll(() => shas(page)).toEqual(["api0a1b", "api0c2d", "api0e3f"]);
    await expect(page.locator(".gg-split")).toBeVisible();
    await capture(page, "group-popover-phone-picked");
  });
});
// Reviewed 2026-12-21 (a settings reply with no repo_groups is a failed read, asked again; static commit rows are no tab stop): what this spec asserts is unchanged, run after it and passing.
