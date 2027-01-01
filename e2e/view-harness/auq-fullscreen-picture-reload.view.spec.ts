// asserts: src/views/sessions/permission-modal/preview-fullscreen.ts, src/views/sessions/permission-modal/option-preview-images.ts, src/views/sessions/permission-modal/option-previews.ts, src/views/sessions/permission-modal-preview-fullscreen.css
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect, type Page } from "@playwright/test";
import type { Question } from "../../src/views/sessions/permission-modal/types";
import { capture, mountView, mountViewPhone, SESSIONS_BASE_INVOKE, sessionInstance, waitForPaneSettled, openChat } from "./harness";

// Joe, 2026-12-17: on the Mac a fullscreen preview stayed fully white. It painted once and never
// asked for its pictures again. Now it reads on open and on exit, asks again about 3 s after a
// refused read (twice at most), and has a Reload button. Here the host refuses every read first and
// serves later; the frame and the strip must go from the "Picture unavailable" tile to the picture.
// (A Reload that joins a background read the link dropped asks again: pinned in the vitest file.)

const PNG = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../../src-tauri/icons/128x128.png")).toString("base64");
const DESKTOP = { width: 1280, height: 900 };
const PHONE = { width: 360, height: 780 };

const QUESTION: Question = {
  question: "Which look?", header: "Memory look", domain: "ux",
  options: ["a", "b"].map((n) => ({
    label: n.toUpperCase(), description: `${n} desc`,
    preview: `<div style="padding:10px;background:var(--color-surface)"><img style="width:100%" src="file:///C:/shots/${n}.png"></div>`,
  })),
};

type Win = Window & { __readMode: string; __reads: string[] };

/** read_image_file answers per `__readMode` ("refuse" or "serve"), before the harness's own mock. */
async function wrapReads(page: Page): Promise<void> {
  await page.addInitScript((png: string) => {
    const w = window as unknown as Win & { __TAURI__?: unknown };
    w.__readMode = "refuse";
    w.__reads = [];
    let tauri: unknown;
    Object.defineProperty(window, "__TAURI__", {
      configurable: true,
      get: () => tauri,
      set: (v: { core: { invoke: (c: string, a?: { path: string }) => Promise<unknown> } }) => {
        const orig = v.core.invoke;
        v.core.invoke = (cmd, args) => {
          if (cmd !== "read_image_file") return orig(cmd, args);
          w.__reads.push(args!.path);
          return w.__readMode === "serve"
            ? Promise.resolve({ mime: "image/png", base64: png })
            : Promise.reject(new Error("outside every project root"));
        };
        tauri = v;
      },
    });
  }, PNG);
}

const setMode = (page: Page, mode: "refuse" | "serve") => page.evaluate((m) => { (window as unknown as Win).__readMode = m; }, mode);
const reads = (page: Page) => page.evaluate(() => (window as unknown as Win).__reads.length);

async function openCard(page: Page): Promise<void> {
  await page.evaluate(async (question) => {
    const mod = await import("/views/sessions/permission-modal/question-ui.ts");
    mod.renderQuestionUI({
      // No id or session: a card the daemon does not list is dropped by the phone's answered gate.
      questions: [question], submitLabel: "Submit",
      submitIcon: "ph-paper-plane-right", cancelLabel: "Skip", onSubmit: () => {}, onCancel: () => {},
    });
  }, QUESTION);
  await page.locator(".prompt-card").waitFor();
}

const FS = ".auq-fs";
const frameImg = (page: Page) => page.frameLocator(`${FS} .auq-fs__frame`).locator("img");
const thumbImg = (page: Page, i: number) => page.frameLocator(`${FS} [data-fs-thumb="${i}"] .auq-fs__thumb-frame`).locator("img");
const isPicture = (el: HTMLImageElement) => el.complete && el.naturalWidth > 0 && el.src.startsWith("data:image/png");
const isTile = (el: HTMLImageElement) => el.complete && el.naturalWidth > 0 && el.src.startsWith("data:image/svg+xml");
const reload = (page: Page) => page.locator(`${FS} [data-fs="reload"]`);

test.describe("view-harness / AUQ fullscreen preview reloads its pictures (desktop)", () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await wrapReads(page);
    await mountView(page);
  });

  test("a refused read ends as the tile, never white, and the retry brings the picture", async ({ page }) => {
    await openCard(page);
    await page.locator(".prompt-panel.is-active .prompt-opt__expand").first().click();
    await expect(page.locator(FS)).toBeVisible();
    await expect.poll(() => frameImg(page).evaluate(isTile)).toBe(true);
    await expect.poll(() => thumbImg(page, 1).evaluate(isTile)).toBe(true);
    await expect(reload(page)).toHaveAttribute("title", "Reload pictures");
    await capture(page, "fullscreen-reload-desktop-refused");

    // The host serves it now; the view asks again about 3 s after the refusal.
    await setMode(page, "serve");
    await expect.poll(() => frameImg(page).evaluate(isPicture), { timeout: 8000 }).toBe(true);
    await expect.poll(() => thumbImg(page, 0).evaluate(isPicture)).toBe(true);
    await expect.poll(() => thumbImg(page, 1).evaluate(isPicture)).toBe(true);
    await capture(page, "fullscreen-reload-desktop-served");
  });

  test("after the retries run out the Reload button reads again", async ({ page }) => {
    await openCard(page);
    await page.locator(".prompt-panel.is-active .prompt-opt__expand").first().click();
    // The card's own read, the open and two retries: two pictures each.
    await page.waitForFunction(() => (window as unknown as Win).__reads.length >= 8, undefined, { timeout: 12000 });
    await page.waitForTimeout(500);
    const settled = await reads(page);
    expect(await frameImg(page).evaluate(isTile)).toBe(true);
    await page.waitForTimeout(3500);
    expect(await reads(page)).toBe(settled);

    await setMode(page, "serve");
    await reload(page).click();
    await expect.poll(() => frameImg(page).evaluate(isPicture)).toBe(true);
    await expect.poll(() => thumbImg(page, 1).evaluate(isPicture)).toBe(true);
    expect(await reads(page)).toBeGreaterThan(settled);
  });

  test("leaving fullscreen reads again and the card's own frame shows the picture", async ({ page }) => {
    await openCard(page);
    await page.locator(".prompt-panel.is-active .prompt-opt__expand").first().click();
    await expect.poll(() => frameImg(page).evaluate(isTile)).toBe(true);
    await setMode(page, "serve");
    await page.locator(`${FS} [data-fs="close"]`).click();
    await expect(page.locator(FS)).toHaveCount(0);
    const cardImg = page.frameLocator(".prompt-panel.is-active .prompt-opt__frame").first().locator("img");
    await expect.poll(() => cardImg.evaluate(isPicture)).toBe(true);
  });
});

test.describe("view-harness / AUQ fullscreen preview reloads its pictures (phone)", () => {
  test.use({ hasTouch: true, viewport: PHONE });

  test("the Reload button is whole at 360 px and a real tap on it brings the picture", async ({ page }) => {
    await page.setViewportSize(PHONE);
    let mode: "refuse" | "serve" = "refuse";
    let calls = 0;
    const SESSION = sessionInstance();
    await mountViewPhone(page, {
      view: "sessions",
      invoke: { ...SESSIONS_BASE_INVOKE, list_instances: [SESSION], get_active_sessions: [SESSION] },
    });
    // Registered after the harness's own route, so it answers first.
    await page.route("**/api/rpc", async (route) => {
      const body = route.request().postDataJSON() as { method: string };
      if (body.method !== "read_image_file") { await route.fallback(); return; }
      calls++;
      if (mode === "serve") await route.fulfill({ json: { mime: "image/png", base64: PNG } });
      else await route.fulfill({ status: 500, json: { message: "outside every project root" } });
    });
    await openChat(page, SESSION.session_id);
    await waitForPaneSettled(page);
    await openCard(page);
    await page.locator(".prompt-panel.is-active .prompt-stage__hit").tap();
    await expect(page.locator(FS)).toBeVisible();
    await expect.poll(() => frameImg(page).evaluate(isTile)).toBe(true);
    // The card's own read, the open and two retries.
    await expect.poll(() => calls, { timeout: 12000 }).toBeGreaterThanOrEqual(6);
    await page.waitForTimeout(500);
    const settled = calls;

    // Not hidden, not oversized, the same size as the close button beside it, wholly on screen.
    const btn = (await reload(page).boundingBox())!;
    const close = (await page.locator(`${FS} [data-fs="close"]`).boundingBox())!;
    expect(btn.width).toBe(close.width);
    expect(btn.height).toBe(close.height);
    expect(btn.x).toBeGreaterThanOrEqual(0);
    expect(btn.x + btn.width).toBeLessThanOrEqual(PHONE.width);
    await capture(page, "fullscreen-reload-phone-refused");

    mode = "serve";
    await page.touchscreen.tap(btn.x + btn.width / 2, btn.y + btn.height / 2);
    await expect.poll(() => frameImg(page).evaluate(isPicture)).toBe(true);
    expect(calls).toBeGreaterThan(settled);
    await capture(page, "fullscreen-reload-phone-served");
  });
});
// Reviewed 2026-12-21 (clarify column on the question card, header control and sheet): run after the change and it passes.
// Reviewed 2026-12-22 (a question can carry the `current` domain and badge, pc-2016): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-22 (option badges show on the picture stage's name line and filmstrip thumbnails, and badge-chips.ts now builds the chips): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-24 (a question can carry a copy block and an option a sound play chip, pc-2027 and pc-2010): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-28 (the question card's head is the asking chat's project icon with its chat type on the corner, then the card's title or the chat's name; it stays beside the askers picker): run after the change and it passes.
// Reviewed 2027-01-01 (a sideways drag on the fullscreen preview scrolls a row of pictures inside the page before it pages options; image-zoom-pan.ts gained an optional drag-claim hook): nothing this spec asserts changed, and it passes.
