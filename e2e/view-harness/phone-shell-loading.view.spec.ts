// asserts: android/src/index.html
// asserts: android/src/app.js
// asserts: android/src/voice.js
// asserts: android/src/voice.css
// asserts: android/src/style.css
// asserts: android/src/connect-eta.js
// asserts: android/src/handoff-view.js
import { test, expect, type Page } from "@playwright/test";
import { pathToFileURL } from "node:url";
import path from "node:path";
import { capture } from "./harness";

// The phone's bundled shell page (android/src, the first thing Joe sees while the PC wakes): a loading screen
// with an estimate of when the PC will answer instead of the recorder, the recorder one tap away on the top left,
// and no navigation bar anywhere (Joe, 2026-12-31). The page is the real one with the Tauri bridge and the native
// recorder bridge stubbed.

const PHONE = { width: 393, height: 852 };
test.use({ hasTouch: true, isMobile: true });
const SHELL_URL = pathToFileURL(path.resolve(process.cwd(), "android/src/index.html")).toString();
const ENDPOINT = "b".repeat(64);

interface ShellOptions {
  /** Waits (ms) the shell has timed on earlier starts. */
  history?: number[];
}

/** Opens the shell on a phone that has paired a PC whose tunnel is still coming up. `window.__pcAnswers()` lets it answer. */
async function openShell(page: Page, o: ShellOptions = {}): Promise<void> {
  await page.setViewportSize(PHONE);
  await page.addInitScript(([endpoint, history]) => {
    localStorage.setItem("conductor_iroh_id", endpoint as string);
    if (history) localStorage.setItem("cc_connect_ms_v1", JSON.stringify(history));
    else localStorage.removeItem("cc_connect_ms_v1");
    const w = window as unknown as Record<string, unknown>;
    // Leaving for the PC must not navigate the test page away: the handoff target is only recorded.
    w.__tauriCalls = [];
    w.__TAURI_INTERNALS__ = {
      invoke: (cmd: string): Promise<unknown> => {
        (w.__tauriCalls as string[]).push(cmd);
        if (cmd === "plugin:app|version") return Promise.resolve("0.2.189");
        if (cmd === "start_iroh_tunnel") return Promise.resolve(5555);
        if (cmd === "probe_iroh_tunnel") return new Promise((resolve) => { w.__pcAnswers = () => resolve(null); });
        return Promise.resolve(null);
      },
    };
    let status = "idle";
    w.ConductorVoice = {
      state: () => JSON.stringify({ status, supported: true, micPermission: true, elapsedMs: 0, error: null }),
      list: () => "[]",
      start: () => { status = "recording"; return JSON.stringify({ result: "ok" }); },
      stop: () => { status = "idle"; return JSON.stringify({ result: "ok" }); },
      level: () => JSON.stringify({ level: 0.3 }),
      dismissError: () => "{}",
    };
  }, [ENDPOINT, o.history ?? null] as const);
  await page.goto(SHELL_URL);
}

const eta = (page: Page) => page.locator("#connecting-eta");

test.describe("view-harness / phone shell: loading screen", () => {
  test("a cold start shows the loading screen with the usual wait, not the recorder, and no navigation bar", async ({ page }) => {
    await openShell(page, { history: [20_000, 30_000, 40_000] });
    await expect(page.locator("#connecting-screen")).toBeVisible();
    await expect(page.locator("#connecting-status")).toHaveText("Reaching your PC…");
    await expect(eta(page)).toHaveText("Usually ready in about 30 seconds");
    await expect(page.locator("#connecting-bar")).toBeVisible();
    await expect(page.locator("#voice-screen")).toBeHidden();
    await expect(page.locator("#voice-nav, .vnav, .vnav-btn")).toHaveCount(0);
    await capture(page, "phone-tabs-built-loading-known");
  });

  test("with no timed start it guesses ten seconds and says it is a guess", async ({ page }) => {
    await openShell(page);
    await expect(eta(page)).toHaveText("Should be ready in about 10 seconds");
    await expect(page.locator("#connecting-bar")).toBeVisible();
    await capture(page, "phone-tabs-built-loading-unknown");
  });

  test("a wait longer than the usual one says so instead of counting past it", async ({ page }) => {
    await openShell(page, { history: [1_000, 1_000, 1_000] });
    await expect(eta(page)).toHaveText("Taking longer than the usual 1 second", { timeout: 4000 });
    await expect(page.locator("#connecting-bar")).toBeHidden();
  });

  test("once the PC answers the screen says it is loading the app, not waiting", async ({ page }) => {
    await openShell(page, { history: [30_000] });
    await page.waitForTimeout(600);
    // A 204 cancels the navigation, so the shell page stays to be read.
    await page.route(/127\.0\.0\.1:5555/, (route) => route.fulfill({ status: 204 }));
    const left = page.waitForRequest(/127\.0\.0\.1:5555\/\?shellv=0\.2\.189/);
    await page.evaluate(() => (window as unknown as { __pcAnswers: () => void }).__pcAnswers());
    await left;
    await expect(page.locator("#connecting-status")).toHaveText("Connected. Loading the app from your PC…");
  });

  test("the top-left button opens the recorder, which has no bar, and Back returns to the loading screen", async ({ page }) => {
    await openShell(page, { history: [30_000] });
    const mic = page.locator("#connecting-voice-btn");
    const box = (await mic.boundingBox())!;
    expect(box.x).toBeLessThan(40);
    expect(box.y).toBeLessThan(80);
    await mic.tap();
    await expect(page.locator("#voice-screen")).toBeVisible();
    await expect(page.locator("#rec-btn")).toBeVisible();
    await expect(page.locator("#pc-bar .pc-bar-text span")).toContainText("Reaching your PC…");
    await expect(page.locator("#voice-nav, .vnav, .vnav-btn")).toHaveCount(0);
    await capture(page, "phone-tabs-built-recorder");
    await page.locator("#rec-back").tap();
    await expect(page.locator("#voice-screen")).toBeHidden();
    await expect(page.locator("#connecting-screen")).toBeVisible();
  });

  test("a PC that answers while the recorder is open waits for a tap, and Back from a recording shows Open Sir", async ({ page }) => {
    await openShell(page, { history: [30_000] });
    await page.locator("#connecting-voice-btn").tap();
    await page.locator("#rec-btn").tap();
    await page.waitForTimeout(700);
    await page.evaluate(() => (window as unknown as { __pcAnswers: () => void }).__pcAnswers());
    await expect(page.locator("#pc-open")).toBeVisible();
    await expect(page.locator("#pc-bar .pc-bar-text span")).toHaveText("PC ready");
    expect(page.url()).toBe(SHELL_URL);
    // Under the recorder the loading screen has stopped waiting and offers the way on.
    await expect(page.locator("#connecting-status")).toHaveText("Your PC is ready.");
    await expect(page.locator("#connecting-open-btn")).toBeVisible();
    // The wait just timed is kept for the next start's estimate.
    const kept = await page.evaluate(() => JSON.parse(localStorage.getItem("cc_connect_ms_v1") ?? "[]") as number[]);
    expect(kept).toHaveLength(2);
    expect(kept[0]).toBe(30_000);
    expect(kept[1]!).toBeGreaterThanOrEqual(700);
    // Back out of the recorder is Open Sir: it leaves for the PC's own app, with the shell version.
    const left = page.waitForRequest(/127\.0\.0\.1:5555\/\?shellv=0\.2\.189/);
    await page.locator("#rec-back").tap();
    await left;
  });
});
