// asserts: src/shared/link-menu.ts
import { test, expect } from "@playwright/test";
import { mountViewPhone, SESSIONS_BASE_INVOKE, sessionInstance } from "./harness";

// A long-press on a link in the phone page opens Copy link / Open, inside the screen.

const SHOTS = ".for_bepy/screenshots/_specs";

test("long-press on a link opens Copy link and Open at the finger, and Copy writes the exact href", async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 851 });
  const list = [sessionInstance({ busy: false, awaiting: null })];
  await mountViewPhone(page, { view: "sessions", invoke: { ...SESSIONS_BASE_INVOKE, list_instances: list, get_active_sessions: list } });
  const href = "https://play.google.com/apps/internaltest/4700000000000000000";
  await page.evaluate((h) => {
    (window as unknown as { __copied: string[] }).__copied = [];
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async (t: string) => { (window as unknown as { __copied: string[] }).__copied.push(t); } },
      configurable: true,
    });
    const a = document.createElement("a");
    a.id = "probe-link";
    a.href = h;
    a.textContent = h;
    a.style.cssText = "position:fixed;left:12px;right:12px;bottom:60px;z-index:20;word-break:break-all;color:var(--color-accent)";
    document.body.appendChild(a);
  }, href);

  await page.locator("#probe-link").click({ button: "right", position: { x: 340, y: 10 } });
  const menu = page.locator(".image-ctx-menu");
  await expect(menu.locator(".smore-item")).toHaveText(["Copy link", "Open"]);
  await expect(menu).not.toHaveClass(/is-opening/);
  const box = (await menu.boundingBox())!;
  const size = page.viewportSize()!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(size.width);
  expect(box.y + box.height).toBeLessThanOrEqual(size.height);
  await page.screenshot({ path: `${SHOTS}/link-menu-phone.png` });

  await menu.getByText("Copy link").click();
  await expect(menu).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { __copied: string[] }).__copied)).toEqual([href]);
});
