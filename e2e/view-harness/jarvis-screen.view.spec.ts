// asserts: src/views/sessions/chat-dashboard/jarvis-zones.ts, src/views/sessions/chat-dashboard/jarvis-source.ts, src/views/sessions/chat-dashboard/jarvis-pref.ts, src/views/sessions/chat-dashboard/jarvis-card.css, src/views/sessions/chats-by-project-model.ts
import { test, expect } from "@playwright/test";
import { openJarvis } from "./visual-review-scenes";

// Slice S4 of docs/design/jarvis-dashboard/plan.md: the Jarvis chat's screen. View A is Needs you (N1) over the
// Projects card (P1, P2, P3); view B is project tiles. A project line opens on a click and closes on a click away;
// no Clear button and no Waiting or Done fold anywhere on it.

test("desktop view A, P1: Needs you lists the queue and Projects draws a row per project with seven slots and a +N", async ({ page }) => {
  await openJarvis(page, "desktop", {});
  const pane = page.locator("#session-pane");
  await expect(pane.locator(".jv-ask")).toHaveCount(4);
  await expect(pane.locator(".jv-ask").first()).toContainText("Which look for the Projects card?");
  await expect(pane.locator(".jv-row")).toHaveCount(4);
  const conductor = pane.locator(".jv-row").first();
  await expect(conductor.locator(".jv-slot:not(.is-empty)")).toHaveCount(6);
  await expect(conductor.locator(".jv-more")).toHaveText("+4");
  // The four hidden chats are three queued and one finished, so the chip is grey (jarvis-model.test.mjs has the yellow and green cases).
  await expect(conductor.locator(".jv-more")).toHaveAttribute("data-state", "queued");
  await expect(conductor.locator(".jv-slots > *")).toHaveCount(7);
  await expect(pane.getByRole("button", { name: /clear/i })).toHaveCount(0);
  await expect(pane.locator(".cdash-fold, [data-fold]")).toHaveCount(0);
});

test("desktop view A, P1: a click on a project opens its chats and a click away closes them", async ({ page }) => {
  await openJarvis(page, "desktop", {});
  const pane = page.locator("#session-pane");
  await expect(pane.locator(".jv-open")).toHaveCount(0);
  await pane.locator('.jv-row .jv-ic[data-act="jv-open"]').first().click();
  await expect(pane.locator(".jv-open")).toHaveCount(1);
  await expect(pane.locator(".jv-open .jv-line")).toHaveCount(11);
  // A click inside the open lines keeps them open; a click anywhere else closes them.
  await pane.locator(".jv-open").click({ position: { x: 4, y: 4 } });
  await expect(pane.locator(".jv-open")).toHaveCount(1);
  await pane.locator(".jv-needs .cdash-h").click();
  await expect(pane.locator(".jv-open")).toHaveCount(0);
});

test("desktop view A, P2: a status circle per icon and a totals line that follows the hovered project", async ({ page }) => {
  await openJarvis(page, "desktop", { look: "p2" });
  const pane = page.locator("#session-pane");
  await expect(pane.locator(".jv-strip .jv-ic")).toHaveCount(4);
  await expect(pane.locator(".jv-strip .jv-dot")).toHaveCount(4);
  // Conductor (the first icon) asks, so its circle is red; the totals at rest sum every project.
  await expect(pane.locator(".jv-strip .jv-ic").first().locator(".jv-dot")).toHaveAttribute("data-state", "asking");
  const rest = await pane.locator(".jv-totals").textContent();
  await pane.locator(".jv-strip .jv-ic").nth(3).hover();
  await expect(pane.locator(".jv-totals")).not.toHaveText(rest ?? "");
  await page.mouse.move(5, 5);
  await expect(pane.locator(".jv-totals")).toHaveText(rest ?? "");
});

test("desktop view A, P3: a work bar under each icon and no finished count in the line", async ({ page }) => {
  await openJarvis(page, "desktop", { look: "p3" });
  const pane = page.locator("#session-pane");
  await expect(pane.locator(".jv-strip .jv-bar")).toHaveCount(4);
  await expect(pane.locator(".jv-totals")).not.toContainText("finished");
});

test("desktop view B: a tile per project with its asks, and no Needs you or Projects list", async ({ page }) => {
  await openJarvis(page, "desktop", { view: "b" });
  const pane = page.locator("#session-pane");
  await expect(pane.locator(".jv-tile")).toHaveCount(4);
  await expect(pane.locator(".jv-tile-ask")).toHaveCount(4);
  await expect(pane.locator(".jv-needs, .jv-projects")).toHaveCount(0);
});

test.describe("phone", () => {
  test.use({ hasTouch: true, isMobile: true });

  test("view A: the Projects card works and Needs you says it cannot read the queue here", async ({ page }) => {
    await openJarvis(page, "phone", {});
    const pane = page.locator("#session-pane");
    await expect(pane.locator(".jv-note")).toContainText("cannot read the queue");
    await expect(pane.locator(".jv-row")).toHaveCount(4);
    await pane.locator('.jv-row .jv-ic[data-act="jv-open"]').first().tap();
    await expect(pane.locator(".jv-open")).toHaveCount(1);
    await pane.locator(".jv-needs .cdash-h").tap();
    await expect(pane.locator(".jv-open")).toHaveCount(0);
  });
});
// Reviewed 2026-12-25 (never-blank loading states: Feed skeleton while loading, boot splash): 510/510 passed against the change.
