// Reviewed 2026-12-26 (no small icon on an avatar corner: the header, head and sub-row badges are gone, and an unnamed chat's header is its project alone): what this spec asserts is unchanged, run after it and passing.
// Reworked 2026-12-20 (an entry splits by its own data: cards with a picture are preview tiles on top, cards without one are a quiet list of rows below, no empty tile, labels only when both sections exist): the tile case is replaced and the split cases are new, desktop and phone.
// Reviewed 2026-12-20 (0.2.176 What's new entry, two cards): what this spec asserts is unchanged, and it passes.
// Reworked 2026-12-15 (the version picker is a cc-select, the app's own dropdown, not a native select: this spec opens its list and clicks a row, and Escape closes only the list).
// Reworked 2026-12-15 (round 4: three columns stay beside the open pane when the width fits them) (round 3: a card's changes open in a side pane beside the cards, the hint line is hidden while the panel is open, an opened change's picture has its height before it loads) (What's new: one quiet version picker (a native select showing the version and its day) instead of the chips or a list, no X, three columns, a card's detail list whose changes open to more text and pictures): the chip and Close cases now use the picker and Escape, and the wide case is new.
// Reviewed 2026-12-14 (0.2.171 entry gained three Feed items, topic cards round 16): this spec reads the newest versions from entries.ts, its contract is unchanged and it passes.
// Reviewed 2026-12-04 (0.2.168 entry gained the resolved-message card): this spec's contract is unchanged and it passes.
// Reviewed 2026-12-04 (0.2.168 entry): src/changelog/entries.ts gained a seven-card 0.2.168 entry on top; this spec's contract (button, panel, pills, auto-open once) is unchanged and it passes.
// Reviewed 2026-12-04 (a main chat is titled by its project, and Change character is now Change sounds, which a sub does not have): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-03 (0.2.167 entry): src/changelog/entries.ts gained a four-card 0.2.167 entry on top; this spec's contract (button, panel, pills, auto-open once) is unchanged and it passes.
// Reviewed 2026-11-24 (0.2.159 entry): src/changelog/entries.ts gained a nine-card 0.2.159 entry on top; this spec's contract (button, panel, pills, auto-open once) is unchanged and it passes.
// Reviewed 2026-12-02 (merged Plan card): a main chat's finished features are the Plan card's Done tab and an answered question can be corrected; what this spec asserts is unchanged and it passes.
// Reviewed 2026-11-22 (0.2.158 entry): src/changelog/entries.ts gained a ten-card 0.2.158 entry on top; this spec's contract (button, panel, pills, auto-open once) is unchanged and it passes.
// asserts: src/views/sessions/whats-new/whats-new.ts, src/views/sessions/whats-new/whats-new-state.ts, src/views/sessions/whats-new/whats-new.css, src/views/sessions/sessions-helpers.ts, src/shared/update-toast.ts, src/changelog/entries.ts
import { readFileSync } from "node:fs";
import path from "node:path";
import { test, expect, type Page } from "@playwright/test";
import { capture, mountView, mountViewPhone, SESSIONS_BASE_INVOKE, waitForPaneSettled } from "./harness";

// The empty session screen's "What's new": a button at rest, the panel opened
// by it, and opened by itself on the first launch after an update. The update
// is driven through the real path: the stored last-seen version differs from
// the version the mocked backend reports.

// The entries file is read as text (it imports PNGs, which node cannot load), so
// the next release's entry never turns this spec red.
const VERSIONS = [...readFileSync(path.join(process.cwd(), "src", "changelog", "entries.ts"), "utf8").matchAll(/^ {4}version: "([^"]+)"/gm)].map((m) => m[1]!);
const [LATEST, PREVIOUS] = VERSIONS as [string, string];
/** Each release's text, keyed by version: a card starts with an 8-space `icon:` line, a change's own picture is a 12-space `image:` line. */
const CHUNKS = readFileSync(path.join(process.cwd(), "src", "changelog", "entries.ts"), "utf8")
  .split(/^ {4}version: "/m).slice(1)
  .map((chunk) => ({ version: chunk.split('"')[0]!, cards: (chunk.match(/^ {8}icon: /gm) ?? []).length, changeShots: /^ {12}image: /m.test(chunk) }));
/** The newest release with more than one card. */
const MULTI_CARD = CHUNKS.find((c) => c.cards > 1)!.version;
/** The newest release with a fourth card and a change that carries its own picture. */
const GRID_WITH_SHOT = CHUNKS.find((c) => c.cards > 3 && c.changeShots)!.version;
const stepBack = (v: string): string => { const [a, b, c] = v.split(".").map(Number); return `${a}.${b}.${Math.max(0, c! - 1)}`; };

async function mountEmpty(page: Page, opts: { lastSeen: string | null; running: string }): Promise<void> {
  // Seeded only when absent, so a reload is the "second launch" with whatever
  // the first launch stored.
  await page.addInitScript(({ lastSeen }) => {
    try {
      if (lastSeen && localStorage.getItem("lastSeenAppVersion") === null) localStorage.setItem("lastSeenAppVersion", lastSeen);
    } catch { /* storage blocked */ }
  }, { lastSeen: opts.lastSeen });
  await mountView(page, {
    view: "sessions",
    invoke: { ...SESSIONS_BASE_INVOKE, list_instances: [], get_active_sessions: [], is_daemon_connected: true, get_app_version: opts.running },
  });
  if ((page.viewportSize()?.width ?? 1280) <= 768) {
    // At phone width the empty pane is hidden behind the chat list unless the
    // chat pane is raised; a phone never shows it empty (docs/architecture/release-shape.md (What's new section)).
    await page.locator(".view-sessions").evaluate((el) => el.setAttribute("data-mobile-pane", "chat"));
  }
  await expect(page.locator("#session-pane .session-empty--home")).toBeVisible();
}

const panel = (page: Page) => page.locator("#session-pane .wn-panel");
const button = (page: Page) => page.locator("#session-pane .wn-btn");
const picker = (page: Page) => page.locator("#session-pane .wn-pick cc-select");
const pickerButton = (page: Page) => picker(page).locator(".ccs-trigger");
const pickerValue = (page: Page) => picker(page).evaluate((el) => (el as HTMLElement & { value: string }).value);
/** Opens the list and clicks the release's row, as a person would. */
const choose = async (page: Page, version: string): Promise<void> => {
  await pickerButton(page).click();
  await page.locator(".ccs-pop.is-open .ccs-row").nth(VERSIONS.indexOf(version)).click();
};

test.describe("What's new on the empty session screen", () => {
  // The phone case taps: it needs a touch screen.
  test.use({ hasTouch: true });

  test("no update: a What's new button, and the button opens a picture grid that Close puts away", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 860 });
    await mountEmpty(page, { lastSeen: LATEST, running: LATEST });
    await expect(page.locator("#session-pane .session-empty-line")).toHaveText("Select or create a session");
    await expect(button(page)).toContainText("What's new");
    await expect(button(page)).toContainText(`v${LATEST}`);
    await expect(panel(page)).toHaveCount(0);
    await page.waitForTimeout(700); // view-enter fade
    await capture(page, "whats-new-1-button");

    await button(page).click();
    await expect(panel(page)).toBeVisible();
    // With the panel open the screen's own hint line gives way to it.
    await expect(page.locator("#session-pane .session-empty-line")).toBeHidden();
    await expect(panel(page).locator("h2")).toHaveText("What's new");
    expect(await pickerValue(page)).toBe(LATEST);
    expect(await panel(page).locator(".wn-card").count()).toBeGreaterThan(0);
    for (const img of await panel(page).locator(".wn-shot").all()) {
      await expect.poll(() => img.evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(100);
    }

    await choose(page, PREVIOUS);
    expect(await pickerValue(page)).toBe(PREVIOUS);

    // No close button: Escape folds the panel back to its button.
    await expect(panel(page).locator("[data-wn='close']")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(panel(page)).toHaveCount(0);
    await expect(button(page)).toBeVisible();
    // The button names the newest release, not the tab that was last looked at.
    await expect(button(page)).toContainText(`v${LATEST}`);
  });

  test("a11y: opener is collapsed, focus follows Open/Close/the version picker, and the grow-in plays only on the opening draw", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 860 });
    await mountEmpty(page, { lastSeen: LATEST, running: LATEST });
    await expect(button(page)).toHaveAttribute("aria-expanded", "false");

    // Watch for the opening class from before the click: it is only on the first draw.
    await page.evaluate(() => {
      (window as unknown as { __wnOpening: boolean }).__wnOpening = false;
      new MutationObserver(() => {
        if (document.querySelector(".wn-panel.is-opening")) (window as unknown as { __wnOpening: boolean }).__wnOpening = true;
      }).observe(document.body, { subtree: true, childList: true, attributes: true });
    });
    await button(page).click();
    await expect(panel(page)).toBeVisible();
    await expect(pickerButton(page)).toBeFocused();
    expect(await page.evaluate(() => (window as unknown as { __wnOpening: boolean }).__wnOpening)).toBe(true);

    // A redraw of the open panel (a version pick here) neither drops focus nor replays the grow-in.
    // The opening class is dropped two frames after the first paint, so wait those out first.
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 0)))));
    await choose(page, PREVIOUS);
    expect(await pickerValue(page)).toBe(PREVIOUS);
    await expect(pickerButton(page)).toBeFocused();
    await expect(panel(page)).not.toHaveClass(/is-opening/);
    expect(await panel(page).evaluate((el) => getComputedStyle(el).animationName)).toBe("none");

    await page.keyboard.press("Escape");
    await expect(panel(page)).toHaveCount(0);
    await expect(button(page)).toBeFocused();
  });

  test("first launch after an update opens the panel by itself, the next launch does not", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 860 });
    await mountEmpty(page, { lastSeen: stepBack(LATEST), running: LATEST });
    await expect(panel(page)).toBeVisible();
    await expect(panel(page).locator("h2")).toHaveText("What's new");
    expect(await pickerValue(page)).toBe(LATEST);
    await expect(button(page)).toHaveCount(0);
    await page.locator("#session-pane .wn-card").first().waitFor();
    await page.waitForTimeout(700); // view-enter fade and the grow-in
    await capture(page, "whats-new-2-after-update");
    // Still on screen after a moment: that is what spends the flag.
    await expect.poll(() => page.evaluate(() => localStorage.getItem("whatsNewPendingVersion"))).toBeNull();

    await page.reload();
    await expect(page.locator("#session-pane .session-empty--home")).toBeVisible();
    await expect(panel(page)).toHaveCount(0);
    await expect(button(page)).toBeVisible();
  });

  test("a fresh install records the version and shows no changelog", async ({ page }) => {
    await mountEmpty(page, { lastSeen: null, running: LATEST });
    await expect(button(page)).toBeVisible();
    await expect(panel(page)).toHaveCount(0);
  });

  test("an update to a version with no entry opens nothing, the button still works", async ({ page }) => {
    await mountEmpty(page, { lastSeen: LATEST, running: "99.9.999" });
    await expect(button(page)).toBeVisible();
    await expect(panel(page)).toHaveCount(0);
    await button(page).click();
    await expect(panel(page)).toBeVisible();
  });

  test("wide pane: one quiet dated version picker over three cards per row, and a card opens its changes", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mountEmpty(page, { lastSeen: LATEST, running: LATEST });
    await button(page).click();
    await expect(panel(page)).toBeVisible();
    await page.locator("#session-pane .wn-card").first().waitFor();
    await waitForPaneSettled(page);

    // The picker: every release, newest first, each with its day; no chips, no side list, no X.
    await pickerButton(page).click();
    await expect(page.locator(".ccs-pop.is-open")).toBeVisible();
    const options = page.locator(".ccs-pop.is-open .ccs-row");
    expect(await options.count()).toBe(VERSIONS.length);
    // More than ten releases get a search box. Escape shuts the list and leaves the panel open.
    expect(await page.locator(".ccs-pop.is-open .ccs-search-input").count()).toBe(VERSIONS.length > 10 ? 1 : 0);
    await expect(options.first()).toHaveText(new RegExp(`^v${LATEST.replace(/\./g, "\\.")} \u00b7 [A-Z][a-z]{2} \\d{1,2}$`));
    // The list is as wide as the picker and hangs from its left edge.
    await page.waitForTimeout(250);
    const [trigBox, listBox] = await Promise.all([pickerButton(page).boundingBox(), page.locator(".ccs-pop.is-open").boundingBox()]);
    expect(Math.abs(listBox!.width - Math.max(trigBox!.width, 176))).toBeLessThan(1);
    expect(Math.abs(listBox!.x - trigBox!.x)).toBeLessThan(1.5);
    await capture(page, "whats-new-picker-open");
    await page.keyboard.press("Escape");
    await expect(page.locator(".ccs-pop.is-open")).toHaveCount(0);
    await expect(panel(page)).toBeVisible();
    await expect(pickerButton(page)).toBeFocused();
    await expect(panel(page).locator(".wn-tab, .wn-close, .wn-versions")).toHaveCount(0);
    // The picker sits beside the heading, on its line, and is quiet: no fill and no border at rest.
    // The pointer is still over the picker from opening it: the box only shows under the pointer.
    await page.mouse.move(2, 2);
    await page.waitForTimeout(250);
    const [hb, pb] = await Promise.all([panel(page).locator("h2").boundingBox(), pickerButton(page).boundingBox()]);
    expect(Math.abs((hb!.y + hb!.height / 2) - (pb!.y + pb!.height / 2))).toBeLessThan(6);
    expect(await pickerButton(page).evaluate((el) => getComputedStyle(el).backgroundColor)).toBe("rgba(0, 0, 0, 0)");
    expect(await pickerButton(page).evaluate((el) => getComputedStyle(el).borderTopColor)).toBe("rgba(0, 0, 0, 0)");

    // The layout cases below need a release with a fourth card and a change with its own picture (the newest
    // may be a small patch), so the picker moves to the newest release that has both, as a person would.
    if (GRID_WITH_SHOT !== LATEST) {
      await choose(page, GRID_WITH_SHOT);
      await expect.poll(() => pickerValue(page)).toBe(GRID_WITH_SHOT);
      await waitForPaneSettled(page);
    }

    // Three columns: the first three cards share a top edge, the fourth starts the next row.
    const boxes = await panel(page).locator(".wn-card").evaluateAll((els) => els.map((el) => el.getBoundingClientRect()));
    expect(boxes.length).toBeGreaterThan(3);
    expect(Math.abs(boxes[0]!.top - boxes[2]!.top)).toBeLessThan(2);
    expect(boxes[2]!.left).toBeGreaterThan(boxes[1]!.left);
    expect(boxes[3]!.top).toBeGreaterThan(boxes[0]!.bottom - 1);

    // No empty placeholder tile anywhere: a card without a picture is a row, never a tile.
    await expect(panel(page).locator(".wn-tile")).toHaveCount(0);

    // A card with changes opens them in a side pane beside the cards, which keep three columns at this width.
    const withDetails = panel(page).locator(".wn-card", { has: page.locator(".wn-card-more") }).first();
    const title = await withDetails.locator(".wn-card-title").innerText();
    await withDetails.click();
    const pane = panel(page).locator(".wn-pane");
    await expect(pane.locator(".wn-detail-title")).toHaveText(title);
    expect(await pane.locator(".wn-detail-list > li").count()).toBeGreaterThan(1);
    await expect(panel(page).locator(".wn-grid")).toBeVisible();
    const [cardBox, paneBox] = await Promise.all([withDetails.boundingBox(), pane.boundingBox()]);
    expect(paneBox!.x).toBeGreaterThan(cardBox!.x + cardBox!.width - 1);
    const shrunk = await panel(page).locator(".wn-card").evaluateAll((els) => els.map((el) => el.getBoundingClientRect()));
    expect(Math.abs(shrunk[0]!.top - shrunk[2]!.top)).toBeLessThan(2);
    expect(shrunk[2]!.left).toBeGreaterThan(shrunk[1]!.left);
    expect(shrunk[3]!.top).toBeGreaterThan(shrunk[0]!.bottom - 1);

    // A change that has more to say opens under its line, with its picture, and shuts again. Not every
    // card has a picture, so the next cards with changes are opened until one shows a picture.
    const withMore = panel(page).locator(".wn-card", { has: page.locator(".wn-card-more") });
    for (let i = 1; i < (await withMore.count()) && (await pane.locator(".wn-d-shot").count()) === 0; i++) {
      await withMore.nth(i).click();
    }
    const row =pane.locator(".wn-d.is-expandable", { has: page.locator(".wn-d-shot") }).first();
    const body = row.locator(".wn-d-more");
    await expect(row.locator(".wn-d-head")).toHaveAttribute("aria-expanded", "false");
    expect((await body.boundingBox())?.height ?? 0).toBeLessThan(2);
    // The picture's box has its height before it is loaded: it takes 16:10 of its width, so opening cannot jump.
    const shot = row.locator(".wn-d-shot");
    // The picture inside the shut row is already loaded: nothing arrives late to push the page down.
    for (const img of await row.locator(".wn-d-shot img").all()) {
      await expect.poll(() => img.evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(100);
    }
    await row.locator(".wn-d-head").click();
    await expect(row.locator(".wn-d-head")).toHaveAttribute("aria-expanded", "true");
    await expect.poll(async () => (await body.boundingBox())?.height ?? 0).toBeGreaterThan(20);
    const sb = await shot.boundingBox();
    expect(Math.abs(sb!.width / sb!.height - 1.6)).toBeLessThan(0.05);
    // After the grow transition the height is final and stays put.
    await page.waitForTimeout(600);
    const before = (await body.boundingBox())!.height;
    await page.waitForTimeout(300);
    expect(Math.abs((await body.boundingBox())!.height - before)).toBeLessThan(1);
    expect(before).toBeGreaterThan(sb!.height);
    await row.locator(".wn-d-head").click();
    await expect.poll(async () => (await body.boundingBox())?.height ?? 0).toBeLessThan(2);

    await pane.locator(".wn-pane-close").click();
    await expect(panel(page).locator(".wn-pane")).toHaveCount(0);
  });

  test("an entry with both kinds: picture tiles on top under one label, plain rows below under another, no empty tile", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 860 });
    await mountEmpty(page, { lastSeen: LATEST, running: LATEST });
    await button(page).click();
    await choose(page, "0.2.175");
    await expect(panel(page).locator(".wn-sec-label")).toHaveText(["You can see these", "Also in this version"]);
    await waitForPaneSettled(page);
    const tiles = panel(page).locator(".wn-grid .wn-card");
    const rows = panel(page).locator(".wn-list .wn-item");
    expect(await tiles.count()).toBe(1);
    expect(await rows.count()).toBe(2);
    await expect(panel(page).locator(".wn-tile, .wn-item img, .wn-item .wn-shot")).toHaveCount(0);
    await expect(panel(page).locator(".wn-card.is-plain")).toHaveCount(0);

    const [labelA, grid, labelB, list] = await Promise.all([
      panel(page).locator(".wn-sec-label").nth(0).boundingBox(),
      panel(page).locator(".wn-grid").boundingBox(),
      panel(page).locator(".wn-sec-label").nth(1).boundingBox(),
      panel(page).locator(".wn-list").boundingBox(),
    ]);
    // Top to bottom: label, picture tiles, label, rows; the two sections share a left edge.
    expect(grid!.y).toBeGreaterThan(labelA!.y + labelA!.height - 1);
    expect(labelB!.y).toBeGreaterThan(grid!.y + grid!.height - 1);
    expect(list!.y).toBeGreaterThan(labelB!.y + labelB!.height - 1);
    expect(Math.abs(grid!.x - list!.x)).toBeLessThan(1);
    expect(Math.abs(grid!.x - labelA!.x)).toBeLessThan(1);

    // A row is compact (far under a card), its rows stack with a gap, and its parts line up on one centre line.
    const rowBoxes = await rows.evaluateAll((els) => els.map((el) => el.getBoundingClientRect()));
    const tileBox = (await tiles.first().boundingBox())!;
    expect(rowBoxes[0]!.height).toBeLessThan(tileBox.height / 3);
    expect(Math.abs(rowBoxes[1]!.top - rowBoxes[0]!.bottom - 8)).toBeLessThan(1.5);
    for (const row of await rows.all()) {
      const [rb, ib, mb, tb] = await Promise.all([row.boundingBox(), row.locator(".wn-item-icon").boundingBox(), row.locator(".wn-card-more").boundingBox(), row.locator(".wn-item-text").boundingBox()]);
      const mid = rb!.y + rb!.height / 2;
      expect(Math.abs(ib!.y + ib!.height / 2 - mid)).toBeLessThan(1.5);
      expect(Math.abs(mb!.y + mb!.height / 2 - mid)).toBeLessThan(1.5);
      expect(Math.abs(tb!.y + tb!.height / 2 - mid)).toBeLessThan(1.5);
      // The count sits at the row's end, the text between the icon and it.
      expect(rb!.x + rb!.width - (mb!.x + mb!.width)).toBeLessThan(20);
      expect(tb!.x).toBeGreaterThan(ib!.x + ib!.width);
      expect(mb!.x).toBeGreaterThan(tb!.x + tb!.width - 1);
    }

    // A row opens its changes in the side pane, like a card, and shows as the selected one.
    const first = rows.first();
    const title = await first.locator(".wn-item-title").innerText();
    await first.click();
    await expect(panel(page).locator(".wn-pane .wn-detail-title")).toHaveText(title);
    await expect(first).toHaveClass(/is-selected/);
    await expect(first).toHaveAttribute("aria-expanded", "true");
    expect(await first.evaluate((el) => getComputedStyle(el).borderTopColor)).not.toBe(await rows.nth(1).evaluate((el) => getComputedStyle(el).borderTopColor));
    await page.waitForTimeout(700);
    await capture(page, "whats-new-4-sections");
  });

  test("an entry with no picture card draws only the list, one with no plain card only the grid, neither has a label", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 860 });
    await mountEmpty(page, { lastSeen: LATEST, running: LATEST });
    await button(page).click();
    await choose(page, "0.2.173");
    await expect(panel(page).locator(".wn-item").first()).toBeVisible();
    await expect(panel(page).locator(".wn-grid, .wn-card, .wn-sec-label, .wn-tile")).toHaveCount(0);
    expect(await panel(page).locator(".wn-item").count()).toBe(6);

    await choose(page, "0.2.169");
    await expect(panel(page).locator(".wn-grid")).toBeVisible();
    await expect(panel(page).locator(".wn-list, .wn-item, .wn-sec-label")).toHaveCount(0);
    expect(await panel(page).locator(".wn-card").count()).toBe(9);
  });

  test("phone, real touch: the same two sections, a row taps open to its changes and the cards come back", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 780 });
    await mountViewPhone(page, { view: "sessions", invoke: { ...SESSIONS_BASE_INVOKE, list_instances: [], get_active_sessions: [], is_daemon_connected: true, get_app_version: LATEST } });
    await page.locator(".view-sessions").evaluate((el) => el.setAttribute("data-mobile-pane", "chat"));
    await expect(page.locator("#session-pane .session-empty--home")).toBeVisible();
    await button(page).tap();
    await expect(panel(page)).toBeVisible();
    await pickerButton(page).tap();
    const row = page.locator(".ccs-sheet .ccs-row").nth(VERSIONS.indexOf("0.2.175"));
    await row.waitFor();
    await page.waitForTimeout(400);
    await row.tap();
    await expect(panel(page).locator(".wn-sec-label")).toHaveText(["You can see these", "Also in this version"]);
    await waitForPaneSettled(page);
    const items = panel(page).locator(".wn-list .wn-item");
    expect(await items.count()).toBe(2);
    await expect(panel(page).locator(".wn-tile, .wn-item img")).toHaveCount(0);
    // Everything stays inside the phone's width, the rows as wide as the tile above them.
    const [tile, r0, r1] = await Promise.all([panel(page).locator(".wn-grid .wn-card").first().boundingBox(), items.nth(0).boundingBox(), items.nth(1).boundingBox()]);
    expect(Math.abs(tile!.x - r0!.x)).toBeLessThan(1);
    expect(Math.abs(tile!.width - r0!.width)).toBeLessThan(1);
    expect(r0!.x + r0!.width).toBeLessThanOrEqual(390);
    expect(r1!.y).toBeGreaterThan(r0!.y + r0!.height - 1);
    await page.waitForTimeout(700);
    await capture(page, "whats-new-5-phone-sections");

    await items.first().tap();
    await expect(panel(page).locator(".wn-pane")).toBeVisible();
    await expect(panel(page).locator(".wn-grid")).toBeHidden();
    await panel(page).locator(".wn-pane-close").tap();
    await expect(panel(page).locator(".wn-grid")).toBeVisible();
    await expect(items.first()).toBeVisible();
  });

  test("narrow pane: one picture per row", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 780 });
    await mountEmpty(page, { lastSeen: stepBack(LATEST), running: LATEST });
    await expect(panel(page)).toBeVisible();
    await waitForPaneSettled(page);
    // Stacking needs two cards and the newest may be a one-card patch, so the picker (the bottom sheet at
    // this width) moves to the newest release with two.
    if (MULTI_CARD !== LATEST) {
      await pickerButton(page).click();
      await page.locator(`.ccs-row[data-i="${VERSIONS.indexOf(MULTI_CARD)}"]`).click();
      await expect.poll(() => pickerValue(page)).toBe(MULTI_CARD);
      await waitForPaneSettled(page);
    }
    const boxes = await panel(page).locator(".wn-card").evaluateAll((els) => els.map((el) => el.getBoundingClientRect()));
    expect(boxes.length).toBeGreaterThan(1);
    expect(boxes[1]!.top).toBeGreaterThan(boxes[0]!.bottom - 1);
    expect(boxes[0]!.right).toBeLessThanOrEqual(390);
    expect(boxes[0]!.left).toBeGreaterThanOrEqual(0);
    // Narrow: the opened card's pane takes the width in place of the cards, and its close button brings them back.
    await panel(page).locator(".wn-card", { has: page.locator(".wn-card-more") }).first().click();
    await expect(panel(page).locator(".wn-pane")).toBeVisible();
    await expect(panel(page).locator(".wn-grid")).toBeHidden();
    const pb = await panel(page).locator(".wn-pane").boundingBox();
    expect(pb!.x).toBeGreaterThanOrEqual(0);
    expect(pb!.x + pb!.width).toBeLessThanOrEqual(390);
    await panel(page).locator(".wn-pane-close").click();
    await expect(panel(page).locator(".wn-grid")).toBeVisible();
    await page.waitForTimeout(700);
    await capture(page, "whats-new-3-phone");
  });
});
// Reviewed 2026-12-11 (round 7: the chat sheet is on for every desktop chat, no setting, the 0.2.171 What's new entry): what this spec asserts is unchanged, and it passes.

// Reviewed 2026-12-11 (a 0.2.171 What's new item for the phone's removed message strip): what this spec asserts is unchanged, run after it and passing.
// 0.2.177 entry added to src/changelog/entries.ts: contract unchanged (reviewed).
// 0.2.179 entry added to src/changelog/entries.ts (two pictures): contract unchanged (reviewed), passes.
// 0.2.180 entry added to src/changelog/entries.ts (two pictures): contract unchanged (reviewed), passes.
// 0.2.181 entry added to src/changelog/entries.ts (two pictures): contract unchanged (reviewed), passes.
// 0.2.182 entry added to src/changelog/entries.ts (two pictures): contract unchanged (reviewed), passes.
// 0.2.182 entry gained a third picture card (Google chats on the new engine): contract unchanged (reviewed), passes.
// 0.2.183 entry added to src/changelog/entries.ts (one picture): contract unchanged (reviewed), passes.
// 0.2.184 entry added to src/changelog/entries.ts (two pictures): contract unchanged (reviewed), passes.

// Reviewed 2026-12-26 (Round R3a: the chat heads are gone, syncChats replaces renderSidebar, Jarvis is the way into a chat): what this spec asserts is unchanged, run after it and passing.
