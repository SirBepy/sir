// asserts: src/views/sessions/chat-dashboard/jarvis-zones.ts, src/views/sessions/chat-dashboard/jarvis-source.ts, src/views/sessions/chat-dashboard/jarvis-pref.ts, src/views/sessions/chat-dashboard/jarvis-card.css, src/views/sessions/chats-by-project-model.ts
// asserts: src/shared/chat/dashboard/jarvis-feed.ts, src/shared/chat/dashboard/jarvis-model.ts, src/shared/chat/dashboard/dashboard-model.ts, src/views/sessions/chat-dashboard/dashboard-zones.ts, src/views/sessions/chat-dashboard/tiny-source.ts, src/views/sessions/chat-dashboard/chat-dashboard.ts
import { test, expect } from "@playwright/test";
import { openJarvis } from "./visual-review-scenes";

// The Jarvis chat's screen (docs/design/jarvis-dashboard/plan.md slice S4, .for_bepy/jarvis-home-build/plan.md round R5a):
// every project's asks are Feed cards that sort above the news, beside the Projects card (P1, P2, P3). There is no Needs
// you card, no project tiles and no Plan card. A project line opens on a click and closes on a click away; no Clear
// button and no Waiting or Done fold anywhere on the Projects card.

test("desktop: another project's asks are Feed cards above the news, with no Needs you, tiles or Plan card", async ({ page }) => {
  await openJarvis(page, "desktop", {});
  const pane = page.locator("#session-pane");
  const feed = pane.locator('[data-zone="feed"]');
  await expect(feed.locator('[data-fd-item="ask:cc3/q1"]')).toContainText("Which look for the Projects card?");
  const items = await feed.locator("[data-fd-item]").evaluateAll((els) => els.map((e) => e.getAttribute("data-fd-item")));
  // The four other-project asks, then Jarvis's own newer report; Jarvis's own queue item is never a second card.
  expect(items.filter((k) => k?.startsWith("ask:")).sort()).toEqual(["ask:cc/q3", "ask:cc3/q1", "ask:rg1/q2", "ask:st1/q4"]);
  expect(items).not.toContain("ask:jarvis/q5");
  const news = items.indexOf("own:report");
  expect(news).toBeGreaterThan(-1);
  expect(items.slice(0, news).every((k) => k?.startsWith("ask:"))).toBe(true);
  await expect(pane.locator(".jv-needs, .jv-tiles-card, .jv-ask, .jv-tile")).toHaveCount(0);
  await expect(pane.locator('[data-zone="plan"], [data-zone="jarvisNeeds"], [data-zone="jarvisTiles"]')).toHaveCount(0);
  await expect(pane.locator(".jv-projects")).toHaveCount(1);
});

// An older build stored `jarvisView: "b"`: the setting is gone and the screen ignores it.
test("desktop: a stale view B setting still draws the Feed and the Projects card", async ({ page }) => {
  await openJarvis(page, "desktop", { settings: { jarvisView: "b" } });
  const pane = page.locator("#session-pane");
  await expect(pane.locator('[data-zone="feed"] [data-fd-item="ask:rg1/q2"]')).toHaveCount(1);
  await expect(pane.locator(".jv-row")).toHaveCount(4);
  await expect(pane.locator(".jv-tiles-card, .jv-tile")).toHaveCount(0);
});

test("desktop P1: Projects draws a row per project with seven slots and a +N", async ({ page }) => {
  await openJarvis(page, "desktop", {});
  const pane = page.locator("#session-pane");
  await expect(pane.locator(".jv-row")).toHaveCount(4);
  const conductor = pane.locator(".jv-row").first();
  await expect(conductor.locator(".jv-slot:not(.is-empty)")).toHaveCount(6);
  await expect(conductor.locator(".jv-more")).toHaveText("+4");
  // The four hidden chats are three queued and one finished, so the chip is grey (jarvis-model.test.mjs has the yellow and green cases).
  await expect(conductor.locator(".jv-more")).toHaveAttribute("data-state", "queued");
  await expect(conductor.locator(".jv-slots > *")).toHaveCount(7);
  await expect(pane.locator(".jv-projects").getByRole("button", { name: /clear/i })).toHaveCount(0);
  await expect(pane.locator(".jv-projects").locator(".cdash-fold, [data-fold]")).toHaveCount(0);
});

test("desktop P1: a click on a project opens its chats and a click away closes them", async ({ page }) => {
  await openJarvis(page, "desktop", {});
  const pane = page.locator("#session-pane");
  await expect(pane.locator(".jv-open")).toHaveCount(0);
  await pane.locator('.jv-row .jv-ic[data-act="jv-open"]').first().click();
  await expect(pane.locator(".jv-open")).toHaveCount(1);
  await expect(pane.locator(".jv-open .jv-line")).toHaveCount(11);
  // A click inside the open lines keeps them open; a click anywhere else closes them.
  await pane.locator(".jv-open").click({ position: { x: 4, y: 4 } });
  await expect(pane.locator(".jv-open")).toHaveCount(1);
  await pane.locator(".jv-projects .cdash-h").click();
  await expect(pane.locator(".jv-open")).toHaveCount(0);
});

test("desktop P2: a status circle per icon and a totals line that follows the hovered project", async ({ page }) => {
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

test("desktop P3: a work bar under each icon and no finished count in the line", async ({ page }) => {
  await openJarvis(page, "desktop", { look: "p3" });
  const pane = page.locator("#session-pane");
  await expect(pane.locator(".jv-strip .jv-bar")).toHaveCount(4);
  await expect(pane.locator(".jv-totals")).not.toContainText("finished");
});

test.describe("phone", () => {
  test.use({ hasTouch: true, isMobile: true });

  // The queue is a desktop-pipe read, so the phone's Feed has no other project's asks yet; the Projects card works.
  test("the Projects card works and there is no Needs you card", async ({ page }) => {
    await openJarvis(page, "phone", {});
    const pane = page.locator("#session-pane");
    await expect(pane.locator(".jv-needs, .jv-tiles-card")).toHaveCount(0);
    await expect(pane.locator(".jv-row")).toHaveCount(4);
    await pane.locator('.jv-row .jv-ic[data-act="jv-open"]').first().tap();
    await expect(pane.locator(".jv-open")).toHaveCount(1);
    await pane.locator(".jv-projects .cdash-h").tap();
    await expect(pane.locator(".jv-open")).toHaveCount(0);
  });
});
