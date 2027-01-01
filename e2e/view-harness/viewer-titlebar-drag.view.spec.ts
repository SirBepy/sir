// Reviewed 2026-12-17 (the fullscreen view re-reads its local pictures on open and exit, retries a refused read, and has a Reload button in the top bar): what this spec asserts is unchanged, run after it and passing.
import { test, expect, type Page } from "@playwright/test";
import { mountView } from "./harness";

// asserts: src/shared/window-titlebar.css, src/shared/chat/chat-overlays.css, src/views/sessions/permission-modal-preview-fullscreen.css, src/shared/window-titlebar.ts
// The Windows title bar is the window's grab handle (data-tauri-drag-region). A fullscreen
// picture viewer (the image lightbox, a question's own picture) used to be fixed at inset 0
// and painted over it, so with a picture open the window could not be moved. The viewers now
// start below the bar, and the bar stays the topmost thing at the top edge.

test.use({ userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36" });

/** Mounts the real title bar (window-titlebar.ts), which needs Tauri, Windows and the Chats window. */
async function mountTitlebar(page: Page): Promise<void> {
  await mountView(page);
  await page.evaluate(async () => {
    const tauri = (window as unknown as { __TAURI__: Record<string, unknown> }).__TAURI__;
    tauri.window = {
      getCurrentWindow: () => ({
        label: "session-chats",
        minimize: async () => {},
        toggleMaximize: async () => {},
        close: async () => {},
        isMaximized: async () => false,
        onResized: async () => () => {},
      }),
    };
    (await import("/shared/window-titlebar.ts")).initWindowTitlebar();
  });
  await expect(page.locator("#win-titlebar")).toBeVisible();
  // The off-canvas side menu slides out of the top-left corner while the page's CSS and entrance animations settle; it covers the bar until then.
  await page.waitForFunction(() => document.getAnimations().length === 0 && (document.getElementById("sidemenu")?.getBoundingClientRect().right ?? 0) <= 0);
}

/** What is topmost at a point in the bar's own row, away from its buttons: the drag region wins or it does not. */
const dragRegionAt = (page: Page, x: number): Promise<boolean> =>
  page.evaluate((px) => !!document.elementFromPoint(px, 12)?.closest("[data-tauri-drag-region]"), x);

test.describe("view-harness / a fullscreen viewer leaves the title bar draggable", () => {
  test("the image lightbox starts below the title bar", async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 700 });
    await mountTitlebar(page);
    expect(await dragRegionAt(page, 120)).toBe(true);

    await page.evaluate(async () => {
      const lightbox = await import("/shared/chat/lightbox.ts");
      lightbox.openLightbox({ type: "text", content: "hello", filename: "note.txt" }, null);
    });
    await expect(page.locator(".lightbox-overlay")).toBeVisible();

    const bar = (await page.locator("#win-titlebar").boundingBox())!;
    const overlay = (await page.locator(".lightbox-overlay").boundingBox())!;
    expect(overlay.y).toBeGreaterThanOrEqual(bar.y + bar.height - 0.5);
    expect(await dragRegionAt(page, 120)).toBe(true);
    // The viewer still fills everything under the bar.
    expect(overlay.y + overlay.height).toBeCloseTo(700, 0);
  });

  test("a question's own picture, opened fullscreen, starts below the title bar", async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 700 });
    await mountTitlebar(page);
    await page.evaluate(async () => {
      const { createPreviewFullscreen } = await import("/views/sessions/permission-modal/preview-fullscreen.ts");
      const questions = [{
        question: "Which tower?", header: "Tower v2, round 4", domain: "ux", multiSelect: false,
        options: [{ label: "A" }, { label: "B" }],
        preview: `<div style="padding:10px">picture</div>`,
      }];
      const fs = createPreviewFullscreen({
        questions: questions as never, selections: new Map(), hasSummary: false, answerBox: false,
        answeredAt: () => false, pick: () => {}, toggle: () => {}, goToTab: () => {},
        activeTab: () => 0, onAnswerSlot: () => {},
      });
      fs.openQuestion(0);
    });
    await expect(page.locator(".auq-fs")).toBeVisible();

    const bar = (await page.locator("#win-titlebar").boundingBox())!;
    const overlay = (await page.locator(".auq-fs").boundingBox())!;
    expect(overlay.y).toBeGreaterThanOrEqual(bar.y + bar.height - 0.5);
    expect(await dragRegionAt(page, 120)).toBe(true);
    // Its own close button is still inside the window, under the bar.
    const close = (await page.locator('.auq-fs [data-fs="close"]').boundingBox())!;
    expect(close.y).toBeGreaterThanOrEqual(bar.y + bar.height - 0.5);
  });

  test("with no title bar (macOS, Linux, the phone) the viewer still fills the window", async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 700 });
    await mountView(page);
    await page.evaluate(async () => {
      const lightbox = await import("/shared/chat/lightbox.ts");
      lightbox.openLightbox({ type: "text", content: "hello", filename: "note.txt" }, null);
    });
    const overlay = (await page.locator(".lightbox-overlay").boundingBox())!;
    expect(overlay.y).toBe(0);
  });
});
// Reviewed 2027-01-01 (a sideways drag on the fullscreen preview scrolls a row of pictures inside the page before it pages options; image-zoom-pan.ts gained an optional drag-claim hook): nothing this spec asserts changed, and it passes.
