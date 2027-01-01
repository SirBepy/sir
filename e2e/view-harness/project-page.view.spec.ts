// Reviewed 2027-01-01 (Joe's own todos panel, its dashboard card and its tool are removed): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2027-01-01 (old Dashboard screen, Skills list, token tracker UI and Usage card chart button removed; router default is Chats, harness default route is a blank view): what this spec asserts is unchanged, run after it and passing except the cases red on untouched HEAD (feed-blockers, chat-dashboard, feed-rodge, continue-plan doors).
// Reviewed 2026-12-30 (the Jarvis preview panel and Feed rows list and open every project's pages (preview-panel-selection.ts, shared-mockup-scope.ts, feed-html.ts)): contract unchanged, not re-run: the change only widens the Jarvis chat's preview list.
// asserts: src/views/sessions/project-page.ts, src/views/sessions/chat-dashboard/project-scope-head.ts, src/views/sessions/chat-dashboard/project-scope-source.ts
// asserts: src/views/sessions/chat-dashboard/chat-dashboard.ts, src/shared/chat/dashboard/project-scope.ts, src/shared/chat/dashboard/dashboard-model.ts
// asserts: src/views/sessions/active-session-composer.ts, src/views/sessions/state.ts
// Reviewed 2026-12-30 (a project page narrows the Jarvis window's question cards to the project's own, permission-modal/gating.ts and page-scope.ts, project-page.ts's event constant moved): nothing this spec asserts changed; it opens no project page with another project's card waiting.
// asserts: src/views/sessions/chat-dashboard/ship-card.ts, src/views/sessions/chat-dashboard/todos-card.ts, src/views/sessions/chat-dashboard/dashboard-zones.ts, src/views/sessions/project-dashboard/dash-todo-chart.ts
// asserts: src/views/sessions/chat-dashboard/custom-cards-card.ts, src/views/sessions/project-dashboard/dash-cards.ts, src/views/sessions/project-dashboard/dash-html-card.ts
// asserts: src/views/sessions/chat-dashboard/project-list-cards.ts, src/views/sessions/project-dashboard/dash-sections.ts, src/views/sessions/project-dashboard/paging.ts
import { test, expect, type Page } from "@playwright/test";
import { openJarvis } from "./visual-review-scenes";
import { openChat } from "./harness";

// Joe, 2026-12-29: one project dashboard, merging the main-chat dashboard (Feed, running and queued work, Plan card) with the old
// project page. The page is Jarvis's own pane scoped to the project: its head has a back arrow and a menu that holds the
// project settings, the Feed keeps only the project's cards, and the Plan card lists the project's work.

const CC = "C:/Projects/conductor";

async function openCc(page: Page, invoke?: Record<string, unknown>): Promise<void> {
  await openJarvis(page, "desktop", { inChats: true, invoke });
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
  // The Due and Next up cards above push this one below the fold, and a hover scrolls it into view: measure after that scroll.
  await card.scrollIntoViewIfNeeded();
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

// Joe, 2026-12-30 (mock "Project page additions"): a Previews card in the right column lists the pages the project's chats pushed as
// miniatures, from the Jarvis chat's unscoped preview list; another project's pages stay out.
const pvMeta = (id: string, session_id: string, title: string, at: string) => ({ id, slug: `s-${id}`, title, source: "chat", session_id, version: 1, created_at: at, published: null, versions: [], shared: false });
const PV_HTML = `<main style="padding:60px;font-family:system-ui"><h1 style="font-size:96px;margin:0">Header options</h1><div style="display:flex;gap:40px;margin-top:60px"><div style="flex:1;height:420px;border-radius:24px;background:#2a2a3a"></div><div style="flex:1;height:420px;border-radius:24px;background:#3a2a4a"></div></div></main>`;
const PREVIEWS = {
  list_previews: [
    pvMeta("p1", "cc2", "Project page additions", "2026-12-30T14:00:00Z"),
    pvMeta("p9", "rg1", "Triage import", "2026-12-30T13:30:00Z"),
    pvMeta("p2", "cc", "Header options", "2026-12-30T12:00:00Z"),
    pvMeta("p3", "cc3", "Jarvis Projects card", "2026-12-29T09:00:00Z"),
  ],
  get_preview: { id: "p1", slug: "s-p1", title: "x", source: "chat", session_id: "cc", version: 1, created_at: "2026-12-30T14:00:00Z", html: PV_HTML },
  render_preview_doc: `data:text/html;charset=utf-8,${encodeURIComponent(`<body style="margin:0;background:#15151e;color:#e0e0e0">${PV_HTML}</body>`)}`,
};

test("desktop: the Previews card lists only the project's pages as miniatures, under the Todos card, and a tile opens the panel", async ({ page }) => {
  await openCc(page, PREVIEWS);
  const pane = page.locator("#session-pane");
  const card = pane.locator('[data-zone="previews"]');
  await expect(card.locator(".cdash-h-t")).toHaveText("Previews");
  await expect(card.locator(".pvc-t")).toHaveText(["Project page additions", "Header options", "Jarvis Projects card"]);
  await expect(card).not.toContainText("Triage import");
  await expect(card.locator(".pvc-by").first()).toHaveText(/Plan card/);
  const [todos, pv] = await Promise.all([pane.locator('[data-zone="todos"]').boundingBox(), card.boundingBox()]);
  expect(pv!.y).toBeGreaterThan(todos!.y + todos!.height - 1);
  expect(Math.abs(pv!.x - todos!.x)).toBeLessThan(1);
  // Each miniature is the staged page, scaled to its tile, in a two-column grid.
  const frame = card.locator(".cdash-pv-frame").first();
  await expect(frame).toHaveAttribute("src", /^data:text\/html/);
  await expect(frame).toHaveCSS("opacity", "1");
  const tiles = await card.locator(".cdash-pv-tile").evaluateAll((els) => els.map((e) => ({ w: e.clientWidth, scale: getComputedStyle(e).getPropertyValue("--pv-scale"), x: e.getBoundingClientRect().x })));
  expect(tiles[0]!.w).toBeGreaterThan(100);
  expect(Math.abs(Number(tiles[0]!.scale) - tiles[0]!.w / 1280)).toBeLessThan(0.002);
  expect(tiles[1]!.x).toBeGreaterThan(tiles[0]!.x + tiles[0]!.w);
  const opened = page.evaluate(() => new Promise<{ slug: string; id: string }>((r) => window.addEventListener("cc-preview-open", (e) => r((e as CustomEvent).detail), { once: true })));
  await card.locator(".pvc-tile").nth(1).click();
  expect(await opened).toEqual({ slug: "s-p2", id: "p2" });
  await page.screenshot({ path: ".for_bepy/screenshots/project-page/previews-desktop.png" });
});

test("narrow window: the Previews card stacks into the one column and its miniatures rescale to the tile", async ({ page }) => {
  await openCc(page, PREVIEWS);
  await page.setViewportSize({ width: 420, height: 900 });
  const card = page.locator('#session-pane [data-zone="previews"]');
  await expect(card.locator(".pvc-tile")).toHaveCount(3);
  const [plan, pv] = await Promise.all([page.locator('#session-pane [data-zone="plan"]').boundingBox(), card.boundingBox()]);
  expect(Math.abs(pv!.x - plan!.x)).toBeLessThan(1);
  expect(pv!.x + pv!.width).toBeLessThanOrEqual(420);
  await card.scrollIntoViewIfNeeded();
  await page.screenshot({ path: ".for_bepy/screenshots/project-page/previews-narrow.png" });
});

test("desktop: a project whose chats pushed no page draws no Previews card", async ({ page }) => {
  await openCc(page, { ...PREVIEWS, list_previews: [pvMeta("p9", "rg1", "Triage import", "2026-12-30T13:30:00Z")] });
  await expect(page.locator('#session-pane [data-zone="plan"]')).toHaveCount(1);
  await expect(page.locator('#session-pane [data-zone="previews"]')).toHaveCount(0);
});

// Joe, 2026-12-30 (mock "Project page additions"): a compact Ship card under the Todos card says the branch, what it has not
// shipped and the newest commit, from the project's own daemon snapshot.
test("desktop: the Ship card says the branch, the unpushed count and the newest commit, under the Todos card", async ({ page }) => {
  await openCc(page);
  const pane = page.locator("#session-pane");
  const card = pane.locator('[data-zone="ship"]');
  await expect(card.locator(".cdash-h-t")).toHaveText("Ship");
  await expect(card.locator(".shp-b")).toHaveText("master");
  await expect(card.locator(".shp-s")).toHaveText("11 unpushed");
  await expect(card.locator(".shp-s")).toHaveClass(/is-warn/);
  await expect(card.locator(".shp-last")).toContainText("Last: FEAT: Jarvis's answer about a project");
  const [todos, ship] = await Promise.all([pane.locator('[data-zone="todos"]').boundingBox(), card.boundingBox()]);
  expect(ship!.y).toBeGreaterThan(todos!.y + todos!.height - 1);
  expect(Math.abs(ship!.x - todos!.x)).toBeLessThan(1);
  await page.screenshot({ path: ".for_bepy/screenshots/project-page/ship-desktop.png" });
});

// Joe, 2026-12-30 (mock "Project page additions"): the cards chats made for the project come back, each its own card under the Ship card,
// and one past its refresh interval re-runs itself; a card switched off in the config modal never draws.
const FRESH_CI = { fetched_at_ms: Date.now(), error: null, stats: [{ label: "Last run", value: "passed just now" }], rows: [], headline: null, headline_tone: null, progress: null, segments: null };

test("desktop: the chat-made cards sit under the Ship card, a stale one re-runs itself and a switched-off one is not drawn", async ({ page }) => {
  await openCc(page, { dashboard_card_refresh: FRESH_CI });
  const pane = page.locator("#session-pane");
  const zone = pane.locator('[data-zone="cards"]');
  await expect(zone.locator(".cc-card .cdash-h-t")).toHaveText(["Shortcut stories", "Release countdown", "CI watch"]);
  await expect(zone).not.toContainText("Switched off");
  const [ship, cards] = await Promise.all([pane.locator('[data-zone="ship"]').boundingBox(), zone.boundingBox()]);
  expect(cards!.y).toBeGreaterThan(ship!.y + ship!.height - 1);
  expect(Math.abs(cards!.x - ship!.x)).toBeLessThan(1);
  const list = zone.locator('[data-card-id="c-sc"]');
  await expect(list.locator(".pd-row")).toHaveCount(3);
  await expect(list.locator(".pd-hl-t")).toHaveText("12 updates since the last run");
  await expect(list.locator("[data-pd-action]")).toContainText("Run /shortcut-priorities");
  // The html card's sandboxed frame draws its own template from the card's data.
  const rel = zone.locator('[data-card-id="c-rel"] iframe').contentFrame().locator("#r");
  await expect(rel).toHaveText("3 days to release");
  // Drawn in the app's text colour (the theme tokens reach the frame), not the frame's default black on the dark card.
  await expect(rel).not.toHaveCSS("color", "rgb(0, 0, 0)");
  // CI watch was fetched three hours ago: the open page re-runs it and the new result replaces the old.
  const ci = zone.locator('[data-card-id="c-ci"]');
  await expect(ci.locator(".pd-kv")).toContainText("passed just now");
  await expect(ci.locator(".pd-fetched")).toHaveText("fetched just now");
  await expect(ci.locator(".pd-ib")).toBeEnabled();
  await zone.locator('[data-card-id="c-ci"]').scrollIntoViewIfNeeded();
  // The html frame paints a moment after its text exists.
  await page.waitForTimeout(500);
  await page.screenshot({ path: ".for_bepy/screenshots/project-page/cards-desktop.png" });
});

// Joe, 2026-12-30 (mock "Project page additions", last of the six cards): the old page's Due, Next up and Running cards come back in the
// right column, the first two under the Plan card and Running under the Ship card, each with the old page's own rows.
test("desktop: the Due card counts the days, a day or the missed pill lights the Backlog, and Do all due is offered", async ({ page }) => {
  await openCc(page);
  const pane = page.locator("#session-pane");
  const card = pane.locator('[data-zone="due"]');
  await expect(card.locator(".cdash-h-t")).toHaveText("Due");
  await expect(card.locator(".pd-due-day")).toHaveCount(5);
  await expect(card.locator(".pd-due-day.is-today .pd-due-n")).toHaveText("2");
  await expect(card.locator("[data-pd-due-missed]")).toHaveText("1 missed");
  await expect(card.locator("[data-pd-due-all]")).toContainText("Do all due");
  const [plan, due] = await Promise.all([pane.locator('[data-zone="plan"]').boundingBox(), card.boundingBox()]);
  expect(due!.y).toBeGreaterThan(plan!.y + plan!.height - 1);
  expect(Math.abs(due!.x - plan!.x)).toBeLessThan(1);
  await card.locator("[data-pd-due-missed]").click();
  await expect(card.locator("[data-pd-due-missed]")).toHaveClass(/\bon\b/);
  await card.locator("[data-pd-due-missed]").click();
  await expect(card.locator("[data-pd-due-missed]")).not.toHaveClass(/\bon\b/);
  await page.screenshot({ path: ".for_bepy/screenshots/project-page/lists-desktop.png" });
});

test("desktop: the Next up card lists the plan's first items and the scheduled prompt, and Running lists the dev servers under Ship", async ({ page }) => {
  await openCc(page);
  const pane = page.locator("#session-pane");
  const next = pane.locator('[data-zone="nextUp"]');
  await expect(next.locator(".cdash-h-t")).toHaveText("Next up");
  await expect(next).toContainText("#pc-2099 Place the old project stats cards on the merged project page");
  await expect(next).toContainText("Release 0.2.189");
  await expect(next).toContainText("/loop-todos cycle");
  await expect(next.locator(".pd-link")).toHaveText("PLAN.md");
  const running = pane.locator('[data-zone="running"]');
  await expect(running.locator(".cdash-h-t")).toHaveText("Running");
  await expect(running).toContainText("vite dev server");
  await expect(running).toContainText("1420");
  await expect(running).toContainText("daemon");
  const [ship, run, cards] = await Promise.all([pane.locator('[data-zone="ship"]').boundingBox(), running.boundingBox(), pane.locator('[data-zone="cards"]').boundingBox()]);
  expect(run!.y).toBeGreaterThan(ship!.y + ship!.height - 1);
  expect(cards!.y).toBeGreaterThan(run!.y + run!.height - 1);
  expect(Math.abs(run!.x - ship!.x)).toBeLessThan(1);
  await next.scrollIntoViewIfNeeded();
  await page.screenshot({ path: ".for_bepy/screenshots/project-page/lists-next-running.png" });
});

test("desktop: a project with no due todos, plan, schedule or servers draws none of the three cards", async ({ page }) => {
  await openJarvis(page, "desktop", { inChats: true });
  await page.evaluate(async () => {
    await (await import("/views/sessions/project-page.ts")).openProjectPage("C:/Projects/sir-site", "p-site");
  });
  await page.locator("#session-pane .cdash-scope:not([hidden])").waitFor();
  await expect(page.locator('#session-pane [data-zone="plan"]')).toHaveCount(1);
  await expect(page.locator('#session-pane [data-zone="due"], #session-pane [data-zone="nextUp"], #session-pane [data-zone="running"]')).toHaveCount(0);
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
  // The old stats page is the phone's only; its cards live on this page now.
  await expect(items.filter({ hasText: "Project stats" })).toHaveCount(0);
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
// Reviewed 2026-12-31 (pc-2125: the chat menu has no Pin to sidemenu, Instance.pinned_to_sidebar and the Ctrl-hold numbers hint are gone): what this spec asserts is unchanged, run after the change and passing (or red on pristine HEAD too).
// Reviewed 2026-12-31 (pc-2062: Jarvis's box lists projects on # instead of @, @ stays on files): what this spec asserts is unchanged, run after the change and passing.
// Reviewed 2026-12-31 (the characters feature is gone: no character pick, portrait or sounds item, Characters page or phone sounds toggle): what this spec asserts is unchanged, run after the change and passing (or red on pristine HEAD too).
// Reviewed for the phone's three tabs and no bottom bar or header dials (2026-12-31): contract holds.
// Reviewed 2027-01-01 (the Autopilot picks card, its settings row and its phone count are removed): nothing this spec asserts involves that card.

// Reviewed 2027-01-01 (a sub draws its own dashboard and the chat sheet icon, pc-2054; dashboard-model, links-model +/- counts, chat-sheet-gate, phone-pages): what this spec asserts is unchanged, run after the change and passing (or red on pristine HEAD too).
