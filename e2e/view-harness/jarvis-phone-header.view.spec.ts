// asserts: src/views/sessions/session-header.css, src/shared/mobile/voice-note-button.ts
import { test, expect, type Page } from "@playwright/test";
import { capture } from "./harness";
import { openJarvis } from "./visual-review-scenes";

// Jarvis on the phone app: the voice note button alone in the top left, the menu on the right, and no name beside the
// button (Joe, 2026-12-31). A phone browser has no recorder bridge, so it keeps the name.

test.use({ hasTouch: true, isMobile: true });

/** The Android WebView's recorder bridge, handed over before the page boots. */
async function fakeRecorder(page: Page): Promise<void> {
  await page.addInitScript(() => {
    (window as unknown as { ConductorVoice: unknown }).ConductorVoice = {
      state: () => JSON.stringify({ bridgeVersion: 2, supported: true, status: "idle", recordingId: null, elapsedMs: 0, error: null, micPermission: true }),
      start: () => '{"ok":true,"result":"started"}',
      stop: () => '{"ok":true}',
      list: () => "[]",
      openRecorder: () => '{"ok":true}',
    };
  });
}

const header = (page: Page) => page.locator("#session-pane > .session-header");

test.describe("view-harness / Jarvis's phone header", () => {
  test("the app's header is the voice note button on the left and the menu on the right, with no name", async ({ page }) => {
    await fakeRecorder(page);
    await openJarvis(page, "phone", {});
    const mic = header(page).locator(".voice-note-btn");
    await expect(mic).toBeVisible();
    const box = (await mic.boundingBox())!;
    expect(box.x).toBeLessThan(40);
    await expect(header(page).locator(".title")).toHaveCSS("visibility", "hidden");
    await expect(header(page).locator(".jarvis-kebab-btn, #viewMoreBtn").first()).toBeVisible();
    // The SPA's own bottom bar is switched off (recorder-place.ts): nothing of it is on screen.
    await expect(page.locator("#phone-nav")).toBeHidden();
    await capture(page, "phone-tabs-built-jarvis-feed");
    await page.locator('#session-pane .cdp-tab[data-key="dashboard"]').tap();
    await expect(page.locator('#session-pane .cdp-page[data-key="dashboard"] [data-zone="usage"]')).toBeVisible();
  });

  test("a phone browser, with no recorder, keeps the name", async ({ page }) => {
    await openJarvis(page, "phone", {});
    await expect(header(page).locator(".voice-note-btn")).toHaveCount(0);
    await expect(header(page).locator(".title")).toHaveCSS("visibility", "visible");
    await expect(header(page).locator(".title")).toHaveText("Jarvis");
  });
});
