// Reviewed 2026-12-30 (the Jarvis preview panel and Feed rows list and open every project's pages (preview-panel-selection.ts, shared-mockup-scope.ts, feed-html.ts)): contract unchanged, run after the change and passing (the Jarvis header gained a project picker and its chat tag left).
// asserts: src/views/sessions/preview-panel-file.ts, src/views/sessions/preview-panel-more-menu.ts, src/views/sessions/preview-panel.ts

import { test, expect } from "@playwright/test";
import { mountSessionsLayout, mountView, invokeCalls, capture } from "./harness";

// The preview panel's More options menu carries a File group under its own divider: Open in editor,
// Show in folder, Copy path, Copy file. Each writes the page to its stable file (slug and version) and
// then acts on that path; a missing editor is a quiet toast, never a dialog. The invoke is mocked, so
// this proves the wiring; the real file, folder window and clipboard are checked on the PC separately.

const PATH = "C:\\tmp\\claude-conductor-preview\\handover-report-v3.html";
const snap = {
  id: "snap-1", slug: "handover-report", title: "Handover report", source: "chat",
  session_id: "sess-1", version: 3, created_at: new Date().toISOString(),
};

test("the File group acts on the page's one stable file and toasts quietly", async ({ page }) => {
  await mountView(page, {
    invoke: {
      list_previews: [snap],
      get_preview: { ...snap, html: "<main style='padding:24px;font-family:system-ui'><h1>Handover</h1></main>" },
      render_preview_doc: "data:text/html,<body style='background:#15151e;color:#e0e0e0'><h1>Handover</h1></body>",
      write_preview_file: PATH,
      preview_file_open_in_editor: null,
      preview_file_reveal: null,
      preview_file_copy: null,
      open_external: null,
    },
  });
  await mountSessionsLayout(page);
  await page.evaluate(() => (window as unknown as { __preview: { open(id: string): void } }).__preview.open("snap-1"));
  // mountSessionsLayout pins its view above the toast stack, which the real app never does.
  await page.evaluate(() => {
    const view = document.querySelector<HTMLElement>(".view-sessions");
    if (view) view.style.zIndex = "1";
  });
  await page.evaluate(() => {
    (window as unknown as { __copied: string[] }).__copied = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (t: string) => { (window as unknown as { __copied: string[] }).__copied.push(t); } },
    });
  });

  const root = page.locator('.sp-panel[data-active="preview"]');
  const open = async () => {
    await root.locator('.pv-head [data-act="more"]').click();
    await page.waitForTimeout(250);
  };

  await open();
  const items = page.locator(".smore-item[data-file]");
  await expect(items).toHaveText(["Open in editor", "Show in folder", "Copy path", "Copy file"]);
  await capture(page, "preview-file-menu");

  const lastCall = async (cmd: string) => (await invokeCalls(page)).filter((c) => c.cmd === cmd).at(-1);

  await items.nth(0).click();
  await expect.poll(() => lastCall("preview_file_open_in_editor")).toEqual({ cmd: "preview_file_open_in_editor", args: { path: PATH } });
  const write = await lastCall("write_preview_file");
  expect(write?.args).toMatchObject({ slug: "handover-report", version: 3 });

  await open();
  await items.nth(1).click();
  await expect.poll(() => lastCall("preview_file_reveal")).toEqual({ cmd: "preview_file_reveal", args: { path: PATH } });

  await open();
  await items.nth(2).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __copied: string[] }).__copied)).toEqual([PATH]);
  await expect(page.locator(".toast-msg").last()).toHaveText("Path copied");

  await open();
  await items.nth(3).click();
  await expect.poll(() => lastCall("preview_file_copy")).toEqual({ cmd: "preview_file_copy", args: { path: PATH } });
  await expect(page.locator(".toast-msg").last()).toHaveText("File copied");

  // Open in browser opens the same file.
  await open();
  await page.locator(".smore-item", { hasText: "Open in browser" }).click();
  await expect.poll(() => lastCall("open_external")).toEqual({ cmd: "open_external", args: { url: PATH } });

  // No VS Code: a toast, no dialog.
  await page.evaluate(() => {
    const core = (window as unknown as { __TAURI__: { core: { invoke: (c: string, a?: unknown) => Promise<unknown> } } }).__TAURI__.core;
    const orig = core.invoke;
    core.invoke = (cmd, args) => (cmd === "preview_file_open_in_editor" ? Promise.reject("NO_EDITOR") : orig(cmd, args));
  });
  await open();
  await items.nth(0).click();
  await expect(page.locator(".toast-msg").last()).toHaveText("VS Code was not found on this computer");
  await expect(page.locator("dialog[open], .modal-overlay, [role=dialog]")).toHaveCount(0);
});
