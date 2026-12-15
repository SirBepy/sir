import { expect, test, type Page } from "@playwright/test";
import { capture, mountView, mountViewPhone } from "./harness";

// asserts: src/shared/cc-select/cc-select.ts, src/shared/cc-select/cc-select.css
// The app's dropdown drawn for real: a boxed trigger, a popover that hangs from it with a check on
// the picked row, Escape that shuts only the list, and on a phone the shared bottom sheet.

const INVOKE = {
  get_version_info: { version: "0.2.145", build_date: "2026-11-05", installed_at: null },
  get_update_state: { state: "up-to-date" },
  get_settings_load_notice: null,
};

/** Puts two dropdowns on the page (one boxed with optgroups, one quiet and long) through the real module. */
async function addSelects(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await import("/shared/cc-select/cc-select.ts");
    const host = document.createElement("div");
    host.id = "ccs-host";
    host.style.cssText = "position:fixed;left:24px;top:24px;z-index:5;display:flex;flex-direction:column;gap:16px;width:260px;color:var(--color-text)";
    const many = Array.from({ length: 14 }, (_, i) => `<option value="v${i}">v0.2.${171 - i} · Dec ${14 - (i % 14)}</option>`).join("");
    host.innerHTML = `
      <cc-select id="boxed" aria-label="Voice"><optgroup label="Female"><option value="a">Ava</option><option value="b">Bea</option><option value="x" disabled>Eve (offline)</option></optgroup><optgroup label="Male"><option value="c" selected>Cal</option><option value="d">Dan</option></optgroup></cc-select>
      <cc-select id="quiet" quiet aria-label="Change version">${many}</cc-select>`;
    document.body.appendChild(host);
    (window as unknown as { __keys: number }).__keys = 0;
    document.addEventListener("keydown", () => { (window as unknown as { __keys: number }).__keys++; });
  });
}

test.describe("cc-select on a desktop", () => {
  test.use({ viewport: { width: 900, height: 700 } });

  test("boxed trigger, popover from its left edge, check on the picked row, Escape shuts only the list", async ({ page }) => {
    await mountView(page, { view: "settings-about", invoke: INVOKE });
    await addSelects(page);
    const trigger = page.locator("#boxed .ccs-trigger");
    await expect(trigger).toBeVisible();

    // The label sits in the middle of the box, to the pixel.
    const [tb, vb] = await Promise.all([trigger.boundingBox(), page.locator("#boxed .ccs-value").boundingBox()]);
    expect(tb!.height).toBeGreaterThanOrEqual(34);
    expect(Math.abs((tb!.y + tb!.height / 2) - (vb!.y + vb!.height / 2))).toBeLessThan(1);
    expect(await trigger.evaluate((el) => getComputedStyle(el).borderTopWidth)).toBe("1px");

    await trigger.click();
    const pop = page.locator(".ccs-pop.is-open");
    await expect(pop).toBeVisible();
    await page.waitForTimeout(250); // the grow-in
    const pb = (await pop.boundingBox())!;
    expect(Math.abs(pb.x - tb!.x)).toBeLessThan(1.5);
    expect(pb.y).toBeGreaterThan(tb!.y + tb!.height);
    expect(pb.width).toBeGreaterThanOrEqual(tb!.width - 1);

    // Rows are 32px, the picked one is bold with a visible check, the others keep the check's room but hide it.
    const rows = pop.locator(".ccs-row");
    expect(await rows.count()).toBe(5);
    for (const h of await rows.evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height))) expect(h).toBe(32);
    const picked = pop.locator(".ccs-row.is-picked");
    await expect(picked).toHaveText("Cal");
    expect(await picked.evaluate((el) => getComputedStyle(el).fontWeight)).toBe("600");
    expect(await picked.locator(".ccs-check").evaluate((el) => getComputedStyle(el).opacity)).toBe("1");
    expect(await rows.first().locator(".ccs-check").evaluate((el) => getComputedStyle(el).opacity)).toBe("0");
    // The label's text is vertically centred in its row.
    const [rb, lb] = await Promise.all([picked.boundingBox(), picked.locator(".ccs-row-label").boundingBox()]);
    expect(Math.abs((rb!.y + rb!.height / 2) - (lb!.y + lb!.height / 2))).toBeLessThan(1);
    // Hovering a row leaves every box where it was.
    const before = await rows.evaluateAll((els) => els.map((e) => JSON.stringify(e.getBoundingClientRect())));
    await rows.first().hover();
    expect(await rows.evaluateAll((els) => els.map((e) => JSON.stringify(e.getBoundingClientRect())))).toEqual(before);
    await capture(page, "cc-select-desktop-open");

    // Keys: the disabled row is skipped, Escape shuts the list and nothing else sees it.
    await page.evaluate(() => { (window as unknown as { __keys: number }).__keys = 0; });
    // The pointer was on the first row (Ava): Bea, then Cal, because Eve is disabled.
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await expect(pop.locator(".ccs-row.is-active")).toHaveText("Cal");
    await page.keyboard.press("Escape");
    await expect(page.locator(".ccs-pop.is-open")).toHaveCount(0);
    await expect(trigger).toBeFocused();
    expect(await page.evaluate(() => (window as unknown as { __keys: number }).__keys)).toBe(2);

    // Enter on a row picks it, fires one change and shows it.
    await page.evaluate(() => { (window as unknown as { __n: number }).__n = 0; document.getElementById("boxed")!.addEventListener("change", () => { (window as unknown as { __n: number }).__n++; }); });
    await trigger.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    // Opened on Cal, one ArrowDown lands on Dan.
    await expect(page.locator("#boxed .ccs-value")).toHaveText("Dan");
    expect(await page.evaluate(() => (window as unknown as { __n: number }).__n)).toBe(1);
  });

  test("a long list has a search box, the quiet trigger has no box until the pointer is on it", async ({ page }) => {
    await mountView(page, { view: "settings-about", invoke: INVOKE });
    await addSelects(page);
    const trigger = page.locator("#quiet .ccs-trigger");
    expect(await trigger.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe("rgba(0, 0, 0, 0)");
    expect(await trigger.evaluate((el) => getComputedStyle(el).borderTopColor)).toBe("rgba(0, 0, 0, 0)");
    await trigger.click();
    const pop = page.locator(".ccs-pop.is-open");
    await expect(pop.locator(".ccs-search-input")).toBeFocused();
    await page.waitForTimeout(250);
    await capture(page, "cc-select-desktop-quiet-search");
    await page.keyboard.type("0.2.165");
    await expect(pop.locator(".ccs-row")).toHaveCount(1);
    await page.keyboard.press("Enter");
    await expect(page.locator("#quiet .ccs-value")).toContainText("0.2.165");
    // The list stays inside the window from this anchor, short or tall.
    await trigger.click();
    const box = (await page.locator(".ccs-pop.is-open").boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(700);
    expect(box.x).toBeGreaterThanOrEqual(0);
  });

  test("the list is exactly as wide as its trigger, never past the window, never clipped, flips up at the bottom", async ({ page }) => {
    await mountView(page, { view: "settings-about", invoke: INVOKE });
    await page.evaluate(async () => {
      await import("/shared/cc-select/cc-select.ts");
      const long = "A very long option label that would never fit inside a narrow dropdown box at all";
      const many = Array.from({ length: 12 }, (_, i) => `<option value="v${i}">v0.2.${171 - i}</option>`).join("");
      const mk = (id: string, css: string, inner: string, tag = "div"): void => {
        const el = document.createElement(tag);
        el.id = id;
        el.style.cssText = css;
        el.innerHTML = inner;
        document.body.appendChild(el);
      };
      // Far right of a narrow panel, with a long label.
      mk("edge", "position:fixed;right:4px;top:80px;width:170px;z-index:5", `<cc-select id="s-edge" aria-label="Edge"><option value="a">${long}</option><option value="b">Short</option></cc-select>`);
      // Inside an overflow:hidden box that is smaller than the list.
      mk("clip", "position:fixed;left:40px;top:200px;width:200px;height:60px;overflow:hidden;z-index:5;background:var(--color-surface)", `<cc-select id="s-clip" aria-label="Clipped"><option value="a">One</option><option value="b">Two</option><option value="c">Three</option><option value="d">${long}</option></cc-select>`);
      // Bottom of the window.
      mk("low", "position:fixed;left:300px;bottom:6px;width:220px;z-index:5", `<cc-select id="s-low" aria-label="Low">${many}</cc-select>`);
      // A quiet trigger, as in What's new.
      mk("quietbox", "position:fixed;left:300px;top:120px;z-index:5", `<cc-select id="s-quiet" quiet aria-label="Version">${many}</cc-select>`);
    });
    const vw = 900;
    const vh = 700;
    for (const id of ["s-edge", "s-clip", "s-low", "s-quiet"]) {
      const trigger = page.locator(`#${id} .ccs-trigger`);
      const tb = (await trigger.boundingBox())!;
      await trigger.click();
      const pop = page.locator(".ccs-pop.is-open");
      await expect(pop).toBeVisible();
      await page.waitForTimeout(250);
      const pb = (await pop.boundingBox())!;
      // A quiet trigger can be narrower than a readable list: the list takes the boxed minimum then.
      expect(Math.abs(pb.width - Math.max(tb.width, 176)), `${id} width`).toBeLessThan(1);
      expect(pb.x, `${id} left`).toBeGreaterThanOrEqual(8 - 0.5);
      expect(pb.x + pb.width, `${id} right`).toBeLessThanOrEqual(vw - 8 + 0.5);
      expect(pb.y, `${id} top`).toBeGreaterThanOrEqual(0);
      expect(pb.y + pb.height, `${id} bottom`).toBeLessThanOrEqual(vh);
      // Nothing cuts the list off: the element under its middle is the list itself.
      const hit = await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest(".ccs-pop"), { x: pb.x + pb.width / 2, y: pb.y + pb.height / 2 });
      expect(hit, `${id} not covered or clipped`).toBe(true);
      // No row grows past the list: long labels are cut, not widened.
      expect(await pop.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), `${id} no sideways overflow`).toBe(true);
      // Room below: the list hangs under the trigger, never above it.
      if (id !== "s-low") expect(pb.y, `${id} under the trigger`).toBeGreaterThanOrEqual(tb.y + tb.height);
      if (id === "s-low") expect(pb.y + pb.height, "flipped above the trigger").toBeLessThanOrEqual(tb.y);
      if (id === "s-edge") {
        const label = pop.locator(".ccs-row-label").first();
        expect(await label.getAttribute("title")).toContain("A very long option label");
        expect(await label.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
      }
      await capture(page, `cc-select-width-${id}`);
      await page.keyboard.press("Escape");
      await expect(page.locator(".ccs-pop.is-open")).toHaveCount(0);
    }
  });
});

test.describe("cc-select on a phone", () => {
  test.use({ viewport: { width: 390, height: 780 } });

  test("opens the shared bottom sheet with 48px rows, the picked row checked, and a tap picks", async ({ page }) => {
    await mountViewPhone(page, { view: "settings-about", invoke: INVOKE });
    await page.locator(".about-phone-version").waitFor();
    await addSelects(page);
    await page.locator("#quiet .ccs-trigger").click();
    const sheet = page.locator(".msheet.ccs-sheet");
    await expect(sheet).toBeVisible();
    await expect(page.locator(".ccs-pop")).toHaveCount(0);
    await expect(sheet.locator(".ccs-search-input")).toBeVisible();
    await expect(sheet.locator(".ccs-search-input")).not.toBeFocused();
    await expect.poll(() => sheet.locator(".msheet-panel").evaluate((el) => el.getBoundingClientRect().bottom)).toBeGreaterThan(779);
    for (const h of await sheet.locator(".ccs-row").evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height))) expect(Math.round(h)).toBeGreaterThanOrEqual(48);
    // The label is vertically centred in its 48px row.
    // Both boxes in one read: the sheet's spring may still be settling between two reads.
    const off = await sheet.locator(".ccs-row").first().evaluate((row) => {
      const r = row.getBoundingClientRect();
      const l = row.querySelector(".ccs-row-label")!.getBoundingClientRect();
      return Math.abs(r.top + r.height / 2 - (l.top + l.height / 2));
    });
    expect(off).toBeLessThan(1);
    await expect(sheet.locator(".ccs-row.is-picked")).toHaveCount(1);
    await capture(page, "cc-select-phone-sheet");
    await sheet.locator(".ccs-row").nth(3).click();
    await expect(page.locator(".msheet")).toHaveCount(0);
    await expect(page.locator("#quiet .ccs-value")).toContainText("0.2.168");
  });

  test("optgroups show their headers in the sheet and Escape shuts only the sheet", async ({ page }) => {
    await mountViewPhone(page, { view: "settings-about", invoke: INVOKE });
    await page.locator(".about-phone-version").waitFor();
    await addSelects(page);
    await page.locator("#boxed .ccs-trigger").click();
    const sheet = page.locator(".msheet.ccs-sheet");
    await expect(sheet.locator(".ccs-group")).toHaveText(["Female", "Male"]);
    await page.evaluate(() => { (window as unknown as { __keys: number }).__keys = 0; });
    await page.keyboard.press("Escape");
    await expect(page.locator(".msheet")).toHaveCount(0);
    expect(await page.evaluate(() => (window as unknown as { __keys: number }).__keys)).toBe(0);
  });
});
// Rechecked 2026-12-15 (settings selects became cc-select): this contract is unchanged, and it passes.
