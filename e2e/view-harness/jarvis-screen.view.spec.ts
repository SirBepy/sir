// Reviewed 2027-01-01 (old Dashboard screen, Skills list, token tracker UI and Usage card chart button removed; router default is Chats, harness default route is a blank view): what this spec asserts is unchanged, run after it and passing except the cases red on untouched HEAD (feed-blockers, chat-dashboard, feed-rodge, continue-plan doors).
// Reviewed 2026-12-30 (a project page's Ship card, `ship` zone in dashboard-model.ts and dashboard-zones.ts, `ship` figures in project-scope-source.ts, shipPending in dash-sections.ts, a Settings switch in chat-defaults.ts): nothing this spec asserts changed; the zone draws only on a project's page; ran after the change, and failures that remain (chat-dashboard:176, jarvis-screen:20) reproduce on pristine HEAD.
// Reviewed 2026-12-30 (jarvisProjects draws a waiting chat in the queued slot its own note, not "queued"; slots and counts unchanged): contract unchanged.
// Reviewed 2026-12-30 (the Jarvis preview panel and Feed rows list and open every project's pages (preview-panel-selection.ts, shared-mockup-scope.ts, feed-html.ts)): this spec's own failure reproduces on pristine HEAD, so the change did not cause it; contract unchanged.
// Reviewed 2026-12-30 (jarvisProjects keeps a put-away project's asking chat; no fixture here is put away): contract unchanged.
// Reviewed 2026-12-29 (the phone reads the attention queue, so its Jarvis Feed draws every project's asks: jarvis-source.ts, jarvis-model.ts): contract unchanged, run and passing.
// asserts: src/views/sessions/chat-dashboard/jarvis-zones.ts, src/views/sessions/chat-dashboard/jarvis-source.ts, src/views/sessions/chat-dashboard/jarvis-facts.ts, src/views/sessions/chat-dashboard/projects-card-pops.ts, src/views/sessions/chat-dashboard/jarvis-card.css, src/views/sessions/chats-by-project-model.ts
// asserts: src/shared/chat/dashboard/jarvis-feed.ts, src/shared/chat/dashboard/jarvis-model.ts, src/shared/chat/dashboard/dashboard-model.ts, src/views/sessions/chat-dashboard/dashboard-zones.ts, src/views/sessions/chat-dashboard/tiny-source.ts, src/views/sessions/chat-dashboard/chat-dashboard.ts
// asserts: src/views/sessions/statusbar-popover-shell.ts
// asserts: src/views/sessions/chat-dashboard/chat-dashboard.css
// asserts: src/shared/project-icon-fit.ts, src/shared/projects.ts
import { test, expect, type Locator, type Page } from "@playwright/test";
import { sessionInstance } from "./harness";
import { JARVIS_ROWS, openJarvis } from "./visual-review-scenes";

// The Jarvis chat's screen (docs/design/jarvis-dashboard/plan.md slice S4, .for_bepy/jarvis-home-build/plan.md rounds
// R5a and R7): every project's asks are Feed cards that sort above the news, beside the Projects card. There is no
// Needs you card, no project tiles and no Plan card. The desktop card is round 8 of docs/design/jarvis-projects-card/
// (a row per project: face, git chip, todos chip on hover, one counts chip; each opens a panel beside the card); the
// phone keeps the P1 rows of seven chat slots.

test("desktop: another project's asks are Feed cards above the news, with no Needs you, tiles or Plan card", async ({ page }) => {
  await openJarvis(page, "desktop", {});
  const pane = page.locator("#session-pane");
  const feed = pane.locator('[data-zone="feed"]');
  await expect(feed.locator('[data-fd-item="ask:cc3/q1"]')).toContainText("Which look for the Projects card?");
  const all = await feed.locator("[data-fd-item]").evaluateAll((els) => els.map((e) => e.getAttribute("data-fd-item")));
  // The Feed's section heads ("day:Needs you", "day:Today") are items too; the asks sit under the Needs you head.
  expect(all[0]).toBe("day:Needs you");
  const items = all.filter((k) => !k?.startsWith("day:"));
  // The four other-project asks, then Jarvis's own newer report; Jarvis's own queue item is never a second card.
  // A draft ask is a draft card keyed by its draft (Joe opens and copies it here), not by its queue item.
  const isAsk = (k: string | null): boolean => !!k && (k.startsWith("ask:") || k === "draft:q3");
  expect(items.filter(isAsk).sort()).toEqual(["ask:cc3/q1", "ask:rg1/q2", "ask:st1/q4", "draft:q3"]);
  expect(items).not.toContain("ask:jarvis/q5");
  const news = items.indexOf("own:report");
  expect(news).toBeGreaterThan(-1);
  expect(items.slice(0, news).every(isAsk)).toBe(true);
  await expect(pane.locator(".jv-needs, .jv-tiles-card, .jv-ask, .jv-tile")).toHaveCount(0);
  await expect(pane.locator('[data-zone="plan"], [data-zone="jarvisNeeds"], [data-zone="jarvisTiles"]')).toHaveCount(0);
  await expect(pane.locator(".jv-projects")).toHaveCount(1);
});

// An older build stored `jarvisView: "b"` and `jarvisProjectsLook`: both settings are gone and the screen ignores them.
test("desktop: stale view and look settings still draw the Feed and the round 8 Projects card", async ({ page }) => {
  await openJarvis(page, "desktop", { settings: { jarvisView: "b", jarvisProjectsLook: "p3" } });
  const pane = page.locator("#session-pane");
  await expect(pane.locator('[data-zone="feed"] [data-fd-item="ask:rg1/q2"]')).toHaveCount(1);
  await expect(pane.locator(".jpc-row")).toHaveCount(4);
  await expect(pane.locator(".jv-tiles-card, .jv-tile, .jv-strip, .jv-totals, .jv-slots")).toHaveCount(0);
});

/** A row is named "<project>: <its counts in words>". */
const row = (page: Page, name: string): Locator => page.locator(`#session-pane .jpc-row[aria-label^="${name}: "]`);
const pops = (page: Page): Locator => page.locator(".jpc-pop");

test("desktop: a row per project with its git chip and counts, and no Clear or fold", async ({ page }) => {
  await openJarvis(page, "desktop", {});
  const pane = page.locator("#session-pane");
  await expect(pane.locator(".jpc-row")).toHaveCount(4);
  // Conductor: 11 to push; four working chats plus one asking run (red), four wait.
  const cc = row(page, "conductor");
  await expect(cc.locator('.jpc-chip[data-pop="git"] .jpc-up')).toHaveText("11");
  await expect(cc.locator('.jpc-chip[data-pop="git"] .jpc-down')).toHaveCount(0);
  await expect(cc.locator('.jpc-seg-n[data-kind="run"]')).toHaveText("5");
  await expect(cc.locator('.jpc-seg-n[data-kind="run"]')).toHaveAttribute("data-asks", "");
  await expect(cc.locator('.jpc-seg-n[data-kind="queue"]')).toHaveText("4");
  // The cells' own tooltips and the row's right-click menu are asserted in projects-card-menu.view.spec.ts.
  // A role="button" row reads its children as plain content, so its own name carries the counts.
  await expect(cc).toHaveAttribute("aria-label", /^conductor: 5 chats running, 4 chats queued, \d+ chats? done in 48h, 1 asking you$/);
  // Sir site has no upstream: a quiet struck cloud and no todos chip (it has none).
  await expect(row(page, "sir-site").locator('.jpc-chip[data-pop="git"]')).toHaveClass(/is-quiet/);
  await expect(row(page, "sir-site").locator(".ph-cloud-slash")).toHaveCount(1);
  await expect(row(page, "sir-site").locator('.jpc-chip[data-pop="todos"]')).toHaveCount(0);
  await expect(row(page, "rodge").locator('.jpc-chip[data-pop="git"] .jpc-up')).toHaveText("3");
  await expect(row(page, "rodge").locator('.jpc-chip[data-pop="git"] .jpc-down')).toHaveText("1");
  // Recorder is level with its upstream: no git chip, only its todos.
  await expect(row(page, "recorder").locator('.jpc-chip[data-pop="git"]')).toHaveCount(0);
  await expect(row(page, "recorder").locator('.jpc-chip[data-pop="todos"]')).toHaveText("11");
  await expect(pane.locator(".jv-projects").getByRole("button", { name: /clear/i })).toHaveCount(0);
  await expect(pane.locator(".jv-projects").locator(".cdash-fold, [data-fold]")).toHaveCount(0);
});

// Joe, 2026-12-28, variant A: the git chip is arrow icons and counts in the chip's own grey, one size, no branch icon.
test("desktop: the git chip is grey arrow icons the size of their counts, with no branch icon", async ({ page }) => {
  await openJarvis(page, "desktop", {});
  const git = row(page, "rodge").locator('.jpc-chip[data-pop="git"]');
  await expect(git.locator(".ph-git-branch")).toHaveCount(0);
  await expect(git.locator(".jpc-up i.ph-bold.ph-arrow-up")).toHaveCount(1);
  await expect(git.locator(".jpc-down i.ph-bold.ph-arrow-down")).toHaveCount(1);
  const look = await git.evaluate((chip) => {
    const cs = (el: Element) => getComputedStyle(el);
    const icons = [...chip.querySelectorAll("i")];
    return {
      chipSize: cs(chip).fontSize, chipColour: cs(chip).color,
      iconSizes: icons.map((i) => cs(i).fontSize), colours: [...chip.querySelectorAll(".jpc-up, .jpc-down")].map((s) => cs(s).color),
    };
  });
  expect(look.iconSizes).toEqual([look.chipSize, look.chipSize]);
  expect(look.colours).toEqual([look.chipColour, look.chipColour]);
  // The todos chip's icon is the same size as its count too.
  const todos = row(page, "recorder").locator('.jpc-chip[data-pop="todos"]');
  expect(await todos.evaluate((chip) => getComputedStyle(chip.querySelector("i")!).fontSize === getComputedStyle(chip).fontSize)).toBe(true);
});

test("desktop: every project face is one tile size, a sparse mark inset on it and a picture filling it", async ({ page }) => {
  await openJarvis(page, "desktop", { icons: true });
  const faces = page.locator("#session-pane .jpc-row .jv-ic");
  await expect(faces).toHaveCount(4);
  // Conductor's own icon is a sparse mark; Sir site's square and rodge's squircle are pictures; Recorder a monogram.
  await expect(row(page, "conductor").locator(".proj-face")).toHaveClass(/is-mark/);
  await expect(row(page, "sir-site").locator(".proj-face img")).toHaveCount(1);
  await expect(row(page, "sir-site").locator(".proj-face")).not.toHaveClass(/is-mark/);
  await expect(row(page, "rodge").locator(".proj-face")).not.toHaveClass(/is-mark/);
  await expect(row(page, "recorder").locator(".proj-face")).toHaveClass(/is-monogram/);
  const boxes = await faces.evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return [r.width, r.height]; }));
  expect(new Set(boxes.map((b) => b.join("x"))).size).toBe(1);
  // rodge's squircle had 8px margins in a 64px file: trimmed, it fills the whole tile.
  const fill = await row(page, "rodge").locator(".proj-face img").evaluate((img) => {
    const tile = img.closest(".jv-ic")!.getBoundingClientRect(), r = img.getBoundingClientRect();
    return { w: r.width / tile.width, src: (img as HTMLImageElement).src.slice(0, 22) };
  });
  expect(fill).toEqual({ w: 1, src: "data:image/png;base64," });
  // The mark sits inset: the face pads it inside the tile.
  expect(await row(page, "conductor").locator(".proj-face").evaluate((el) => getComputedStyle(el).paddingTop)).toBe("4px");
});

test("desktop: before a project's figures land its chips shimmer, never a blank row", async ({ page }) => {
  await openJarvis(page, "desktop", { facts: false });
  const pane = page.locator("#session-pane");
  await expect(pane.locator(".jpc-row")).toHaveCount(4);
  await expect(pane.locator(".jpc-row .jpc-sk-chip")).toHaveCount(4);
  await expect(pane.locator(".jpc-chip")).toHaveCount(0);
  await expect(pane.locator(".jpc-row .jpc-seg")).toHaveCount(4);
});

/** Every box in a row, so a hover that moves anything shows up as a changed number. */
const boxes = (r: Locator) => r.evaluate((el) =>
  [el, ...el.querySelectorAll("*")].map((e) => { const b = e.getBoundingClientRect(); return [b.x, b.y, b.width, b.height].map(Math.round).join(","); }));

test("desktop: hovering a row fades its todos chip in and nothing in the row moves", async ({ page }) => {
  await openJarvis(page, "desktop", {});
  const cc = row(page, "conductor");
  const todos = cc.locator('.jpc-chip[data-pop="todos"]');
  await expect(todos).toHaveText("43");
  const opacity = () => todos.evaluate((el) => Number(getComputedStyle(el).opacity));
  expect(await opacity()).toBe(0);
  // The todos chip slides a few pixels as it fades in (a transform, which moves nothing else), so the boxes are read
  // with transforms dropped: what is left is layout, and layout must not change.
  await page.addStyleTag({ content: ".jpc-row * { transform: none !important; transition-property: opacity !important; }" });
  const atRest = await boxes(cc);
  await cc.hover({ position: { x: 200, y: 10 } });
  await expect.poll(opacity).toBe(1);
  expect(await boxes(cc)).toEqual(atRest);
  await page.mouse.move(2, 2);
  await expect.poll(opacity).toBe(0);
});

test("desktop: a row opens its Plan list beside the card, and Escape closes it", async ({ page }) => {
  await openJarvis(page, "desktop", {});
  const cc = row(page, "conductor");
  await cc.click({ position: { x: 200, y: 10 } });
  await expect(pops(page)).toHaveCount(1);
  const plan = page.locator(".jpc-pop.jpc-pop-plan");
  await expect(plan).toHaveAttribute("role", "dialog");
  await expect(plan.locator(".jpc-plan-h")).toContainText("conductor");
  await expect(plan.locator('[data-jpc="open"]')).toHaveText(/Open/);
  await expect(cc).toHaveAttribute("aria-expanded", "true");
  // Beside the card, never over it.
  const card = await page.locator("#session-pane .jv-projects").boundingBox();
  const pop = await plan.boundingBox();
  expect(pop!.x >= card!.x + card!.width || pop!.x + pop!.width <= card!.x).toBe(true);
  await page.keyboard.press("Escape");
  await expect(pops(page)).toHaveCount(0);
  await expect(cc).toHaveAttribute("aria-expanded", "false");
  // The keyboard opens it too, and the panel takes focus so Tab walks its lines; Escape hands focus back to the row.
  await cc.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".jpc-pop.jpc-pop-plan")).toHaveCount(1);
  await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest(".jpc-pop"))).toBe(true);
  await page.keyboard.press("Escape");
  await expect(pops(page)).toHaveCount(0);
  await expect(cc).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator(".jpc-pop.jpc-pop-plan")).toHaveCount(1);
  // A second click on the same row closes it.
  await cc.click({ position: { x: 200, y: 10 } });
  await expect(pops(page)).toHaveCount(0);
});

/** A running Landing page sub of Sir site: enough of them fold the line's trail into a +N. */
const landingSub = (n: number) => sessionInstance({
  session_id: `st${n}`, name: `Landing page sub ${n} build`, pid: 930 + n, cwd: "C:/Projects/sir-site", project_id: "p-site", busy: true,
  awaiting: null, subchat_of: "site", started_at: new Date(Date.now() - 20 * 60_000).toISOString(),
} as never);
const MANY_LANDING = [...JARVIS_ROWS, ...[3, 4, 5, 6, 7, 8, 9, 10].map(landingSub)];

test("desktop: an open Plan panel redraws its lines when a chat changes, without closing", async ({ page }) => {
  await openJarvis(page, "desktop", {});
  await row(page, "conductor").click({ position: { x: 200, y: 10 } });
  const plan = page.locator(".jpc-pop.jpc-pop-plan");
  const icon = plan.locator('.pf-ti[data-chat="cc2"]');
  await expect(icon).toHaveAttribute("data-st", "working");
  await plan.evaluate((el) => { (el as HTMLElement & { __mark?: string }).__mark = "same panel"; });
  // The instance list answers with cc2 waiting for its turn, then the daemon says the list changed.
  await page.evaluate(async () => {
    const w = window as unknown as { __TAURI__: { core: { invoke: (c: string) => Promise<Array<Record<string, unknown>>> } }; __ccListeners: Map<string, Set<(e: { payload: unknown }) => void>> };
    for (const cmd of ["list_instances", "get_active_sessions"]) {
      const cc2 = (await w.__TAURI__.core.invoke(cmd)).find((r) => r.session_id === "cc2")!;
      cc2.busy = false;
      cc2.progress = { plan: null, state_since: null, waiting_for: "Conductor build", waits_on: [] };
    }
    w.__ccListeners.get("instances-changed")?.forEach((cb) => cb({ payload: [] }));
  });
  await expect(icon).toHaveAttribute("data-st", "queued");
  // The same panel element, still open: nothing closed and reopened it.
  await expect(plan).toHaveCount(1);
  expect(await plan.evaluate((el) => (el as HTMLElement & { __mark?: string }).__mark)).toBe("same panel");
});

test("desktop: a +N fold inside the Plan panel lists the line's chats, and a click on one opens that chat", async ({ page }) => {
  // In the Chats view, so a chat picked from the panel opens in its pane.
  await openJarvis(page, "desktop", { inChats: true, invoke: { list_instances: MANY_LANDING, get_active_sessions: MANY_LANDING } });
  await row(page, "sir-site").click({ position: { x: 200, y: 10 } });
  const plan = page.locator(".jpc-pop.jpc-pop-plan");
  const fold = plan.locator(".pf-fold");
  await expect(fold).toHaveCount(1);
  await expect(plan.locator(".pf-pop-row")).toHaveCount(0);
  await fold.click();
  // The panel stays open and the line's chats hang under it.
  await expect(plan).toHaveCount(1);
  await expect(fold).toHaveAttribute("aria-expanded", "true");
  const chats = plan.locator(".pf-fold-list .pf-pop-row");
  await expect(chats.first()).toBeVisible();
  expect(await chats.count()).toBeGreaterThanOrEqual(8);
  await expect(chats.locator("xpath=self::*[@data-key='st5']")).toContainText("Landing page sub 5 build");
  // A second click on the +N shuts the list.
  await fold.click();
  await expect(plan.locator(".pf-fold-list")).toHaveCount(0);
  await fold.click();
  await plan.locator('.pf-pop-row[data-key="st5"]').click();
  await expect(pops(page)).toHaveCount(0);
  await expect.poll(() => page.evaluate(async () => (await import("/views/sessions/state.ts")).state.selectedId)).toBe("st5");
});

test("desktop: the git chip lists the branch's commits and an outside click closes it", async ({ page }) => {
  await openJarvis(page, "desktop", {});
  await row(page, "conductor").locator('.jpc-chip[data-pop="git"]').click();
  await expect(pops(page)).toHaveCount(1);
  await expect(pops(page)).toContainText("master");
  await expect(pops(page)).toContainText("REFACTOR: the Google chat core reads one config");
  // A click inside the panel keeps it; one anywhere else closes it.
  await pops(page).click({ position: { x: 6, y: 6 } });
  await expect(pops(page)).toHaveCount(1);
  await page.locator("#session-pane .jv-projects .cdash-h").click();
  await expect(pops(page)).toHaveCount(0);
});

test("desktop: the Feed scrolling beside an open panel leaves it, a scroll that moves the card closes it", async ({ page }) => {
  await openJarvis(page, "desktop", {});
  await row(page, "conductor").locator('.jpc-chip[data-pop="git"]').click();
  await expect(pops(page)).toHaveCount(1);
  await page.waitForTimeout(500);
  await page.locator('#session-pane [data-zone="feed"]').evaluate((el) => el.dispatchEvent(new Event("scroll")));
  await expect(pops(page)).toHaveCount(1);
  await page.evaluate(() => document.dispatchEvent(new Event("scroll")));
  await expect(pops(page)).toHaveCount(0);
});

test("desktop: the todos chip lists claimed todos first, one panel at a time", async ({ page }) => {
  await openJarvis(page, "desktop", {});
  const cc = row(page, "conductor");
  await cc.locator('.jpc-chip[data-pop="git"]').click();
  await expect(pops(page)).toHaveCount(1);
  await cc.hover({ position: { x: 200, y: 10 } });
  await cc.locator('.jpc-chip[data-pop="todos"]').click();
  await expect(pops(page)).toHaveCount(1);
  const lines = pops(page).locator('[data-jpc="todo"]');
  await expect(lines).toHaveCount(5);
  await expect(lines.first()).toContainText("Spoken asks leftovers");
  await expect(lines.first()).toHaveAttribute("data-claimed", "");
  await expect(pops(page).locator('[data-jpc="all-todos"]')).toContainText("43");
  await page.keyboard.press("Escape");
  await expect(pops(page)).toHaveCount(0);
});

test("desktop: a ninth project scrolls inside the card past eight rows", async ({ page }) => {
  await openJarvis(page, "desktop", { more: true });
  const list = page.locator("#session-pane .jpc-list");
  await expect(list.locator(".jpc-row")).toHaveCount(9);
  const m = await list.evaluate((el) => ({ scroll: el.scrollHeight, client: el.clientHeight, rowH: el.querySelector(".jpc-row")!.getBoundingClientRect().height }));
  expect(m.scroll).toBeGreaterThan(m.client);
  // Eight rows show, the ninth waits below the fold of the list itself.
  expect(Math.round(m.client / m.rowH)).toBe(8);
  const listBox = (await list.boundingBox())!;
  const ninth = (await list.locator(".jpc-row").nth(8).boundingBox())!;
  expect(ninth.y + ninth.height).toBeGreaterThan(listBox.y + listBox.height);
});

test.describe("phone", () => {
  test.use({ hasTouch: true, isMobile: true });

  // The phone reads the queue like the desktop (a P row); its asks draw in the Feed (tests/jarvis-source-phone-queue.test.mjs), not in a card.
  test("the Projects card keeps P1 and there is no Needs you card", async ({ page }) => {
    await openJarvis(page, "phone", {});
    const pane = page.locator("#session-pane");
    await expect(pane.locator(".jv-needs, .jv-tiles-card")).toHaveCount(0);
    await expect(pane.locator('.jv-projects[data-look="p1"]')).toHaveCount(1);
    await expect(pane.locator(".jpc-row, .jpc-chip, .jpc-seg")).toHaveCount(0);
    await expect(pane.locator(".jv-row")).toHaveCount(4);
    const conductor = pane.locator(".jv-row").first();
    await expect(conductor.locator(".jv-slot:not(.is-empty)")).toHaveCount(6);
    await expect(conductor.locator(".jv-more")).toHaveText("+4");
    // The four hidden chats are three queued and one finished, so the chip is grey (jarvis-model.test.mjs has the yellow and green cases).
    await expect(conductor.locator(".jv-more")).toHaveAttribute("data-state", "queued");
    await expect(conductor.locator(".jv-slots > *")).toHaveCount(7);
    await pane.locator('.jv-row .jv-ic[data-act="jv-open"]').first().tap();
    await expect(pane.locator(".jv-open")).toHaveCount(1);
    await expect(pane.locator(".jv-open .jv-line")).toHaveCount(11);
    await pane.locator(".jv-projects .cdash-h").tap();
    await expect(pane.locator(".jv-open")).toHaveCount(0);
  });
});
// Reviewed 2026-12-26 (Jarvis home R5b: project faces on the Jarvis chat's Feed cards, a four-card Feed skeleton, Jarvis's own message box text): passes unchanged.
// Reviewed 2026-12-27 (Jarvis home R6: a Usage card above Projects on desktop Jarvis, the phone's header dial row moved into Jarvis's header, one shared usage source): passes unchanged (one case missed once in a loaded run of eight specs and passed on its own rerun).
// Reviewed 2026-12-28 (going into a project from Jarvis, its Open, menu, phone line or Feed face, shows its dashboard page instead of one of its chats): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-28 (Jarvis's subs list under the project they run in, chats-by-project-model.ts chatHome): contract unchanged, run and passing.
// Reviewed 2026-12-28 (the Jarvis chat's desktop dashboard is parked, not disposed, while another chat or a project page is open, and its transcript is pinned in the pane cache; any other chat's dashboard still goes with its pane): what this spec asserts is unchanged, run after it and passing (or red on pristine HEAD too).
// Reviewed 2026-12-29 (a project's page is Jarvis's dashboard scoped to the project, project-page.ts): what this spec asserts is unchanged, run after the change; failures that remain here reproduce without it.
// Reviewed 2026-12-29 (the phone Jarvis dashboard is kept while a project page has the pane, phone-pages.ts park/adopt): what this spec asserts is unchanged, run after the change.
// Reviewed 2026-12-30 (pc-2097: one shared worktree-to-repo helper): nothing this spec asserts changed; its two failures (desktop Feed cards, phone Projects card) reproduce on pristine HEAD.
// Reviewed 2026-12-30 (the Jarvis Feed's question cards carry their options as answer buttons, askPickHtml and TinySource.answerPick): what this spec asserts is unchanged, run after the change (jarvis-screen's desktop Feed-order case is red on pristine HEAD too).
// Reviewed 2026-12-30 (chat-dashboard.ts split into drafts-source, dashboard-nav, feed-reply-composer and dashboard-chat-info, pc-1986): what this spec asserts is unchanged; its failing cases are the ones already red on pristine HEAD.
// Reviewed 2026-12-30 (the project page's right column gains a Todos chart card, todos zone + ProjectStatsSource): what this spec asserts is unchanged, run after the change; failures that remain here reproduce on HEAD without it.
// Reviewed 2026-12-30 (a project page's Previews card, `previews` zone in dashboard-model.ts and dashboard-zones.ts, a Settings switch in chat-defaults.ts): nothing this spec asserts changed; the zone draws only on a project's page; ran after the change, and failures that remain here (feed-blockers, chat-dashboard, jarvis-screen, jarvis-feed-faces phone) reproduce on pristine HEAD.
// Reviewed 2026-12-30 (the project page's Chat-made cards zone, chat-dashboard/custom-cards-card.ts, and dash-cards.ts/paging.ts taking a narrower ctx): what this spec asserts is unchanged, run after the change; the zone draws only on a project's page, which this spec does not open. Failures that remain here (status-single held-count, feed-blockers, jarvis-screen, feed-faces) are on cards this change does not touch.
// Reviewed 2026-12-31 (another project's permission and secret cards on the Jarvis Feed answer in place: AskPick kind permission or secret, a masked secret field, feed-yesno.css strip rules): what this spec asserts is unchanged, run after the change; failures that remain here (feed-blockers:288, feed-faces phone :208) reproduce on pristine HEAD.
// Reviewed 2026-12-31 (the characters feature is gone: no character pick, portrait or sounds item, Characters page or phone sounds toggle): what this spec asserts is unchanged, run after the change and passing (or red on pristine HEAD too).
// Reviewed for the phone's three tabs and no bottom bar or header dials (2026-12-31): contract holds.
// Reviewed 2027-01-01 (the Autopilot picks card, its settings row and its phone count are removed): nothing this spec asserts involves that card.

// Reviewed 2027-01-01 (a sub draws its own dashboard and the chat sheet icon, pc-2054): this spec opens no sub and no Changes card, so its contract is unchanged; not re-run.
