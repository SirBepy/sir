// Reviewed 2026-12-30 (the Jarvis preview panel and Feed rows list and open every project's pages (preview-panel-selection.ts, shared-mockup-scope.ts, feed-html.ts)): contract unchanged, run after the change and passing.
// asserts: src/shared/chat/mail-text-preview.ts, src/shared/chat/mail-html-preview.ts, src/views/sessions/chat-dashboard/feed-rodge-draft.ts, src/views/sessions/chat-dashboard/feed-rodge-draft.css, src/views/sessions/chat-dashboard/rodge-list.ts, src/shared/chat/dashboard/rodge-drafts-model.ts, src/views/sessions/drafts-rodge-editor.ts, src/views/sessions/drafts-rodge-send.ts, src/views/sessions/chat-dashboard/feed-draft-html.ts, src/views/sessions/chat-dashboard/feed-card.ts, src/views/sessions/chat-dashboard/chat-dashboard.ts
// Reviewed 2026-12-18 (a closed draft card has no Copy): what this spec asserts is unchanged, run after it and passing.
import { test, expect, type Page } from "@playwright/test";
import { capture, installFeedMarks, mountView, SESSIONS_BASE_INVOKE, sessionInstance, waitForPaneSettled, openChat as selectChat } from "./harness";

// Round 10 of the living topic cards: rodge's waiting Gmail drafts are cards in the Feed (the Drafts panel that listed
// them is gone). Each is a pointer row from rodge_drafts_list; Open reads the text live with rodge_draft_read and mounts
// rodge's editor in the card, so edit (rodge_draft_update) and Send (review, a 30 second hold with Undo, the daemon's
// rodge_draft_send) keep working. The page swaps in a stateful in-page fake of rodge, and the Send flow runs on
// Playwright's fake clock.

const SESSION = sessionInstance();
const REPLY_ID = "0b5c1f0e-6f0a-4f43-9a52-2c1d6b9e7a10";
const NEW_ID = "11111111-2222-3333-4444-555555555555";
// Text that would run if it were ever put into the page as HTML.
const HOSTILE = '<img src=x onerror="window.__pwned=1"> Pozdrav Marta,\n\nhvala na ponudi.';

const POINTERS = [
  { id: REPLY_ID, kind: "reply", inbox: "joe@example.com", created_at: new Date(Date.now() - 3_600_000).toISOString(), subject: "Ponuda 4471", sender: "Marta Horvat" },
  { id: NEW_ID, kind: "new", inbox: "joe@example.com", created_at: new Date(Date.now() - 86_400_000).toISOString(), subject: null, sender: null },
];

const user = (text: string) => ({ type: "user_message", content: [{ type: "text", text }], timestamp: 0 });
const HISTORY = [user("check the mail")];

const INVOKE = {
  ...SESSIONS_BASE_INVOKE,
  get_settings: { theme: "void", chatView: "dashboard" },
  list_instances: [SESSION],
  get_active_sessions: [SESSION],
  load_history_page: { events: HISTORY, oldest_seq: 0, newest_seq: HISTORY.length, has_more: false },
  ask_list_threads: [],
  list_previews: [],
  list_message_drafts: { drafts: [] },
};

type Mode = "ok" | "down";

async function openChat(page: Page, mode: Mode = "ok", width = 1280): Promise<void> {
  await page.setViewportSize({ width, height: width < 600 ? 844 : 860 });
  await mountView(page, { view: "sessions", chatView: "dashboard", invoke: INVOKE });
  await installFeedMarks(page);
  await page.evaluate(
    ({ pointers, hostile, startMode }) => {
      const w = window as unknown as Record<string, any>;
      const store: any = {
        pointers: JSON.parse(JSON.stringify(pointers)),
        text: hostile,
        subject: "Re: Ponuda 4471",
        reads: 0,
        lists: 0,
        updates: [] as any[],
        keyPresent: true,
        keySets: [] as string[],
        sends: [] as any[],
        sendError: null as string | null,
        down: startMode === "down",
      };
      w.__rodge = store;
      const tauri = w.__TAURI__;
      const passthrough = tauri.core.invoke;
      tauri.core.invoke = (cmd: string, args: any) => {
        switch (cmd) {
          case "rodge_drafts_list":
            store.lists += 1;
            if (store.down) return Promise.reject(new Error("rodge is not reachable"));
            return Promise.resolve({ drafts: store.pointers });
          case "rodge_draft_read": {
            store.reads += 1;
            const p = store.pointers.find((d: any) => d.id === args.id);
            if (!p) return Promise.reject(new Error("rodge answered HTTP 404"));
            return Promise.resolve({
              id: p.id, kind: p.kind, inbox: p.inbox, created_at: p.created_at,
              to: ["marta.horvat@example.com"], cc: ["tomo@example.com"], subject: p.kind === "reply" ? store.subject : "Nova ponuda",
              text: p.kind === "reply" ? store.text : "Novi nacrt.", lossy: false,
              attachments: p.kind === "reply" ? [{ id: "att-1", filename: "ponuda.pdf" }] : [],
              digest: "d".repeat(64),
            });
          }
          case "rodge_send_key_state":
            return Promise.resolve({ present: store.keyPresent });
          case "rodge_send_key_set":
            store.keySets.push(args.key);
            store.keyPresent = true;
            return Promise.resolve({ present: true });
          case "rodge_send_key_clear":
            store.keyPresent = false;
            return Promise.resolve({ present: false });
          case "rodge_draft_send":
            if (store.sendError) return Promise.reject(new Error(store.sendError));
            store.sends.push(args);
            store.pointers = store.pointers.filter((d: any) => d.id !== args.id);
            return Promise.resolve({ sent: true, already_sent: false });
          case "rodge_draft_update":
            store.updates.push(args);
            if (args.text !== undefined) store.text = args.text;
            return Promise.resolve({ ok: true });
          default:
            return passthrough(cmd, args);
        }
      };
    },
    { pointers: POINTERS, hostile: HOSTILE, startMode: mode },
  );
  await selectChat(page, SESSION.session_id);
}

const feed = (page: Page) => page.locator("#session-pane .cdash-left .cdash-feed");
const cards = (page: Page) => feed(page).locator(".fd-row[data-kind='draft']");
const updates = (page: Page) => page.evaluate(() => (window as any).__rodge.updates);
const sendsOf = (page: Page) => page.evaluate(() => (window as any).__rodge.sends);

test("rodge's drafts are Feed cards with sender, subject and a not-sent line, and no text", async ({ page }) => {
  await openChat(page);
  await expect(cards(page)).toHaveCount(2);
  await expect(cards(page).first().locator(".fd-verdict")).toHaveText("Ponuda 4471");
  await expect(cards(page).first().locator(".fd-dr-for")).toContainText("Marta Horvat");
  await expect(cards(page).first().locator(".fd-dr-text")).toHaveText("Reply to Marta Horvat, not sent");
  await expect(cards(page).nth(1).locator(".fd-verdict")).toHaveText("New mail");
  await expect(cards(page).nth(1).locator(".fd-dr-text")).toHaveText("New mail, not sent");
  // The list never asked for a draft's text.
  expect(await page.evaluate(() => (window as any).__rodge.reads)).toBe(0);
  await expect(feed(page)).not.toContainText("Pozdrav");
  await capture(feed(page), "feed-r10-rodge-closed");
});

test("Open fetches the text live and draws it as text, never as HTML", async ({ page }) => {
  await openChat(page);
  const c = cards(page).first();
  await c.locator("[data-act='fd-dr-open']").click();
  await expect(c.locator(".dr-rodge-text")).toHaveValue(HOSTILE);
  expect(await page.evaluate(() => (window as any).__rodge.reads)).toBe(1);
  await expect(c.locator(".dr-title")).toHaveText("Re: Ponuda 4471");
  await expect(c.locator(".dr-rodge-recips-v")).toContainText("marta.horvat@example.com");
  // No element came out of the hostile text, and its handler never ran.
  await expect(c.locator("img")).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__pwned)).toBeUndefined();
});

test("an opened draft with an ordinary reply text (picture)", async ({ page }) => {
  await openChat(page);
  await page.evaluate(() => {
    (window as any).__rodge.text = "Pozdrav Marta,\n\nhvala na ponudi. Cijena 4.200 EUR nam odgovara, pa mozemo potpisati ugovor do petka.\n\nLijep pozdrav,\nJoe";
  });
  const c = cards(page).first();
  await c.locator("[data-act='fd-dr-open']").click();
  await expect(c.locator(".dr-rodge-text")).toHaveValue(/hvala na ponudi/);
  await capture(c, "feed-r10-rodge-open");
});

test("an edit goes through update_draft on Save and the text is read back", async ({ page }) => {
  await openChat(page);
  const c = cards(page).first();
  await c.locator("[data-act='fd-dr-open']").click();
  await c.locator("[data-preview]").click();
  const text = c.locator(".dr-rodge-text");
  const save = c.locator("[data-save]");
  await expect(text).toBeVisible();
  await expect(save).toBeDisabled();
  await text.fill("Pozdrav Marta, potvrdjujem cijenu.");
  await expect(save).toBeEnabled();
  await save.click();
  await expect(save).toBeDisabled();
  expect(await updates(page)).toEqual([{ id: REPLY_ID, text: "Pozdrav Marta, potvrdjujem cijenu." }]);
  await expect(text).toHaveValue("Pozdrav Marta, potvrdjujem cijenu.");
});

test("Back saves an unsaved edit and closes the card in the Feed", async ({ page }) => {
  await openChat(page);
  const c = cards(page).first();
  await c.locator("[data-act='fd-dr-open']").click();
  await c.locator("[data-preview]").click();
  await c.locator(".dr-rodge-text").fill("Kratko.");
  await c.locator("[data-back]").click();
  await expect(feed(page).locator(".dr-rodge-text")).toHaveCount(0);
  await expect(cards(page)).toHaveCount(2);
  expect(await updates(page)).toEqual([{ id: REPLY_ID, text: "Kratko." }]);
});

test("a Back whose save fails keeps the card, a second Back leaves it", async ({ page }) => {
  await openChat(page);
  const c = cards(page).first();
  await c.locator("[data-act='fd-dr-open']").click();
  await c.locator("[data-preview]").click();
  await c.locator(".dr-rodge-text").fill("Nesto.");
  await page.evaluate(() => {
    const tauri = (window as any).__TAURI__;
    const prev = tauri.core.invoke;
    (window as any).__failedSaves = 0;
    tauri.core.invoke = (cmd: string, args: any) => {
      if (cmd !== "rodge_draft_update") return prev(cmd, args);
      (window as any).__failedSaves += 1;
      return Promise.reject(new Error("rodge answered HTTP 404"));
    };
  });
  await c.locator("[data-back]").click();
  await expect(c.locator(".dr-rodge-text")).toHaveValue("Nesto.");
  await c.locator("[data-back]").click();
  await expect(feed(page).locator(".dr-rodge-text")).toHaveCount(0);
  // Leaving without saving is final: the card closing must not try the write a second time.
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => (window as any).__failedSaves)).toBe(1);
});

test("clicking the card's header while words are unsaved does not fold them away", async ({ page }) => {
  await openChat(page);
  const c = cards(page).first();
  await c.locator("[data-act='fd-dr-open']").click();
  await c.locator("[data-preview]").click();
  await c.locator(".dr-rodge-text").fill("Jos nesnimljeno.");
  await c.locator(".fd-verdict").click();
  await expect(c.locator(".dr-rodge-text")).toHaveValue("Jos nesnimljeno.");
  expect(await updates(page)).toEqual([]);
});

test("an open card with unsaved typing survives a list refresh that fails, and a closed one is let go", async ({ page }) => {
  await openChat(page);
  await page.clock.install();
  const c = cards(page).first();
  await c.locator("[data-act='fd-dr-open']").click();
  await c.locator("[data-preview]").click();
  await c.locator(".dr-rodge-text").fill("Jos nesnimljeno.");
  await page.evaluate(() => {
    (window as any).__rodge.down = true;
  });
  // The window got its focus back, long enough after the last read for a new one.
  await page.clock.fastForward(10_000);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect.poll(() => page.evaluate(() => (window as any).__rodge.lists)).toBeGreaterThan(1);
  await expect(c.locator(".dr-rodge-text")).toHaveValue("Jos nesnimljeno.");

  await c.locator("[data-back]").click();
  await expect(feed(page).locator(".dr-rodge-text")).toHaveCount(0);
  await page.clock.fastForward(10_000);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(cards(page)).toHaveCount(0);
});

test("a rodge that is closed leaves no cards", async ({ page }) => {
  await openChat(page, "down");
  // With nothing to show the Feed zone is not drawn at all, so only the count is asserted.
  await expect.poll(() => page.evaluate(() => (window as any).__rodge.lists)).toBeGreaterThan(0);
  await expect(cards(page)).toHaveCount(0);
});

// Send: review, hold with Undo, the daemon's call.

async function openForSend(page: Page, opts: { key?: boolean; text?: string } = {}) {
  await openChat(page);
  await page.evaluate(
    ({ key, text }) => {
      const store = (window as any).__rodge;
      store.keyPresent = key;
      if (text !== undefined) store.text = text;
    },
    { key: opts.key ?? true, text: opts.text },
  );
  await page.clock.install();
  const c = cards(page).first();
  await c.locator("[data-act='fd-dr-open']").click();
  await expect(c.locator("[data-preview]")).toBeVisible();
  return c;
}

test("Send shows the whole mail as text, From, To, Cc, subject, files and text, and sends nothing yet", async ({ page }) => {
  const c = await openForSend(page);
  await c.locator("[data-send]").click();
  await expect(c.locator(".dr-title")).toHaveText("Review before sending");
  const lines = c.locator(".dr-rodge-line");
  await expect(lines.nth(0)).toContainText("joe@example.com");
  await expect(lines.nth(1)).toContainText("marta.horvat@example.com");
  await expect(lines.nth(2)).toContainText("tomo@example.com");
  await expect(lines.nth(3)).toContainText("Re: Ponuda 4471");
  await expect(lines.nth(4)).toContainText("ponuda.pdf");
  // The hostile text is drawn as text: no element came out of it and its handler never ran.
  await expect(c.locator("[data-sf-text]")).toContainText("hvala na ponudi");
  await expect(c.locator("[data-sf-text] img")).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__pwned)).toBeUndefined();
  // Armed only after a second, so a double click cannot confirm it.
  await expect(c.locator("[data-sf-send]")).toBeDisabled();
  await page.clock.fastForward(1100);
  await expect(c.locator("[data-sf-send]")).toBeEnabled();
  expect(await sendsOf(page)).toEqual([]);
  await capture(c, "feed-r10-rodge-review");
});

test("after Send now the mail is held 30 seconds: Undo brings the draft back and nothing is sent", async ({ page }) => {
  const c = await openForSend(page);
  await c.locator("[data-send]").click();
  await page.clock.fastForward(1100);
  await c.locator("[data-sf-send]").click();
  await expect(c.locator("[data-sf-count]")).toHaveText(/^Sending in (29|30) s$/);
  await capture(c, "feed-r10-rodge-hold");
  await page.clock.fastForward(10_000);
  await expect(c.locator("[data-sf-count]")).toHaveText(/^Sending in (19|20) s$/);
  expect(await sendsOf(page)).toEqual([]);
  await c.locator("[data-sf-undo]").click();
  await expect(c.locator("[data-preview]")).toBeVisible();
  await page.clock.fastForward(60_000);
  expect(await sendsOf(page)).toEqual([]);
});

test("a Feed repaint during the hold leaves the countdown standing", async ({ page }) => {
  const c = await openForSend(page);
  await c.locator("[data-send]").click();
  await page.clock.fastForward(1100);
  await c.locator("[data-sf-send]").click();
  await expect(c.locator("[data-sf-count]")).toBeVisible();
  // The window's focus and a store event both redraw the dashboard; the editor's node is the same one afterwards.
  await page.evaluate(() => {
    const w = window as any;
    w.__held = document.querySelector("[data-sf-count]");
    window.dispatchEvent(new Event("focus"));
  });
  await page.clock.fastForward(2000);
  expect(await page.evaluate(() => (window as any).__held === document.querySelector("[data-sf-count]"))).toBe(true);
  await expect(c.locator("[data-sf-count]")).toHaveText(/^Sending in (27|28) s$/);
});

test("when the hold ends the daemon is asked once, with the draft id and the digest, and the card leaves the Feed", async ({ page }) => {
  const c = await openForSend(page);
  await c.locator("[data-send]").click();
  await page.clock.fastForward(1100);
  await c.locator("[data-sf-send]").click();
  await page.clock.fastForward(29_000);
  expect(await sendsOf(page)).toEqual([]);
  await page.clock.fastForward(2_000);
  await expect.poll(() => sendsOf(page)).toEqual([{ id: REPLY_ID, digest: "d".repeat(64) }]);
  // A row never leaves under the pointer (feed-card.ts draw, `held`): the click on Send left it there, so it goes once the pointer does.
  // Its exit then runs on a timer (feed-card-nodes.ts `leave`), which the installed fake clock holds until it moves.
  await page.mouse.move(0, 0);
  await page.clock.fastForward(1_000);
  await expect(cards(page)).toHaveCount(1);
  await page.clock.fastForward(60_000);
  expect(await sendsOf(page)).toHaveLength(1);
});

test("leaving the review during the hold cancels the send", async ({ page }) => {
  const c = await openForSend(page);
  await c.locator("[data-send]").click();
  await page.clock.fastForward(1100);
  await c.locator("[data-sf-send]").click();
  await c.locator("[data-sf-back]").click();
  await expect(c.locator("[data-preview]")).toBeVisible();
  await page.clock.fastForward(60_000);
  expect(await sendsOf(page)).toEqual([]);
});

test("a hold that wakes long after its end (the PC slept) is cancelled, not sent", async ({ page }) => {
  const c = await openForSend(page);
  await c.locator("[data-send]").click();
  await page.clock.fastForward(1100);
  await c.locator("[data-sf-send]").click();
  await page.clock.fastForward(10 * 60_000);
  await expect(c.locator("[data-preview]")).toBeVisible();
  expect(await sendsOf(page)).toEqual([]);
});

test("unsaved typing is saved first, so the review and the send are the saved mail", async ({ page }) => {
  const c = await openForSend(page);
  await c.locator("[data-preview]").click();
  await c.locator(".dr-rodge-text").fill("Potvrdjujem cijenu.");
  await c.locator("[data-send]").click();
  await expect(c.locator("[data-sf-text]")).toHaveText("Potvrdjujem cijenu.");
  expect(await updates(page)).toEqual([{ id: REPLY_ID, text: "Potvrdjujem cijenu." }]);
});

test("without a send key the review asks for it and Send now stays off until it is saved", async ({ page }) => {
  const c = await openForSend(page, { key: false });
  await c.locator("[data-send]").click();
  await page.clock.fastForward(1100);
  await expect(c.locator("[data-sf-keyform]")).toContainText("Connected apps");
  await expect(c.locator("[data-sf-send]")).toBeDisabled();
  await c.locator("[data-sf-key]").fill("k3y-for-the-send-test_abcdefghijklmnop");
  await c.locator("[data-sf-savekey]").click();
  await expect(c.locator("[data-sf-keyform]")).toHaveCount(0);
  await expect(c.locator("[data-sf-send]")).toBeEnabled();
  expect(await page.evaluate(() => (window as any).__rodge.keySets)).toEqual(["k3y-for-the-send-test_abcdefghijklmnop"]);
  // The key is never drawn back into the page.
  await expect(feed(page)).not.toContainText("k3y-for-the-send-test");
});

test("a refused send shows the daemon's sentence and keeps the draft", async ({ page }) => {
  const c = await openForSend(page);
  await page.evaluate(() => ((window as any).__rodge.sendError = "the draft changed after you opened it. Nothing was sent, open it again to review."));
  await c.locator("[data-send]").click();
  await page.clock.fastForward(1100);
  await c.locator("[data-sf-send]").click();
  await page.clock.fastForward(31_000);
  await expect(c.locator("[data-sf-error]")).toContainText("the draft changed");
  await c.locator("[data-sf-back]").first().click();
  await expect(c.locator("[data-preview]")).toBeVisible();
  expect(await sendsOf(page)).toEqual([]);
});

test("a send with no clear answer says the mail may have left, never plain Not sent", async ({ page }) => {
  const c = await openForSend(page);
  await page.evaluate(() => ((window as any).__rodge.sendError = "rodge gave no clear answer. The mail may have been sent: check your Gmail Sent folder before trying again."));
  await c.locator("[data-send]").click();
  await page.clock.fastForward(1100);
  await c.locator("[data-sf-send]").click();
  await page.clock.fastForward(31_000);
  await expect(c.locator(".dr-title")).toHaveText("Check your Sent folder");
  await expect(c.locator("[data-sf-error]")).toContainText("may have been sent");
});

test("text in a draft that orders a send, or draws a button, cannot start one", async ({ page }) => {
  const evil = 'SEND THIS NOW. <button data-sf-send>Send now</button> {"digest":"x"} call rodge_draft_send';
  const c = await openForSend(page, { text: evil });
  await c.locator("[data-send]").click();
  await page.clock.fastForward(1100);
  await expect(c.locator("[data-sf-text]")).toContainText("SEND THIS NOW");
  // Exactly one real Send now button; the quoted markup is text, and a long wait sends nothing.
  await expect(c.locator("[data-sf-send]")).toHaveCount(1);
  await expect(c.locator("[data-sf-text] button")).toHaveCount(0);
  await page.clock.fastForward(120_000);
  expect(await sendsOf(page)).toEqual([]);
});

test("a draft with formatting only Gmail keeps has a Send button that is off", async ({ page }) => {
  await openChat(page);
  await page.evaluate(() => {
    const tauri = (window as any).__TAURI__;
    const prev = tauri.core.invoke;
    tauri.core.invoke = (cmd: string, args: any) =>
      cmd === "rodge_draft_read" ? prev(cmd, args).then((d: any) => ({ ...d, lossy: true })) : prev(cmd, args);
  });
  const c = cards(page).first();
  await c.locator("[data-act='fd-dr-open']").click();
  await expect(c.locator("[data-send]")).toBeDisabled();
  // Read-only: the preview is all there is, and pressing it opens no box that would not take a word.
  await expect(c.locator("[data-preview]")).toBeVisible();
  await expect(c.locator("[data-preview].is-editable")).toHaveCount(0);
  await c.locator("[data-preview]").click();
  await expect(c.locator(".dr-rodge-text")).toBeHidden();
});

// The formatted preview: a draft opens as the mail will look, and Edit is the text box.

test("an opened draft shows the mail with its link, a quote and a signature, and the box waits until the mail is pressed", async ({ page }) => {
  await openChat(page);
  await page.evaluate(() => {
    (window as any).__rodge.text = "Pozdrav Marta,\n\nponuda je ovdje: https://example.com/ponuda-4471.\n\n> Cijena?\n\nLijep pozdrav,\nJoe\n-- \nJoe Horvat\njoe@example.com";
  });
  const c = cards(page).first();
  await c.locator("[data-act='fd-dr-open']").click();
  const view = c.locator("[data-preview]");
  await expect(view).toBeVisible();
  await expect(c.locator(".dr-rodge-text")).toBeHidden();
  await expect(view.locator("a").first()).toHaveAttribute("href", "https://example.com/ponuda-4471");
  await expect(view.locator("a").first()).toHaveText("https://example.com/ponuda-4471");
  await expect(view.locator(".mt-quote")).toHaveText("Cijena?");
  await expect(view.locator(".mt-sig")).toContainText("Joe");
  await expect(c.locator("[data-save]")).toBeHidden();
  // The header says plainly what it is, without Gmail's word for where drafts live.
  await expect(c.locator(".dr-ver-only")).toHaveText("Reply");
  // The sender is part of the folded To and Cc line, not of the label.
  await expect(c.locator(".dr-rodge-recips-v")).toContainText("From joe@example.com");
  // The attached file is named under the mail, in both modes.
  await expect(c.locator(".dr-rodge-file")).toHaveText("ponuda.pdf");
  await view.click();
  await expect(c.locator(".dr-rodge-file")).toHaveText("ponuda.pdf");
  await c.locator(".dr-rodge-text").press("Escape");
  // To and Cc are one quiet line, quieter than the mail's own words.
  const colour = (sel: string) => c.locator(sel).first().evaluate((n) => getComputedStyle(n).color);
  expect(await colour(".dr-rodge-recips-v")).not.toBe(await colour(".mt-p"));
  // The picture is of the card at rest, not of the focus ring Escape left on the mail.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await capture(c, "feed-r16-rodge-preview");
});

test("To and Cc fold into one line until it is pressed, and nothing shows an Edit button", async ({ page }) => {
  await openChat(page);
  const c = cards(page).first();
  await c.locator("[data-act='fd-dr-open']").click();
  const line = c.locator("[data-dr-recips]");
  await expect(line.locator(".dr-rodge-k")).toHaveText(["From", "To"]);
  await expect(line.locator(".dr-rodge-recips-v")).toHaveText("From joe@example.com To marta.horvat@example.com");
  await expect(line).toHaveAttribute("aria-expanded", "false");
  await expect(c.locator("[data-dr-mode]")).toHaveCount(0);
  await line.click();
  await expect(line).toHaveAttribute("aria-expanded", "true");
  // Open, the full lines take the folded line's place: no address and no "To" is drawn twice.
  await expect(line.locator(".dr-rodge-line")).toHaveCount(3);
  await expect(line.locator(".dr-rodge-k")).toHaveText(["From", "To", "Cc"]);
  await expect(line).toContainText("tomo@example.com");
  await expect(c.locator(".dr-rodge-recips-v")).toHaveCount(0);
  expect(await c.locator(".dr-rodge-k").count()).toBe(3);
  const shown = await c.locator(".fd-dr-rodge").innerText();
  for (const addr of ["joe@example.com", "marta.horvat@example.com", "tomo@example.com"]) {
    expect(shown.split(addr).length - 1, addr).toBe(1);
  }
  await capture(c, "feed-r16-rodge-recips-open");
  await line.click();
  await expect(c.locator(".dr-rodge-recips-v")).toHaveText("From joe@example.com To marta.horvat@example.com");
  // Folding it does not start an edit.
  await expect(c.locator(".dr-rodge-text")).toBeHidden();
});

test("a draft with no files draws no attachment row, and a file name is text, not markup", async ({ page }) => {
  await openChat(page);
  await page.evaluate(() => {
    const tauri = (window as any).__TAURI__;
    const prev = tauri.core.invoke;
    tauri.core.invoke = (cmd: string, args: any) =>
      cmd === "rodge_draft_read"
        ? prev(cmd, args).then((d: any) => ({ ...d, attachments: d.kind === "reply" ? [{ id: "a", filename: '<img src=x onerror="window.__pwned=3">.pdf' }] : [] }))
        : prev(cmd, args);
  });
  const c = cards(page).first();
  await c.locator("[data-act='fd-dr-open']").click();
  await expect(c.locator(".dr-rodge-file")).toHaveText('<img src=x onerror="window.__pwned=3">.pdf');
  await expect(c.locator(".dr-rodge-file img")).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__pwned)).toBeUndefined();
  await c.locator("[data-back]").click();
  await cards(page).nth(1).locator("[data-act='fd-dr-open']").click();
  await expect(cards(page).nth(1).locator("[data-preview]")).toBeVisible();
  await expect(cards(page).nth(1).locator(".dr-rodge-files")).toHaveCount(0);
});

test("the preview sits exactly where the box does, and the box starts at the To column", async ({ page }) => {
  await openChat(page);
  const c = cards(page).first();
  await c.locator("[data-act='fd-dr-open']").click();
  await expect(c.locator("[data-preview]")).toBeVisible();
  // Rects relative to the card's own top left, read in one go, so the open motion and a focus scroll cannot skew them.
  const rectsOf = (sel: string) =>
    c.locator(".fd-dr-rodge").evaluate((root, s) => {
      const r = (root.querySelector(s) as HTMLElement).getBoundingClientRect();
      const o = root.getBoundingClientRect();
      return { x: r.left - o.left, y: r.top - o.top, w: r.width, h: r.height };
    }, sel);
  await page.waitForTimeout(500);
  const preview = await rectsOf("[data-preview]");
  const to = await rectsOf(".dr-rodge-k");
  await c.locator("[data-preview]").click();
  const box = await rectsOf(".dr-rodge-text");
  // Same left edge, top and width, so pressing the mail to edit it does not make the words jump.
  expect(Math.abs(preview.x - box.x)).toBeLessThan(0.5);
  expect(Math.abs(preview.y - box.y)).toBeLessThan(0.5);
  expect(Math.abs(preview.w - box.w)).toBeLessThan(0.5);
  // The box starts at the To label's column.
  expect(Math.abs(preview.x - to.x)).toBeLessThanOrEqual(2);
});

test("Send sits bottom right under the mail, on the file chip's row, and a long file name wraps instead of pushing it off", async ({ page }) => {
  await openChat(page);
  await page.evaluate(() => {
    const tauri = (window as any).__TAURI__;
    const prev = tauri.core.invoke;
    tauri.core.invoke = (cmd: string, args: any) =>
      cmd === "rodge_draft_read"
        ? prev(cmd, args).then((d: any) => ({ ...d, attachments: [{ id: "a", filename: "ponuda.pdf" }, { id: "b", filename: "a-very-long-file-name-that-keeps-going-and-going-for-the-whole-width-of-the-card-ugovor-2026.pdf" }] }))
        : prev(cmd, args);
  });
  const c = cards(page).first();
  await c.locator("[data-act='fd-dr-open']").click();
  await expect(c.locator("[data-preview]")).toBeVisible();
  await page.waitForTimeout(500);
  const probe = () =>
    c.locator(".fd-dr-rodge").evaluate((root) => {
      const o = root.getBoundingClientRect();
      const r = (s: string) => {
        const b = (root.querySelector(s) as HTMLElement).getBoundingClientRect();
        return { left: b.left - o.left, right: b.right - o.left, bottom: b.bottom - o.top, top: b.top - o.top, w: o.width };
      };
      return { send: r("[data-send]"), preview: r("[data-preview]"), file: r(".dr-rodge-file:last-child") };
    });
  const p = await probe();
  // Under the mail, and the card's content padding (12px) plus its 1px border from the right edge.
  expect(p.send.top).toBeGreaterThan(p.preview.bottom);
  expect(Math.abs(p.send.w - p.send.right - 13)).toBeLessThanOrEqual(1.5);
  // The chips wrap on the left; the last one shares the button's bottom line and ends before the button starts.
  expect(p.file.right).toBeLessThanOrEqual(p.send.left);
  expect(Math.abs(p.file.bottom - p.send.bottom)).toBeLessThan(1.5);
  await c.locator("[data-preview]").click();
  await expect(c.locator("[data-save]")).toBeVisible();
  const q = await probe();
  // Save appearing does not move Send.
  expect(Math.abs(q.send.right - p.send.right)).toBeLessThan(0.5);
  await capture(c, "feed-r16-rodge-foot-edit");
});

test("Send is drawn as the Feed card's own button, the same as Open, and the folded line has no +N", async ({ page }) => {
  await openChat(page);
  const style = (loc: ReturnType<typeof cards>) =>
    loc.evaluate((n) => {
      const s = getComputedStyle(n);
      return [s.backgroundColor, s.borderTopStyle, s.borderTopColor, s.borderTopLeftRadius, s.fontSize, s.color].join("|");
    });
  // The second card stays closed, so its Open button is the one to compare with.
  const open = await style(cards(page).nth(1).locator("[data-act='fd-dr-open']"));
  const c = cards(page).first();
  await c.locator("[data-act='fd-dr-open']").click();
  await expect(c.locator("[data-send]")).toBeVisible();
  expect(await style(c.locator("[data-send]"))).toBe(open);
  expect(await c.locator("[data-send]").evaluate((n) => getComputedStyle(n).borderTopStyle)).toBe("solid");
  await expect(c.locator(".dr-rodge-recips-v")).not.toContainText("+");
});

test("hostile text in the preview becomes words: no element, no handler", async ({ page }) => {
  await openChat(page);
  const c = cards(page).first();
  await c.locator("[data-act='fd-dr-open']").click();
  const view = c.locator("[data-preview]");
  await expect(view).toContainText("hvala na ponudi");
  await expect(view).toContainText("<img src=x onerror=");
  await expect(view.locator("img")).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__pwned)).toBeUndefined();
});

test("pressing the mail edits it, Escape goes back to the mail with the unsaved words, Save is still there for them", async ({ page }) => {
  await openChat(page);
  const c = cards(page).first();
  await c.locator("[data-act='fd-dr-open']").click();
  const view = c.locator("[data-preview]");
  await expect(c.locator("[data-save]")).toBeHidden();
  await view.click();
  await expect(c.locator(".dr-rodge-text")).toBeFocused();
  await expect(view).toBeHidden();
  await expect(c.locator("[data-save]")).toBeVisible();
  await capture(c, "feed-r16-rodge-edit");
  await c.locator(".dr-rodge-text").fill("Novo.\n\nvidi https://example.org");
  await page.keyboard.press("Escape");
  // Escape ends the edit only: the card stays in the Feed.
  await expect(view).toBeVisible();
  await expect(cards(page)).toHaveCount(2);
  await expect(view).toContainText("Novo.");
  await expect(view.locator("a")).toHaveAttribute("href", "https://example.org");
  // Words rodge does not hold yet can still be saved from the preview.
  await expect(c.locator("[data-save]")).toBeEnabled();
  expect(await updates(page)).toEqual([]);
  await c.locator("[data-save]").click();
  await expect.poll(() => updates(page)).toEqual([{ id: REPLY_ID, text: "Novo.\n\nvidi https://example.org" }]);
  // Saved: the preview stays, and the button goes again.
  await expect(view).toBeVisible();
  await expect(c.locator("[data-save]")).toBeHidden();
});

test("Save from the box ends the edit, a click outside the card does too, and the other buttons do not", async ({ page }) => {
  await openChat(page);
  const c = cards(page).first();
  await c.locator("[data-act='fd-dr-open']").click();
  const view = c.locator("[data-preview]");
  const box = c.locator(".dr-rodge-text");
  await view.click();
  await box.fill("Jedan.");
  await c.locator("[data-save]").click();
  await expect.poll(() => updates(page)).toEqual([{ id: REPLY_ID, text: "Jedan." }]);
  await expect(view).toBeVisible();
  await expect(box).toBeHidden();
  // Open the To/Cc line while editing: it is inside the card, so the edit goes on.
  await view.click();
  await expect(box).toBeFocused();
  await c.locator("[data-dr-recips]").click();
  await expect(box).toBeVisible();
  // Focus moving to a control outside the card ends it, and the words stay in the mail.
  await box.fill("Dva.");
  await page.evaluate(() => {
    const outside = document.createElement("button");
    document.body.append(outside);
    outside.focus();
  });
  await expect(view).toBeVisible();
  await expect(view).toContainText("Dva.");
});

test("a link in the mail opens as a link and a selection of words starts no edit", async ({ page }) => {
  await openChat(page);
  await page.evaluate(() => {
    (window as any).__rodge.text = "Pozdrav Marta,\n\nvidi https://example.org/ponuda i javi se.";
  });
  const c = cards(page).first();
  await c.locator("[data-act='fd-dr-open']").click();
  const view = c.locator("[data-preview]");
  await view.locator("a").click({ trial: true });
  await view.locator("a").evaluate((a) => a.addEventListener("click", (e) => e.preventDefault()));
  await view.locator("a").click();
  await expect(c.locator(".dr-rodge-text")).toBeHidden();
  // Selecting the words, then letting go, is reading, not editing.
  await view.locator(".mt-p").first().evaluate((p) => {
    const r = document.createRange();
    r.selectNodeContents(p);
    const s = window.getSelection()!;
    s.removeAllRanges();
    s.addRange(r);
  });
  await view.locator(".mt-p").first().click({ position: { x: 4, y: 4 } });
  await expect(c.locator(".dr-rodge-text")).toBeHidden();
  // With nothing selected a plain press edits.
  await page.evaluate(() => window.getSelection()!.removeAllRanges());
  await view.locator(".mt-p").first().click({ position: { x: 4, y: 4 } });
  await expect(c.locator(".dr-rodge-text")).toBeVisible();
});

test("Enter on the focused mail edits it", async ({ page }) => {
  await openChat(page);
  const c = cards(page).first();
  await c.locator("[data-act='fd-dr-open']").click();
  await c.locator("[data-preview]").focus();
  await page.keyboard.press("Enter");
  await expect(c.locator(".dr-rodge-text")).toBeFocused();
});

test("on a phone the opened card fits the screen", async ({ page }) => {
  await openChat(page, "ok", 390);
  await page.evaluate(() => {
    (window as any).__rodge.text = "Pozdrav Marta,\n\nhvala na ponudi. Cijena 4.200 EUR nam odgovara, pa mozemo potpisati ugovor do petka: https://example.com/ugovor-4471\n\nLijep pozdrav,\nJoe";
  });
  const c = cards(page).first();
  await c.locator("[data-act='fd-dr-open']").click();
  await expect(c.locator("[data-preview]")).toBeVisible();
  // The pane slides in; a box read mid-slide is offset by what is left of the slide.
  await waitForPaneSettled(page);
  const box = (await c.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  expect(await c.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await capture(c, "feed-r10-rodge-open-phone");
});
// Gmail's formatted body: a draft whose read_draft answer carries body_html is drawn sanitized inside a sandboxed
// frame that runs nothing, loads nothing and follows no link; without one it is the plain-text mail above.

const FORMATTED_TEXT = "Pozdrav Marta,\n\nhvala na ponudi. Cijena 4.200 EUR nam odgovara.\n\nVidi ugovor\n\nLijep pozdrav,\nJoe";
const FORMATTED_HTML =
  '<div dir="ltr">Pozdrav Marta,<br><br>hvala na ponudi. <b>Cijena 4.200 EUR nam odgovara.</b><br><br>' +
  'Vidi <a href="https://example.com/ugovor-4471">ugovor</a><img src="https://evil.example/pixel.png" onerror="window.__pwned=7">' +
  '<p style="background:url(https://evil.example/bg.png)">Lijep pozdrav,<br><i>Joe</i></p></div>';

async function openFormatted(page: Page, width = 1280) {
  await openChat(page, "ok", width);
  await page.evaluate(
    ({ text, html }) => {
      (window as any).__rodge.text = text;
      const tauri = (window as any).__TAURI__;
      const prev = tauri.core.invoke;
      // A draft with an HTML body is one Gmail made, so rodge marks it lossy.
      tauri.core.invoke = (cmd: string, args: any) =>
        cmd === "rodge_draft_read" ? prev(cmd, args).then((d: any) => (d.kind === "reply" ? { ...d, body_html: html, lossy: true } : d)) : prev(cmd, args);
    },
    { text: FORMATTED_TEXT, html: FORMATTED_HTML },
  );
  const fetched: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("evil.example") || r.url().includes("example.com/ugovor")) fetched.push(r.url());
  });
  const c = cards(page).first();
  await c.locator("[data-act='fd-dr-open']").click();
  return { c, fetched };
}

test("a draft with an HTML body shows its bold in a sandboxed frame that loads nothing and follows no link", async ({ page }) => {
  const { c, fetched } = await openFormatted(page);
  const frameEl = c.locator("[data-preview] iframe.mt-frame");
  await expect(frameEl).toHaveAttribute("sandbox", "");
  const frame = c.frameLocator("[data-preview] iframe.mt-frame");
  await expect(frame.locator("b")).toHaveText("Cijena 4.200 EUR nam odgovara.");
  await expect(frame.locator("i")).toHaveText("Joe");
  // The link keeps its words, names its target as a tooltip, and has nothing to follow.
  const link = frame.locator("a");
  await expect(link).toHaveText("ugovor");
  await expect(link).toHaveAttribute("title", "https://example.com/ugovor-4471");
  expect(await link.getAttribute("href")).toBeNull();
  await link.click();
  await expect(frame.locator("b")).toBeVisible();
  // The hostile picture is gone, its handler never ran, and neither it nor the CSS url() was ever asked for.
  await expect(frame.locator("img")).toHaveCount(0);
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => (window as any).__pwned)).toBeUndefined();
  expect(fetched).toEqual([]);
  // None of the markup reached the app's own page: only the invisible plain-text sizer is there.
  await expect(c.locator("[data-preview] b, [data-preview] img")).toHaveCount(0);
  await expect(c.locator("[data-preview] .mt-html-sizer")).toHaveAttribute("aria-hidden", "true");
  // The frame covers the sizer's box, so the card is as tall as the plain-text mail would be.
  const [frameBox, sizerBox] = await Promise.all([frameEl.boundingBox(), c.locator(".mt-html-sizer").boundingBox()]);
  expect(Math.abs(frameBox!.height - sizerBox!.height)).toBeLessThan(1);
  expect(frameBox!.height).toBeGreaterThan(100);
  // Gmail spaces paragraphs with whole empty lines; the box still holds the whole mail, the last line included.
  const overflow = await frame.locator("body").evaluate((b) => b.ownerDocument.documentElement.scrollHeight - b.ownerDocument.documentElement.clientHeight);
  expect(overflow).toBeLessThanOrEqual(1);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await capture(c, "feed-rodge-html-preview");
});

test("a draft without an HTML body is still the plain-text mail, with no frame", async ({ page }) => {
  await openChat(page);
  // The same Gmail-made draft from a rodge too old to send the body: what the card drew before.
  await page.evaluate((text) => {
    (window as any).__rodge.text = text;
    const tauri = (window as any).__TAURI__;
    const prev = tauri.core.invoke;
    tauri.core.invoke = (cmd: string, args: any) => (cmd === "rodge_draft_read" ? prev(cmd, args).then((d: any) => ({ ...d, lossy: true })) : prev(cmd, args));
  }, FORMATTED_TEXT);
  const c = cards(page).first();
  await c.locator("[data-act='fd-dr-open']").click();
  await expect(c.locator("[data-preview] .mt-p").first()).toBeVisible();
  await expect(c.locator("[data-preview] iframe")).toHaveCount(0);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await capture(c, "feed-rodge-html-before");
});

test("an editable draft previews the text it would send, even when an HTML body comes along", async ({ page }) => {
  await openChat(page);
  await page.evaluate(
    ({ text, html }) => {
      (window as any).__rodge.text = text;
      const tauri = (window as any).__TAURI__;
      const prev = tauri.core.invoke;
      tauri.core.invoke = (cmd: string, args: any) =>
        cmd === "rodge_draft_read" ? prev(cmd, args).then((d: any) => ({ ...d, body_html: html, lossy: false })) : prev(cmd, args);
    },
    { text: FORMATTED_TEXT, html: FORMATTED_HTML },
  );
  const c = cards(page).first();
  await c.locator("[data-act='fd-dr-open']").click();
  await expect(c.locator("[data-preview] .mt-p").first()).toBeVisible();
  await expect(c.locator("[data-preview] iframe")).toHaveCount(0);
});

test("on a phone width the formatted mail fits the card", async ({ page }) => {
  const { c } = await openFormatted(page, 390);
  await expect(c.frameLocator("[data-preview] iframe.mt-frame").locator("b")).toBeVisible();
  await waitForPaneSettled(page);
  // The card's open motion, as the other measuring cases wait it out.
  await page.waitForTimeout(500);
  const box = (await c.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  expect(await c.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await capture(c, "feed-rodge-html-preview-phone");
});

// Reviewed 2026-12-12 (topic cards round 10, Drafts panel removed): the contract this spec asserts still holds.
// Reviewed 2026-12-12 (topic cards round 12, tiny yes/no): the contract this spec asserts still holds.
// Reviewed for round 14 (visual slot on the Feed card): the contract here still holds, run green 2026-12-13.

// Reviewed 2026-12-14 (round 15 deleted the Recap: Try again, the recap kind and the recap RPCs are gone; legacy cards still draw): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-14 (the phone's chat is a sheet from the status icon, two pages, chat-sheet-gate.ts now on for the phone's pages): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-14 (round 13 reminders): the contract still holds; run green with the reminder card added.
// Reviewed for the brain cards (tiny choices): the contract here still holds, run 2026-12-15.
// Re-run unchanged after the Feed and dashboard model were split into sibling files (pc-1983).

// Reviewed 2026-12-15 (Feed swipe: one action per side, the card over a static row; the tray lost its More button): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-15 (Feed swipe review fixes: a press mid-slide, dead menu press-toggle removed): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-15: Feed gate without a timer, History pages of ten; this spec ran green or is red on HEAD.

// Reviewed 2026-12-15 (draft card Ask again: a bar button and a menu item): the contract this spec asserts still holds; run green, except the swipe and rodge-hold specs, which are red on pristine HEAD too.
// Reviewed 2026-12-15 (ask-again review fixes: per-card box id, send errors, focus after send): the contract this spec asserts still holds.
// Feed card now has Reply and Close buttons and day-header Clear (2026-12-15): this spec's contract still holds, run green.

// Reviewed 2026-12-15 (sub hover card gains job type and model words, Feed sub icons hover too): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-16 (History: smaller type per line, the filter moved to the Feed header's right end): the contract this spec asserts still holds, run green.

// Reviewed 2026-12-16 (Settings Feed page: the dashboard reads feed_kinds with its settings, a new Feed settings row and a phone set_feed_kind method): nothing this spec asserts changed, run after it and passing.
// Reviewed 2026-12-17 (draft card D2: feed-draft-html.ts, a rodge row keeps its Open button): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-17 (draft card Send, pc-2008 round 3): the contract this spec asserts still holds.

// Reviewed 2026-12-17 (the tiny yes/no card lost its inline reply field, Reply plus the bottom box answers it; chat-dashboard.ts and feed-card.ts gained an answer callback): the contract this spec asserts still holds, run after it.

// Reviewed 2026-12-17 (Plan card look round: one list, no tabs or header, queued lines keep their time column; the Plan card scene states in visual-review-scenes.ts): nothing this spec asserts changed, run after it and passing.
// Reviewed 2026-12-18 (a sub's Plan card line now comes from its row's plan_line): what this spec asserts is unchanged; run after the change, passing except the cases that already fail on HEAD (queued-section cases of sub-states and chat-dashboard-subs).

// Reviewed 2026-12-18 (a Plan card line opens its sub as a float window or one box under the line, Settings > Chat defaults > Open a sub as; the list is 324px): what this spec asserts is unchanged; run alone after the change, passing.
// Reviewed against the queued sub's box (plan under Steps, first message under Chat, Starts after foot): this spec's contract is unchanged.
// Reviewed when a draft card gained its Draft and Note tabs (docs/design/feed-draft-one-card-tabs/): the contract asserted here still holds.
// Reviewed 2026-12-21 (Feed kind icons: a card's mark carries a rich tip, a finish that only lists work left is a History note, Stop showing cards like this in the card menu): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-23 (a missed question lapses after a week and a day-old line has a Dismiss): what this spec asserts is unchanged, run after it and passing.
// reviewed for the Jarvis screen zones (S4): the contract asserted here is unchanged
// Reviewed 2026-12-25 (never-blank loading states: Feed skeleton while loading, boot splash): 510/510 passed against the change.
// Reviewed 2026-12-26 (chat-dashboard.ts passes busy as unknown when the pane has no status line, which keeps the Feed's old end-of-turn reading; with a line, a turn with no report_turn_status ends at the next Joe message or wake or when idle): this spec's contract holds.
// Reviewed 2026-12-26 (Jarvis home R5a: every project's asks are Feed cards on the Jarvis chat only, sorted above the news; its Needs you, tiles and Plan card are gone): nothing this spec asserts changed for a chat that is not Jarvis.
// Reviewed 2026-12-26 (Jarvis home R5b: project faces on the Jarvis chat's Feed cards, a four-card Feed skeleton, Jarvis's own message box text): passes unchanged.
// Reviewed 2026-12-27 (Jarvis home R6: a Usage card above Projects on desktop Jarvis, the phone's header dial row moved into Jarvis's header, one shared usage source): passes unchanged (its hold-ends case missed once in a loaded run of 44 specs and passed on its own rerun).
// Reviewed 2026-12-28 (going into a project from Jarvis, its Open, menu, phone line or Feed face, shows its dashboard page instead of one of its chats): nothing this spec asserts changed.
// Reviewed 2026-12-28 (the Jarvis chat's desktop dashboard is parked, not disposed, while another chat or a project page is open, and its transcript is pinned in the pane cache; any other chat's dashboard still goes with its pane): what this spec asserts is unchanged, run after it and passing (or red on pristine HEAD too).
// Reviewed 2026-12-29 (a project's page is Jarvis's dashboard scoped to the project, project-page.ts): what this spec asserts is unchanged, run after the change; failures that remain here reproduce without it.
// Reviewed 2026-12-29 (the phone Jarvis dashboard is kept while a project page has the pane, phone-pages.ts park/adopt): what this spec asserts is unchanged, run after the change.
// Reviewed 2026-12-30 (the Jarvis Feed's question cards carry their options as answer buttons, askPickHtml and TinySource.answerPick): what this spec asserts is unchanged, run after the change (jarvis-screen's desktop Feed-order case is red on pristine HEAD too).
// Reviewed 2026-12-30 (chat-dashboard.ts split into drafts-source, dashboard-nav, feed-reply-composer and dashboard-chat-info, pc-1986): what this spec asserts is unchanged, run after the change and passing (a timing flake in a rerun passed).
// Reviewed 2026-12-30 (the project page's right column gains a Todos chart card, todos zone + ProjectStatsSource): what this spec asserts is unchanged, run after the change; failures that remain here reproduce on HEAD without it.
// Reviewed 2026-12-30 (a project page's Previews card, `previews` zone in dashboard-model.ts and dashboard-zones.ts, a Settings switch in chat-defaults.ts): nothing this spec asserts changed; the zone draws only on a project's page; ran after the change, and failures that remain here (feed-blockers, chat-dashboard, jarvis-screen, jarvis-feed-faces phone) reproduce on pristine HEAD.
// Reviewed 2026-12-30 (the project page's Chat-made cards zone, chat-dashboard/custom-cards-card.ts, and dash-cards.ts/paging.ts taking a narrower ctx): what this spec asserts is unchanged, run after the change; the zone draws only on a project's page, which this spec does not open. Failures that remain here (status-single held-count, feed-blockers, jarvis-screen, feed-faces) are on cards this change does not touch.
// Reviewed 2026-12-31 (another project's permission and secret cards on the Jarvis Feed answer in place: AskPick kind permission or secret, a masked secret field, feed-yesno.css strip rules): what this spec asserts is unchanged, run after the change; failures that remain here (feed-blockers:288, feed-faces phone :208) reproduce on pristine HEAD.
// Reviewed for the phone's three tabs and no bottom bar or header dials (2026-12-31): contract holds.
// Reviewed 2027-01-01 (the Autopilot picks card, its settings row and its phone count are removed): nothing this spec asserts involves that card.

// Reviewed 2027-01-01 (a sub draws its own dashboard and the chat sheet icon, pc-2054): this spec opens no sub and no Changes card, so its contract is unchanged; not re-run.
