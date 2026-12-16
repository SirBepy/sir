// asserts: src/views/settings/subviews/feed/feed.ts, src/views/settings/subviews/feed/feed.css, src/shared/chat/dashboard/feed-contract.ts
import { test, expect, type Page } from "@playwright/test";
import { capture, invokeCalls, mountView, mountViewPhone } from "./harness";

// Settings > Feed: the eight kinds that need Joe listed apart under "Always in the Feed" with a lock, then
// "You choose" with one dropdown per quiet kind. A pick saves `feed_kinds` on top of the fresh settings.

const SETTINGS = { theme: "void", poll_interval_secs: 900, feed_kinds: { page: "history" } };
const INVOKE = { get_settings: SETTINGS, save_settings: null, set_feed_kind: { ok: true } };

const LOCKED_LABELS = [
  "Questions waiting for you", "Answers to what you asked", "Things only you can do", "Drafts to send",
  "Reminders", "Problems and blockers", "A release that failed", "A problem in the app",
];
const DEFAULTS: Record<string, string> = {
  sub_clean: "Only in History", release_shipped: "In the Feed", update: "In the Feed", page: "Only in History",
  self_fixed: "Only in History", voice_filed: "Only in History",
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
  await expect(choose.locator("cc-select")).toHaveCount(6);
  for (const [kind, shown] of Object.entries(DEFAULTS)) {
    await expect(choose.locator(`.kit-row[data-kind="${kind}"] .ccs-value`)).toHaveText(shown);
  }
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
