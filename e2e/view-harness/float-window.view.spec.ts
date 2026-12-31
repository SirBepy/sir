// asserts: src/shared/float-window/float-window.ts, src/shared/float-window/float-window.css, src/shared/float-window/float-logic.ts
// float-logic.ts re-exports the kit's flick rule (same values); this spec's flick and slow-drag cases pass unchanged.
import { test, expect, type Locator, type Page } from "@playwright/test";
import { capture, mountView, mountViewPhone } from "./harness";
import { mountFloatFixture } from "./float-window-fixture";

// The movable window (src/shared/float-window), agreed in docs/design/open-sub-under-row.html and its
// decisions file: several windows on a desktop, a Deep bar with an X, a fast flick that snaps silently to the
// first free spot and a slow drag that stays where it is let go, one box height in every state (312 px; the
// phone's sheet 400 px), Esc closing the focused window, and on a phone one bottom sheet, never a window.

const STAGE_ORIGIN = { x: 12, y: 12 };

/** A picture once the motion has settled (the pop, the glide and the fade each run under 300 ms). */
async function shoot(page: Page, what: Locator | Page, label: string): Promise<void> {
  await page.waitForTimeout(400);
  await capture(what, label);
}

/** A real mouse drag from a point to a point: `delay` 0 is a flick (a few ms a step), 30 a slow drag. */
async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }, steps: number, delay: number): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  for (let i = 1; i <= steps; i++) {
    await page.mouse.move(from.x + ((to.x - from.x) * i) / steps, from.y + ((to.y - from.y) * i) / steps);
    if (delay) await page.waitForTimeout(delay);
  }
  await page.mouse.up();
}

const row = (page: Page, key: string): Locator => page.locator(`.fx-row[data-row="${key}"]`);
const win = (page: Page, key: string): Locator => page.locator(`.fw[data-key="${key}"]:not(.is-out)`);
const wins = (page: Page): Locator => page.locator(".fw:not(.is-out)");

async function centreOfBar(page: Page, key: string): Promise<{ x: number; y: number }> {
  const b = (await win(page, key).locator(".fw-bar").boundingBox())!;
  // Left of the X, on the name: a press on the X is a click, not a drag.
  return { x: b.x + 120, y: b.y + b.height / 2 };
}

/** The window's top-left inside the stage, in px. */
async function placeOf(page: Page, key: string): Promise<{ x: number; y: number }> {
  const w = (await win(page, key).boundingBox())!;
  const s = (await page.locator(".fx-stage").boundingBox())!;
  // The stage's 1 px dashed border sits between its box and the origin its windows are placed from.
  return { x: Math.round(w.x - s.x - 1), y: Math.round(w.y - s.y - 1) };
}

/** Pixel height of a rendered element, read from its screenshot's PNG header (IHDR height is bytes 20..23). */
async function pixelHeight(el: Locator): Promise<number> {
  return (await el.screenshot()).readUInt32BE(20);
}

test.describe("float window, desktop", () => {
  test.use({ viewport: { width: 1280, height: 860 } });

  test.beforeEach(async ({ page }) => {
    await mountView(page);
    await mountFloatFixture(page, "windows");
  });

  test("a window opens under its line, follows the next line, and the same line closes it", async ({ page }) => {
    await shoot(page, page.locator(".fx-stage"), "float-window-closed");
    await row(page, "r1").click();
    await expect(wins(page)).toHaveCount(1);
    await expect(win(page, "r1")).not.toHaveClass(/is-loose/);
    const rr = (await row(page, "r1").boundingBox())!;
    const wb = (await win(page, "r1").boundingBox())!;
    expect(Math.round(wb.y - (rr.y + rr.height))).toBe(8);
    // The bar is Deep (the page background colour) with the name and an X at the top right.
    const bar = win(page, "r1").locator(".fw-bar");
    const deep = await page.evaluate(() => { const p = document.createElement("i"); p.style.color = "var(--color-background)"; document.body.appendChild(p); const c = getComputedStyle(p).color; p.remove(); return c; });
    expect(await bar.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(deep);
    // The pop scales the box for 160 ms: measure the X once it has settled.
    await expect(win(page, "r1")).not.toHaveClass(/is-new/);
    const x = (await win(page, "r1").locator(".fw-x").boundingBox())!;
    expect(Math.round(wb.x + wb.width - (x.x + x.width))).toBeLessThanOrEqual(6);
    expect(await win(page, "r1").locator(".fw-grip, .pw-grip").count()).toBe(0);
    await shoot(page, page.locator(".fx-stage"), "float-window-run");

    // A window covers the lines under it, so the next click is on a line above: the window follows it.
    await row(page, "r0").click();
    await expect(wins(page)).toHaveCount(1);
    await expect(win(page, "r0")).toHaveCount(1);
    await expect(win(page, "r1")).toHaveCount(0);
    await row(page, "r0").click();
    await expect(wins(page)).toHaveCount(0);

    await row(page, "qcut").click();
    await shoot(page, page.locator(".fx-stage"), "float-window-queue");
    await row(page, "qcut").click();
    await expect(wins(page)).toHaveCount(0);
  });

  test("a flick snaps silently to the first free spot, two and three windows at once", async ({ page }) => {
    await row(page, "r1").click();
    const bar = await centreOfBar(page, "r1");
    await drag(page, bar, { x: bar.x - 330, y: bar.y - 160 }, 8, 0);
    await expect.poll(() => placeOf(page, "r1")).toEqual(STAGE_ORIGIN);
    // Nothing is drawn for the target: no outline, no ghost, only the windows.
    await expect(page.locator(".fw-ghost, .fw-snap, .pw-ghost")).toHaveCount(0);
    await expect(win(page, "r1")).toHaveClass(/is-loose/);

    // r1 was moved, so the next line opens a new window under its own line.
    await row(page, "qcut").click();
    await expect(wins(page)).toHaveCount(2);
    await expect(win(page, "qcut")).not.toHaveClass(/is-loose/);
    // Aimed nearest the second spot down the left, with the first one taken.
    const q = await centreOfBar(page, "qcut");
    const stage = (await page.locator(".fx-stage").boundingBox())!;
    await drag(page, q, { x: stage.x + 130, y: stage.y + 330 + 18 }, 8, 0);
    await expect.poll(() => placeOf(page, "qcut")).toEqual({ x: 12, y: 332 });
    await shoot(page, page.locator(".fx-stage"), "float-window-two");

    await row(page, "f2").click();
    await expect(wins(page)).toHaveCount(3);
    await expect(win(page, "f2")).not.toHaveClass(/is-loose/);
    await shoot(page, page.locator(".fx-stage"), "float-window-three");

    // Raising: a click on a window brings it to the front.
    await win(page, "r1").locator(".fw-bar").click({ position: { x: 100, y: 10 } });
    expect(await page.evaluate(() => window.__fw!.api.front())).toBe("r1");
  });

  test("a slow drag stays exactly where it is let go and the window stays when another line opens", async ({ page }) => {
    await row(page, "r1").click();
    const before = (await win(page, "r1").boundingBox())!;
    const bar = await centreOfBar(page, "r1");
    await drag(page, bar, { x: bar.x - 90, y: bar.y + 140 }, 25, 30);
    const after = (await win(page, "r1").boundingBox())!;
    expect(Math.abs(after.x - (before.x - 90))).toBeLessThanOrEqual(2);
    expect(Math.abs(after.y - (before.y + 140))).toBeLessThanOrEqual(2);
    // Still there once the glide window has passed: nothing pulled it to a spot.
    await page.waitForTimeout(350);
    const later = (await win(page, "r1").boundingBox())!;
    expect(later).toEqual(after);
    await row(page, "qcut").click();
    await expect(wins(page)).toHaveCount(2);
  });

  test("a drag held still before letting go keeps the window where it is", async ({ page }) => {
    await row(page, "r1").click();
    const bar = await centreOfBar(page, "r1");
    const before = (await win(page, "r1").boundingBox())!;
    await page.mouse.move(bar.x, bar.y);
    await page.mouse.down();
    for (let i = 1; i <= 8; i++) await page.mouse.move(bar.x - i * 40, bar.y - i * 10);
    await page.waitForTimeout(200);
    await page.mouse.up();
    await page.waitForTimeout(350);
    // Where the pointer let go (a fast move that then rested is not a flick), not at the first spot.
    const after = (await win(page, "r1").boundingBox())!;
    expect(Math.abs(after.x - (before.x - 320))).toBeLessThanOrEqual(2);
    expect(Math.abs(after.y - (before.y - 80))).toBeLessThanOrEqual(2);
  });

  test("nothing is drawn while a window is dragged: no extra element, no outline", async ({ page }) => {
    await row(page, "r1").click();
    const bar = await centreOfBar(page, "r1");
    const count = (): Promise<number> => page.locator(".fx-stage *").count();
    const before = await count();
    await page.mouse.move(bar.x, bar.y);
    await page.mouse.down();
    for (let i = 1; i <= 6; i++) await page.mouse.move(bar.x - i * 50, bar.y - i * 25);
    await expect(win(page, "r1")).toHaveClass(/is-drag/);
    expect(await count()).toBe(before);
    expect(await page.locator(".fx-stage").evaluate((s) => [...s.querySelectorAll("*")].every((e) => getComputedStyle(e).outlineStyle === "none" || getComputedStyle(e).outlineWidth === "0px"))).toBe(true);
    await page.mouse.up();
  });

  test("a cancelled pointer ends the drag where the window is and never snaps", async ({ page }) => {
    await row(page, "r1").click();
    const bar = await centreOfBar(page, "r1");
    await page.mouse.move(bar.x, bar.y);
    await page.mouse.down();
    for (let i = 1; i <= 8; i++) await page.mouse.move(bar.x - i * 40, bar.y - i * 10);
    await page.evaluate(() => document.dispatchEvent(new PointerEvent("pointercancel", { bubbles: true })));
    await expect(win(page, "r1")).not.toHaveClass(/is-drag/);
    await page.mouse.up();
    await page.waitForTimeout(350);
    expect(await placeOf(page, "r1")).not.toEqual(STAGE_ORIGIN);
    // The listeners are gone: moving on does not move the window.
    const at = (await win(page, "r1").boundingBox())!;
    await page.mouse.move(bar.x, bar.y + 200);
    expect(await win(page, "r1").boundingBox()).toEqual(at);
  });

  test("closing a window mid-drag leaves nothing dragging", async ({ page }) => {
    await row(page, "r1").click();
    const bar = await centreOfBar(page, "r1");
    await page.mouse.move(bar.x, bar.y);
    await page.mouse.down();
    for (let i = 1; i <= 4; i++) await page.mouse.move(bar.x - i * 20, bar.y - i * 10);
    await page.evaluate(() => window.__fw!.api.close("r1"));
    await page.mouse.move(bar.x - 300, bar.y + 100);
    await page.mouse.up();
    await expect(wins(page)).toHaveCount(0);
  });

  test("every box is 312 px in every state: running, queued, finished, and on every tab", async ({ page }) => {
    for (const key of ["r1", "qcut", "f2"]) {
      await row(page, key).click();
      for (const tab of ["steps", "chat", "previews", "images", "questions"]) {
        await win(page, key).locator(`[data-fw-tab="${tab}"]`).click();
        const inner = win(page, key).locator(".fw-in");
        await expect.poll(async () => (await inner.boundingBox())!.height).toBe(312);
        // The same number read from the painted pixels, not the layout box.
        expect(await pixelHeight(inner)).toBe(312);
        if (key === "f2" && tab === "steps") await shoot(page, page.locator(".fx-stage"), "float-window-done");
      }
      await row(page, key).click();
      await expect(wins(page)).toHaveCount(0);
    }
  });

  test("Esc closes the focused window only, and focus goes back to its line", async ({ page }) => {
    await row(page, "r1").click();
    const bar = await centreOfBar(page, "r1");
    await drag(page, bar, { x: bar.x - 330, y: bar.y - 160 }, 8, 0);
    await row(page, "qcut").click();
    await expect(wins(page)).toHaveCount(2);
    await win(page, "qcut").focus();
    await page.keyboard.press("Escape");
    await expect(wins(page)).toHaveCount(1);
    await expect(win(page, "r1")).toHaveCount(1);
    expect(await page.evaluate(() => window.__fw!.focusBack)).toEqual(["qcut"]);
    await expect(row(page, "qcut")).toBeFocused();
    // With focus on no window, Esc closes nothing.
    await page.locator("body").click({ position: { x: 1270, y: 850 } });
    await page.keyboard.press("Escape");
    await expect(wins(page)).toHaveCount(1);
  });

  test("Esc still closes the window after a tab was clicked (focus stays inside it)", async ({ page }) => {
    await row(page, "r1").click();
    await win(page, "r1").locator('[data-fw-tab="chat"]').click();
    await expect(win(page, "r1").locator('[data-fw-tab="chat"]')).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(wins(page)).toHaveCount(0);
  });

  test("the X closes its window and a tab change keeps the title still", async ({ page }) => {
    await row(page, "r1").click();
    const title = win(page, "r1").locator(".fw-t");
    await title.evaluate((el) => { el.setAttribute("data-probe", "same"); });
    await win(page, "r1").locator('[data-fw-tab="chat"]').click();
    await expect(win(page, "r1").locator(".fw-tab[aria-selected=true]")).toHaveAttribute("data-fw-tab", "chat");
    await expect(title).toHaveAttribute("data-probe", "same");
    await win(page, "r1").locator(".fw-x").click();
    await expect(wins(page)).toHaveCount(0);
  });

  test("Starts after opens that chat in its own window and leaves the queued one", async ({ page }) => {
    await row(page, "qcut").click();
    await win(page, "qcut").locator('[data-fx="wait"]').click();
    await expect(wins(page)).toHaveCount(2);
    await expect(win(page, "qcut")).toHaveCount(1);
    await expect(win(page, "r0")).toHaveClass(/is-loose/);
    expect(await placeOf(page, "r0")).toEqual(STAGE_ORIGIN);
    // A second press raises it instead of opening a third.
    await win(page, "qcut").locator('[data-fx="wait"]').click();
    await expect(wins(page)).toHaveCount(2);
  });
});

test.describe("float window, phone sheet", () => {
  test.use({ hasTouch: true, viewport: { width: 360, height: 740 } });

  const sheet = (page: Page): Locator => page.locator(".msheet:not(.is-shutting) .msheet-panel.fw-sheet");

  async function tap(page: Page, loc: Locator): Promise<void> {
    const b = (await loc.boundingBox())!;
    await page.touchscreen.tap(b.x + Math.min(b.width / 2, 60), b.y + b.height / 2);
  }

  /** A finger that goes down on `from`, drags to `toY` in steps and lifts, as real touch events. */
  async function swipeDown(page: Page, from: { x: number; y: number }, toY: number): Promise<void> {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: from.x, y: from.y }] });
    for (let i = 1; i <= 10; i++) {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: from.x, y: from.y + ((toY - from.y) * i) / 10 }] });
      await page.waitForTimeout(12);
    }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  }

  test.beforeEach(async ({ page }) => {
    await mountViewPhone(page);
    await mountFloatFixture(page, "sheet");
  });

  test("one 400 px sheet in every state, swapped by another line and closed by the same line, the X and a swipe", async ({ page }) => {
    await tap(page, row(page, "r1"));
    await expect(sheet(page)).toHaveCount(1);
    const panel = sheet(page);
    await expect.poll(async () => (await panel.boundingBox())!.height).toBe(400);
    expect(await pixelHeight(panel)).toBe(400);
    // Not a window: no .fw anywhere, the sheet sits on the bottom edge.
    await expect(page.locator(".fw")).toHaveCount(0);
    await expect.poll(async () => { const b = (await panel.boundingBox())!; return Math.round(b.y + b.height); }).toBe(740);
    await shoot(page, page, "float-window-sheet-run");

    // Another line swaps the content in the same sheet: still one sheet, still 400.
    await tap(page, row(page, "qcut"));
    await expect(page.locator(".msheet")).toHaveCount(1);
    await expect(panel.locator(".fw-name")).toHaveText("question-card-narrow-submit-cutoff");
    expect(await pixelHeight(panel)).toBe(400);
    // Only the picked tab shows its word on a phone.
    const words = await panel.locator(".fw-tab span:visible").allTextContents();
    expect(words).toEqual(["Steps"]);
    await panel.locator('[data-fw-tab="previews"]').click();
    expect(await pixelHeight(panel)).toBe(400);
    await shoot(page, page, "float-window-sheet-queue");

    // The same line again closes it.
    await tap(page, row(page, "qcut"));
    await expect(page.locator(".msheet")).toHaveCount(0);

    // The X closes it.
    await tap(page, row(page, "f2"));
    await expect(sheet(page)).toHaveCount(1);
    expect(await pixelHeight(sheet(page))).toBe(400);
    await tap(page, sheet(page).locator(".fw-x"));
    await expect(page.locator(".msheet")).toHaveCount(0);

    // A real swipe down on the bar slides it away.
    await tap(page, row(page, "r1"));
    await expect(sheet(page)).toHaveCount(1);
    await page.waitForTimeout(450);
    const bar = (await sheet(page).locator(".fw-sbar").boundingBox())!;
    await swipeDown(page, { x: bar.x + 160, y: bar.y + 30 }, 700);
    await expect(page.locator(".msheet")).toHaveCount(0);
  });

  test("Esc closes the sheet", async ({ page }) => {
    await tap(page, row(page, "r1"));
    await expect(sheet(page)).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(page.locator(".msheet")).toHaveCount(0);
    expect(await page.evaluate(() => window.__fw!.focusBack)).toEqual(["r1"]);
  });
});

// Reviewed 2026-12-18 (a Plan card line opens its sub as a float window or one box under the line, Settings > Chat defaults > Open a sub as; the list is 324px): what this spec asserts is unchanged; run alone after the change, passing.
