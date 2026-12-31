import { expect, test } from "@playwright/test";
import { mountViewPhone, SESSIONS_BASE_INVOKE, sessionInstance, openChat } from "./harness";

// asserts: src/shared/chat/composer-field.ts
// On a phone, the "+" taps with the keyboard up: the field keeps focus through the press so the
// click can blur it (that is what closes Android's keyboard), and the draft stays.

test("phone composer: tapping + with the field focused blurs the field and keeps the draft", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  const sess =sessionInstance({ busy: false, awaiting: "done" });
  await mountViewPhone(page, {
    view: "sessions",
    invoke: { ...SESSIONS_BASE_INVOKE, list_instances: [sess], get_active_sessions: [sess] },
  });
  await openChat(page, "s1");
  const ta = page.locator("#session-pane .session-composer .composer-textarea").first();
  await ta.waitFor();
  await ta.click();
  await ta.fill("my draft");

  const plus = page.locator("#session-pane .session-composer .composer-plus:visible").first();
  const box = (await plus.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  // The press must not steal focus: a blur() after focus already left has nothing to hide.
  expect(await page.evaluate(() => document.activeElement?.matches("textarea"))).toBe(true);
  await page.mouse.up();

  await expect(page.locator(".msheet.composer-menu-popover")).toHaveCount(1);
  expect(await page.evaluate(() => document.activeElement?.matches("textarea"))).toBe(false);
  await expect(ta).toHaveValue("my draft");

  await page.locator(".msheet-dim").click({ position: { x: 20, y: 20 } });
  await expect(page.locator(".composer-menu-popover")).toHaveCount(0);
  // Closing the sheet does not bring the keyboard back.
  expect(await page.evaluate(() => document.activeElement?.matches("textarea"))).toBe(false);
  await expect(ta).toHaveValue("my draft");
});
// Reviewed 2026-12-15 (message box: removed chips narrow away, the box height follows its content, a live dictation is held across a card redraw): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-26 (the "+" menu gained Take a photo between Attach image and Attach file, opening a webcam dialog on a desktop and the camera app on a phone): nothing this spec asserts changed, and it passes.

// Reviewed 2026-12-29 (Jarvis's box lists projects on @, a new project picker row in the caret popup): what this spec asserts is unchanged, run after the change.
// Reviewed 2026-12-31 (pc-2062: Jarvis's box lists projects on # instead of @, @ stays on files): what this spec asserts is unchanged, run after the change and passing.
