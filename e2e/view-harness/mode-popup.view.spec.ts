// asserts: src/shared/mode-popup/mode-popup.ts, src/shared/mode-popup/mode-popup.css, src/shared/mode-popup/mode-popup-model.ts, src/shared/shortcuts.ts, src/shared/boot.ts
import { test, expect, type Page } from "@playwright/test";
import { capture, invokeCalls, mountView, runPaletteCommand } from "./harness";

// The mode popup opens from the palette's "Mode" command: three cards, one warning line under them,
// Details that split the chats into "will pause" and "keeps going", Cancel and Apply. Agreed picture:
// docs/design/jarvis-dashboard/layout-v8-mode-popup.png. The mode RPCs are desktop-pipe only, so there
// is no phone page: the narrow block below is a desktop window at 390 px with touch.

const chat = (id: string, name: string) => ({ id, name });
const SLEEP = {
  mode: "sleep",
  headline: "Chats will pause when they ask",
  pause: [
    { project_id: "p-sir", name: "Sir", chats: [chat("a", "Fix the login"), chat("b", "Mode popup"), chat("c", "Release gate")], note: "" },
    { project_id: "p-zng", name: "Zng app", chats: [chat("d", "Billing"), chat("e", "Chat")], note: "" },
    { project_id: "p-rodge", name: "Rodge", chats: [chat("f", "Triage")], note: "" },
  ],
  keeps: [{ project_id: "p-biller", name: "Biller", chats: [chat("g", "Invoices"), chat("h", "Chat")], note: "own final stamps only" }],
};
const GAMING = {
  mode: "gaming",
  headline: "Chats will be paused",
  pause: [...SLEEP.pause, { ...SLEEP.keeps[0]!, note: "" }],
  keeps: [],
};
const NORMAL = { mode: "normal", headline: "", pause: [], keeps: [] };

/** The harness answers a command with one fixed value, so the per-mode preview is swapped in on the page. */
async function previewsByMode(page: Page): Promise<void> {
  await page.evaluate(
    ({ sleep, gaming, normal }) => {
      const core = (window as unknown as { __TAURI__: { core: { invoke: (c: string, a?: { mode?: string }) => Promise<unknown> } } }).__TAURI__.core;
      const orig = core.invoke;
      core.invoke = (cmd, args) => (cmd === "mode_preview" ? Promise.resolve(args?.mode === "sleep" ? sleep : args?.mode === "gaming" ? gaming : normal) : orig(cmd, args));
    },
    { sleep: SLEEP, gaming: GAMING, normal: NORMAL },
  );
}

async function open(page: Page, stored: unknown = { mode: null, flags: [] }): Promise<void> {
  await mountView(page, { view: "dashboard", invoke: { get_mode: stored, set_mode: { mode: "sleep", flags: [] } } });
  await previewsByMode(page);
  await runPaletteCommand(page, "Mode");
  await page.locator(".mode-popup").waitFor();
}

const card = (page: Page, id: string) => page.locator(`.mode-card[data-mode="${id}"]`);

test.describe("view-harness / the mode popup", () => {
  test("opens on the current mode with three cards, Apply off, and a quiet line", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await open(page);
    await expect(page.locator(".mode-card")).toHaveCount(3);
    await expect(page.locator(".mode-card-name")).toHaveText(["Normal", "Gaming", "Sleep"]);
    await expect(card(page, "normal")).toHaveClass(/is-picked/);
    await expect(page.locator(".mode-apply")).toBeDisabled();
    await expect(page.locator(".mode-warn-quiet")).toContainText("Nothing changes");
    await expect(page.locator(".mode-details-toggle")).toHaveCount(0);
    // The three cards are one row of equal width.
    const boxes = await page.locator(".mode-card").evaluateAll((els) => els.map((e) => e.getBoundingClientRect()));
    expect(new Set(boxes.map((b) => Math.round(b.y))).size).toBe(1);
    expect(new Set(boxes.map((b) => Math.round(b.width))).size).toBe(1);
    await capture(page, "mode-popup-normal");
  });

  test("Sleep: the amber line names the projects that pause, Details splits them from the ones that keep going", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await open(page);
    await card(page, "sleep").click();
    await expect(card(page, "sleep")).toHaveClass(/is-picked/);
    await expect(page.locator(".mode-warn:not(.mode-warn-quiet) .mode-line-text")).toHaveText("Chats will pause when they ask");
    await expect(page.locator(".mode-warn:not(.mode-warn-quiet) .mode-badge")).toHaveText(["S", "Z", "R"]);
    await expect(page.locator(".mode-apply")).toBeEnabled();
    await capture(page, "mode-popup-sleep");

    await page.locator(".mode-details-toggle").click();
    await expect(page.locator(".mode-d-title")).toHaveText(["Chats that will pause", "Keeps going"]);
    // Details open inside the amber box and the badges give way to the rows.
    await expect(page.locator(".mode-warn.is-open .mode-line .mode-badge")).toHaveCount(0);
    await expect(page.locator(".mode-d-badge .mode-badge")).toHaveText(["S", "Z", "R", "B"]);
    // Biller keeps going (its own final stamps only), the other three pause; the empty side reads "-".
    await expect(page.locator(".mode-d-empty")).toHaveCount(4);
    await expect(page.locator(".mode-proj-count", { hasText: "own final stamps only" })).toHaveText("2 chats, own final stamps only");
    // A project row opens its chat names.
    await page.locator(".mode-proj-row", { hasText: "3 chats" }).click();
    await expect(page.locator(".mode-proj-names li")).toHaveText(["Fix the login", "Mode popup", "Release gate"]);
    await capture(page, "mode-popup-sleep-details");
  });

  test("the (i) tooltip opens above the card on hover", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await open(page);
    const info = page.locator('.mode-info[data-mode="sleep"]');
    await expect(info.locator(".mode-tip")).toHaveCSS("opacity", "0");
    await info.hover();
    await expect(info.locator(".mode-tip")).toHaveCSS("opacity", "1");
    await expect(info.locator(".mode-tip")).toHaveText("Questions wait for the morning. Only the final stamps you allowed are answered.");
    const tip = (await info.locator(".mode-tip").boundingBox())!;
    const dot = (await info.boundingBox())!;
    expect(tip.y + tip.height).toBeLessThanOrEqual(dot.y);
  });

  test("Gaming lists every project, and Apply switches to the picked mode and closes", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await open(page);
    await card(page, "gaming").click();
    await expect(page.locator(".mode-warn:not(.mode-warn-quiet) .mode-line-text")).toHaveText("Chats will be paused");
    await expect(page.locator(".mode-warn:not(.mode-warn-quiet) .mode-badge")).toHaveText(["S", "Z", "R", "B"]);
    await capture(page, "mode-popup-gaming");
    await page.locator(".mode-apply").click();
    await expect(page.locator(".mode-popup")).toHaveCount(0);
    const calls = (await invokeCalls(page)).filter((c) => c.cmd === "set_mode");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.args).toEqual({ mode: "gaming" });
  });

  test("Cancel, Escape and the backdrop close it without switching", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await open(page);
    await card(page, "sleep").click();
    await page.locator(".mode-cancel").click();
    await expect(page.locator(".mode-popup")).toHaveCount(0);
    await runPaletteCommand(page, "Mode");
    await page.keyboard.press("Escape");
    await expect(page.locator(".mode-popup")).toHaveCount(0);
    await runPaletteCommand(page, "Mode");
    await page.locator(".mode-popup-overlay").click({ position: { x: 4, y: 4 } });
    await expect(page.locator(".mode-popup")).toHaveCount(0);
    expect((await invokeCalls(page)).filter((c) => c.cmd === "set_mode")).toHaveLength(0);
  });

  test("a mode that is on opens picked, and Away (no card) picks nothing", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await open(page, { mode: "sleep", flags: ["hold_questions"] });
    await expect(card(page, "sleep")).toHaveClass(/is-picked/);
    await expect(page.locator(".mode-warn:not(.mode-warn-quiet)")).toBeVisible();
    await expect(page.locator(".mode-apply")).toBeDisabled();
    await page.keyboard.press("Escape");
    await runPaletteCommand(page, "Mode");
  });

  test("Away has no card: nothing is picked and the line points at Settings", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await open(page, { mode: "away", flags: [] });
    await expect(page.locator(".mode-card.is-picked")).toHaveCount(0);
    await expect(page.locator(".mode-warn-quiet")).toContainText("Away is set in Settings");
  });

  /** Makes one command reject on the page, as a daemon that could not answer it would. */
  async function failing(page: Page, cmd: string): Promise<void> {
    await page.evaluate((name) => {
      const core = (window as unknown as { __TAURI__: { core: { invoke: (c: string, a?: unknown) => Promise<unknown> } } }).__TAURI__.core;
      const orig = core.invoke;
      core.invoke = (c, a) => (c === name ? Promise.reject(new Error("daemon unavailable")) : orig(c, a));
    }, cmd);
  }

  test("a preview that cannot be read says so and still lets Joe switch", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await mountView(page, { view: "dashboard", invoke: { get_mode: { mode: null, flags: [] }, set_mode: { mode: "sleep", flags: [] } } });
    await failing(page, "mode_preview");
    await runPaletteCommand(page, "Mode");
    await page.locator(".mode-popup").waitFor();
    await card(page, "sleep").click();
    await expect(page.locator(".mode-warn-quiet")).toContainText("Could not read what this pauses");
    await expect(page.locator(".mode-apply")).toBeEnabled();
  });

  test("a mode that cannot be read is unknown, not Normal: Normal can be applied", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await mountView(page, { view: "dashboard", invoke: { set_mode: { mode: "normal", flags: [] } } });
    await failing(page, "get_mode");
    await runPaletteCommand(page, "Mode");
    await page.locator(".mode-popup").waitFor();
    await expect(page.locator(".mode-error")).toHaveText("Could not read the current mode");
    await expect(page.locator(".mode-card.is-picked")).toHaveCount(0);
    await card(page, "normal").click();
    await expect(page.locator(".mode-apply")).toBeEnabled();
  });
});

test.describe("view-harness / the mode popup in a 390 px window with touch", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 800 } });

  test("three cards across, the line wraps inside the popup, details stack", async ({ page }) => {
    await open(page);
    await page.locator('.mode-card[data-mode="sleep"]').tap();
    await expect(page.locator(".mode-warn:not(.mode-warn-quiet)")).toBeVisible();
    const pop = (await page.locator(".mode-popup").boundingBox())!;
    expect(pop.x).toBeGreaterThanOrEqual(0);
    expect(pop.x + pop.width).toBeLessThanOrEqual(390);
    const boxes = await page.locator(".mode-card").evaluateAll((els) => els.map((e) => e.getBoundingClientRect()));
    expect(new Set(boxes.map((b) => Math.round(b.y))).size).toBe(1);
    await page.locator(".mode-details-toggle").tap();
    const right = await page.locator(".mode-d-title").nth(1).boundingBox();
    expect(right!.x + right!.width).toBeLessThanOrEqual(pop.x + pop.width);
    await capture(page, "mode-popup-narrow-sleep-details");
    // The tooltip stays inside the window on the first and the last card.
    for (const id of ["normal", "sleep"]) {
      await page.locator(`.mode-info[data-mode="${id}"]`).tap();
      const tip = (await page.locator(`.mode-info[data-mode="${id}"] .mode-tip`).boundingBox())!;
      expect(tip.x).toBeGreaterThanOrEqual(0);
      expect(tip.x + tip.width).toBeLessThanOrEqual(390);
    }
  });
});
