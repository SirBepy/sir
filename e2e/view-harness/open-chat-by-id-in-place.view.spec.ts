// asserts: src/views/sessions/session-controls.ts
import { test, expect } from "@playwright/test";
import { openChat } from "./harness";
import { openJarvis } from "./visual-review-scenes";

// openChatById (the Jarvis Feed, the palette, a notification tap) with Chats already on screen switches the chat in the
// mounted pane. Navigating to the view it shows would tear the desktop pane down and mount a fresh one (state.mountId
// moves, the list refetches).

const HEADER = "#session-pane > .session-header";

test("opening a chat by id while Chats is on screen keeps the mounted view", async ({ page }) => {
  await openJarvis(page, "desktop", { inChats: true });
  await openChat(page, "cc");
  await expect(page.locator(`${HEADER} .title`)).toHaveAttribute("data-chat-menu-id", "cc");

  const mountBefore = await page.evaluate(async () => (await import("/views/sessions/state.ts")).state.mountId);
  await page.evaluate(async () => (await import("/views/sessions/session-controls.ts")).openChatByIdThen("site"));
  await expect(page.locator(`${HEADER} .title`)).toHaveAttribute("data-chat-menu-id", "site");

  const mountAfter = await page.evaluate(async () => (await import("/views/sessions/state.ts")).state.mountId);
  expect(mountAfter).toBe(mountBefore);
});
// Reviewed 2026-12-31 (the characters feature is gone: no character pick, portrait or sounds item, Characters page or phone sounds toggle): what this spec asserts is unchanged, run after the change and passing (or red on pristine HEAD too).
