// Reviewed 2026-12-17 (the fullscreen view re-reads its local pictures on open and exit, retries a refused read, and has a Reload button in the top bar): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-17 (a fullscreen question picture now starts below the Windows title bar): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-10 (a question card draws a linked page only from that question's own preview_slug, never a card-wide guess, and the reply slide draws none): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-09 (a short plain reply sits above question 1 instead of being a slide): this spec's cards carry no reply, what it asserts is unchanged, and it passes.
// Reviewed 2026-12-08 (new card top: type and name left, number right, progress line, pictures first): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-07 (a question card can carry the chat's reply as a first slide, and the Feed keeps it dismissed): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-03 (shared message field: every box is one component, Send only sends, attachments sit inside the field): run after the change and it passes.
// Reviewed 2026-12-02: a question card that arrives while Joe is typing mounts as its bar (startMinimized) and opens on send, after 10 s of quiet or on a click, and the desktop card covers the composer again; nothing this spec asserts changed, and it passes (run of every dependent spec).
// Reviewed 2026-11-15: the question card gained an `ordered` question type (tap options in sequence to number them); nothing this spec asserts changed, and it passes (full run of the dependent specs).
// Reviewed 2026-11-12: the card header's asker chip became an avatar for a sub and a "Main chat" chip for a main chat (C5, asker-face.ts); this spec's contract is unchanged and it passes.
// Reviewed 2026-11-11: the Undo hold on sends and card answers is gone (a send or answer goes out at once); nothing this spec asserts depends on it, and it passes.
// Reviewed 2026-11-10 (stale question cards): the answer card announces itself so the dashboard leaves the question open by the message box out of Waiting on you, Skip settles its transcript card in place, a reopen swaps to the daemon prompt only when it asks the same, and Skip marks naming an old daemon id fall back to time matching; nothing this spec asserts changed, and it passes.
// Reviewed 2026-11-10: the question card pads the scroller cardPaddedScroller picks (this pane's transcript as before, or the chat dashboard's body while it shows), active-session.ts detaches the chat dashboard on dismount, and a read-only session keeps Messages; nothing this spec asserts changed, and it passes.
// Reviewed 2026-11-05: quiet daemon cards (a checkup yields, no dot), the mode-set nudge, the draft header dressing, the statusbar model sync and the sub-aware /close chip touch permission-modal and the sessions chrome; this spec's contract is unchanged and it passes.
// Reviewed 2026-10-29: question cards now re-expand from their collapsed bar on re-open/re-announce, a parked question is shown only while the daemon still lists it, and an already-answered one is dropped (answered-gate.ts) - this spec's contract is unchanged and it passes.
// Reviewed 2026-10-27: types.ts's QuestionDraft gained an optional per-option `notes` map (AUQ option notes) - additive, no change to this spec's contract.
import { test, expect, type Page } from "@playwright/test";
import { mountView } from "./harness";
import type { Question } from "../../src/views/sessions/permission-modal/types";

// asserts: src/views/sessions/permission-modal/preview-fullscreen.ts, src/views/sessions/permission-modal/option-preview-doc.ts, src/shared/chat/composer-menu.ts, src/views/sessions/permission-modal-preview-fullscreen.css
// Fullscreen option previews: a tile's corner button or a tap on the stage
// picture opens it at the full screen size (zoomable), options page left/right along the bottom,
// a thumbnail's tick picks and moves to the next question - fullscreen again when that one
// has previews, the normal card when not. Back = previous question, X = card.

const DESKTOP = { width: 1280, height: 900 };
const PHONE = { width: 393, height: 852 };

const frag = (label: string) =>
  `<div class="probe" style="padding:10px;background:var(--color-surface);color:var(--color-text)">${label}</div>`;
const opt = (label: string) => ({ label, description: `${label} desc`, preview: frag(label) });

const visual = (header: string, labels: string[], multiSelect = false): Question => ({
  question: `${header}?`, header, domain: "ux", multiSelect, options: labels.map(opt),
});
const plain: Question = { question: "Plain?", header: "Plain", domain: "arch", options: [{ label: "X" }, { label: "Y" }] };

declare global {
  interface Window {
    // Must stay identical to auq-flow.view.spec.ts's declaration (TS2717).
    __auqResult?: { submitted?: Record<string, string | string[]>; cancelled?: boolean; extra?: string };
  }
}

async function openCard(page: Page, questions: Question[], extra: { supportsExtras?: boolean } = {}): Promise<void> {
  await mountView(page);
  await page.evaluate(async ({ qs, extra }) => {
    const mod = await import("/views/sessions/permission-modal/question-ui.ts");
    window.__auqResult = {};
    mod.renderQuestionUI({
      ...extra,
      questions: qs,
      submitLabel: "Submit",
      submitIcon: "ph-paper-plane-right",
      cancelLabel: "Skip",
      onSubmit: (answers) => { window.__auqResult!.submitted = answers; },
      onCancel: () => { window.__auqResult!.cancelled = true; },
    });
  }, { qs: questions, extra });
  await page.locator(".prompt-card").waitFor();
}

const fs = ".auq-fs";
const fsLabel = (page: Page) => page.locator(`${fs} .auq-fs__label`).textContent();
const tick = (page: Page, i: number) => page.locator(`${fs} [data-fs-tick="${i}"]`);
const fsProbe = (page: Page) => page.frameLocator(`${fs} .auq-fs__frame`).locator(".probe");
const activePanel = (page: Page) =>
  page.evaluate(() => Number(document.querySelector<HTMLElement>(".prompt-panel.is-active")?.dataset.panel));
const pickedAt = (page: Page, qi: number) =>
  page.evaluate((qi) => Array.from(document.querySelectorAll<HTMLInputElement>(`.prompt-panel[data-panel="${qi}"] .prompt-opt > input:checked`)).map((i) => i.dataset.label), qi);

test.describe("view-harness / AUQ fullscreen preview", () => {
  test("a page taller than the screen is shrunk to fit, so its bottom is not cut off", async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    const tall = (label: string) =>
      `<div style="height:2400px;display:flex;flex-direction:column;justify-content:space-between;background:var(--color-surface);color:var(--color-text)"><span>${label}</span><span class="bottom-mark">bottom of ${label}</span></div>`;
    const q: Question = {
      question: "Tall?", header: "Tall", domain: "ux",
      options: ["A", "B"].map((label) => ({ label, description: `${label} desc`, preview: tall(label) })),
    };
    await openCard(page, [q]);
    await page.locator(".prompt-panel.is-active .prompt-opt__expand").first().click();
    await expect(page.locator(fs)).toBeVisible();
    const mark = page.frameLocator(`${fs} .auq-fs__frame`).locator(".bottom-mark");
    await expect(mark).toBeVisible();
    // The marker sits at the bottom of a 2400px page: it is only on screen if
    // the page was scaled down to the view's height.
    await expect.poll(async () => {
      const view = await page.locator(`${fs} .auq-fs__view`).boundingBox();
      const box = await mark.boundingBox();
      return Boolean(view && box && box.y >= view.y - 1 && box.y + box.height <= view.y + view.height + 1);
    }).toBe(true);
  });

  test("a page with vh-sized parts is still fully shown after the frame is stretched to its height", async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    // A vh part grows when the frame is stretched, so the height measured at the
    // view's size is too short for the stretched layout.
    const vh = (label: string) =>
      `<div style="background:var(--color-surface);color:var(--color-text)"><div style="height:20vh">${label}</div><div style="height:1500px"></div><div class="bottom-mark" style="height:24px">bottom of ${label}</div></div>`;
    const q: Question = {
      question: "Vh?", header: "Vh", domain: "ux",
      options: ["A", "B"].map((label) => ({ label, description: `${label} desc`, preview: vh(label) })),
    };
    await openCard(page, [q]);
    await page.locator(".prompt-panel.is-active .prompt-opt__expand").first().click();
    await expect(page.locator(fs)).toBeVisible();
    const mark = page.frameLocator(`${fs} .auq-fs__frame`).locator(".bottom-mark");
    await expect(mark).toBeVisible();
    await expect.poll(async () => {
      const view = await page.locator(`${fs} .auq-fs__view`).boundingBox();
      const box = await mark.boundingBox();
      return Boolean(view && box && box.y >= view.y - 1 && box.y + box.height <= view.y + view.height + 1);
    }).toBe(true);
  });

  test("desktop: a tile opens fullscreen at the full view size, arrows page, a tick advances", async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await openCard(page, [visual("First", ["A", "B", "C"]), visual("Second", ["D", "E"]), plain]);

    await page.locator(".prompt-panel.is-active .prompt-opt__expand").nth(1).click();
    await expect(page.locator(fs)).toBeVisible();
    await expect.poll(() => fsLabel(page)).toBe("B");
    await expect(fsProbe(page)).toHaveText("B");
    await expect(page.locator(`${fs} .auq-fs__qcount`)).toHaveText("1/3");

    // Not cropped: the frame fills everything between the top bar and the bottom
    // bands (the option bar and the written answer box).
    const frame = await page.locator(`${fs} .auq-fs__frame`).boundingBox();
    const top = (await page.locator(`${fs} .auq-fs__top`).boundingBox())!;
    const bar = (await page.locator(`${fs} .auq-fs__bar`).boundingBox())!;
    expect(frame!.width).toBeGreaterThan(DESKTOP.width - 4);
    expect(frame!.height).toBeCloseTo(bar.y - (top.y + top.height), 0);
    expect(frame!.height).toBeGreaterThan(DESKTOP.height - 260);

    await page.locator(`${fs} [data-fs="next"]`).click();
    await expect.poll(() => fsLabel(page)).toBe("C");
    await expect(page.locator(`${fs} [data-fs="next"]`)).toBeDisabled();
    await page.keyboard.press("ArrowLeft");
    await expect.poll(() => fsLabel(page)).toBe("B");
    await page.screenshot({ path: ".for_bepy/screenshots/_specs/auq-preview-fullscreen-desktop.png" });

    // B's tick picks it and moves to question 2, which has previews: still fullscreen.
    await tick(page, 1).click();
    await expect(page.locator(`${fs} .auq-fs__qcount`)).toHaveText("2/3");
    await expect.poll(() => fsLabel(page)).toBe("D");
    expect(await pickedAt(page, 0)).toEqual(["B"]);
    expect(await activePanel(page)).toBe(1);

    // Question 3 has no previews: back to the normal card on it.
    await tick(page, 0).click();
    await expect(page.locator(fs)).toHaveCount(0);
    await expect.poll(() => activePanel(page)).toBe(2);
    expect(await pickedAt(page, 1)).toEqual(["D"]);
    expect(await page.evaluate(() => window.__auqResult?.submitted)).toBeUndefined();
  });

  test("desktop: clicking a tile's picture picks the option and does not zoom; the corner button zooms", async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    // Multi-select, so the pick does not auto-advance off the panel.
    await openCard(page, [visual("First", ["A", "B", "C"], true), plain]);

    await page.locator(".prompt-panel.is-active .prompt-opt__pic").nth(1).click({ position: { x: 20, y: 60 } });
    await expect(page.locator(fs)).toHaveCount(0);
    expect(await pickedAt(page, 0)).toEqual(["B"]);

    await page.locator(".prompt-panel.is-active .prompt-opt__expand").nth(2).click();
    await expect(page.locator(fs)).toBeVisible();
    await expect.poll(() => fsLabel(page)).toBe("C");
    expect(await pickedAt(page, 0)).toEqual(["B"]);
  });

  test("back steps to the previous question, X returns to the card on the same one", async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await openCard(page, [visual("First", ["A", "B"]), visual("Second", ["C", "D"])]);

    await page.locator(".prompt-panel.is-active .prompt-opt__expand").first().click();
    await tick(page, 0).click();
    await expect(page.locator(`${fs} .auq-fs__qcount`)).toHaveText("2/2");

    await page.locator(`${fs} [data-fs="back"]`).click();
    await expect(page.locator(`${fs} .auq-fs__qcount`)).toHaveText("1/2");
    // Re-entering a question shows its current pick.
    await expect.poll(() => fsLabel(page)).toBe("A");
    expect(await activePanel(page)).toBe(0);

    await page.locator(`${fs} [data-fs="close"]`).click();
    await expect(page.locator(fs)).toHaveCount(0);
    expect(await activePanel(page)).toBe(0);

    // Escape closes too, and never skips the question.
    await page.locator(".prompt-panel.is-active .prompt-opt__expand").first().click();
    await page.keyboard.press("Escape");
    await expect(page.locator(fs)).toHaveCount(0);
    expect(await page.evaluate(() => window.__auqResult?.cancelled)).toBeUndefined();
  });

  test("multi-select: the ticks toggle, and the box's Send moves on once something is picked", async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await openCard(page, [visual("Many", ["A", "B", "C"], true), plain]);

    await page.locator(".prompt-panel.is-active .prompt-opt__expand").first().click();
    const send = page.locator(`${fs} .composer-send`);
    await expect(page.locator(`${fs} [data-fs="advance"]`)).toBeHidden();
    await expect(send).toBeEnabled();

    await tick(page, 0).click();
    await expect(tick(page, 0)).toHaveAttribute("aria-pressed", "true");
    await tick(page, 1).click();
    await expect.poll(() => fsLabel(page)).toBe("B");
    expect(await pickedAt(page, 0)).toEqual(["A", "B"]);
    await tick(page, 1).click();
    expect(await pickedAt(page, 0)).toEqual(["A"]);

    await expect(send).toBeEnabled();
    await send.click();
    await expect(page.locator(fs)).toHaveCount(0);
    await expect.poll(() => activePanel(page)).toBe(1);
  });

  test("the thumbnail strip jumps to an option and marks the picked one", async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await openCard(page, [visual("First", ["A", "B", "C"], true)]);
    await page.locator(".prompt-panel.is-active .prompt-opt__expand").first().click();

    const thumbs = page.locator(`${fs} .auq-fs__thumb`);
    await expect(thumbs).toHaveCount(3);
    await expect(page.frameLocator(`${fs} [data-fs-thumb="2"] .auq-fs__thumb-frame`).locator(".probe")).toHaveText("C");

    await thumbs.nth(2).click();
    await expect.poll(() => fsLabel(page)).toBe("C");
    await expect(fsProbe(page)).toHaveText("C");
    await expect(thumbs.nth(2)).toHaveClass(/is-current/);

    await expect(tick(page, 2)).toHaveAttribute("aria-pressed", "false");
    await tick(page, 2).click();
    await expect(tick(page, 2)).toHaveAttribute("aria-pressed", "true");
    await expect(tick(page, 0)).toHaveAttribute("aria-pressed", "false");
  });

  test("option text floats over the preview, and hiding it is remembered across cards", async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await openCard(page, [visual("First", ["A", "B"])]);
    await page.evaluate(() => localStorage.removeItem("cc.auqFullscreen.optionText"));
    await page.locator(".prompt-panel.is-active .prompt-opt__expand").first().click();

    const desc = page.locator(`${fs} .auq-fs__desc`);
    await expect(desc).toBeVisible();
    await expect(desc).toHaveText("A desc");
    // Over the preview, not taking height from it.
    const view = await page.locator(`${fs} .auq-fs__view`).boundingBox();
    const box = await desc.boundingBox();
    expect(box!.y + box!.height).toBeLessThanOrEqual(view!.y + view!.height);

    await page.locator(`${fs} [data-fs="text"]`).click();
    await expect(desc).toBeHidden();
    await expect(page.locator(`${fs} [data-fs="text"]`)).toHaveAttribute("aria-pressed", "false");

    // A new card starts with the text hidden.
    await page.locator(`${fs} [data-fs="close"]`).click();
    await openCard(page, [visual("Again", ["X", "Y"])]);
    await page.locator(".prompt-panel.is-active .prompt-opt__expand").first().click();
    await expect(page.locator(`${fs} .auq-fs__desc`)).toBeHidden();
    await page.locator(`${fs} [data-fs="text"]`).click();
    await expect(page.locator(`${fs} .auq-fs__desc`)).toHaveText("X desc");
    await page.screenshot({ path: ".for_bepy/screenshots/_specs/auq-preview-fullscreen-text.png" });
  });

  test("wheel zooms the preview in", async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await openCard(page, [visual("First", ["A", "B"])]);
    await page.locator(".prompt-panel.is-active .prompt-opt__expand").first().click();
    const view = page.locator(`${fs} .auq-fs__view`);
    await view.hover();
    await page.mouse.wheel(0, -300);
    await expect.poll(() => page.locator(`${fs} .auq-fs__canvas`).evaluate((el) => el.style.transform)).toMatch(/scale\((?!1\))/);
  });

  test.describe("phone", () => {
    test.use({ hasTouch: true });

    test("tapping the stage opens fullscreen; a sideways drag pages options", async ({ page }) => {
      await page.setViewportSize(PHONE);
      await openCard(page, [visual("First", ["A", "B", "C"])]);

      await page.locator(".prompt-panel.is-active .prompt-stage__hit").click();
      await expect(page.locator(fs)).toBeVisible();
      await expect.poll(() => fsLabel(page)).toBe("A");
      expect(await pickedAt(page, 0)).toEqual([]);

      const view = await page.locator(`${fs} .auq-fs__view`).boundingBox();
      const y = view!.y + view!.height / 2;
      await page.mouse.move(view!.x + 300, y);
      await page.mouse.down();
      await page.mouse.move(view!.x + 150, y, { steps: 5 });
      await page.mouse.move(view!.x + 60, y, { steps: 5 });
      await page.mouse.up();
      await expect.poll(() => fsLabel(page)).toBe("B");
      // Only the shown option's thumbnail is outlined (polled: buttons
      // transition their border colour).
      const borders = () => page.locator(`${fs} .auq-fs__thumb`).evaluateAll((els) => els.map((el) => getComputedStyle(el).borderTopColor));
      await expect.poll(async () => { const b = await borders(); return b[0] === b[2] && b[1] !== b[0]; }).toBe(true);

      // Each tick sits wholly inside the strip, so none is clipped by it.
      const strip = (await page.locator(`${fs} .auq-fs__strip`).boundingBox())!;
      const mark = (await tick(page, 1).boundingBox())!;
      expect(mark.width).toBeGreaterThanOrEqual(28);
      expect(mark.y).toBeGreaterThanOrEqual(strip.y);
      await page.screenshot({ path: ".for_bepy/screenshots/_specs/auq-preview-fullscreen-phone.png" });

      // Single question, no review panel: a tick picks and returns to the card,
      // where Submit is.
      await tick(page, 1).click();
      await expect(page.locator(fs)).toHaveCount(0);
      expect(await pickedAt(page, 0)).toEqual(["B"]);
    });

    test("the written answer box docks edge to edge under the preview and clears the keyboard", async ({ page }) => {
      await page.setViewportSize(PHONE);
      await openCard(page, [visual("First", ["A", "B"])]);
      await page.locator(".prompt-panel.is-active .prompt-stage__hit").click();

      const row = page.locator(`${fs} .composer-field`);
      const box = (await row.boundingBox())!;
      expect(box.width).toBe(PHONE.width);
      expect(box.y + box.height).toBeCloseTo(PHONE.height, 0);

      // mobile-keyboard.ts's two marks for an open keyboard the page did not resize for.
      await page.evaluate(() => {
        document.documentElement.setAttribute("data-mobile-keyboard", "");
        document.documentElement.style.setProperty("--keyboard-inset", "300px");
      });
      const raised = (await row.boundingBox())!;
      expect(raised.y + raised.height).toBeCloseTo(PHONE.height - 300, 0);
    });
  });

  test("the written answer box sits under the preview, and its \"+\" menu shows above it", async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await openCard(page, [visual("First", ["A", "B"])], { supportsExtras: true });
    await page.locator(".prompt-panel.is-active .prompt-opt__expand").first().click();

    const input = page.locator(`${fs} .composer-textarea`);
    const bar = (await page.locator(`${fs} .auq-fs__bar`).boundingBox())!;
    expect((await input.boundingBox())!.y).toBeGreaterThanOrEqual(bar.y + bar.height);

    await input.fill("keys stay in the box");
    await input.press("ArrowLeft");
    await expect.poll(() => fsLabel(page)).toBe("A");

    // The topmost element at the menu's own middle is the menu, not the preview.
    await page.locator(`${fs} .composer-plus:visible`).first().click();
    const onTop = await page.locator(".composer-menu-popover").evaluate((el) => {
      const r = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    });
    expect(onTop).toBe(true);
    await page.keyboard.press("Escape");
    await expect(page.locator(".composer-menu-popover")).toHaveCount(0);
    await expect(page.locator(fs)).toBeVisible();

    await page.screenshot({ path: ".for_bepy/screenshots/_specs/auq-preview-fullscreen-answer.png" });
    await page.locator(`${fs} [data-fs="close"]`).click();
    await expect(page.locator(".prompt-card .prompt-q__other-input")).toHaveValue("keys stay in the box");
  });
  // A screenshot in a fixed-width wrapper, the way chats post them.
  const shot = `<svg xmlns='http://www.w3.org/2000/svg' width='1280' height='720'><rect width='1280' height='720' fill='teal'/></svg>`;
  const wide = `<div style="width:640px"><img class="shot" style="width:100%" src="data:image/svg+xml,${encodeURIComponent(shot)}"></div>`;

  test("a picture wider than the phone is whole on the card and fullscreen", async ({ page }) => {
    await page.setViewportSize(PHONE);
    await openCard(page, [{ question: "Wide?", header: "Wide", domain: "ux", preview: wide, options: [{ label: "A" }, { label: "B" }] }]);

    const onCard = page.frameLocator(".prompt-qpic__frame").locator(".shot");
    const cardFrame = (await page.locator(".prompt-qpic__frame").boundingBox())!;
    await expect.poll(async () => (await onCard.evaluate((el) => el.getBoundingClientRect().right)) <= cardFrame.width).toBe(true);
    await page.screenshot({ path: ".for_bepy/screenshots/_specs/wide-card-phone.png" });

    await page.locator(".prompt-qpic").click();
    const img = page.frameLocator(`${fs} .auq-fs__frame`).locator(".shot");
    await expect.poll(async () => {
      const box = await img.boundingBox();
      return !!box && box.x >= 0 && box.x + box.width <= PHONE.width && box.width > PHONE.width * 0.9;
    }).toBe(true);
    await page.screenshot({ path: ".for_bepy/screenshots/_specs/wide-fullscreen-phone.png" });
  });

  // A row of phone screenshots in its own sideways scroller, the way a "revised look" card posts them.
  const phoneShot = (n: number) =>
    `<svg xmlns='http://www.w3.org/2000/svg' width='240' height='520'><rect width='240' height='520' fill='hsl(${n * 60} 45% 35%)'/><text x='120' y='260' fill='white' font-size='40' text-anchor='middle'>${n}</text></svg>`;
  const row = `<div class="row" style="display:flex;gap:12px;width:100%;overflow-x:auto">${[1, 2, 3, 4, 5].map((n) =>
    `<img class="shot" style="flex:0 0 auto;width:240px;height:520px" src="data:image/svg+xml,${encodeURIComponent(phoneShot(n))}">`).join("")}</div>`;

  test.describe("phone row of pictures", () => {
    test.use({ hasTouch: true });

    const rowLeft = (page: Page) =>
      page.frameLocator(`${fs} .auq-fs__frame`).locator(".row").evaluate((el) => el.scrollLeft);
    const dragSideways = async (page: Page, from: number, to: number) => {
      const view = (await page.locator(`${fs} .auq-fs__view`).boundingBox())!;
      const y = view.y + view.height / 2;
      await page.mouse.move(view.x + from, y);
      await page.mouse.down();
      await page.mouse.move(view.x + (from + to) / 2, y, { steps: 4 });
      await page.mouse.move(view.x + to, y, { steps: 4 });
      await page.mouse.up();
    };

    test("a question picture whose pictures run past the screen scrolls sideways by touch", async ({ page }) => {
      await page.setViewportSize(PHONE);
      await openCard(page, [{ question: "Look?", header: "Revised look", domain: "ux", preview: row, options: [{ label: "A" }, { label: "B" }] }]);
      await page.locator(".prompt-qpic").click();
      await expect(page.locator(fs)).toBeVisible();
      await expect(page.frameLocator(`${fs} .auq-fs__frame`).locator(".shot").nth(4)).toBeAttached();
      await page.screenshot({ path: ".for_bepy/screenshots/_specs/row-fullscreen-phone-before.png" });

      await dragSideways(page, 300, 60);
      await expect.poll(() => rowLeft(page)).toBeGreaterThan(150);
      await expect(page.locator(fs)).toHaveClass(/auq-fs--plain/);
      await page.screenshot({ path: ".for_bepy/screenshots/_specs/row-fullscreen-phone-after.png" });

      await dragSideways(page, 60, 340);
      await expect.poll(() => rowLeft(page)).toBeLessThan(60);
      // Still at fit zoom: a scrolled row is not a zoom or a tap.
      expect(await page.locator(`${fs} .auq-fs__canvas`).evaluate((el) => el.style.transform)).toMatch(/scale\(1\)/);
    });

    test("an option's picture row scrolls before a sideways drag pages to the next option", async ({ page }) => {
      await page.setViewportSize(PHONE);
      await openCard(page, [{ question: "Look?", header: "Look", domain: "ux", options: [{ label: "A", preview: row }, { label: "B", preview: row }] }]);
      await page.locator(".prompt-panel.is-active .prompt-stage__hit").click();
      await expect.poll(() => fsLabel(page)).toBe("A");

      await dragSideways(page, 300, 60);
      await expect.poll(() => rowLeft(page)).toBeGreaterThan(150);
      expect(await fsLabel(page)).toBe("A");
    });
  });

  test("on a phone the \"+\" opens a bottom sheet", async ({ page }) => {
    await page.setViewportSize(PHONE);
    await openCard(page, [plain], { supportsExtras: true });
    await page.locator(".composer-textarea:visible").first().click();
    await page.locator(".composer-plus:visible").first().click();

    const panel = page.locator(".msheet.composer-menu-popover .msheet-panel");
    await expect.poll(async () => {
      const b = (await panel.boundingBox())!;
      return [b.x, b.width, Math.round(b.y + b.height)];
    }).toEqual([0, PHONE.width, PHONE.height]);
    await expect(panel.locator(".msheet-row")).toContainText(["Attach image", "Attach file"]);
    expect(await page.evaluate(() => document.activeElement?.matches("textarea"))).toBe(false);
    await page.screenshot({ path: ".for_bepy/screenshots/_specs/plus-sheet-phone.png" });

    await page.locator(".msheet-dim").click({ position: { x: 20, y: 20 } });
    await expect(page.locator(".composer-menu-popover")).toHaveCount(0);
  });
});
// Reviewed 2026-12-15 (message box: removed chips narrow away, the box height follows its content, a live dictation is held across a card redraw): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-21 (clarify column on the question card, header control and sheet): run after the change and it passes.
// Reviewed 2026-12-22 (a question can carry the `current` domain and badge, pc-2016): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-24 (a question can carry a copy block and an option a sound play chip, pc-2027 and pc-2010): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-28 (the question card's head is the asking chat's project icon with its chat type on the corner, then the card's title or the chat's name; it stays beside the askers picker): run after the change and it passes.
