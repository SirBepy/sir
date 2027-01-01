// Reviewed 2027-01-01 (old Dashboard screen, Skills list, token tracker UI and Usage card chart button removed; router default is Chats, harness default route is a blank view): what this spec asserts is unchanged, run after it and passing except the cases red on untouched HEAD (feed-blockers, chat-dashboard, feed-rodge, continue-plan doors).
// asserts: src/main.ts, src/boot/pending-nav.ts, src/boot/chats-window-messaging.ts, src/views/sessions/open-jarvis.ts, src/shared/open-jarvis-safely.ts
import { test, expect } from "@playwright/test";
import { bootChatsWindow } from "./visual-review-scenes";

// Round R2 of .for_bepy/jarvis-home-build/plan.md: Jarvis is the home inside the Chats window. A plain boot lands on
// it; a chat the tray or a notification queued for the window still wins. Agreed picture:
// docs/design/jarvis-home/1-desktop-all-projects.png.

test("the Chats window boots onto Jarvis when nothing waits", async ({ page }) => {
  await bootChatsWindow(page);
  const pane = page.locator("#session-pane");
  await expect(pane.locator(".jv-projects")).toBeVisible();
  await expect(pane.locator(".session-header .title").first()).toHaveAttribute("data-chat-menu-id", "jarvis");
  // The project icons load their logos after the draw.
  await page.waitForTimeout(700);
  // The built half of the agreed | built pair; it lands in Playwright's own output folder.
  await page.screenshot({ path: test.info().outputPath("1-desktop-boot.png") });
});

test("a chat queued for the window opens instead of Jarvis", async ({ page }) => {
  await bootChatsWindow(page, { take_pending_chat_open: ["cc", "live"] });
  const pane = page.locator("#session-pane");
  await expect(pane.locator(".session-header .title").first()).toHaveAttribute("data-chat-menu-id", "cc");
  // Give the Jarvis landing every chance to run late; it must not take the pane.
  await page.waitForTimeout(800);
  await expect(pane.locator(".session-header .title").first()).toHaveAttribute("data-chat-menu-id", "cc");
  await expect(pane.locator(".jv-projects")).toHaveCount(0);
});

// Reviewed 2026-12-26 (Round R3a: the chat heads are gone, syncChats replaces renderSidebar, Jarvis is the way into a chat): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-27 (Jarvis home R4: the desktop has no top bar, the rail is Jarvis / Schedule / Settings with the when-done countdown at its foot, the phone bar is recorder / Jarvis / Settings and stands over Jarvis, go-home opens Jarvis): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-29 (a project's page is Jarvis's dashboard scoped to the project, project-page.ts): what this spec asserts is unchanged, run after the change; failures that remain here reproduce without it.
// Reviewed 2026-12-31 (the characters feature is gone: no character pick, portrait or sounds item, Characters page or phone sounds toggle): what this spec asserts is unchanged, run after the change and passing (or red on pristine HEAD too).
// Reviewed 2027-01-01 (Settings: Chats, Dashboard and Brain pages, the Offload row on Remote access): this spec's contract still holds.
