// asserts: src/views/sessions/subchat-view.ts, src/views/sessions/pending-pane.ts, src/views/sessions/pending-pane-mount.ts
import { expect, test, type Page } from "@playwright/test";
import { mountView, mountViewPhone, SESSIONS_BASE_INVOKE } from "./harness";

// A new-chat draft leads its header with the same one "Back to Jarvis" arrow every live chat but Jarvis has
// (header-back-arrow.view.spec.ts), on the PC and on the phone.

const INVOKE = { ...SESSIONS_BASE_INVOKE, list_instances: [], get_active_sessions: [] };
const BACK = "#session-pane > .session-header .session-header-lead .sub-back-btn";

async function openDraft(page: Page, phone: boolean): Promise<void> {
  if (phone) await mountViewPhone(page, { view: "sessions", invoke: INVOKE });
  else await mountView(page, { view: "sessions", invoke: INVOKE });
  await page.waitForFunction(() => {
    document.querySelector(".view-sessions")?.setAttribute("data-mobile-pane", "chat");
    const pane = document.querySelector<HTMLElement>("#session-pane");
    return !!pane && pane.offsetParent !== null;
  });
  await page.evaluate(async () => {
    const flow = await import("/views/sessions/pending-flow.ts");
    const pane = document.querySelector<HTMLElement>("#session-pane")!;
    await flow.launchNewSession(
      pane,
      { path: "C:/Projects/alpha", name: "Alpha" },
      { model: "claude-opus-5", effort: "high", accountId: null, characterId: null, autoAccept: true },
    );
  });
  await page.locator("#session-pane .session-composer .composer-textarea").waitFor();
}

test("a draft's header at 1280 leads with one arrow back to Jarvis", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await openDraft(page, false);
  await expect(page.locator(BACK)).toHaveCount(1);
  await expect(page.locator(BACK)).toHaveAttribute("aria-label", "Back to Jarvis");
  await expect(page.locator(BACK)).toBeVisible();
});

test.describe("phone", () => {
  test.use({ hasTouch: true, isMobile: true });

  test("a draft's header leads with one arrow back to Jarvis", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 780 });
    await openDraft(page, true);
    await expect(page.locator(BACK)).toHaveCount(1);
    await expect(page.locator(BACK)).toBeVisible();
  });
});
// Reviewed 2026-12-31 (pc-2125: the chat menu has no Pin to sidemenu, Instance.pinned_to_sidebar and the Ctrl-hold numbers hint are gone): what this spec asserts is unchanged, run after the change and passing (or red on pristine HEAD too).
