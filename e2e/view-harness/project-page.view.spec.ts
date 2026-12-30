// Reviewed 2026-12-30 (the Jarvis preview panel and Feed rows list and open every project's pages (preview-panel-selection.ts, shared-mockup-scope.ts, feed-html.ts)): contract unchanged, not re-run: the change only widens the Jarvis chat's preview list.
// asserts: src/views/sessions/project-page.ts, src/views/sessions/chat-dashboard/project-scope-head.ts, src/views/sessions/chat-dashboard/project-scope-source.ts
// asserts: src/views/sessions/chat-dashboard/chat-dashboard.ts, src/shared/chat/dashboard/project-scope.ts, src/shared/chat/dashboard/dashboard-model.ts
// asserts: src/views/sessions/active-session-composer.ts, src/views/sessions/state.ts
// Reviewed 2026-12-30 (a project page narrows the Jarvis window's question cards to the project's own, permission-modal/gating.ts and page-scope.ts, project-page.ts's event constant moved): nothing this spec asserts changed; it opens no project page with another project's card waiting.
// asserts: src/views/sessions/chat-dashboard/todos-card.ts, src/views/sessions/chat-dashboard/dashboard-zones.ts, src/views/sessions/project-dashboard/dash-todo-chart.ts
import { test, expect, type Page } from "@playwright/test";
import { openJarvis } from "./visual-review-scenes";
import { openChat } from "./harness";

// Joe, 2026-12-29: one project dashboard, merging the main-chat dashboard (Feed, running and queued work, Plan card) with the old
// project page. The page is Jarvis's own pane scoped to the project: its head has a back arrow and a menu that holds the
// project settings, the Feed keeps only the project's cards, and the Plan card lists the project's work.

const CC = "C:/Projects/conductor";

async function openCc(page: Page): Promise<void> {
  await openJarvis(page, "desktop", { inChats: true });
  await page.evaluate(async (cwd) => {
    await (await import("/views/sessions/project-page.ts")).openProjectPage(cwd, "p-cc");
  }, CC);
  await page.locator("#session-pane .cdash-scope:not([hidden])").waitFor();
}

test("desktop: Conductor's page keeps only Conductor's cards and draws its Plan card, with no Projects or Usage card", async ({ page }) => {
  await openCc(page);
  const pane = page.locator("#session-pane");
  await expect(pane.locator(".cds-name")).toHaveText(/conductor/i);
  const feed = pane.locator('[data-zone="feed"]');
  await expect(feed.locator('[data-fd-item="ask:cc3/q1"]')).toContainText("Which look for the Projects card?");
  // Another project's asks and Jarvis's own report stay on Jarvis's home.
  await expect(feed.locator('[data-fd-item="ask:rg1/q2"], [data-fd-item="ask:st1/q4"], [data-fd-item="own:report"]')).toHaveCount(0);
  await expect(pane.locator('[data-zone="plan"]')).toHaveCount(1);
  // The project's running and queued work, whichever main chat started it: Conductor's own main chat holds these subs.
  await expect(pane.locator('[data-zone="plan"]')).toContainText(/Feed contract|Plan card|Release gate/i);
  await expect(pane.locator('[data-zone="plan"]')).not.toContainText("No chats yet");
  await expect(pane.locator('[data-zone="jarvisProjects"], [data-zone="usage"], .jv-projects')).toHaveCount(0);
  await page.screenshot({ path: ".for_bepy/screenshots/project-page/conductor.png" });
});

// Joe, 2026-12-30 (mock "Project page additions"): the old page's Todos chart comes back as a card in the right column under the
// Plan card, read from the project's own daemon snapshot, and stacks to one column in a narrow window.
test("desktop: the Todos chart sits under the Plan card with the open count, and a range word re-slices it", async ({ page }) => {
  await openCc(page);
  const pane = page.locator("#session-pane");
  const card = pane.locator('[data-zone="todos"]');
  await expect(card.locator(".td-big")).toHaveText("43");
  await expect(card.locator(".td-sub")).toContainText("4 claimed");
  await expect(card.locator("[data-line]")).toHaveCount(3);
  const [plan, todos] = await Promise.all([pane.locator('[data-zone="plan"]').boundingBox(), card.boundingBox()]);
  expect(todos!.y).toBeGreaterThan(plan!.y + plan!.height - 1);
  expect(Math.abs(todos!.x - plan!.x)).toBeLessThan(1);
  await expect(card.locator("[data-line-chart]")).toHaveAttribute("data-n", "30");
  await card.locator('[data-pd-range="7d"]').click();
  await expect(card.locator("[data-line-chart]")).toHaveAttribute("data-n", "7");
  await card.locator('[data-pd-range="all"]').click();
  await expect(card.locator("[data-line-chart]")).toHaveAttribute("data-n", "45");
  await card.locator('[data-pd-range="30d"]').click();
  // Hover draws the crosshair and the day's tooltip, and leaves the card's box alone.
  const before = await card.boundingBox();
  await card.locator(".pd-line-chart").hover();
  await expect(card.locator(".pd-line-tip")).toBeVisible();
  expect(await card.boundingBox()).toEqual(before);
  await page.screenshot({ path: ".for_bepy/screenshots/project-page/todos-desktop.png" });
});

test("narrow window: the Todos chart stacks into the one column at the full width of the page", async ({ page }) => {
  await openCc(page);
  await page.setViewportSize({ width: 420, height: 900 });
  const card = page.locator('#session-pane [data-zone="todos"]');
  await expect(card.locator(".td-big")).toHaveText("43");
  const [plan, todos] = await Promise.all([page.locator('#session-pane [data-zone="plan"]').boundingBox(), card.boundingBox()]);
  expect(Math.abs(todos!.x - plan!.x)).toBeLessThan(1);
  expect(Math.abs(todos!.width - plan!.width)).toBeLessThan(1);
  expect(todos!.x + todos!.width).toBeLessThanOrEqual(420);
  await card.scrollIntoViewIfNeeded();
  await page.screenshot({ path: ".for_bepy/screenshots/project-page/todos-narrow.png" });
});

test("desktop: a project with no todo files draws no Todos card", async ({ page }) => {
  await openJarvis(page, "desktop", { inChats: true });
  await page.evaluate(async () => {
    await (await import("/views/sessions/project-page.ts")).openProjectPage("C:/Projects/sir-site", "p-site");
  });
  await page.locator("#session-pane .cdash-scope:not([hidden])").waitFor();
  await expect(page.locator('#session-pane [data-zone="plan"]')).toHaveCount(1);
  await expect(page.locator('#session-pane [data-zone="todos"]')).toHaveCount(0);
});

test("desktop: Ctrl+Shift+D on one of the project's chats opens the project's page on Jarvis", async ({ page }) => {
  await openJarvis(page, "desktop", { inChats: true });
  await openChat(page, "cc");
  await page.keyboard.press("Control+Shift+D");
  await page.locator("#session-pane .cdash-scope:not([hidden])").waitFor();
  await expect(page.locator("#session-pane .cds-name")).toHaveText(/conductor/i);
  expect(await page.evaluate(async () => (await import("/views/sessions/state.ts")).state.selectedId)).toBe("jarvis");
});

test("desktop: the menu holds the project settings, and the back arrow returns to Jarvis's own screen", async ({ page }) => {
  await openCc(page);
  const pane = page.locator("#session-pane");
  await pane.locator('[data-scope-btn="menu"]').click();
  const items = page.locator(".session-more-menu .smore-item");
  await expect(items.first()).toContainText("Project settings");
  await page.keyboard.press("Escape");
  await pane.locator('[data-scope-btn="back"]').click();
  await expect(pane.locator(".cdash-scope")).toBeHidden();
  await expect(pane.locator(".jv-projects")).toHaveCount(1);
  await expect(pane.locator('[data-fd-item="ask:rg1/q2"]')).toHaveCount(1);
});

test("desktop: the message box names the project and tags what is sent to Jarvis", async ({ page }) => {
  await openCc(page);
  await expect(page.locator("#session-pane .composer-textarea").first()).toHaveAttribute("placeholder", /in conductor/i);
  await page.locator("#session-pane .cdash-scope [data-scope-btn='back']").click();
  await expect(page.locator("#session-pane .composer-textarea").first()).toHaveAttribute("placeholder", "Tell Jarvis what to do, any project");
});
// Reviewed 2026-12-29 (a project's page is Jarvis's dashboard scoped to the project, project-page.ts): what this spec asserts is unchanged, run after the change; failures that remain here reproduce without it.
// Reviewed 2026-12-29 (the phone Jarvis dashboard is kept while a project page has the pane, phone-pages.ts park/adopt): what this spec asserts is unchanged, run after the change.

// Reviewed 2026-12-29 (Jarvis's box lists projects on @, a new project picker row in the caret popup): what this spec asserts is unchanged, run after the change.
// Reviewed 2026-12-30 (a draft a Jarvis sub wrote in another project reaches the Jarvis Feed, and a sub's turnless finish joins its draft as one card; dashboard-feed.ts joinSub, jarvis-feed.ts jarvisAskCandidates): what this spec asserts is unchanged, run after the change and passing.
// Reviewed 2026-12-30 (chat-dashboard.ts split into drafts-source, dashboard-nav, feed-reply-composer and dashboard-chat-info, pc-1986): what this spec asserts is unchanged, run after the change and passing (a timing flake in a rerun passed).
