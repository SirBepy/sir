// asserts: src/views/sessions/group-git-popover.ts, src/views/sessions/group-git-popover.css, src/views/sessions/commits-pane.ts, src/views/sessions/commits-popover.css, src/views/sessions/group-git-resolve.ts, src/views/sessions/group-git.ts, src/views/sessions/statusbar-popover-shell.ts
import { test, expect, type Page } from "@playwright/test";
import { capture, mountView } from "./harness";
import { GROUP_INVOKE, answerPerRepo } from "./group-git-fixture";

// A repo group's git chip opens one window: the group's repos down the left (counts under
// the name, the branch under them, muted when there is nothing to do), the picked repo's
// commits on the right. It opens on the repo with something to push; a click on another
// repo swaps the commits and keeps the window open. Agreed picture:
// docs/design/repo-popover-commits/desktop-C-1-rest.png and desktop-C-2-biller.png.

async function open(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 800 });
  await mountView(page, { view: "sessions", invoke: GROUP_INVOKE });
  await answerPerRepo(page);
  await page.locator('#sessions-list li[data-session-id="main-1"]').click();
  await page.locator("#session-pane .sb-group-git-btn").click();
  await page.locator(".gg-split .gg-rrow").first().waitFor();
}

const picked = (page: Page) => page.locator(".gg-rrow.is-on .gg-repo");
const shas = (page: Page) => page.locator(".gg-main .cp-row").evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.sha));

test.describe("view-harness / the group git popover", () => {
  test("opens 720 px wide on the repo to push: repos on the left, its commits on the right", async ({ page }) => {
    await open(page);
    const box = (await page.locator(".gg-split").boundingBox())!;
    expect(Math.round(box.width)).toBe(720);
    await expect(page.locator(".gg-rrow")).toHaveCount(3);
    await expect(picked(page)).toHaveText("zng-app");
    await expect(page.locator('.gg-rrow[data-repo="p-app"] .gg-rn')).toHaveText("↑2 · 2 changed");
    await expect(page.locator('.gg-rrow[data-repo="p-api"] .gg-rn')).toHaveText("↑1 · ↓1");
    // Nothing to do: still listed, but muted.
    await expect(page.locator('.gg-rrow[data-repo="p-admin"]')).toHaveClass(/is-clean/);
    await expect(page.locator(".gg-main .cp-header")).toContainText(/Commits .+ zng-app/);
    await expect.poll(() => shas(page)).toEqual(["app0a1b", "app0c2d", "app0e3f"]);
    // The commits sit right of the repos, level with them, and the unpushed one keeps its mark.
    const repos = (await page.locator(".gg-repos").boundingBox())!;
    const main = (await page.locator(".gg-main").boundingBox())!;
    expect(main.x).toBeGreaterThanOrEqual(repos.x + repos.width - 1);
    expect(Math.abs(main.y - repos.y)).toBeLessThan(2);
    await expect(page.locator(".gg-main .cp-row.unpushed")).toHaveCount(1);
    // The subject reads smaller than the single-repo popover's.
    const size = await page.locator(".gg-main .cp-msg").first().evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
    expect(size).toBeLessThan(12);
    await capture(page, "group-popover-rest");
  });

  test("a click on another repo swaps the commits and keeps the window open", async ({ page }) => {
    await open(page);
    await page.locator('.gg-rrow[data-repo="p-api"]').click();
    await expect(picked(page)).toHaveText("zng-api");
    await expect(page.locator(".gg-main .cp-header")).toContainText(/Commits .+ zng-api/);
    await expect.poll(() => shas(page)).toEqual(["api0a1b", "api0c2d", "api0e3f"]);
    await expect(page.locator(".gg-main .cp-row.unpushed")).toHaveCount(0);
    // The other repos keep their counts.
    await expect(page.locator('.gg-rrow[data-repo="p-app"] .gg-rn')).toHaveText("↑2 · 2 changed");
    await capture(page, "group-popover-picked");
  });
});
// Reviewed 2026-12-21 (a popover dismissed by outside click ends its read; static commit rows are no tab stop): what this spec asserts is unchanged, run after it and passing.
