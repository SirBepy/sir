// Reviewed 2027-01-01 (Joe's own todos panel, its dashboard card and its tool are removed): what this spec asserts is unchanged, run after it and passing.
// asserts: src/views/sessions/preview-panel-selection.ts, src/views/sessions/preview-panel-history.ts, src/views/sessions/preview-panel-header.ts, src/views/sessions/preview-panel.css, src/views/sessions/shared-mockup-scope.ts, src/views/sessions/shared-mockup-bar.ts, src/views/sessions/shared-mockup.css
import { test, expect, type Page } from "@playwright/test";
import { mountSessionsLayout, mountView, capture } from "./harness";

// The Jarvis chat's Preview panel lists the pages of every project's chats (Joe, 2026-12-30): the header's project
// picker is the project's face alone and chooses the project, the page picker beside it lists that project's pages,
// and the version picker shares the page name's font. A project chat's panel keeps listing only its own family.

const PANEL = '.sp-panel[data-active="preview"]';
const MIN = 60_000;
const at = (min: number) => new Date(Date.now() - min * MIN).toISOString();

const meta = (id: string, title: string, session_id: string | null, min: number, versions: Array<{ version: number; created_at: string }> = []) => ({
  id, slug: id, title, source: "chat", session_id, version: versions.length + 1, created_at: at(min), versions, shared: false,
});
const LIST = [
  meta("earnin-compare", "Earnin compare", "zng-main", 2, [{ version: 1, created_at: at(30) }]),
  meta("besties-live-run", "Besties live run", "hub-sub", 14),
  meta("besties-recap", "Besties recap", "hub-main", 20),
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
  await page.evaluate(async ({ sid, list }) => {
    // A static map answers one page for every id; the panel's selection follows the page it gets back.
    const tauri = (window as unknown as { __TAURI__: { core: { invoke: (cmd: string, args: { id?: string }) => Promise<unknown> } } }).__TAURI__;
    const orig = tauri.core.invoke;
    tauri.core.invoke = (cmd, args) => {
      if (cmd === "get_preview") {
        (window as unknown as { __ccInvokeCalls: unknown[] }).__ccInvokeCalls.push({ cmd, args });
        return Promise.resolve({ ...list.find((m) => m.id === args.id), html: "<p style='font:16px sans-serif;padding:24px'>page</p>", versions: undefined });
      }
      return orig(cmd, args);
    };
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
  }, { sid: scope, list: LIST });
  await expect(page.locator(`${PANEL} .pv-name`)).not.toHaveText("No previews yet");
}

const calls = (page: Page) => page.evaluate(() => (window as unknown as { __ccInvokeCalls: Array<{ cmd: string; args?: { id?: string; sessionId?: string | null } }> }).__ccInvokeCalls);

test.describe("view-harness / the Jarvis panel lists every project's previews", () => {
  test("the project picker is the project's face, then the page picker lists that project's pages", async ({ page }) => {
    await openFor(page, "jarvis");
    // The newest page, another project's, is in view: the project is its face, with no text tag beside the pickers.
    const proj = page.locator(`${PANEL} .pv-pick-proj`);
    await expect(proj).toBeVisible();
    await expect(proj).toHaveAttribute("title", "Project: zng-app");
    await expect(proj.locator("[data-proj-face]")).toHaveCount(1);
    await expect(page.locator(`${PANEL} .pv-pick-name > i.ph:first-child`)).toBeHidden();
    await expect(page.locator(`${PANEL} .pv-kind`)).toBeHidden();
    await expect(page.locator(`${PANEL} .pv-tri`)).toHaveCount(0);
    await capture(page.locator(`${PANEL} .pv-head`), "jarvis-previews-header");
    // No chevron: a tint under the pointer marks a trigger as clickable.
    await proj.hover();
    await expect.poll(() => proj.evaluate((b) => getComputedStyle(b).backgroundColor)).not.toBe("rgba(0, 0, 0, 0)");
    await capture(page.locator(`${PANEL} .pv-head`), "jarvis-previews-header-hover");
    await page.mouse.move(0, 0);

    // The page name and the version are one font: they differ by colour alone.
    const fonts = await page.evaluate((p) => {
      const of = (sel: string) => { const cs = getComputedStyle(document.querySelector(`${p} ${sel}`)!); return [cs.fontFamily, cs.fontSize, cs.fontWeight]; };
      return { name: of(".pv-pick-name"), ver: of(".pv-pick-ver") };
    }, PANEL);
    expect(fonts.ver).toEqual(fonts.name);

    // The project picker: a row per project with its page count.
    await proj.click();
    const projects = page.locator(".pv-history-popover .pv-proj");
    await expect(projects).toHaveCount(3);
    await expect(projects.nth(0)).toContainText("zng-app");
    await expect(projects.nth(0)).toContainText("1 page");
    await expect(projects.nth(1)).toContainText("hubbub");
    await expect(projects.nth(1)).toContainText("2 pages");
    await capture(page.locator(".pv-history-popover"), "jarvis-previews-projects");

    // Picking a project opens its newest page, naming no chat (the mock answers one fixed page).
    await projects.nth(1).click();
    await expect.poll(async () => (await calls(page)).some((c) => c.cmd === "get_preview" && c.args?.id === "besties-live-run" && c.args.sessionId === null)).toBe(true);
    await expect(proj).toHaveAttribute("title", "Project: hubbub");

    // The page picker now lists only that project's pages, each with the chat that pushed it.
    await page.locator(`${PANEL} .pv-pick-name`).click();
    const rows = page.locator(".pv-history-popover .pv-snap[data-id]");
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toContainText("Besties live run");
    await expect(rows.nth(1)).toContainText("Besties recap");
    await capture(page.locator(".pv-history-popover"), "jarvis-previews-picker");
  });

  test("phone width: the same three pickers in one header", async ({ page }) => {
    await openFor(page, "jarvis");
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.locator(`${PANEL} .pv-pick-proj`)).toBeVisible();
    await expect(page.locator(`${PANEL} .pv-pick-ver`)).toBeVisible();
    await capture(page.locator(`${PANEL} .pv-head`), "jarvis-previews-phone-header");
    await page.locator(`${PANEL} .pv-pick-proj`).click();
    const projects = page.locator(".pv-history-popover .pv-proj");
    await expect(projects).toHaveCount(3);
    await expect(projects.nth(1)).toContainText("hubbub");
    await capture(page, "jarvis-previews-phone-projects");
    await projects.nth(1).click();
    await page.locator(`${PANEL} .pv-pick-name`).click();
    await expect(page.locator(".pv-history-popover .pv-snap[data-id]")).toHaveCount(2);
    await capture(page, "jarvis-previews-phone");
  });

  test("a project chat's panel still lists only its own family and has no project picker", async ({ page }) => {
    await openFor(page, "zng-main");
    // The harness answers every read with the whole list: the panel filters it to this chat's family, so the name
    // opens a list of that one chat's pages and the header has no project picker.
    await expect(page.locator(`${PANEL} .pv-pick-proj`)).toBeHidden();
    await expect(page.locator(`${PANEL} .pv-name`)).toHaveText("earnin-compare");
    expect((await calls(page)).filter((c) => c.cmd === "list_previews").pop()?.args?.sessionId).toBe("zng-main");
  });
});
// Reviewed 2026-12-31 (the characters feature is gone: no character pick, portrait or sounds item, Characters page or phone sounds toggle): what this spec asserts is unchanged, run after the change and passing (or red on pristine HEAD too).
