// asserts: src/views/sessions/preview-panel-selection.ts, src/views/sessions/preview-panel-history.ts, src/views/sessions/shared-mockup-scope.ts, src/views/sessions/shared-mockup-bar.ts, src/views/sessions/shared-mockup.css
import { test, expect, type Page } from "@playwright/test";
import { mountSessionsLayout, mountView, capture } from "./harness";

// The Jarvis chat's Preview panel lists the pages of every project's chats (Joe, 2026-12-30), each row and the header
// naming its project and chat. A project chat's panel keeps listing only its own family.

const PANEL = '.sp-panel[data-active="preview"]';
const MIN = 60_000;
const at = (min: number) => new Date(Date.now() - min * MIN).toISOString();

const meta = (id: string, title: string, session_id: string | null, min: number) => ({
  id, slug: id, title, source: "chat", session_id, version: 1, created_at: at(min), versions: [], shared: false,
});
const LIST = [
  meta("earnin-compare", "Earnin compare", "zng-main", 2),
  meta("besties-live-run", "Besties live run", "hub-sub", 14),
  meta("jarvis-plan", "Jarvis plan", "jarvis", 40),
];

async function openFor(page: Page, scope: string): Promise<void> {
  await mountView(page, {
    invoke: {
      list_previews: LIST,
      get_preview: { ...LIST[0], html: "<p style='font:16px sans-serif;padding:24px'>Earnin compare page</p>", versions: undefined },
      render_preview_doc: "about:blank",
      get_project_icon: null,
      get_project_tech: null,
    },
  });
  await mountSessionsLayout(page);
  await page.addStyleTag({ content: ".sb-popover { z-index: 20000 !important; }" });
  await page.evaluate(async (sid) => {
    const { state } = await import("/views/sessions/state.ts");
    state.sessions = [
      { session_id: "jarvis", name: "Jarvis", kind: "interactive", cwd: "C:/Projects/jarvis", project_id: "p-jv", jarvis: true },
      { session_id: "zng-main", name: "Earnin compare", kind: "interactive", cwd: "C:/Projects/zng-app", project_id: "p-zng" },
      { session_id: "hub-main", name: "Hubbub main", kind: "interactive", cwd: "C:/Projects/hubbub", project_id: "p-hub" },
      { session_id: "hub-sub", name: "Besties live run", kind: "interactive", cwd: "C:/Projects/hubbub", project_id: "p-hub", subchat_of: "hub-main" },
    ] as never;
    const w = window as unknown as { __fab: { setSessionScope(id: string, cwd: string): void }; __preview: { open(id?: string): void } };
    w.__fab.setSessionScope(sid, "/p");
    w.__preview.open();
  }, scope);
  await expect(page.locator(`${PANEL} .pv-name`)).not.toHaveText("No previews yet");
}

test.describe("view-harness / the Jarvis panel lists every project's previews", () => {
  test("rows and header name each page's project and chat", async ({ page }) => {
    await openFor(page, "jarvis");
    // The newest page, another project's, is in view and the header says whose it is.
    const kind = page.locator(`${PANEL} .pv-kind.from-project`);
    await expect(kind).toBeVisible();
    await expect(kind).toContainText("zng-app");
    await expect(kind).toContainText("Earnin compare");
    await capture(page.locator(`${PANEL} .pv-head`), "jarvis-previews-header");

    // The picker asks for the project first.
    await page.locator(`${PANEL} .pv-pick-name`).click();
    const projects = page.locator(".pv-history-popover .pv-proj");
    await expect(projects).toHaveCount(3);
    await expect(projects.nth(0)).toContainText("zng-app");
    await expect(projects.nth(0)).toContainText("1 page");
    await expect(projects.nth(1)).toContainText("hubbub");
    await expect(page.locator(".pv-history-popover .pv-snap[data-id]")).toHaveCount(0);
    await capture(page.locator(".pv-history-popover"), "jarvis-previews-projects");

    // Then that project's pages, each with the chat that pushed it.
    await projects.nth(1).click();
    const rows = page.locator(".pv-history-popover .pv-snap[data-id]");
    await expect(rows).toHaveCount(1);
    await expect(rows.nth(0)).toContainText("Besties live run");
    await expect(page.locator(".pv-history-popover .pv-hub-back")).toContainText("hubbub");
    await capture(page.locator(".pv-history-popover"), "jarvis-previews-picker");

    // Picking another project's page asks the daemon for that page, naming no chat (the mock answers one fixed page).
    await rows.nth(0).click();
    await expect.poll(() => page.evaluate(() => (window as unknown as { __ccInvokeCalls: Array<{ cmd: string; args?: { id?: string; sessionId?: string | null } }> })
      .__ccInvokeCalls.some((c) => c.cmd === "get_preview" && c.args?.id === "besties-live-run" && c.args.sessionId === null))).toBe(true);
  });

  test("phone width: the same panel names each page's project and chat", async ({ page }) => {
    await openFor(page, "jarvis");
    await page.setViewportSize({ width: 390, height: 844 });
    const kind = page.locator(`${PANEL} .pv-kind.from-project`);
    await expect(kind).toBeVisible();
    await expect(kind).toContainText("zng-app");
    await page.locator(`${PANEL} .pv-pick-name`).click();
    const projects = page.locator(".pv-history-popover .pv-proj");
    await expect(projects).toHaveCount(3);
    await expect(projects.nth(1)).toContainText("hubbub");
    await capture(page, "jarvis-previews-phone-projects");
    await projects.nth(1).click();
    await expect(page.locator(".pv-history-popover .pv-snap[data-id]")).toHaveCount(1);
    await capture(page, "jarvis-previews-phone");
  });

  test("a project chat's panel still lists only its own family", async ({ page }) => {
    await openFor(page, "zng-main");
    // The harness answers every read with the whole list: the panel filters it to this chat's family, so it holds one
    // page, whose name is a plain label with no picker, and no project tag.
    await expect(page.locator(`${PANEL} .pv-pick-name`)).toHaveAttribute("data-single", "");
    await expect(page.locator(`${PANEL} .pv-name`)).toHaveText("earnin-compare");
    await expect(page.locator(`${PANEL} .pv-kind.from-project`)).toHaveCount(0);
    expect(await page.evaluate(() => (window as unknown as { __ccInvokeCalls: Array<{ cmd: string; args?: { sessionId?: string | null } }> })
      .__ccInvokeCalls.filter((c) => c.cmd === "list_previews").pop()?.args?.sessionId)).toBe("zng-main");
  });
});
