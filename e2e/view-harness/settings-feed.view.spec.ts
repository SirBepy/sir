// asserts: src/views/settings/subviews/feed/feed.ts, src/views/settings/subviews/feed/feed.css, src/shared/chat/dashboard/feed-contract.ts
import { test, expect, type Page } from "@playwright/test";
import { capture, invokeCalls, mountView, mountViewPhone } from "./harness";

// Settings > Feed: the eight kinds that need Joe listed apart under "Always in the Feed" with a lock, then
// "You choose" with one dropdown per quiet kind. A pick saves `feed_kinds` on top of the fresh settings.

const SETTINGS = {
  theme: "void", poll_interval_secs: 900, feed_kinds: { page: "history" },
  // One project has its own choice for one kind: it is listed under that kind's row with a way to clear it.
  projects: [{ id: "p1", name: "Alpha", feed_kinds: { report: "history" } }, { id: "p2", name: "Beta" }],
};
const INVOKE = { get_settings: SETTINGS, save_settings: null, set_feed_kind: { ok: true } };

const LOCKED_LABELS = [
  "Questions waiting for you", "Answers to what you asked", "Things only you can do", "Drafts to send",
  "Reminders", "Problems and blockers", "A release that failed", "A problem in the app",
];
const DEFAULTS: Record<string, string> = {
  sub_clean: "Only in History", finish_notes: "Only in History", release_shipped: "In the Feed", report: "In the Feed", update: "Only in History",
  page: "Only in History", self_fixed: "Only in History", voice_filed: "Only in History",
};

async function expectPage(page: Page): Promise<void> {
  const locked = page.locator(".kit-section", { hasText: "Always in the Feed" }).locator(".kit-row");
  await expect(locked).toHaveCount(8);
  for (const [i, label] of LOCKED_LABELS.entries()) {
    await expect(locked.nth(i)).toContainText(label);
    await expect(locked.nth(i).locator("i.ph-lock")).toBeVisible();
    await expect(locked.nth(i).locator("cc-select")).toHaveCount(0);
  }
  const choose = page.locator(".kit-section", { hasText: "You choose" });
  await expect(choose.locator("cc-select")).toHaveCount(8);
  for (const [kind, shown] of Object.entries(DEFAULTS)) {
    await expect(choose.locator(`.kit-row[data-kind="${kind}"] .ccs-value`)).toHaveText(shown);
  }
  // Every row, locked or chosen, leads with its own icon and tip pieces (the table behind the card marks), never a shared grey one.
  const marks = page.locator(".view-settings-feed .fd-set-mark");
  await expect(marks).toHaveCount(16);
  const icons = await marks.evaluateAll((els) => els.map((e) => [...e.classList].find((c) => c.startsWith("ph-")) ?? ""));
  expect(new Set(icons).size).toBe(16);
  expect(icons).not.toContain("ph-chat-teardrop");
  await expect(marks.locator("xpath=self::*[not(@data-tip-name)]")).toHaveCount(0);
  // A project's own choice sits under its kind with a way back to the choice above.
  await expect(choose.locator('.fd-set-over[data-kind="report"][data-project="p1"] .fd-set-over-t')).toHaveText("In Alpha: Only in History");
  await expect(choose.locator(".fd-set-over")).toHaveCount(1);
  // A setting key never reaches the page.
  await expect(page.locator(".view-settings-feed")).not.toContainText(/feed_kinds|sub_clean|release_shipped|self_fixed/);
}

test.describe("view-harness / Settings Feed page", () => {
  test("desktop: locked kinds apart with a lock, one dropdown per quiet kind, a pick saves on top of the fresh settings", async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 900 });
    await mountView(page, { view: "settings-feed", invoke: INVOKE });
    await page.locator(".view-settings-feed .ccs-trigger").first().waitFor();
    await expectPage(page);
    await capture(page.locator(".view-settings-feed"), "settings-feed-desktop");

    // A clean finish can only be History or Hidden.
    await page.locator('.kit-row[data-kind="sub_clean"] .ccs-trigger').click();
    await expect(page.locator(".ccs-pop:not(.is-leaving) .ccs-row")).toHaveText(["Only in History", "Hidden"]);
    await page.keyboard.press("Escape");

    await page.locator('.kit-row[data-kind="update"] .ccs-trigger').click();
    await page.locator(".ccs-pop:not(.is-leaving) .ccs-row", { hasText: "Hidden" }).click();
    await expect.poll(async () => {
      const saved = (await invokeCalls(page)).filter((c) => c.cmd === "save_settings").at(-1)?.args as { updated?: Record<string, unknown> } | undefined;
      return saved?.updated;
    }).toMatchObject({ poll_interval_secs: 900, feed_kinds: { page: "history", update: "hidden" } });
  });

  test("desktop: hovering a row's icon opens the rich tip below it, and a project's own choice clears from the page", async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 900 });
    await mountView(page, { view: "settings-feed", invoke: INVOKE });
    await page.locator(".view-settings-feed .ccs-trigger").first().waitFor();
    const mark = page.locator('.kit-row[data-kind="update"] .fd-set-mark');
    // A scroll hides a tip (row-tooltip.ts), so the row is brought into view and the scroll settles before the pointer arrives.
    await mark.scrollIntoViewIfNeeded();
    await page.waitForTimeout(150);
    await mark.hover();
    const tip = page.locator(".cc-row-tip.is-rich");
    await expect(tip).toBeVisible();
    await expect(tip.locator(".tip-name")).toHaveText("Notes from a chat");
    await expect(tip.locator(".tip-meaning")).toContainText("It asks nothing of you");
    await expect(tip.locator(".tip-example")).toContainText("Pushed pack is the mix");
    // Beside the row's name, never over the names of the rows below it.
    const [tb, own, next] = await Promise.all([
      tip.boundingBox(),
      page.locator('.kit-row[data-kind="update"] .kit-row-label').evaluate((el) => { const r = document.createRange(); r.selectNodeContents(el); return r.getBoundingClientRect().toJSON(); }),
      page.locator('.kit-row[data-kind="self_fixed"] .kit-row-label').evaluate((el) => { const r = document.createRange(); r.selectNodeContents(el); return r.getBoundingClientRect().toJSON(); }),
    ]);
    // Past the longest name of the list ("Problems that fixed themselves"), so it covers none of them.
    expect(tb!.x).toBeGreaterThan(own.right);
    expect(tb!.x).toBeGreaterThanOrEqual(next.right);
    expect(tb!.x + tb!.width).toBeLessThanOrEqual(900);
    await capture(page, "settings-feed-tooltip-desktop");
    await page.mouse.move(2, 2);

    await page.locator('.fd-set-over-x[data-kind="report"][data-project="p1"]').click();
    await expect.poll(async () => {
      const saved = (await invokeCalls(page)).filter((c) => c.cmd === "save_settings").at(-1)?.args as { updated?: { projects?: { id: string; feed_kinds?: unknown }[] } } | undefined;
      return saved?.updated?.projects?.find((p) => p.id === "p1")?.feed_kinds;
    }).toEqual({});
    await expect(page.locator(".fd-set-over")).toHaveCount(0);
  });

  test.describe("on a phone", () => {
    test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 800 } });

  test("phone: the same page, a real tap on a dropdown row saves the pick", async ({ page }) => {
    const posted: { method: string; params?: Record<string, unknown> }[] = [];
    await mountViewPhone(page, { view: "settings-feed", invoke: INVOKE });
    await page.route("**/api/rpc", async (route) => {
      posted.push(route.request().postDataJSON());
      await route.fallback();
    });
    await page.locator(".view-settings-feed .ccs-trigger").first().waitFor();
    await expectPage(page);
    await capture(page.locator(".view-settings-feed"), "settings-feed-phone");

    await page.locator('.kit-row[data-kind="release_shipped"] .ccs-trigger').tap();
    await page.locator(".ccs-row", { hasText: "Only in History" }).tap();
    // The phone is refused save_settings: it sends the one narrow write and never the whole settings.
    await expect.poll(() => posted.filter((p) => p.method === "set_feed_kind").at(-1)?.params).toMatchObject({ kind: "release_shipped", value: "history" });
    expect(posted.some((p) => p.method === "save_settings")).toBe(false);
  });

  test("phone: a tap on a row's icon opens its tip inside the screen, and clearing a project's choice sends the narrow write", async ({ page }) => {
    const posted: { method: string; params?: Record<string, unknown> }[] = [];
    await mountViewPhone(page, { view: "settings-feed", invoke: INVOKE });
    await page.route("**/api/rpc", async (route) => {
      posted.push(route.request().postDataJSON());
      await route.fallback();
    });
    await page.locator(".view-settings-feed .ccs-trigger").first().waitFor();
    await page.locator('.kit-row[data-kind="update"] .fd-set-mark').tap();
    const tip = page.locator(".cc-row-tip.is-rich");
    await expect(tip).toBeVisible();
    await expect(tip.locator(".tip-name")).toHaveText("Notes from a chat");
    const t = (await tip.boundingBox())!;
    expect(t.x).toBeGreaterThanOrEqual(0);
    expect(t.x + t.width).toBeLessThanOrEqual(390);
    await capture(page, "settings-feed-tooltip-phone");
    await page.locator('.fd-set-over-x[data-kind="report"][data-project="p1"]').tap();
    await expect.poll(() => posted.filter((p) => p.method === "set_feed_kind").at(-1)?.params).toMatchObject({ kind: "report", value: "inherit@p1" });
    expect(posted.some((p) => p.method === "save_settings")).toBe(false);
  });
  });

  test("a stored map with a wrong value or an unknown kind shows the defaults", async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 900 });
    await mountView(page, { view: "settings-feed", invoke: { get_settings: { theme: "void", feed_kinds: { page: "nowhere", sub_clean: "feed", question: "hidden", zzz: "hidden" } }, save_settings: null } });
    await page.locator(".view-settings-feed .ccs-trigger").first().waitFor();
    // page: a wrong value falls back to the default (In the Feed); sub_clean may not be a Feed card; question is locked.
    await expect(page.locator('.kit-row[data-kind="page"] .ccs-value')).toHaveText("In the Feed");
    await expect(page.locator('.kit-row[data-kind="sub_clean"] .ccs-value')).toHaveText("Only in History");
    await expect(page.locator(".kit-section", { hasText: "Always in the Feed" }).locator(".kit-row").first()).toContainText("Questions waiting for you");
  });
});
