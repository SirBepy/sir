// Reviewed 2026-12-29 (Ctrl+N has no default keys, Ctrl+O opens the project's main chat): this spec presses neither key nor reads either binding, so what it asserts is unchanged (fixtures reviewed, not run: another chat held the Playwright lock).
// asserts: src/shared/mode-popup/mode-popup.ts, src/shared/mode-popup/mode-popup.css, src/shared/mode-popup/mode-popup-model.ts, src/shared/shortcuts.ts, src/shared/boot.ts
// Reviewed 2026-12-28 (Ctrl+N and the project page's "+ New main chat" open a main chat of the project's own, a draft flagged newMainChat that never routes to Jarvis): nothing this spec asserts changed; run after the change and it passes.
import { test, expect, type Page } from "@playwright/test";
import { capture, invokeCalls, mountView, runPaletteCommand } from "./harness";

// The mode popup opens from the palette's "Mode" command: three cards, one warning line under them,
// Details as two tabs (will pause, keeps going) with a chat count each and every chat's state, Cancel and Apply. Agreed picture:
// docs/design/jarvis-dashboard/layout-v8-mode-popup.png. A phone gets the same popup (get_mode, mode_preview and
// set_mode are phone rows); the narrow block below is a desktop window at 390 px with touch.

const chat = (id: string, name: string, state = "idle") => ({ id, name, state });
const SLEEP = {
  mode: "sleep",
  headline: "Chats will pause when they ask",
  pause: [
    // Eight chats: more than the strip draws, so it ends in "+3".
    {
      project_id: "p-sir",
      name: "Sir",
      chats: [
        chat("a", "Fix the login", "running"),
        chat("b", "Mode popup", "idle"),
        chat("c", "Release gate", "waiting"),
        chat("i1", "Day 2 build", "running"),
        chat("i2", "Staging fix", "running"),
        chat("i3", "Docs sweep", "idle"),
        chat("i4", "Old branch", "idle"),
        chat("i5", "Release notes", "waiting"),
      ],
      note: "",
    },
    { project_id: "p-zng", name: "Zng app", chats: [chat("d", "Billing", "queued"), chat("e", "Chat", "waiting")], note: "" },
    { project_id: "p-rodge", name: "Rodge", chats: [chat("f", "Triage", "running")], note: "" },
  ],
  keeps: [{ project_id: "p-biller", name: "Biller", chats: [chat("g", "Invoices", "running"), chat("h", "Chat", "idle")], note: "own final stamps only" }],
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
    // Details open inside the amber box and the badges give way to two tabs, each with its chat count.
    await expect(page.locator(".mode-warn.is-open .mode-line .mode-badge")).toHaveCount(0);
    await expect(page.locator(".mode-tab")).toHaveText(["Will pause11", "Keeps going2"]);
    await expect(page.locator(".mode-tab.is-on")).toContainText("Will pause");
    // One line per project: the badge on the left, then on the right a "+3" and a strip of state icons that
    // stops at five. No count column and no caret.
    await expect(page.locator(".mode-proj .mode-badge")).toHaveText(["S", "Z", "R"]);
    const sir = page.locator(".mode-proj").first();
    await expect(page.locator(".mode-proj-count, .mode-proj-caret")).toHaveCount(0);
    await expect(sir.locator(".mode-proj-strip > i")).toHaveCount(5);
    await expect(sir.locator(".mode-proj-more")).toHaveText("+3");
    // The "+3" comes before the icons, and the strip ends at the right edge of the line.
    const plus = (await sir.locator(".mode-proj-more").boundingBox())!;
    const firstIcon = (await sir.locator(".mode-proj-strip > i").first().boundingBox())!;
    const line = (await sir.locator(".mode-proj-row").boundingBox())!;
    const strip = (await sir.locator(".mode-proj-strip").boundingBox())!;
    expect(plus.x + plus.width).toBeLessThanOrEqual(firstIcon.x);
    expect(line.x + line.width - (strip.x + strip.width)).toBeLessThanOrEqual(8);
    await expect(sir.locator(".mode-proj-strip > i.is-running")).toHaveCount(3);
    await expect(sir.locator(".mode-proj-strip > i.is-running").first()).toHaveClass(/ph-code/);
    await expect(sir.locator(".mode-proj-strip > i.is-waiting").first()).toHaveClass(/ph-hourglass/);
    // A sub waiting to start reads queued (a clock), apart from idle.
    await expect(page.locator(".mode-proj").nth(1).locator(".mode-proj-strip > i.is-queued")).toHaveClass(/ph-clock-countdown/);
    await expect(page.locator(".mode-proj").nth(2).locator(".mode-proj-more")).toHaveCount(0);
    await expect(page.locator(".mode-chat")).toHaveCount(0);
    await capture(page, "mode-popup-sleep-details");
    // The "+3" opens the chat names, the working ones first; the line itself opens nothing.
    await sir.locator(".mode-proj-row").click({ position: { x: 4, y: 4 } });
    await expect(page.locator(".mode-chat")).toHaveCount(0);
    await sir.locator(".mode-proj-more").click();
    await expect(sir.locator(".mode-proj-more")).toHaveAttribute("aria-expanded", "true");
    await expect(sir.locator(".mode-chat-name")).toHaveText(["Fix the login", "Day 2 build", "Staging fix", "Release gate", "Release notes", "Mode popup", "Docs sweep", "Old branch"]);
    await expect(sir.locator(".mode-chat-state").first()).toHaveText("Running");
    await capture(page, "mode-popup-sleep-details-open");
    // The other tab holds the project that keeps going and why.
    await page.locator('.mode-tab[data-tab="keeps"]').click();
    await expect(page.locator(".mode-tab.is-on")).toContainText("Keeps going");
    await expect(page.locator(".mode-proj .mode-badge")).toHaveText(["B"]);
    await expect(page.locator(".mode-proj-note")).toHaveText("own final stamps only");
    await capture(page, "mode-popup-sleep-keeps");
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
    const right = await page.locator(".mode-tab").nth(1).boundingBox();
    expect(right!.x + right!.width).toBeLessThanOrEqual(pop.x + pop.width);
    await capture(page, "mode-popup-narrow-sleep-details");
    await page.locator(".mode-proj-more").first().tap();
    for (const sel of [".mode-chat-state", ".mode-proj-more", ".mode-proj-strip", ".mode-proj-note"]) {
      for (const box of await page.locator(sel).evaluateAll((els) => els.map((e) => e.getBoundingClientRect()))) expect(box.right).toBeLessThanOrEqual(pop.x + pop.width);
    }
    await capture(page, "mode-popup-narrow-sleep-details-open");
    // The tooltip stays inside the window on the first and the last card.
    for (const id of ["normal", "sleep"]) {
      await page.locator(`.mode-info[data-mode="${id}"]`).tap();
      const tip = (await page.locator(`.mode-info[data-mode="${id}"] .mode-tip`).boundingBox())!;
      expect(tip.x).toBeGreaterThanOrEqual(0);
      expect(tip.x + tip.width).toBeLessThanOrEqual(390);
    }
  });
});

// Reviewed 2026-12-26 (Round R3a: the chat heads are gone, syncChats replaces renderSidebar, Jarvis is the way into a chat): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-27 (Jarvis home R4: the desktop has no top bar, the rail is Jarvis / Schedule / Settings with the when-done countdown at its foot, the phone bar is recorder / Jarvis / Settings and stands over Jarvis, go-home opens Jarvis): what this spec asserts is unchanged, run after it and passing.
