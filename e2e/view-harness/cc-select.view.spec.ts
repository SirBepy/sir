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
