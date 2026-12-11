// asserts: src/views/sessions/drafts-panel.ts
// asserts: src/views/sessions/drafts-panel-render.ts
// asserts: src/views/sessions/drafts-rodge-editor.ts
import { test, expect, type Page } from "@playwright/test";
import { mountView } from "./harness";
import { shotDir } from "./shot-dir";

// rodge's drafts in the Drafts panel: pointer rows from rodge_drafts_list, the text read live with
// rodge_draft_read when a row is opened, an edit through rodge_draft_update. The harness's invoke map is
// fixed at mount, so this swaps in a stateful in-page fake like drafts-panel.view.spec.ts does.

const SCREENSHOT_DIR = shotDir();
const VIEWER = "sess-A";
const REPLY_ID = "0b5c1f0e-6f0a-4f43-9a52-2c1d6b9e7a10";
const NEW_ID = "11111111-2222-3333-4444-555555555555";
// Text that would run if it were ever put into the page as HTML.
const HOSTILE = '<img src=x onerror="window.__pwned=1"> Pozdrav Marta,\n\nhvala na ponudi.';

const POINTERS = [
  { id: REPLY_ID, kind: "reply", inbox: "joe@example.com", created_at: new Date(Date.now() - 3_600_000).toISOString(), subject: "Ponuda 4471", sender: "Marta Horvat" },
  { id: NEW_ID, kind: "new", inbox: "joe@example.com", created_at: new Date(Date.now() - 86_400_000).toISOString(), subject: null, sender: null },
];

async function mountPanel(page: Page, opts: { rodge?: "ok" | "down" | "wrong" } = {}) {
  await mountView(page, { invoke: { list_slash_commands: [] } });
  await page.evaluate(
    async ({ viewer, pointers, hostile, mode }) => {
      const w = window as unknown as Record<string, any>;
      const store: any = {
        pointers: JSON.parse(JSON.stringify(pointers)),
        text: hostile,
        subject: "Re: Ponuda 4471",
        reads: 0,
        updates: [] as any[],
      };
      w.__rodge = store;
      const tauri = (window as any).__TAURI__;
      const passthrough = tauri.core.invoke;
      tauri.core.invoke = (cmd: string, args: any) => {
        switch (cmd) {
          case "list_message_drafts":
            return Promise.resolve({ drafts: [] });
          case "rodge_drafts_list":
            if (mode === "down" || store.down) return Promise.reject(new Error("rodge is not reachable"));
            if (mode === "wrong") return Promise.reject(new Error("rodge's answer was refused: no drafts list"));
            return Promise.resolve({ drafts: store.pointers });
          case "rodge_draft_read": {
            store.reads += 1;
            const p = store.pointers.find((d: any) => d.id === args.id);
            if (!p) return Promise.reject(new Error("rodge answered HTTP 404"));
            const subject = p.kind === "reply" ? store.subject : "Nova ponuda";
            return Promise.resolve({
              id: p.id, kind: p.kind, inbox: p.inbox, created_at: p.created_at,
              to: ["marta.horvat@example.com"], cc: ["tomo@example.com"], subject,
              text: p.kind === "reply" ? store.text : "Novi nacrt.", lossy: false,
            });
          }
          case "rodge_draft_update":
            store.updates.push(args);
            if (args.text !== undefined) store.text = args.text;
            return Promise.resolve({ ok: true });
          default:
            return passthrough(cmd, args);
        }
      };
      const host = document.createElement("div");
      host.id = "drafts-spec-host";
      host.style.cssText = "position:fixed;top:40px;left:0;width:400px;height:520px;z-index:1;display:flex;background:var(--color-background)";
      document.body.appendChild(host);
      const mod = await import("/views/sessions/drafts-panel.ts");
      w.__draftsHandle = mod.mountDraftsPanel(host);
      w.__draftsHandle.setSessionScope(viewer);
    },
    { viewer: VIEWER, pointers: POINTERS, hostile: HOSTILE, mode: opts.rodge ?? "ok" },
  );
  return page.locator("#drafts-spec-host.drafts-panel");
}

test("rodge's drafts show as pointer rows with sender, subject and a not-sent status, and no text", async ({ page }) => {
  const panel = await mountPanel(page);
  const rows = panel.locator(".dr-rodge");
  await expect(rows).toHaveCount(2);
  await expect(panel.locator(".dr-group").first()).toHaveText("Mail in rodge");
  await expect(rows.first().locator(".dr-topic")).toHaveText("Marta Horvat");
  await expect(rows.first().locator(".dr-rodge-sub")).toHaveText("Ponuda 4471 - Reply, not sent");
  await expect(rows.nth(1).locator(".dr-topic")).toHaveText("New mail");
  await expect(rows.nth(1).locator(".dr-rodge-sub")).toHaveText("New mail, not sent");
  // The list never asked for a draft's text.
  expect(await page.evaluate(() => (window as any).__rodge.reads)).toBe(0);
  await expect(panel).not.toContainText("Pozdrav");
  await page.screenshot({ path: `${SCREENSHOT_DIR}/rodge-drafts-list.png`, clip: { x: 0, y: 40, width: 400, height: 520 } });
});

test("opening a row fetches the text live and draws it as text, never as HTML", async ({ page }) => {
  const panel = await mountPanel(page);
  await panel.locator(".dr-rodge").first().click();
  const text = panel.locator(".dr-rodge-text");
  await expect(text).toHaveValue(HOSTILE);
  expect(await page.evaluate(() => (window as any).__rodge.reads)).toBe(1);
  await expect(panel.locator(".dr-title")).toHaveText("Re: Ponuda 4471");
  await expect(panel.locator(".dr-rodge-line").first()).toContainText("marta.horvat@example.com");
  // No element came out of the hostile text, and its handler never ran.
  await expect(panel.locator("img")).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__pwned)).toBeUndefined();
});

test("an opened draft, with an ordinary reply text (picture)", async ({ page }) => {
  const panel = await mountPanel(page);
  await page.evaluate(() => {
    (window as any).__rodge.text = "Pozdrav Marta,\n\nhvala na ponudi. Cijena 4.200 EUR nam odgovara, pa mozemo potpisati ugovor do petka.\n\nLijep pozdrav,\nJoe";
  });
  await panel.locator(".dr-rodge").first().click();
  await expect(panel.locator(".dr-rodge-text")).toHaveValue(/hvala na ponudi/);
  await page.screenshot({ path: `${SCREENSHOT_DIR}/rodge-drafts-open.png`, clip: { x: 0, y: 40, width: 400, height: 520 } });
});

test("an edit goes through update_draft on Save and the text is read back, with no Send button", async ({ page }) => {
  const panel = await mountPanel(page);
  await panel.locator(".dr-rodge").first().click();
  const text = panel.locator(".dr-rodge-text");
  const save = panel.locator("[data-save]");
  await expect(text).toBeVisible();
  await expect(save).toBeDisabled();
  await text.fill("Pozdrav Marta, potvrdjujem cijenu.");
  await expect(save).toBeEnabled();
  await save.click();
  await expect(save).toBeDisabled();
  const updates = await page.evaluate(() => (window as any).__rodge.updates);
  expect(updates).toEqual([{ id: REPLY_ID, text: "Pozdrav Marta, potvrdjujem cijenu." }]);
  await expect(text).toHaveValue("Pozdrav Marta, potvrdjujem cijenu.");
  await expect(panel.getByRole("button", { name: /send/i })).toHaveCount(0);
});

test("Back saves an unsaved edit before leaving the card", async ({ page }) => {
  const panel = await mountPanel(page);
  await panel.locator(".dr-rodge").first().click();
  await panel.locator(".dr-rodge-text").fill("Kratko.");
  await panel.locator("[data-back]").click();
  await expect(panel.locator(".dr-rodge")).toHaveCount(2);
  expect(await page.evaluate(() => (window as any).__rodge.updates)).toEqual([{ id: REPLY_ID, text: "Kratko." }]);
});

test("a Back whose save fails keeps the card, a second Back leaves it", async ({ page }) => {
  const panel = await mountPanel(page);
  await panel.locator(".dr-rodge").first().click();
  await panel.locator(".dr-rodge-text").fill("Nesto.");
  await page.evaluate(() => {
    const tauri = (window as any).__TAURI__;
    const prev = tauri.core.invoke;
    tauri.core.invoke = (cmd: string, args: any) =>
      cmd === "rodge_draft_update" ? Promise.reject(new Error("rodge answered HTTP 404")) : prev(cmd, args);
  });
  await panel.locator("[data-back]").click();
  await expect(panel.locator(".dr-rodge-text")).toHaveValue("Nesto.");
  await panel.locator("[data-back]").click();
  await expect(panel.locator(".dr-rodge")).toHaveCount(2);
});

test("an open card with unsaved typing survives a list refresh that fails", async ({ page }) => {
  const panel = await mountPanel(page);
  await panel.locator(".dr-rodge").first().click();
  await panel.locator(".dr-rodge-text").fill("Jos nesnimljeno.");
  await page.evaluate(() => {
    (window as any).__rodge.down = true;
    (window as any).__draftsHandle.refresh();
  });
  await page.waitForTimeout(150);
  await expect(panel.locator(".dr-rodge-text")).toHaveValue("Jos nesnimljeno.");
});

test("a rodge that is closed shows nothing, one that answered wrongly shows one quiet line", async ({ page }) => {
  const down = await mountPanel(page, { rodge: "down" });
  await expect(down.locator(".dr-empty")).toBeVisible();
  await expect(down.locator(".dr-rodge")).toHaveCount(0);
  await page.reload();
  const wrong = await mountPanel(page, { rodge: "wrong" });
  await expect(wrong.locator(".dr-none")).toContainText("rodge's answer was refused");
});
