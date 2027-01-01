// asserts: src/views/settings/subviews/triage/triage.ts, src/views/settings/subviews/triage/triage.css
import { test, expect } from "@playwright/test";
import { capture, invokeCalls, mountView, mountViewPhone } from "./harness";

// Settings > Mail deep dives: the link switch, the dives switch (off by default) and the two per-dive limits.
// The page is a plain copy of the Power page's rows. The link is machine-local (the PC that runs rodge), so the phone shows an Only on the PC notice instead.

const SETTINGS = { theme: "void", poll_interval_secs: 900, triage_link: { enabled: true, dives_enabled: false, max_dive_calls: 30, max_dive_secs: 600, max_dives_per_hour: 2 } };
const INVOKE = { get_settings: SETTINGS, save_settings: null };

async function lastSaved(page: import("@playwright/test").Page): Promise<Record<string, unknown> | undefined> {
  const saved = (await invokeCalls(page)).filter((c) => c.cmd === "save_settings").at(-1)?.args as { updated?: { triage_link?: Record<string, unknown> } } | undefined;
  return saved?.updated?.triage_link;
}

test.describe("view-harness / Settings Mail deep dives page", () => {
  test("desktop: dives are off by default, a switch and a limit save on top of the fresh settings", async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 700 });
    await mountView(page, { view: "settings-triage", invoke: INVOKE });
    await page.locator(".view-settings-triage #triageDivesOn").waitFor({ state: "attached" });
    await expect(page.locator("#triageDivesOn")).not.toBeChecked();
    await expect(page.locator("#triageLinkOn")).toBeChecked();
    await expect(page.locator("#triageCalls")).toHaveValue("30");
    await expect(page.locator("#triageMinutes")).toHaveValue("10");
    // A setting key never reaches the page.
    await expect(page.locator(".view-settings-triage")).not.toContainText(/dives_enabled|max_dive|triage_link/);
    await capture(page.locator(".view-settings-triage"), "settings-triage-desktop");

    await page.locator("#triageDivesOn").locator("xpath=..").click();
    await expect.poll(() => lastSaved(page)).toMatchObject({ dives_enabled: true, enabled: true, max_dives_per_hour: 2 });

    await page.locator("#triageMinutes").fill("5");
    await page.locator("#triageMinutes").blur();
    await expect.poll(() => lastSaved(page)).toMatchObject({ max_dive_secs: 300 });

    // A number past the daemon's own ceiling is pulled back, so the page never shows one the daemon would not use.
    await page.locator("#triageCalls").fill("500");
    await page.locator("#triageCalls").blur();
    await expect(page.locator("#triageCalls")).toHaveValue("60");
    await expect.poll(() => lastSaved(page)).toMatchObject({ max_dive_calls: 60 });
  });

  test.describe("on a phone", () => {
    test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 800 } });

    test("phone: no controls at all, one Only on the PC notice", async ({ page }) => {
      await mountViewPhone(page, { view: "settings-triage", invoke: INVOKE });
      await page.locator(".view-settings-only-on-pc .only-on-pc").waitFor();
      await expect(page.locator(".only-on-pc")).toContainText("Only on the PC");
      await expect(page.locator("#triageDivesOn, #triageLinkOn, #triageCalls, #triageMinutes")).toHaveCount(0);
      await capture(page.locator(".view-settings-only-on-pc"), "settings-triage-phone");
    });
  });
});
