import { expect, test, type Page } from "@playwright/test";
import { mountView, mountViewPhone, SESSIONS_BASE_INVOKE, sessionInstance, openChat } from "./harness";

// asserts: src/shared/chat/composer-field.ts, src/shared/chat/camera-capture.ts, src/shared/chat/camera-capture.css
// "Take a photo" in the message box's "+" menu. On a desktop it opens the capture dialog over a fake
// camera (a canvas stream standing in for getUserMedia): starting, live, captured, and the quiet
// messages for no camera and denied access; every way out leaves no camera track running, and Use
// photo lands the shot as an ordinary image chip. On an Android or iOS phone it opens the camera app
// through the box's file input with `capture` set.

type Camera = "ok" | "denied" | "none";

declare global {
  interface Window {
    __camTracks?: MediaStreamTrack[];
    __camRelease?: () => void;
  }
}

/** Replaces getUserMedia before the app boots. "ok" answers only once __camRelease() is called, so
 *  the starting state can be seen; the stream is a moving canvas so the preview is not a still. */
async function fakeCamera(page: Page, mode: Camera): Promise<void> {
  await page.addInitScript((mode: Camera) => {
    window.__camTracks = [];
    const gate = new Promise<void>((r) => { window.__camRelease = r; });
    const getUserMedia = async (): Promise<MediaStream> => {
      if (mode === "denied") throw new DOMException("Permission denied", "NotAllowedError");
      if (mode === "none") throw new DOMException("Requested device not found", "NotFoundError");
      await gate;
      const canvas = document.createElement("canvas");
      canvas.width = 640;
      canvas.height = 480;
      const ctx = canvas.getContext("2d")!;
      let t = 0;
      const draw = (): void => {
        const g = ctx.createLinearGradient(0, 0, 640, 480);
        g.addColorStop(0, "#2b3a55");
        g.addColorStop(1, "#5b7db1");
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, 640, 480);
        ctx.fillStyle = "#f4d35e";
        ctx.beginPath();
        ctx.arc(320 + Math.sin(t / 20) * 120, 240, 60, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#fff";
        ctx.font = "28px sans-serif";
        ctx.fillText("fake camera", 240, 420);
        t++;
      };
      draw();
      setInterval(draw, 33);
      const stream = canvas.captureStream(30);
      window.__camTracks!.push(...stream.getTracks());
      return stream;
    };
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia } });
  }, mode);
}

async function openDesktopComposer(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 860 });
  const sess = sessionInstance({ busy: false, awaiting: "done" });
  await mountView(page, {
    view: "sessions",
    invoke: { ...SESSIONS_BASE_INVOKE, list_instances: [sess], get_active_sessions: [sess], paste_attachment: "/data/chat-attachments/sess/photo.jpg" },
  });
  await openChat(page, "s1");
  await page.locator("#session-pane .session-composer .composer-textarea").first().waitFor();
}

const plus = (page: Page) => page.locator("#session-pane .session-composer .composer-plus:visible").first();
const dialog = (page: Page) => page.locator(".cam-capture");
const tracksLive = (page: Page) =>
  page.evaluate(() => (window.__camTracks ?? []).filter((t) => t.readyState !== "ended").length);

async function openTakePhoto(page: Page): Promise<void> {
  await plus(page).click();
  const row = page.locator(".composer-menu-popover [data-idx]", { hasText: "Take a photo" });
  await expect(page.locator(".composer-menu-popover [data-idx]")).toHaveText(["Attach image", "Take a photo", "Attach file"]);
  await row.click();
  await expect(dialog(page)).toHaveClass(/is-open/);
}

test.describe("view-harness / composer Take a photo (desktop)", () => {
  test("the + menu offers Take a photo between the two attach rows", async ({ page }) => {
    await fakeCamera(page, "ok");
    await openDesktopComposer(page);
    await plus(page).click();
    await expect(page.locator(".composer-menu-popover [data-idx]")).toHaveText(["Attach image", "Take a photo", "Attach file"]);
    await expect(page.locator(".composer-menu-popover [data-idx] i.ph-camera")).toHaveCount(1);
    await page.screenshot({ path: ".for_bepy/screenshots/_specs/take-photo-menu-desktop.png" });
  });

  test("starting, live, captured, then Use photo attaches it as an image and the camera is off", async ({ page }) => {
    await fakeCamera(page, "ok");
    await openDesktopComposer(page);
    await openTakePhoto(page);

    await expect(dialog(page)).toHaveAttribute("data-state", "starting");
    await expect(dialog(page).locator(".cam-capture__loading")).toBeVisible();
    await expect(dialog(page).locator(".cam-capture__take")).toBeDisabled();
    const card = dialog(page).locator(".cam-capture__card");
    // Measured once the enter scale has settled.
    await page.waitForTimeout(250);
    const startBox = await card.boundingBox();
    await page.screenshot({ path: ".for_bepy/screenshots/_specs/take-photo-starting.png" });

    await page.evaluate(() => window.__camRelease!());
    await expect(dialog(page)).toHaveAttribute("data-state", "live");
    await expect.poll(() => dialog(page).locator("video").evaluate((v: HTMLVideoElement) => v.videoWidth)).toBe(640);
    expect(await tracksLive(page)).toBe(1);
    await page.waitForTimeout(250);
    await page.screenshot({ path: ".for_bepy/screenshots/_specs/take-photo-live.png" });
    // Every state keeps one card size, so nothing jumps as the camera comes up.
    expect(await card.boundingBox()).toEqual(startBox);

    await dialog(page).locator(".cam-capture__take").click();
    await expect(dialog(page)).toHaveAttribute("data-state", "captured");
    // Reviewing the still needs no camera.
    expect(await tracksLive(page)).toBe(0);
    await page.waitForTimeout(250);
    await page.screenshot({ path: ".for_bepy/screenshots/_specs/take-photo-captured.png" });
    expect(await card.boundingBox()).toEqual(startBox);

    await dialog(page).locator(".cam-capture__use").click();
    await expect(dialog(page)).toHaveCount(0);
    const chip = page.locator("#session-pane .session-composer .composer-attachments .attachment").first();
    await expect(chip).toBeVisible();
    await expect(chip.locator("img")).toHaveCount(1);
    expect(await tracksLive(page)).toBe(0);
    await page.screenshot({ path: ".for_bepy/screenshots/_specs/take-photo-attached.png" });
  });

  test("Retake turns the camera back on; Escape closes and turns it off", async ({ page }) => {
    await fakeCamera(page, "ok");
    await openDesktopComposer(page);
    await openTakePhoto(page);
    await page.evaluate(() => window.__camRelease!());
    await expect(dialog(page)).toHaveAttribute("data-state", "live");
    await dialog(page).locator(".cam-capture__take").click();
    await dialog(page).locator(".cam-capture__retake").click();
    await expect(dialog(page)).toHaveAttribute("data-state", "live");
    expect(await tracksLive(page)).toBe(1);

    await page.keyboard.press("Escape");
    await expect(dialog(page)).toHaveCount(0);
    expect(await tracksLive(page)).toBe(0);
    await expect(page.locator("#session-pane .session-composer .composer-attachments .attachment")).toHaveCount(0);
  });

  test("closing while the camera is still starting leaves no track running", async ({ page }) => {
    await fakeCamera(page, "ok");
    await openDesktopComposer(page);
    await openTakePhoto(page);
    await dialog(page).locator(".cam-capture__cancel").click();
    await page.evaluate(() => window.__camRelease!());
    await expect(dialog(page)).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => window.__camTracks!.length)).toBe(1);
    expect(await tracksLive(page)).toBe(0);
  });

  for (const [mode, text, shot] of [
    ["denied", "Camera access is blocked", "take-photo-denied"],
    ["none", "No camera found", "take-photo-no-camera"],
  ] as const) {
    test(`${mode}: a quiet message in the dialog, not a blank box`, async ({ page }) => {
      await fakeCamera(page, mode);
      await openDesktopComposer(page);
      await openTakePhoto(page);
      await expect(dialog(page)).toHaveAttribute("data-state", "error");
      await expect(dialog(page).locator(".cam-capture__error")).toBeVisible();
      await expect(dialog(page).locator(".cam-capture__error-text")).toContainText(text);
      await expect(dialog(page).locator(".cam-capture__retry")).toBeVisible();
      await page.waitForTimeout(250);
      await page.screenshot({ path: `.for_bepy/screenshots/_specs/${shot}.png` });
    });
  }
});

test.describe("view-harness / composer Take a photo (phone)", () => {
  test.use({
    isMobile: true,
    hasTouch: true,
    userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36",
  });

  test("the sheet offers Take a photo, and it opens the camera through the file input", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    const sess = sessionInstance({ busy: false, awaiting: "done" });
    await mountViewPhone(page, {
      view: "sessions",
      invoke: { ...SESSIONS_BASE_INVOKE, list_instances: [sess], get_active_sessions: [sess] },
    });
    await openChat(page, "s1");
    await page.locator("#session-pane .session-composer .composer-textarea").first().waitFor();
    await page.locator("#session-pane .session-composer .composer-plus:visible").first().click();
    const rows = page.locator(".msheet.composer-menu-popover .msheet-row");
    await expect(rows).toHaveText(["Attach image", "Take a photo", "Attach file"]);
    await page.waitForTimeout(350);
    await page.screenshot({ path: ".for_bepy/screenshots/_specs/take-photo-menu-phone.png" });

    const chooser = page.waitForEvent("filechooser");
    await rows.filter({ hasText: "Take a photo" }).click();
    const input = (await chooser).element();
    expect(await input.getAttribute("accept")).toBe("image/*");
    expect(await input.getAttribute("capture")).toBe("environment");
    await expect(page.locator(".cam-capture")).toHaveCount(0);
  });
});

// Reviewed 2026-12-29 (Jarvis's box lists projects on @, a new project picker row in the caret popup): what this spec asserts is unchanged, run after the change.
// Reviewed 2026-12-31 (pc-2062: Jarvis's box lists projects on # instead of @, @ stays on files): what this spec asserts is unchanged, run after the change and passing.
