// Reviewed 2026-12-22 (ensureSelection leaves the open todo alone on the Archived lens, so a refetch there keeps it): the assertions here are unchanged and pass.
// asserts: src/views/sessions/backlog-panel/backlog-lens.ts, src/views/sessions/backlog-panel/backlog-panel.ts, src/views/sessions/backlog-panel/backlog-search.ts, src/views/sessions/backlog-panel/backlog-panel.css
import path from "node:path";
import { test, expect, type Page } from "@playwright/test";
import { mountView, mountViewPhone } from "./harness";
import { shotDir } from "./shot-dir";

const SCREENSHOT_DIR = shotDir();

// The Backlog's lens row (All, Needs input, Rated low, Archived) on the real
// panel; only the daemon's reads are mocked. Desktop reads done/ through
// list_archived_ai_todos; the phone cannot, so it has no Archived lens.

const ENTRY = (over: Record<string, unknown>) => ({
  name: "x.md", path: "C:\\proj\\.claude\\todos\\x.md", id: "pc-0000", title: "", summary: null, origin: "ai", todo_type: "task",
  worth: null, complexity: null, claimed: false, group: null, plan_index: null, mtime_ms: 0, needs_input: false, ...over,
});
const TODOS = [
  ENTRY({ id: "pc-1001", title: "Pick the retry policy", needs_input: true, worth: 7, mtime_ms: 9 }),
  ENTRY({ id: "pc-1002", title: "Rename the settings key", worth: 2, mtime_ms: 8 }),
  ENTRY({ id: "pc-1003", title: "Old idea nobody asked for", worth: 4, needs_input: true, mtime_ms: 7 }),
  ENTRY({ id: "pc-1004", title: "Never scored todo", worth: null, mtime_ms: 6 }),
  ENTRY({ id: "pc-1005", title: "Solid and rated high", worth: 8, mtime_ms: 5 }),
];
const BACKLOG = { groups: [], todos: TODOS };
const DONE = ENTRY({ id: "pc-0900", title: "A finished todo", name: "pc-0900-done.md", path: "C:\\proj\\.claude\\todos\\done\\pc-0900-done.md", mtime_ms: 3 });
const ARCHIVED = { archived: [{ entry: DONE, why: null, sections: [] }], archived_truncated: false, archived_total: 12, live_ids: [] };

const ids = (page: Page) => page.locator(".bl-row").evaluateAll((rows) => rows.map((r) => (r as HTMLElement).dataset.blId));
const lens = (page: Page, v: string) => page.locator(`.bl-lens[data-bl-v="${v}"]`);

async function mountPanel(page: Page, phone: boolean, backlog: typeof BACKLOG = BACKLOG): Promise<void> {
  const invoke = {
    list_slash_commands: [], list_previews: [], list_message_drafts: { drafts: [] },
    list_ai_backlog: backlog, list_archived_ai_todos: ARCHIVED, search_ai_todos: { live_ids: [], archived: [], archived_truncated: false }, read_ai_todo: null, get_settings: { projects: [], repo_groups: [] },
  };
  if (phone) await mountViewPhone(page, { invoke });
  else await mountView(page, { invoke });
  await page.evaluate(async () => {
    const host = document.createElement("div");
    host.id = "lens-host";
    host.style.cssText = "position:fixed;inset:0;z-index:5;background:var(--bg,#111);display:flex;flex-direction:column";
    document.body.appendChild(host);
    const mod = await import("/views/sessions/backlog-panel/backlog-panel.ts");
    mod.mountBacklogPanel(host).setSessionScope("sess-A", "C:\\proj");
  });
  await (backlog.todos.length ? page.locator(".bl-row").first() : page.locator(".bl-lens").first()).waitFor();
}

test.describe("backlog lenses, desktop", () => {
  test.use({ viewport: { width: 520, height: 700 } });

  test("Needs input and Rated low narrow the list, Archived reads done/", async ({ page }) => {
    await mountPanel(page, false);
    await expect(lens(page, "needs")).toContainText("2");
    await expect(lens(page, "low")).toContainText("2");
    await lens(page, "needs").click();
    expect(await ids(page)).toEqual(["pc-1001", "pc-1003"]);
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "backlog-lens-needs-desktop.png") });
    await lens(page, "low").click();
    // Worth 4 counts as low, a todo never scored is in neither bucket.
    expect(await ids(page)).toEqual(["pc-1002", "pc-1003"]);
    await lens(page, "all").click();
    expect((await ids(page)).length).toBe(5);
    await lens(page, "archived").click();
    await expect(page.locator('.bl-row[data-bl-id="pc-0900"]')).toBeVisible();
    await expect(lens(page, "archived")).toContainText("12");
    const calls = await page.evaluate(() => ((window as any).__ccInvokeCalls as { cmd: string; args: any }[]).filter((c) => c.cmd === "list_archived_ai_todos").map((c) => c.args));
    expect(calls[0]).toEqual({ cwd: "C:\\proj" });
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "backlog-lens-archived-desktop.png") });
    // A search typed and cleared on this lens must not make an archived row unreadable (the reader cannot read done/).
    await page.locator(".bl-search-input").fill("zzz");
    await page.locator('[data-bl-act="search-clear"]').click();
    await lens(page, "archived").click();
    await page.locator('.bl-row[data-bl-id="pc-0900"]').click();
    await expect(page.locator(".bl-reader, .bl-rtop").first()).not.toContainText("could not be read");
    const reads = await page.evaluate(() => ((window as any).__ccInvokeCalls as { cmd: string; args?: any }[]).filter((c: any) => c.cmd === "read_ai_todo" && c.args?.id === "pc-0900").length);
    expect(reads).toBe(0);
  });

  test("Archived lists done/ even when the live backlog is empty", async ({ page }) => {
    await mountPanel(page, false, { groups: [], todos: [] });
    await lens(page, "archived").click();
    await expect(page.locator('.bl-row[data-bl-id="pc-0900"]')).toBeVisible();
    await expect(page.locator(".bl-empty")).toBeHidden();
  });
});

test.describe("backlog lenses, phone", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 780 } });

  test("a real touch on Needs input narrows the list and there is no Archived lens", async ({ page }) => {
    await mountPanel(page, true);
    await expect(lens(page, "archived")).toHaveCount(0);
    const box = (await lens(page, "needs").boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(32);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
    const cdp = await page.context().newCDPSession(page);
    const point = { x: box.x + box.width / 2, y: box.y + box.height / 2, id: 1 };
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect.poll(() => ids(page)).toEqual(["pc-1001", "pc-1003"]);
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "backlog-lens-needs-phone.png") });
  });
});
