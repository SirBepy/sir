// Reviewed 2027-01-01 (old Dashboard screen, Skills list, token tracker UI and Usage card chart button removed; router default is Chats, harness default route is a blank view): what this spec asserts is unchanged, run after it and passing except the cases red on untouched HEAD (feed-blockers, chat-dashboard, feed-rodge, continue-plan doors).
// asserts: src/views/sessions/when-done-chip.ts, src/views/sessions/when-done-chip.css, src/shared/app-rail.ts, src/shared/app-rail.css
import { test, expect, type Page } from "@playwright/test";
import { mountView, capture, SESSIONS_BASE_INVOKE } from "./harness";

// The countdown for an armed sleep/shutdown-when-done run sits at the foot of the
// right rail, in the time alone ("35m", seconds only in the last minute). The desktop
// has no top bar to hold it (Joe, 2026-12-27). A click opens the card that says
// what it counts down to, with the postpone presets.

const ARMED = {
  action: "shutdown",
  phase: "watching",
  countdown_remaining_secs: null,
  waiting_on: ["a", "b"],
  gave_up_reason: null,
  snoozed_until_unix_ms: null,
};

const BASE_INVOKE = {
  ...SESSIONS_BASE_INVOKE,
  list_instances: [],
  get_active_sessions: [],
};

/** The Chats window with no chat open: the standalone rail carries the menu, the way boot mounts it. */
async function mountRail(page: Page, whenDone: unknown): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 800 });
  await mountView(page, { view: "sessions", invoke: { ...BASE_INVOKE, get_when_done_state: whenDone } });
  await page.evaluate(async () => {
    document.body.classList.add("chats-window-mode");
    (await import("/shared/app-rail.ts")).mountAppRail();
  });
}

const rail = (page: Page) => page.locator("#app-rail");

test.describe("view-harness / when-done rail countdown", () => {
  test("the desktop has no top bar", async ({ page }) => {
    await mountRail(page, ARMED);
    await page.locator(".view-sessions .sessions-layout").waitFor();
    await expect(page.locator(".view-sessions .view-header")).toHaveCount(0);
    await expect(page.locator("#when-done-chip-host")).toHaveCount(0);
  });

  test("an armed run with no time yet sits under Settings and opens the card that names it", async ({ page }) => {
    await mountRail(page, ARMED);
    const btn = rail(page).locator(".sp-status .rail-wd");
    await expect(btn).toBeVisible();
    await expect(btn).toHaveAttribute("aria-label", "Shutdown when chats finish");
    // The slot is the rail's last child, below Settings.
    const order = await rail(page).locator(".sp-global > *").evaluateAll((els) => els.map((e) => (e as HTMLElement).className.split(" ")[0]));
    expect(order.at(-1)).toBe("sp-status");
    await capture(rail(page), "when-done-rail-armed");

    await btn.click();
    const pop = page.locator(".when-done-popover");
    await expect(pop).toBeVisible();
    await expect(pop).toContainText("Shutdown");
    await expect(pop.locator("[data-wd-chats]")).toHaveText("Waiting on 2 chats");
    await expect(pop.locator(".wd-card-btn:visible")).toHaveText(["+30 min", "Pick time", "Don't shut down"]);
    // The card opens beside the rail, never under it.
    const [card, r] = await Promise.all([pop.boundingBox(), rail(page).boundingBox()]);
    expect(card!.x + card!.width).toBeLessThanOrEqual(r!.x);
    await capture(page, "when-done-rail-popover");
    await pop.locator("[data-wd-pick]").click();
    await expect(pop).toContainText("Postpone until");

    await page.keyboard.press("Escape");
    await expect(pop).toBeHidden();
  });

  test("a running countdown shows minutes, and seconds only in the last minute", async ({ page }) => {
    await mountRail(page, { ...ARMED, phase: "countingDown", countdown_remaining_secs: 35 * 60, waiting_on: [] });
    const btn = rail(page).locator(".sp-status .rail-wd");
    await expect(btn.locator(".rail-wd-t")).toHaveText("35m");
    await expect(btn).toHaveAttribute("aria-label", "Shutdown in 35 min");
    await capture(rail(page), "when-done-rail-minutes");
  });

  test("the last minute counts the seconds", async ({ page }) => {
    await mountRail(page, { ...ARMED, phase: "countingDown", countdown_remaining_secs: 28, waiting_on: [] });
    const t = rail(page).locator(".sp-status .rail-wd .rail-wd-t");
    await expect(t).toHaveText(/^2\ds$/);
    await capture(rail(page), "when-done-rail-seconds");
  });

  test("nothing armed leaves the slot empty", async ({ page }) => {
    await mountRail(page, { ...ARMED, action: null, phase: "disarmed" });
    await expect(rail(page).locator(".sp-global [data-rail-go=\"settings\"]")).toBeVisible();
    await expect(rail(page).locator(".sp-status")).toBeHidden();
    await expect(page.locator(".rail-wd")).toHaveCount(0);
  });
});
// Reviewed 2026-12-31 (the characters feature is gone: no character pick, portrait or sounds item, Characters page or phone sounds toggle): what this spec asserts is unchanged, run after the change and passing (or red on pristine HEAD too).
