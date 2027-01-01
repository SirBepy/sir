// Reviewed 2026-12-30 (the Jarvis preview panel and Feed rows list and open every project's pages (preview-panel-selection.ts, shared-mockup-scope.ts, feed-html.ts)): contract unchanged, run after the change and passing.
// Reviewed 2026-12-29 (Ctrl+N has no default keys, Ctrl+O opens the project's main chat): this spec presses neither key nor reads either binding, so what it asserts is unchanged (fixtures reviewed, not run: another chat held the Playwright lock).
// asserts: src/views/sessions/chat-dashboard/open-project.ts, src/views/sessions/chat-dashboard/projects-card-pops.ts, src/views/sessions/chat-dashboard/jarvis-zones.ts, src/views/sessions/template.ts,src/views/sessions/sidebar.ts, src/views/sessions/sessions.ts, src/views/sessions/sessions-dom-wiring.ts, src/shared/shortcuts.ts
// Reviewed 2026-12-28 (Ctrl+N and the project page's "+ New main chat" open a main chat of the project's own, a draft flagged newMainChat that never routes to Jarvis): nothing this spec asserts changed; run after the change and it passes.
import { test, expect, type Page } from "@playwright/test";
import { bootChatsWindow, JARVIS_ROWS, openJarvis } from "./visual-review-scenes";
import { sessionInstance } from "./harness";
import { LIST_ROWS, ZIRTUE_CWDS, zirtueHistory, zirtueSnapshot } from "./project-dashboard-fixtures";

// Round R3a of .for_bepy/jarvis-home-build/plan.md: no chat head is drawn anywhere, and Jarvis is the only way into a
// chat. Agreed pictures: docs/design/jarvis-home/1-desktop-all-projects.png, 2-desktop-one-project.png,
// 11-desktop-sub-chat.png, 6-phone-all-projects.png, 9-phone-one-project.png, 13-phone-sub-chat.png.

const HEADS = "#chat-heads, .chat-heads, #sessions-list, .chat-head, #sessionsFab";

async function noHeads(page: Page): Promise<void> {
  await expect(page.locator(HEADS)).toHaveCount(0);
}

/** Desktop: the first Projects card row opens its Plan list beside the card, whose Open button opens the project's
 *  dashboard page (Joe, 2026-12-28: never one of its chats, open-project.ts). */
async function openFirstProjectDesktop(page: Page): Promise<void> {
  const pane = page.locator("#session-pane");
  const title = pane.locator(".session-header .title").first();
  await expect(title).toHaveAttribute("data-chat-menu-id", "jarvis");
  await pane.locator(".jpc-row").first().click({ position: { x: 200, y: 10 } });
  await page.locator('.jpc-pop.jpc-pop-plan [data-jpc="open"]').click();
  // The project's page is Jarvis's dashboard scoped to it (project-page.ts), with its own head.
  await expect(pane.locator(".cdash-scope:not([hidden])")).toBeVisible();
}

/** Phone: the first project on the Projects card, then its dashboard page through the "open project" line. */
async function openFirstProject(page: Page, tap: boolean): Promise<void> {
  const pane = page.locator("#session-pane");
  const icon = pane.locator('.jv-row .jv-ic[data-act="jv-open"]').first();
  if (tap) await icon.tap(); else await icon.click();
  const main = pane.locator(".jv-open .jv-line-main");
  await expect(main).toHaveCount(1);
  await expect(main).toContainText("open project");
  if (tap) await main.tap(); else await main.click();
  await expect(pane.locator(".pd-page-body")).toBeVisible();
}

test("desktop at 1280: Jarvis draws no chat head, and a project opens from the Projects card", async ({ page }) => {
  await bootChatsWindow(page);
  await expect(page.locator("#session-pane .jv-projects")).toBeVisible();
  expect(page.viewportSize()?.width).toBe(1280);
  await noHeads(page);
  await page.waitForTimeout(700);
  await page.screenshot({ path: test.info().outputPath("desktop-all-projects.png") });
  await openFirstProjectDesktop(page);
  await noHeads(page);
  await page.waitForTimeout(500);
  await page.screenshot({ path: test.info().outputPath("desktop-one-project.png") });
});

// Joe, 2026-12-28: "if I go into something like the Zirtue project ... it opens up a specific subchat". Zirtue has no
// main chat of its own (Jarvis is the one main chat), so its row names one of its chats; Open still shows its
// dashboard page.
test("desktop: a project with no main chat opens on its dashboard page, not one of its chats", async ({ page }) => {
  const ZNG = ZIRTUE_CWDS[0]!;
  const working = { busy: true, started_at: new Date(Date.now() - 20 * 60_000).toISOString() };
  const zirtue = [
    sessionInstance({ session_id: "zng1", name: "Fix login redirect", pid: 950, cwd: ZNG, project_id: "p-z0", awaiting: null, ...working } as never),
    sessionInstance({ session_id: "zng2", name: "Loan form copy", pid: 951, cwd: ZNG, project_id: "p-z0", awaiting: null, ...working } as never),
  ];
  const rows = [...JARVIS_ROWS, ...zirtue];
  // The dashboard's own reads answer from the project dashboard spec's Zirtue group fixture.
  await page.addInitScript((b) => {
    let tauri: { core: { invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown> } } | undefined;
    Object.defineProperty(window, "__TAURI__", {
      configurable: true,
      get: () => tauri,
      set: (v) => {
        const real = v.core.invoke;
        v.core.invoke = (cmd: string, args?: Record<string, unknown>) => {
          const id = args && typeof args.target === "object" ? (args.target as { id: string }).id : "";
          if (cmd === "dashboard_list_targets") return Promise.resolve(b.list);
          if (cmd === "dashboard_snapshot" && id === "g-zirtue") return Promise.resolve(b.snapshot);
          if (cmd === "dashboard_history" && id === "g-zirtue") return Promise.resolve(b.history);
          return real(cmd, args);
        };
        tauri = v;
      },
    });
  }, { list: LIST_ROWS, snapshot: zirtueSnapshot(), history: zirtueHistory() });
  await bootChatsWindow(page, { list_instances: rows, get_active_sessions: rows });
  const pane = page.locator("#session-pane");
  const row = pane.locator(".jpc-row", { has: page.locator(`[data-proj-face="${ZNG}"]`) });
  await row.click({ position: { x: 200, y: 10 } });
  await page.locator('.jpc-pop.jpc-pop-plan [data-jpc="open"]').click();
  await expect(pane.locator(".cdash-scope:not([hidden])")).toBeVisible();
  await expect(pane.locator(".cds-name")).toBeVisible();
  expect(await page.evaluate(async () => (await import("/views/sessions/state.ts")).state.selectedId) ?? "").not.toMatch(/^zng/);
  await page.waitForTimeout(600);
  await page.screenshot({ path: test.info().outputPath("desktop-zirtue-dashboard.png") });
});

test("desktop: Ctrl+1 opens no chat", async ({ page }) => {
  await bootChatsWindow(page);
  const title = page.locator("#session-pane .session-header .title").first();
  await expect(title).toHaveAttribute("data-chat-menu-id", "jarvis");
  await page.keyboard.press("Control+1");
  await page.waitForTimeout(400);
  await expect(title).toHaveAttribute("data-chat-menu-id", "jarvis");
});

test.describe("phone", () => {
  test.use({ hasTouch: true, isMobile: true });

  test("Jarvis draws no chat head, and a project opens from the Projects card", async ({ page }) => {
    await openJarvis(page, "phone", {});
    await noHeads(page);
    await page.screenshot({ path: test.info().outputPath("phone-all-projects.png") });
    await openFirstProject(page, true);
    await noHeads(page);
    await page.waitForTimeout(500);
    await page.screenshot({ path: test.info().outputPath("phone-one-project.png") });
  });
});
// Reviewed 2026-12-27 for round R3b (one back arrow a level up, Jarvis's header reads Jarvis alone, header and chips on the grid's edge): passes unchanged.
// Reviewed 2026-12-27 (Jarvis home R4: the desktop has no top bar, the rail is Jarvis / Schedule / Settings with the when-done countdown at its foot, the phone bar is recorder / Jarvis / Settings and stands over Jarvis, go-home opens Jarvis): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-30 (openChatById switches in place on Chats, a new-chat draft's header leads with the arrow to Jarvis, the phone's back leaves a project page and a draft): nothing this spec asserts changed; run after the change and it passes (changelog-assets was not run: it rewrites its pictures).
// Reviewed 2026-12-31 (the Projects card's done count covers the past 48 hours, not since midnight; this spec asserts no done count): contract unchanged.
// Reviewed 2026-12-30 (long main-thread blocks are named: the chats window wraps event handlers and the instances-changed sync steps in perf phases): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-31 (pc-2125: the chat menu has no Pin to sidemenu, Instance.pinned_to_sidebar and the Ctrl-hold numbers hint are gone): what this spec asserts is unchanged, run after the change and passing (or red on pristine HEAD too).
// Reviewed 2026-12-31 (the characters feature is gone: no character pick, portrait or sounds item, Characters page or phone sounds toggle): what this spec asserts is unchanged, run after the change and passing (or red on pristine HEAD too).

// Reviewed for the phone's three tabs and no bottom bar or header dials (2026-12-31): contract holds.
