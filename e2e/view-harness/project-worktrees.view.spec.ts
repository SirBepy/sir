// Reviewed 2027-01-01 (old Dashboard screen, Skills list, token tracker UI and Usage card chart button removed; router default is Chats, harness default route is a blank view): what this spec asserts is unchanged, run after it and passing except the cases red on untouched HEAD (feed-blockers, chat-dashboard, feed-rodge, continue-plan doors).
import { test, expect, type Page } from "@playwright/test";
import { capture, invokeCalls, mountView } from "./harness";

// asserts: src/views/sessions/project-dashboard/project-config/rows.ts, src/views/sessions/project-dashboard/project-config/project-settings.ts, src/views/sessions/project-dashboard/project-config/project-settings.css, src/views/sessions/project-dashboard/project-config/project-cfg.ts

// A project's Worktrees group: how many worktrees it keeps on disk, and a "Clean up now" that
// removes the idle merged ones and says what it freed. Drives the real rail.

const CWD = "C:/work/barnahus";
const REPORT = { removed_trees: 2, freed_bytes: 3_435_973_837, real_bytes: 4_402_341_478, live_trees: 2, cap: 4 };

async function mountRail(page: Page, project: Record<string, unknown>, invoke: Record<string, unknown> = {}): Promise<void> {
  await page.setViewportSize({ width: 460, height: 900 });
  await mountView(page, {
    view: "settings-appearance",
    invoke: {
      list_accounts: [],
      resolve_project_account: null,
      get_ticket_tracker: null,
      list_repo_groups: [],
      list_projects: [{ id: "p1", path: CWD, name: "barnahus-journeys-app", ...project }],
      get_settings: { theme: "void" },
      browser_status: { running: false, browsers: [], extensionDir: null },
      update_project: null,
      ensure_project: { id: "p1", path: CWD },
      ...invoke,
    },
  });
  await page.locator(".kit-row").first().waitFor();
  await page.evaluate(async (cwd) => {
    await import("/views/sessions/project-dashboard/pd-cards.css");
    const { renderProjectSettings } = await import("/views/sessions/project-dashboard/project-config/project-settings.ts");
    const host = document.createElement("div");
    host.id = "rail";
    host.style.cssText = "width:270px;padding:16px;position:absolute;top:0;left:0;background:var(--color-background)";
    document.body.appendChild(host);
    await renderProjectSettings(host, cwd);
  }, CWD);
  await page.locator("#rail #treeCap").waitFor();
}

const updates = async (page: Page) => (await invokeCalls(page)).filter((c) => c.cmd === "update_project").map((c) => c.args);
const group = (page: Page) => page.locator("#rail .ps-group", { has: page.locator("#treeCap") });

test.describe("view-harness / project worktrees", () => {
  test("an unset cap shows the default of 4 and a typed number is saved as the project's own", async ({ page }) => {
    await mountRail(page, {});
    const cap = page.locator("#rail #treeCap");
    await expect(cap).toHaveValue("");
    await expect(cap).toHaveAttribute("placeholder", "4");
    await cap.fill("6");
    await cap.blur();
    await expect.poll(() => updates(page)).toEqual([{ id: "p1", patch: { sub_tree_cap: 6 } }]);
    await capture(group(page), "worktrees-rail-idle");
  });

  test("0 turns the cap off, clearing the field goes back to the default, and a bad number is refused", async ({ page }) => {
    await mountRail(page, { sub_tree_cap: 3 });
    const cap = page.locator("#rail #treeCap");
    await expect(cap).toHaveValue("3");
    await cap.fill("0");
    await cap.blur();
    await expect.poll(() => updates(page)).toEqual([{ id: "p1", patch: { sub_tree_cap: 0 } }]);
    await cap.fill("");
    await cap.blur();
    await expect.poll(() => updates(page)).toEqual([{ id: "p1", patch: { sub_tree_cap: 0 } }, { id: "p1", patch: { sub_tree_cap: null } }]);
    await cap.fill("2.5");
    await cap.blur();
    await page.waitForTimeout(150);
    expect((await updates(page)).length, "a fraction is never saved").toBe(2);
  });

  test("Clean up now asks the daemon for this project, shows it working, then what it freed", async ({ page }) => {
    await mountRail(page, {});
    // Hold the answer so the working state can be read.
    await page.evaluate((report) => {
      const core = (window as unknown as { __TAURI__: { core: { invoke: (c: string, a?: unknown) => Promise<unknown> } } }).__TAURI__.core;
      const original = core.invoke;
      core.invoke = (cmd, args) => {
        if (cmd !== "clean_up_worktrees") return original(cmd, args);
        (window as unknown as Record<string, unknown>).__ccCalls = [...(((window as unknown as Record<string, unknown>).__ccCalls as unknown[]) ?? []), args];
        return new Promise((resolve) => {
          (window as unknown as Record<string, unknown>).__ccFinish = () => resolve(report);
        });
      };
    }, REPORT);
    const button = page.locator("#rail #treeCleanup");
    const result = page.locator("#rail #treeCleanupResult");
    await expect(button).toContainText("Clean up now");
    await expect(result).toBeHidden();
    await button.click();
    await expect(button).toContainText("Cleaning up...");
    await expect(button).toBeDisabled();
    await expect(button.locator("i")).toHaveClass(/ps-spin/);
    await capture(group(page), "worktrees-rail-running");
    await page.evaluate(() => (window as unknown as { __ccFinish: () => void }).__ccFinish());
    await expect(result).toHaveText("Freed 3.2 GB (2 worktrees removed). 2 worktrees left, 4.1 GB on disk.");
    await expect(button).toContainText("Clean up now");
    await expect(button).toBeEnabled();
    expect(await page.evaluate(() => (window as unknown as { __ccCalls: unknown[] }).__ccCalls)).toEqual([{ cwd: CWD }]);
    await capture(group(page), "worktrees-rail-done");
  });

  test("a cleanup that ends after the panel moved to another project does not write its line there", async ({ page }) => {
    await mountRail(page, {});
    await page.evaluate((report) => {
      const core = (window as unknown as { __TAURI__: { core: { invoke: (c: string, a?: unknown) => Promise<unknown> } } }).__TAURI__.core;
      const original = core.invoke;
      core.invoke = (cmd, args) => {
        if (cmd !== "clean_up_worktrees") return original(cmd, args);
        return new Promise((resolve) => {
          (window as unknown as Record<string, unknown>).__ccFinish = () => resolve(report);
        });
      };
    }, REPORT);
    await page.locator("#rail #treeCleanup").click();
    await expect(page.locator("#rail #treeCleanup")).toBeDisabled();
    // The panel is drawn again for another project while the first run is still going.
    await page.evaluate(async () => {
      const { renderWorktreesRow } = await import("/views/sessions/project-dashboard/project-config/rows.ts");
      await renderWorktreesRow("C:/work/another-project");
    });
    await page.evaluate(() => (window as unknown as { __ccFinish: () => void }).__ccFinish());
    await expect(page.locator("#rail #treeCleanup")).toBeEnabled();
    await expect(page.locator("#rail #treeCleanupResult")).toBeHidden();
  });

  test("a cleanup with nothing to do says so", async ({ page }) => {
    await mountRail(page, {}, { clean_up_worktrees: { removed_trees: 0, freed_bytes: 0, real_bytes: 1_073_741_824, live_trees: 1, cap: 4 } });
    await page.locator("#rail #treeCleanup").click();
    await expect(page.locator("#rail #treeCleanupResult")).toHaveText("Nothing to clean up. 1 worktree left, 1.0 GB on disk.");
    await capture(group(page), "worktrees-rail-nothing");
  });

  test("a failed cleanup shows why in the danger colour", async ({ page }) => {
    // Unmocked: the harness rejects the call, as the daemon does when a sweep is running.
    await mountRail(page, {});
    await page.locator("#rail #treeCleanup").click();
    const result = page.locator("#rail #treeCleanupResult");
    await expect(result).toContainText("Could not clean up:");
    await expect(result).toHaveClass(/is-error/);
    await expect(page.locator("#rail #treeCleanup")).toBeEnabled();
    await capture(group(page), "worktrees-rail-error");
  });
});
// Reviewed 2026-12-30 (the project page's right column gains a Todos chart card, todos zone + ProjectStatsSource): what this spec asserts is unchanged, run after the change; failures that remain here reproduce on HEAD without it.
