// Reviewed 2026-12-30 (the Jarvis preview panel and Feed rows list and open every project's pages (preview-panel-selection.ts, shared-mockup-scope.ts, feed-html.ts)): contract unchanged, run after the change and passing.
// asserts: src/shared/chat/dashboard/draft-ask-model.ts, src/views/sessions/chat-dashboard/feed-menu.ts, src/views/sessions/chat-dashboard/feed-draft-card.ts, src/views/sessions/chat-dashboard/feed-draft-card.css, src/views/sessions/chat-dashboard/feed-draft-html.ts, src/shared/chat/dashboard/draft-card-model.ts, src/views/sessions/chat-dashboard/feed-card.ts, src/views/sessions/chat-dashboard/feed-html.ts
import { test, expect, type Page } from "@playwright/test";
import { animationsDone, capture, installFeedMarks, invokeCalls, mountView, mountViewPhone, SESSIONS_BASE_INVOKE, sessionInstance, openChat as selectChat } from "./harness";

// Round 9 of the living topic cards (PLAN-topic-cards.md; frames draft-collapsed-draft.png, draft-sent-draft.png,
// draft-vlist-edit-draft.png, default-draft.png): a draft is a question card in the Feed. Closed it names who it is
// for and reads in three lines; opened, its wording is edited where it stands and every change goes through the
// drafts store (set_draft_body, set_draft_version, set_draft_state), so no version is lost. The page keeps a small
// stateful copy of the store so a write is read back the way the daemon would answer it.

const SESSION = sessionInstance();
const CHANNEL = `chat:${SESSION.session_id}`;
const DRAFT_TOOL = "mcp__cc_conductor__write_draft";

const version = (n: number, body: string, author: "ai" | "user", note: string) => ({ n, body, author, note, created_at: "" });
const LENAR = {
  id: "d1", topic: "Fix shipped", brief: "", receipts: [], state: "needs-you", origin_session_id: SESSION.session_id, origin_label: "",
  created_at: "", updated_at: "2026-12-12T16:32:00Z", seen_by_origin: true,
  variants: [{
    recipient: "Lenar Rakhmatulin", handle_n: 1, current: 3, person: null, platform: "Shortcut", sent: false,
    target: { service: "shortcut", key: "sc-1234", id: "1234" }, person_name: "Lenar Rakhmatulin",
    versions: [
      version(1, "Fixed in v0.2.150. Moving this to Ready for QA.", "ai", "First wording"),
      version(2, "Fixed in v0.2.150 (out Thursday). The hover card now waits for the board to confirm the card id.\n\nMoving this to Ready for QA, ping me if it still flickers on your side.", "user", ""),
      version(3, "Fixed in **v0.2.150**, out Thursday the 14th.\n\nThe hover card now waits for the board to confirm the card id, so it stops flickering. Moving this to Ready for QA.", "ai", "Shorter, with the date"),
    ],
  }],
};

const user = (text: string) => ({ type: "user_message", content: [{ type: "text", text }], timestamp: 0 });
const HISTORY = [
  user("comment on sc-1234 for lenar saying it's fixed"),
  { type: "tool_use", tool_name: DRAFT_TOOL, input: { action: "add", topic: "Fix shipped", recipient: "Lenar Rakhmatulin", body: "Fixed" }, id: "w1", timestamp: 0, parent_tool_use_id: null },
  { type: "tool_result", tool_use_id: "w1", output: { type: "text", text: JSON.stringify({ ok: true, draft: LENAR }) }, is_error: false, timestamp: 0 },
];

const INVOKE = {
  ...SESSIONS_BASE_INVOKE,
  get_settings: { theme: "void", chatView: "dashboard" },
  list_instances: [SESSION],
  get_active_sessions: [SESSION],
  load_history_page: { events: HISTORY, oldest_seq: 0, newest_seq: HISTORY.length, has_more: false },
  ask_list_threads: [],
  list_previews: [],
  list_message_drafts: { drafts: [LENAR] },
  set_draft_body: null,
  set_draft_version: null,
  set_draft_state: null,
  send_message_draft: { ok: true, sent: true },
  arm_draft_send: { ok: true, armed: true },
};

/** Replaces the mocked drafts commands with a store that answers a write the way the daemon does, and says so on the live event. */
async function statefulStore(page: Page, draft: unknown): Promise<void> {
  await page.evaluate((initial) => {
    const w = window as unknown as {
      __TAURI__: { core: { invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown> } };
      __ccListeners: Map<string, Set<(e: { payload: unknown }) => void>>;
    };
    type V = { n: number; body: string; author: string; note: string; created_at: string };
    type D = { state: string; updated_at: string; variants: Array<{ recipient: string; current: number; versions: V[]; sent: boolean }> };
    const store = structuredClone(initial) as D;
    const orig = w.__TAURI__.core.invoke;
    const changed = (): void => w.__ccListeners.get("message-drafts-changed")?.forEach((cb) => cb({ payload: {} }));
    (window as unknown as { __store: D; __changed: () => void }).__store = store;
    (window as unknown as { __store: D; __changed: () => void }).__changed = changed;
    w.__TAURI__.core.invoke = (cmd, args) => {
      const a = (args ?? {}) as { recipient?: string; body?: string; n?: number; next?: string };
      const v = (store.variants.find((x) => x.recipient === a.recipient) ?? store.variants[0])!;
      if (cmd === "list_message_drafts") { orig(cmd, args); return Promise.resolve({ drafts: [structuredClone(store)] }); }
      if (cmd === "set_draft_body") {
        orig(cmd, args);
        const n = Math.max(...v.versions.map((x) => x.n)) + 1;
        v.versions.push({ n, body: a.body ?? "", author: "user", note: "", created_at: "" });
        v.current = n;
        changed();
        // The daemon answers with the stored draft: a Send pressed right after an edit names the version it left.
        return Promise.resolve({ ok: true, draft: structuredClone(store) });
      }
      if (cmd === "set_draft_version") { orig(cmd, args); v.current = a.n ?? v.current; changed(); return Promise.resolve(null); }
      if (cmd === "set_draft_state") {
        orig(cmd, args);
        store.state = a.next ?? store.state;
        store.updated_at = "2026-12-12T16:40:00Z";
        changed();
        return Promise.resolve(null);
      }
      if (cmd === "send_message_draft") {
        orig(cmd, args);
        // A refusal the way the daemon words it; a post marks the wording sent the way the daemon does.
        const fail = (window as unknown as { __sendFail?: string }).__sendFail;
        if (fail) return Promise.reject(new Error(fail));
        v.sent = true;
        store.state = "copied";
        store.updated_at = "2026-12-12T16:40:00Z";
        changed();
        return Promise.resolve({ ok: true, sent: true });
      }
      return orig(cmd, args);
    };
  }, draft);
}

async function openChat(page: Page, draft: typeof LENAR = LENAR, sessions: unknown[] = [SESSION]): Promise<void> {
  await mountView(page, {
    view: "sessions", chatView: "dashboard",
    invoke: { ...INVOKE, list_instances: sessions, get_active_sessions: sessions, list_message_drafts: { drafts: [draft] }, send_message: null },
  });
  await installFeedMarks(page);
  await statefulStore(page, draft);
  await selectChat(page, SESSION.session_id);
  await page.waitForFunction((name) => {
    const w = window as unknown as { __ccListeners?: Map<string, Set<unknown>> };
    return (w.__ccListeners?.get(name)?.size ?? 0) > 0;
  }, CHANNEL);
}

const feed = (page: Page) => page.locator("#session-pane .cdash-left .cdash-feed");
const card = (page: Page) => feed(page).locator(".fd-row[data-kind='draft']");
/** The pointer leaves the Feed, which lets a row that stood for its sake go. */
const pointerOff = async (page: Page): Promise<void> => {
  const box = (await feed(page).boundingBox())!;
  // Two moves: a row that changed under the pointer leaves the old target behind, and only a move inside brings the pointer back to a live one.
  await page.mouse.move(box.x + box.width / 2, box.y + 30);
  await page.mouse.move(box.x + box.width + 12, box.y + 12, { steps: 4 });
};
const writes = async (page: Page, cmd: string) => (await invokeCalls(page)).filter((c) => c.cmd === cmd).map((c) => c.args as Record<string, unknown>);

test.describe("Feed draft card on a desktop", () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 860 });
    await openChat(page);
  });

  test("closed it reads topic, then a grey brand mark with the bold ticket and the person, three lines of words and one Send button", async ({ page }) => {
    const c = card(page);
    await expect(c).toHaveCount(1);
    await expect(c.locator(".fd-verdict")).toHaveText("Fix shipped");
    await expect(c.locator(".fd-dr-for")).toHaveText("sc-1234Lenar Rakhmatulin");
    await expect(c.locator(".fd-dr-ticket")).toHaveCSS("font-weight", "600");
    // No version chip on the closed card (the opened bar keeps it).
    await expect(c.locator(".fd-dr-ver")).toHaveCount(0);
    await expect(c.locator(".fd-dr-text")).toContainText("Fixed in v0.2.150, out Thursday the 14th.");
    await expect(c.locator(".fd-dr-text")).toHaveCSS("-webkit-line-clamp", "3");
    // The draft names a Shortcut ticket, so the one main button posts it; Copy lives in the opened bar.
    await expect(c.locator(".fd-dr-btn")).toHaveText(["Send"]);
    await expect(c.locator("[data-act='fd-dr-copy']")).toHaveCount(0);
    await expect(c.locator("[data-act='fd-dr-open'], [data-act='fd-dr-sent']")).toHaveCount(0);
    // There is no Drafts panel to open any more, so the closed card carries no button into one.
    await expect(c.locator(".fd-open-drafts")).toHaveCount(0);
    await capture(c, "feed-r9-draft-closed-desktop");
  });

  test("Send holds for 30 seconds with an Undo and the seconds left, Undo posts nothing, and the end of the hold posts once and draws the sent look", async ({ page }) => {
    const c = card(page);
    const btn = c.locator(".fd-dr-btn");
    await capture(c, "feed-send-closed-desktop");
    await page.clock.install();
    await btn.click();
    await expect(btn).toContainText("Undo");
    await expect(btn).toContainText("Sending in 30 s");
    await expect(btn).toHaveAttribute("title", "Not sent yet: press to take it back");
    await capture(c, "feed-send-hold-desktop");
    expect(await writes(page, "send_message_draft")).toHaveLength(0);
    // Undo: the button is Send again and the clock running out posts nothing.
    await btn.click();
    await expect(btn).toHaveText("Send");
    await page.clock.runFor(31_000);
    expect(await writes(page, "send_message_draft")).toHaveLength(0);

    await btn.click();
    await page.clock.runFor(10_000);
    await expect(btn).toContainText("Sending in 20 s");
    await page.clock.runFor(20_500);
    await expect.poll(async () => (await writes(page, "send_message_draft")).length).toBe(1);
    const sent = (await writes(page, "send_message_draft"))[0]!;
    expect(sent).toMatchObject({ sessionId: SESSION.session_id, id: "d1", recipient: "Lenar Rakhmatulin", version: 3, ticket: "sc-1234" });
    expect(String(sent.clientMsgId)).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    // The page sends ids and a version, never the wording: the daemon reads that from the store.
    expect(JSON.stringify(sent)).not.toContain("Fixed in");
    await expect(c.locator(".fd-dr-sent")).toContainText("Sent");
    await capture(c, "feed-send-sent-desktop");
  });

  test("a refused send says why quietly, gives Send back and leaves the card unsent", async ({ page }) => {
    const c = card(page);
    const btn = c.locator(".fd-dr-btn");
    await page.evaluate(() => { (window as unknown as { __sendFail: string }).__sendFail = "Shortcut answered 422. Nothing was sent."; });
    await page.clock.install();
    await btn.click();
    await page.clock.runFor(30_300);
    await expect.poll(async () => (await writes(page, "send_message_draft")).length).toBe(1);
    await expect(page.locator("#toastStack .toast-msg")).toHaveText("Shortcut answered 422. Nothing was sent.");
    await expect(btn).toHaveText("Send");
    await expect(c.locator(".fd-dr-sent")).toHaveCount(0);
    await capture(page.locator("#session-pane"), "feed-send-refused-desktop");
  });

  test("opening the card for editing while Send is held cancels the hold", async ({ page }) => {
    const c = card(page);
    await page.clock.install();
    await c.locator(".fd-dr-btn").click();
    await c.locator(".fd-dr-text").click();
    await expect(c.locator(".fd-dr-body")).toBeVisible();
    // Asked before the clock runs: a toast's five seconds are fake time too.
    await expect(page.locator("#toastStack .toast-msg")).toHaveText("Send cancelled: the draft is open for editing.");
    await page.clock.runFor(31_000);
    expect(await writes(page, "send_message_draft")).toHaveLength(0);
  });

  test("the brand mark is a Shortcut mask in grey, primary under the pointer, with a tooltip, and draws no inline svg", async ({ page }) => {
    const c = card(page);
    const mark = c.locator(".fd-dr-pf .svc-mark");
    await expect(mark).toHaveClass(/svc-mark-shortcut/);
    await expect(c.locator(".fd-dr-pf")).toHaveAttribute("title", "Shortcut comment");
    await expect(c.locator(".fd-dr-pf svg")).toHaveCount(0);
    const css = await mark.evaluate((el) => {
      const s = getComputedStyle(el);
      return { mask: s.maskImage || s.webkitMaskImage, color: s.backgroundColor };
    });
    expect(css.mask).toContain("shortcut");
    const grey = await c.locator(".fd-dr-for").evaluate((el) => getComputedStyle(el).color);
    expect(css.color).toBe(grey);
    await c.locator(".fd-dr-pf").hover();
    await expect.poll(() => mark.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe(grey);
  });

  test("clicking the words opens the editor in place, Enter on them does too, and the card has no Open button", async ({ page }) => {
    const c = card(page);
    const words = c.locator(".fd-dr-text");
    await expect(words).toHaveAttribute("role", "button");
    await words.focus();
    await page.keyboard.press("Enter");
    await expect(c.locator(".fd-dr-body")).toBeVisible();
    await expect(c.locator(".fd-dr-body")).toBeFocused();
    // The bar carries Copy, Mark sent and Archive as icons.
    await expect(c.locator(".fd-dr-bar .fd-dr-ico[data-act]")).toHaveCount(3);
    await expect(c.locator(".fd-dr-bar [data-act='fd-dr-sent'] .ph-checks")).toHaveCount(1);
    await expect(c.locator(".fd-dr-bar .fd-dr-btn")).toHaveCount(0);
    await expect(c.locator("[data-act='fd-dr-open']")).toHaveCount(0);
  });

  test("Open turns the wording into an editor in place, typing is written once and the version list holds every version", async ({ page }) => {
    const c = card(page);
    await c.locator(".fd-dr-text").click();
    const body = c.locator(".fd-dr-body");
    await expect(body).toBeVisible();
    await expect(body).toBeFocused();
    await expect(body).toContainText("The hover card now waits for the board");
    await expect(body.locator("strong")).toHaveText("v0.2.150");
    // The closed text and buttons are gone while it is open, the editor is the same card.
    await expect(c.locator(".fd-dr-text")).toHaveCount(0);
    expect(await writes(page, "set_draft_body")).toHaveLength(0);

    await page.keyboard.press("Control+End");
    await page.keyboard.type(" Thanks Lenar.");
    await expect.poll(async () => (await writes(page, "set_draft_body")).length, { timeout: 5000 }).toBe(1);
    const write = (await writes(page, "set_draft_body"))[0]!;
    expect(write).toMatchObject({ id: "d1", recipient: "Lenar Rakhmatulin" });
    expect(String(write.body)).toContain("Moving this to Ready for QA. Thanks Lenar.");
    // The caret and the typing survive the store's answer and the repaint it causes.
    await expect(body).toBeFocused();
    await expect(body).toContainText("Thanks Lenar.");
    expect(await writes(page, "set_draft_body")).toHaveLength(1);

    const chip = c.locator(".fd-dr-vbtn");
    await expect(chip).toContainText("v4");
    await chip.click();
    const rows = c.locator(".fd-dr-vrow");
    await expect(rows).toHaveCount(4);
    await expect(rows.first()).toContainText("Your edit");
    await expect(rows.nth(1)).toContainText("Shorter, with the date");
    await capture(c, "feed-r9-draft-versions-desktop");
    await rows.nth(2).click();
    await expect.poll(async () => (await writes(page, "set_draft_version")).map((a) => a.n)).toEqual([2]);
    await expect(c.locator(".fd-dr-vlist")).toHaveCount(0);
    await expect(c.locator(".fd-dr-vbtn")).toContainText("v2");
    await expect(body).toContainText("ping me if it still flickers");
  });

  // A rich paste through a real browser's editing engine: jsdom has no execCommand, so only this proves what insertHTML
  // leaves in the opened card (the unit test tests/draft-paste.test.mjs covers the sanitiser and the markdown).
  test("a Slack paste reads in the app's colours, loads nothing and is saved as markdown", async ({ page }) => {
    const external: string[] = [];
    page.on("request", (r) => { if (r.url().includes("emoji.invalid")) external.push(r.url()); });
    const INK = 'style="color: rgb(29, 28, 29); background-color: rgb(29, 28, 29); font-family: serif;"';
    const BREAK = '<span data-stringify-type="paragraph-break"></span>';
    const SLACK =
      `<div ${INK}><div><img src="https://emoji.invalid/p.gif" alt=":party_parrot:" ${INK}> The release is out!${BREAK}<b ${INK}>App</b></div>` +
      `<ul ${INK}><li ${INK}>Claim link signup</li><li ${INK}>Amplitude changes</li></ul>` +
      `<div ${INK}><b>Admin</b> <i>(most important)</i></div></div>`;
    const c = card(page);
    await c.locator(".fd-dr-text").click();
    const body = c.locator(".fd-dr-body");
    await body.click();
    await page.keyboard.press("Control+A");
    await body.evaluate((el, html) => {
      const data = new DataTransfer();
      data.setData("text/html", html);
      data.setData("text/plain", "flat");
      el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    }, SLACK);
    await expect(body.locator("li")).toHaveText(["Claim link signup", "Amplitude changes"]);
    await expect(body.locator("img")).toHaveCount(0);
    await expect(body).not.toContainText("Moving this to Ready for QA");
    const sameInk = await body.evaluate((root) => {
      const ink = getComputedStyle(root).color;
      return Array.from(root.querySelectorAll("*:not(a)")).every((el) => {
        const st = getComputedStyle(el);
        return st.color === ink && st.backgroundColor === "rgba(0, 0, 0, 0)";
      });
    });
    expect(sameInk).toBe(true);
    expect(external).toEqual([]);
    await expect.poll(async () => (await writes(page, "set_draft_body")).length, { timeout: 5000 }).toBe(1);
    const saved = String((await writes(page, "set_draft_body"))[0]!.body);
    expect(saved).toContain(":party_parrot: The release is out!");
    expect(saved).toContain("**App**");
    expect(saved).toContain("- Claim link signup\n- Amplitude changes");
    expect(saved).toContain("**Admin** _(most important)_");
  });

  test("an edit that was not changed writes nothing and closing the card writes what was typed", async ({ page }) => {
    const c = card(page);
    await c.locator(".fd-dr-text").click();
    await c.locator(".fd-dr-body").focus();
    await page.keyboard.press("Tab");
    expect(await writes(page, "set_draft_body")).toHaveLength(0);
    await c.locator(".fd-dr-body").focus();
    await page.keyboard.press("Control+End");
    await page.keyboard.type("!");
    // Clicking the card's own header closes it: the typed text is written first.
    await c.locator(".fd-head, .fd-verdict").first().click();
    await expect.poll(async () => (await writes(page, "set_draft_body")).length).toBe(1);
    expect(String((await writes(page, "set_draft_body"))[0]!.body)).toMatch(/Ready for QA\.!$/);
    await expect(c.locator(".fd-dr-text")).toContainText("Ready for QA.!");
  });

  test("Mark sent writes the state, draws the sent look with one way back, and the card goes to History once the pointer is off it", async ({ page }) => {
    const c = card(page);
    await c.locator(".fd-dr-text").click();
    await c.locator(".fd-dr-bar [data-act='fd-dr-sent']").hover();
    await c.locator(".fd-dr-bar [data-act='fd-dr-sent']").click();
    await expect.poll(async () => (await writes(page, "set_draft_state")).map((a) => a.next)).toEqual(["copied"]);
    // Held under the pointer it stays one beat with its sent look: the time and the undo, one quiet line, no buttons.
    await expect(c.locator(".fd-dr-sent")).toContainText("Sent");
    await expect(c.locator(".fd-dr-acts")).toHaveCount(0);
    await expect(c.locator(".fd-dr-undo")).toHaveAttribute("aria-label", "Not sent after all");
    await capture(c, "feed-r9-draft-sent-desktop");
    await c.locator(".fd-dr-undo").click();
    await expect.poll(async () => (await writes(page, "set_draft_state")).map((a) => a.next)).toEqual(["copied", "needs-you"]);
    // The card was opened to reach Mark sent: the undo gives back its words or its editor, never the sent look.
    await expect(c.locator(".fd-dr-text, .fd-dr-ed")).toHaveCount(1);
    await expect(c.locator(".fd-dr-sent")).toHaveCount(0);
    await pointerOff(page);
    await expect(card(page)).toHaveCount(1);
  });

  test("a sent draft leaves the list for History, which keeps its copied reason", async ({ page }) => {
    await card(page).locator(".fd-dr-text").click();
    await card(page).locator(".fd-dr-bar [data-act='fd-dr-sent']").click();
    await pointerOff(page);
    await expect(card(page)).toHaveCount(0);
    await feed(page).locator('.fd-tab[data-tab="history"]').click();
    await expect(feed(page).locator(".fd-hl[data-topic-kind='draft'] .fd-hl-t")).toHaveText("Fix shipped");
  });

  test("Ask again sits beside the version chip: a note box opens, Enter sends the ask to the writing chat as a revise turn, and the card stays", async ({ page }) => {
    const c = card(page);
    // Closed, the card keeps its one Copy button: the way in is the opened bar or the card's menu.
    await expect(c.locator(".fd-dr-askbtn")).toHaveCount(0);
    await c.locator(".fd-dr-text").click();
    const ask = c.locator(".fd-dr-askbtn");
    await expect(ask).toBeVisible();
    await expect(ask).toHaveAttribute("aria-label", "Ask Claude to look into it again");
    // Next to the chip, before the buttons that take the card away.
    const chip = (await c.locator(".fd-dr-vbtn").boundingBox())!;
    const btn = (await ask.boundingBox())!;
    const copy = (await c.locator(".fd-dr-bar [data-act='fd-dr-copy']").boundingBox())!;
    expect(btn.x).toBeGreaterThan(chip.x + chip.width - 1);
    expect(btn.x + btn.width).toBeLessThan(copy.x);
    await expect(c.locator(".fd-dr-ask")).toHaveAttribute("inert", "");
    await capture(c, "feed-ask-again-idle-desktop");

    await ask.click();
    const field = c.locator("[data-dr-ask-field]");
    await expect(c.locator(".fd-dr-ask")).not.toHaveAttribute("inert", "");
    await expect(field).toBeFocused();
    await animationsDone(c.locator(".fd-dr-ask"));
    await field.fill("make it shorter");
    await capture(c, "feed-ask-again-open-desktop");

    expect(await writes(page, "send_message")).toHaveLength(0);
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await writes(page, "send_message")).length).toBe(1);
    const sent = (await writes(page, "send_message"))[0]!;
    expect(sent.sessionId).toBe(SESSION.session_id);
    const text = String((sent.blocks as Array<{ text: string }>)[0]!.text);
    expect(text).toContain("make it shorter");
    expect(text).toContain("write_draft (action revise");
    expect(text).toContain("> Fixed in **v0.2.150**, out Thursday the 14th.");
    // The box closes and empties; the card and its editor are still there.
    await expect(c.locator(".fd-dr-ask")).toHaveAttribute("inert", "");
    await expect(field).toHaveValue("");
    await expect(c.locator(".fd-dr-body")).toBeVisible();
    // Nothing else was written: asking again is not an edit of the wording.
    expect(await writes(page, "set_draft_body")).toHaveLength(0);
  });

  test("Escape closes only the note box, the card stays open", async ({ page }) => {
    const c = card(page);
    await c.locator(".fd-dr-text").click();
    await c.locator(".fd-dr-askbtn").click();
    await expect(c.locator("[data-dr-ask-field]")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(c.locator(".fd-dr-ask")).toHaveAttribute("inert", "");
    await expect(c.locator(".fd-dr-body")).toBeVisible();
    await expect(c.locator(".fd-dr-askbtn")).toBeFocused();
  });

  test("the card's right-click menu has Ask Claude to look again: it opens the card and its note box", async ({ page }) => {
    const c = card(page);
    await c.click({ button: "right", position: { x: 40, y: 12 } });
    const item = page.locator(".fd-menu .fd-menu-item[data-id='ask']");
    await expect(item).toHaveText(/Ask Claude to look again/);
    await item.click();
    await expect(c.locator(".fd-dr-body")).toBeVisible();
    await expect(c.locator("[data-dr-ask-field]")).toBeFocused();
  });

  test("the opened bar has no way into a panel: every control on it does something here", async ({ page }) => {
    const c = card(page);
    await c.locator(".fd-dr-text").click();
    await expect(c.locator(".fd-dr-bar")).toBeVisible();
    await expect(c.locator("[data-act='fd-drafts']")).toHaveCount(0);
    const acts = await c.locator(".fd-dr-bar [data-act]").evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.act));
    // The bar's controls: the version picker, Copy, Mark sent and Archive. Nothing named for a panel.
    for (const act of acts) expect(act).toMatch(/^fd-dr-/);
  });

  // Round D4 (pc-2008): after Joe's own edit Send keeps the left, gets a caret menu, and Check sits to its right.
  test("the opened card ends in Send on the left; after an edit Send grows a caret and Check appears to its right", async ({ page }) => {
    const c = card(page);
    await c.locator(".fd-dr-text").click();
    // Claude's version is shown: no caret, no Check, just the one main button.
    await expect(c.locator(".fd-dr-foot [data-act='fd-dr-send-open']")).toHaveText("Send");
    await expect(c.locator(".fd-dr-foot [data-dr-sendmenu], .fd-dr-foot [data-dr-check]")).toHaveCount(0);
    await capture(c, "feed-d4-open-unedited-desktop");

    await page.keyboard.press("Control+End");
    await page.keyboard.type(" Thanks Lenar.");
    await expect(c.locator(".fd-dr-foot [data-dr-check]")).toBeVisible({ timeout: 5000 });
    const send = (await c.locator(".fd-dr-foot [data-act='fd-dr-send-open']").boundingBox())!;
    const caret = (await c.locator(".fd-dr-foot [data-dr-sendmenu]").boundingBox())!;
    const check = (await c.locator(".fd-dr-foot [data-dr-check]").boundingBox())!;
    // Send first, its caret fused to it, Check after both, all on one row.
    expect(caret.x).toBeGreaterThanOrEqual(send.x + send.width - 1);
    expect(check.x).toBeGreaterThanOrEqual(caret.x + caret.width);
    expect(Math.abs(check.y - send.y)).toBeLessThan(2);
    // The typing is still in the box: the redraw of the bottom row does not touch it.
    await expect(c.locator(".fd-dr-body")).toContainText("Thanks Lenar.");
    await capture(c, "feed-d4-open-edited-desktop");
  });

  test("the caret lists Send now and Send after Claude checks, and a press elsewhere closes it", async ({ page }) => {
    const c = card(page);
    await c.locator(".fd-dr-text").click();
    await page.keyboard.press("Control+End");
    await page.keyboard.type(" Thanks.");
    await expect(c.locator("[data-dr-sendmenu]")).toBeVisible({ timeout: 5000 });
    await c.locator("[data-dr-sendmenu]").click();
    const items = c.locator(".fd-dr-sendlist .fd-dr-vrow");
    await expect(items).toHaveText(["Send now", "Send after Claude checks"]);
    await animationsDone(c.locator(".fd-dr-sendlist"));
    await capture(c, "feed-d4-send-menu-desktop");
    await c.locator(".fd-dr-vwrap").click({ position: { x: 4, y: 4 } });
    await expect(c.locator(".fd-dr-sendlist")).toHaveCount(0);
  });

  test("Check asks the chat to check the edit and answer with checked, and sends nothing", async ({ page }) => {
    const c = card(page);
    await c.locator(".fd-dr-text").click();
    await page.keyboard.press("Control+End");
    await page.keyboard.type(" Thanks Lenar.");
    await expect(c.locator("[data-dr-check]")).toBeVisible({ timeout: 5000 });
    await c.locator("[data-dr-check]").click();
    await expect.poll(async () => (await writes(page, "send_message")).length).toBe(1);
    const text = String(((await writes(page, "send_message"))[0]!.blocks as Array<{ text: string }>)[0]!.text);
    expect(text).toContain('write_draft (action checked, id "Lenar Rakhmatulin #1")');
    expect(text).toContain("My version (v4):");
    expect(text).toContain("> The hover card now waits for the board to confirm the card id");
    expect(text).not.toContain("I will send it");
    // A plain Check forgets any older "send after the check", and nothing is posted.
    expect(await writes(page, "arm_draft_send")).toMatchObject([{ sessionId: SESSION.session_id, id: "d1", disarm: true }]);
    expect(await writes(page, "send_message_draft")).toHaveLength(0);
  });

  test("Send after Claude checks arms the daemon for the version Joe saw, then asks for the check; nothing posts yet", async ({ page }) => {
    const c = card(page);
    await c.locator(".fd-dr-text").click();
    await page.keyboard.press("Control+End");
    await page.keyboard.type(" Thanks Lenar.");
    await expect(c.locator("[data-dr-sendmenu]")).toBeVisible({ timeout: 5000 });
    await c.locator("[data-dr-sendmenu]").click();
    await c.locator("[data-dr-send-checked]").click();
    await expect.poll(async () => (await writes(page, "send_message")).length).toBe(1);
    const armed = await writes(page, "arm_draft_send");
    expect(armed).toHaveLength(1);
    expect(armed[0]).toMatchObject({ sessionId: SESSION.session_id, id: "d1", recipient: "Lenar Rakhmatulin", version: 4, ticket: "sc-1234" });
    expect(armed[0]!.disarm).toBeUndefined();
    const text = String(((await writes(page, "send_message"))[0]!.blocks as Array<{ text: string }>)[0]!.text);
    expect(text).toContain("I will send it as soon as you say it is right");
    expect(text).toContain("do not revise it first");
    expect(await writes(page, "send_message_draft")).toHaveLength(0);
    await expect(page.locator("#toastStack .toast-msg")).toHaveText("Claude will check it, then send it.");
  });

  test("Send in the open edited card writes the edit, folds the card and holds on the closed card's Send, naming the edited version", async ({ page }) => {
    const c = card(page);
    await c.locator(".fd-dr-text").click();
    await page.keyboard.press("Control+End");
    await page.keyboard.type(" Thanks Lenar.");
    await expect.poll(async () => (await writes(page, "set_draft_body")).length, { timeout: 5000 }).toBe(1);
    await expect(c.locator("[data-dr-check]")).toBeVisible();
    await page.clock.install();
    await c.locator(".fd-dr-foot [data-act='fd-dr-send-open']").click();
    await expect(c.locator(".fd-dr-body")).toHaveCount(0);
    const btn = c.locator("[data-act='fd-dr-send']");
    await expect(btn).toContainText("Undo");
    await expect(btn).toContainText("Sending in 30 s");
    await page.clock.runFor(30_500);
    await expect.poll(async () => (await writes(page, "send_message_draft")).length).toBe(1);
    // The edit's own version, not the one the card showed before the edit.
    expect((await writes(page, "send_message_draft"))[0]).toMatchObject({ id: "d1", version: 4, ticket: "sc-1234" });
  });

  test("what a failed check said sits on the card beside the buttons, and goes when the wording changes", async ({ page }) => {
    const c = card(page);
    await c.locator(".fd-dr-text").click();
    await page.keyboard.press("Control+End");
    await page.keyboard.type(" Thanks Lenar.");
    await expect(c.locator("[data-dr-check]")).toBeVisible({ timeout: 5000 });
    await page.evaluate(() => {
      const w = window as unknown as { __store: { variants: Array<{ check_note?: unknown }> }; __changed: () => void };
      w.__store.variants[0]!.check_note = { version: 4, note: "sc-1234 is the wrong ticket" };
      w.__changed();
    });
    await expect(c.locator(".fd-dr-checknote")).toHaveText("sc-1234 is the wrong ticket");
    await capture(c, "feed-d4-check-note-desktop");
    // A note about v4 is not about the wording of a version Joe picks instead.
    await c.locator(".fd-dr-vbtn").click();
    await c.locator(".fd-dr-vrow").nth(1).click();
    await expect(c.locator(".fd-dr-checknote")).toHaveCount(0);
  });
});

test.describe("Feed draft card ask again when the writing chat is not free", () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 860 });
  });

  test("a writing chat that is closed says so quietly and the ask lands in this chat", async ({ page }) => {
    await openChat(page, { ...LENAR, origin_session_id: "gone-chat" });
    const c = card(page);
    await c.locator(".fd-dr-text").click();
    await c.locator(".fd-dr-askbtn").click();
    await expect(c.locator("[data-dr-ask-hint]")).toContainText("is closed, so this goes to this chat");
    await capture(c, "feed-ask-again-closed-desktop");
    await c.locator("[data-dr-ask-send]").click();
    await expect.poll(async () => (await writes(page, "send_message")).length).toBe(1);
    expect((await writes(page, "send_message"))[0]!.sessionId).toBe(SESSION.session_id);
  });

  test("a busy writing chat says it is mid-turn", async ({ page }) => {
    const busy = sessionInstance({ busy: true });
    await openChat(page, LENAR, [busy]);
    const c = card(page);
    await c.locator(".fd-dr-text").click();
    await c.locator(".fd-dr-askbtn").click();
    await expect(c.locator("[data-dr-ask-hint]")).toContainText("mid-turn");
  });
});

// A draft with no ticket the daemon can post on: its closed card used to carry a Copy button under the clipped words, pressed
// by accident before the wording was read (Joe, 2026-12-18), and its Copy is the way out of the card.
const { target: _ticket, ...NO_TICKET } = LENAR.variants[0]!;
const TENA = { ...LENAR, variants: [{ ...NO_TICKET, recipient: "Tena Golem", person_name: "Tena Golem", platform: "Slack" }] };
const clipText = (page: Page): Promise<string> => page.evaluate(() => navigator.clipboard.readText());

test.describe("Feed draft card Copy on a desktop", () => {
  test.beforeEach(async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.setViewportSize({ width: 1280, height: 860 });
    await openChat(page, TENA as unknown as typeof LENAR);
  });

  test("the closed card has no Copy under its clipped words: it appears once the card is opened", async ({ page }) => {
    const c = card(page);
    await expect(c.locator(".fd-dr-text")).toBeVisible();
    await expect(c.locator("[data-act='fd-dr-copy']")).toHaveCount(0);
    await expect(c.locator(".fd-dr-acts")).toHaveCount(0);
    await capture(c, "feed-draft-copy-closed-desktop");
    await c.locator(".fd-dr-text").click();
    await expect(c.locator(".fd-dr-body")).toBeVisible();
    await expect(c.locator(".fd-dr-bar [data-act='fd-dr-copy']")).toBeVisible();
    await expect(c.locator(".fd-dr-foot [data-act='fd-dr-copy']")).toBeVisible();
    await capture(c, "feed-draft-copy-open-desktop");
  });

  test("copied, marked not sent, reworded, then Copy puts the NEW wording on the clipboard from the bar icon and from the Copy button", async ({ page }) => {
    const c = card(page);
    await c.locator(".fd-dr-text").click();
    await c.locator(".fd-dr-foot [data-act='fd-dr-copy']").click();
    await expect.poll(async () => (await writes(page, "set_draft_state")).map((a) => a.next)).toEqual(["copied"]);
    expect(await clipText(page)).toContain("out Thursday the 14th");
    await expect(c.locator(".fd-dr-sent")).toContainText("Sent");
    await c.locator(".fd-dr-undo").click();
    await expect.poll(async () => (await writes(page, "set_draft_state")).map((a) => a.next)).toEqual(["copied", "needs-you"]);
    await expect(c.locator(".fd-dr-sent")).toHaveCount(0);
    await expect(c.locator(".fd-dr-text, .fd-dr-body")).toHaveCount(1);
    await page.waitForTimeout(600);
    if (await c.locator(".fd-dr-text").count()) await c.locator(".fd-dr-text").click();
    const body = c.locator(".fd-dr-body");
    await expect(body).toBeVisible();
    await body.click();
    await page.keyboard.press("Control+End");
    await page.keyboard.type(" Reworded for Tena.");
    await page.evaluate(() => navigator.clipboard.writeText("old clipboard text"));

    await c.locator(".fd-dr-bar [data-act='fd-dr-copy']").click();
    await expect.poll(() => clipText(page)).toContain("Reworded for Tena.");
    // The copy marks the draft sent, so the card turns to its sent look; the way back gives the editor again.
    await expect(c.locator(".fd-dr-sent")).toContainText("Sent");
    await c.locator(".fd-dr-undo").click();
    await expect(c.locator(".fd-dr-sent")).toHaveCount(0);
    await expect(c.locator(".fd-dr-text, .fd-dr-body")).toHaveCount(1);
    await page.waitForTimeout(600);
    if (await c.locator(".fd-dr-text").count()) await c.locator(".fd-dr-text").click();
    await expect(c.locator(".fd-dr-body")).toBeVisible();
    await c.locator(".fd-dr-body").click();
    await page.keyboard.press("Control+End");
    await page.keyboard.type(" Second reword.");

    await page.evaluate(() => navigator.clipboard.writeText("old clipboard text"));
    await c.locator(".fd-dr-foot [data-act='fd-dr-copy']").click();
    await expect.poll(() => clipText(page)).toContain("Second reword.");
  });

  // Joe, 2026-12-18: after a reword the Copy press did nothing, silently. The press that takes the focus out of the
  // wording writes the edit, the store answers and the bar is redrawn under the finger: the button the press began on is
  // gone by the time it is released, so the browser sends no click at all.
  for (const where of ["bar", "foot"] as const) {
    test(`a ${where} Copy pressed straight after a reword still copies when the store's answer redraws the card between press and release`, async ({ page }) => {
      const c = card(page);
      await c.locator(".fd-dr-text").click();
      const body = c.locator(".fd-dr-body");
      await body.click();
      await page.keyboard.press("Control+End");
      await page.keyboard.type(" Reworded for Tena.");
      await page.evaluate(() => navigator.clipboard.writeText("old clipboard text"));
      const copy = c.locator(where === "bar" ? ".fd-dr-bar [data-act='fd-dr-copy']" : ".fd-dr-foot [data-act='fd-dr-copy']");
      const box = (await copy.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      // The focus left the wording, so the edit was written and the store's answer redrew the card: v4 is the new version.
      await expect.poll(async () => (await writes(page, "set_draft_body")).length).toBe(1);
      await expect(c.locator(".fd-dr-vbtn")).toContainText("v4");
      await page.waitForTimeout(150);
      await page.mouse.up();
      await expect.poll(() => clipText(page)).toContain("Reworded for Tena.");
    });
  }

  test("a clipboard that refuses both writes says so in a toast, and the draft is not marked sent", async ({ page }) => {
    const c = card(page);
    await c.locator(".fd-dr-text").click();
    await page.evaluate(() => {
      const refuse = (): Promise<void> => Promise.reject(new DOMException("Document is not focused.", "NotAllowedError"));
      navigator.clipboard.write = refuse;
      navigator.clipboard.writeText = refuse;
      document.execCommand = () => false;
    });
    await c.locator(".fd-dr-bar [data-act='fd-dr-copy']").click();
    await expect(page.locator("#toastStack .toast-msg")).toContainText("Could not copy");
    expect(await writes(page, "set_draft_state")).toHaveLength(0);
  });

  test("a clipboard that refuses the rich write but takes plain text still copies, with no toast", async ({ page }) => {
    const c = card(page);
    await c.locator(".fd-dr-text").click();
    await page.evaluate(() => { navigator.clipboard.write = () => Promise.reject(new DOMException("blocked", "NotAllowedError")); });
    await c.locator(".fd-dr-bar [data-act='fd-dr-copy']").click();
    await expect.poll(async () => (await writes(page, "set_draft_state")).map((a) => a.next)).toEqual(["copied"]);
    expect(await clipText(page)).toContain("out Thursday the 14th");
    await expect(page.locator("#toastStack .toast-msg")).toHaveCount(0);
  });
});

test.describe("Feed draft card on a phone", () => {
  test.use({ hasTouch: true, isMobile: true });
  test("it fits a phone: nothing runs off the side, buttons are a finger tall and Open fits the editor", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openChat(page);
    const c = card(page);
    const fits = async (): Promise<void> => {
      const box = (await c.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(390);
      expect(await c.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    };
    await fits();
    for (const b of await c.locator(".fd-dr-btn").all()) expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(31.5);
    await capture(c, "feed-r9-draft-closed-phone");
    await c.locator(".fd-dr-text").click();
    await expect(c.locator(".fd-dr-body")).toBeVisible();
    await fits();
    for (const b of await c.locator(".fd-dr-bar .fd-dr-ico, .fd-dr-fmt .fd-dr-ico").all()) expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(31.5);
    await c.locator(".fd-dr-vbtn").click();
    await expect(c.locator(".fd-dr-vlist")).toBeVisible();
    await animationsDone(c.locator(".fd-dr-vlist"));
    const list = (await c.locator(".fd-dr-vlist").boundingBox())!;
    expect(list.x).toBeGreaterThanOrEqual(0);
    expect(list.x + list.width).toBeLessThanOrEqual(390);
    await capture(page, "feed-r9-draft-versions-phone");
  });
});
test.describe("Feed draft card Copy on a phone", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  test("a draft with no ticket has no Copy on the closed card; a finger tap on the words opens it and Copy is there, finger tall", async ({ page }) => {
    await openChat(page, TENA as unknown as typeof LENAR);
    const c = card(page);
    await expect(c.locator(".fd-dr-text")).toBeVisible();
    await expect(c.locator("[data-act='fd-dr-copy'], .fd-dr-acts")).toHaveCount(0);
    await capture(c, "feed-draft-copy-closed-phone");
    await c.locator(".fd-dr-text").tap();
    await expect(c.locator(".fd-dr-body")).toBeVisible();
    for (const where of [".fd-dr-bar", ".fd-dr-foot"]) {
      const copy = c.locator(`${where} [data-act='fd-dr-copy']`);
      await expect(copy).toBeVisible();
      expect((await copy.boundingBox())!.height).toBeGreaterThanOrEqual(31.5);
    }
    await capture(c, "feed-draft-copy-open-phone");
  });
});

test.describe("Feed draft card Send and Check on a phone", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  test("after an edit the bottom row fits a phone: Send, its caret and Check are finger tall, and the menu stays on screen", async ({ page }) => {
    await openChat(page);
    const c = card(page);
    await c.locator(".fd-dr-text").tap();
    await expect(c.locator(".fd-dr-body")).toBeVisible();
    await c.locator(".fd-dr-body").evaluate((el) => {
      el.focus();
      document.execCommand("insertText", false, " Thanks Lenar.");
    });
    await expect(c.locator("[data-dr-check]")).toBeVisible({ timeout: 5000 });
    for (const b of await c.locator(".fd-dr-foot .fd-dr-btn").all()) expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(31.5);
    const box = (await c.boundingBox())!;
    const check = (await c.locator("[data-dr-check]").boundingBox())!;
    expect(check.x + check.width).toBeLessThanOrEqual(box.x + box.width);
    expect(await c.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await c.locator("[data-dr-sendmenu]").tap();
    await expect(c.locator(".fd-dr-sendlist")).toBeVisible();
    await animationsDone(c.locator(".fd-dr-sendlist"));
    const list = (await c.locator(".fd-dr-sendlist").boundingBox())!;
    expect(list.x).toBeGreaterThanOrEqual(0);
    expect(list.x + list.width).toBeLessThanOrEqual(390);
    for (const r of await c.locator(".fd-dr-sendlist .fd-dr-vrow").all()) expect((await r.boundingBox())!.height).toBeGreaterThanOrEqual(39.5);
    await capture(page, "feed-d4-send-menu-phone");
  });
});
test.describe("Feed draft card ask again on a phone", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  const MAIN = sessionInstance({ session_id: "main", name: "Conductor", pid: 201, cwd: "C:/Projects/conductor", project_id: "p-cc" });

  test("a finger opens the note box from the bar and sends it; every control is finger-sized and the card fits", async ({ page }) => {
    const bodies: string[] = [];
    page.on("request", (r) => { if (r.method() === "POST") bodies.push(r.postData() ?? ""); });
    const draft = { ...LENAR, origin_session_id: "main" };
    // The phone's send is a REST post, not an rpc: the daemon takes it.
    await page.route("**/api/sessions/*/send", (route) => route.fulfill({ status: 200, json: { ok: true } }));
    await mountViewPhone(page, {
      view: "sessions",
      invoke: {
        ...SESSIONS_BASE_INVOKE,
        list_instances: [MAIN], get_active_sessions: [MAIN],
        list_subchats_on: ["main"], list_session_characters: {}, get_project_icon: null, get_project_tech: null,
        answers_state: { read: {}, threads: {}, questions: [], dismissed: {}, restored: {} },
        load_history_page: { events: HISTORY, oldest_seq: 0, newest_seq: HISTORY.length, has_more: false },
        list_message_drafts: { drafts: [draft] },
        set_draft_body: null, set_draft_version: null, set_draft_state: null, send_message: null,
      },
    });
    await selectChat(page, "main");
    await page.locator("#session-pane .session-composer").waitFor();
    const c = card(page);
    await expect(c).toHaveCount(1);
    await c.locator(".fd-dr-text").tap();
    const ask = c.locator(".fd-dr-askbtn");
    await expect(ask).toBeVisible();
    // On a phone the button is the icon alone, a finger tall, and the bar still holds on one line.
    await expect(c.locator(".fd-dr-asklbl")).toBeHidden();
    expect((await ask.boundingBox())!.height).toBeGreaterThanOrEqual(31.5);
    expect((await ask.boundingBox())!.width).toBeGreaterThanOrEqual(31.5);
    await capture(c, "feed-ask-again-idle-phone");
    // One row: version and Ask again, then Copy, Mark sent and Archive as finger-sized icons, in that order, inside the box.
    const box = async (sel: string) => (await c.locator(sel).boundingBox())!;
    const [chip, askB, copy, sent, arch, boxed] = [await box(".fd-dr-vbtn"), await box(".fd-dr-askbtn"), await box(".fd-dr-bar [data-act='fd-dr-copy']"), await box(".fd-dr-bar [data-act='fd-dr-sent']"), await box("[data-act='fd-dr-archive']"), await box(".fd-dr-box")];
    for (const b of [askB, copy, sent, arch]) expect(Math.abs(chip.y + chip.height / 2 - (b.y + b.height / 2))).toBeLessThan(3);
    for (const b of [copy, sent, arch]) {
      expect(b.width).toBeGreaterThanOrEqual(31.5);
      expect(b.height).toBeGreaterThanOrEqual(31.5);
    }
    expect(askB.x).toBeGreaterThan(chip.x + chip.width - 1);
    expect(copy.x).toBeGreaterThan(askB.x + askB.width);
    expect(sent.x).toBeGreaterThan(copy.x + copy.width - 1);
    expect(arch.x).toBeGreaterThan(sent.x + sent.width - 1);
    expect(arch.x + arch.width).toBeLessThanOrEqual(boxed.x + boxed.width);
    await ask.tap();
    const field = c.locator("[data-dr-ask-field]");
    await expect(field).toBeVisible();
    await animationsDone(c.locator(".fd-dr-ask"));
    expect((await field.boundingBox())!.height).toBeGreaterThanOrEqual(31.5);
    await field.fill("make it shorter");
    const fits = (await c.boundingBox())!;
    expect(fits.x).toBeGreaterThanOrEqual(0);
    expect(fits.x + fits.width).toBeLessThanOrEqual(390);
    expect(await c.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await capture(page.locator("#session-pane"), "feed-ask-again-open-phone");
    const go = c.locator("[data-dr-ask-send]");
    expect((await go.boundingBox())!.height).toBeGreaterThanOrEqual(31.5);
    await go.tap();
    await expect.poll(() => bodies.some((b) => b.includes("make it shorter") && b.includes("write_draft"))).toBe(true);
    await expect(c.locator(".fd-dr-ask")).toHaveAttribute("inert", "");
  });
});
test.describe("Feed draft card Send on a phone", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  const MAIN = sessionInstance({ session_id: "main", name: "Conductor", pid: 201, cwd: "C:/Projects/conductor", project_id: "p-cc" });

  test("a finger presses Send, sees Undo with the seconds left on a finger-sized button that fits the card, and the hold posts once", async ({ page }) => {
    const draft = { ...LENAR, origin_session_id: "main" };
    const posts: Array<{ method: string; params: Record<string, unknown> }> = [];
    page.on("request", (r) => {
      if (r.method() === "POST" && r.url().endsWith("/api/rpc")) posts.push(r.postDataJSON() as { method: string; params: Record<string, unknown> });
    });
    await mountViewPhone(page, {
      view: "sessions",
      invoke: {
        ...SESSIONS_BASE_INVOKE,
        list_instances: [MAIN], get_active_sessions: [MAIN],
        list_subchats_on: ["main"], list_session_characters: {}, get_project_icon: null, get_project_tech: null,
        answers_state: { read: {}, threads: {}, questions: [], dismissed: {}, restored: {} },
        load_history_page: { events: HISTORY, oldest_seq: 0, newest_seq: HISTORY.length, has_more: false },
        list_message_drafts: { drafts: [draft] },
        set_draft_body: null, set_draft_version: null, set_draft_state: null, send_message: null,
        send_message_draft: { ok: true, sent: true },
      },
    });
    await selectChat(page, "main");
    await page.locator("#session-pane .session-composer").waitFor();
    const c = card(page);
    await expect(c).toHaveCount(1);
    const btn = c.locator(".fd-dr-btn");
    await expect(btn).toHaveText("Send");
    expect((await btn.boundingBox())!.height).toBeGreaterThanOrEqual(31.5);
    await capture(c, "feed-send-closed-phone");
    await page.clock.install();
    await btn.tap();
    await expect(btn).toContainText("Undo");
    await expect(btn).toContainText("Sending in 30 s");
    const fits = async (): Promise<void> => {
      const box = (await c.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(390);
      expect(await c.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      const b = (await btn.boundingBox())!;
      expect(b.x + b.width).toBeLessThanOrEqual(box.x + box.width);
      expect(b.height).toBeGreaterThanOrEqual(31.5);
    };
    await fits();
    await capture(c, "feed-send-hold-phone");
    await page.clock.runFor(30_500);
    // The phone reaches the daemon over the rpc route, not the desktop's invoke bridge.
    await expect.poll(() => posts.filter((p) => p.method === "send_message_draft").length).toBe(1);
    expect(posts.find((p) => p.method === "send_message_draft")!.params).toMatchObject({ session_id: "main", id: "d1", recipient: "Lenar Rakhmatulin", version: 3, ticket: "sc-1234", client_msg_id: expect.stringMatching(/^[A-Za-z0-9_-]{1,64}$/) });
  });
});
// Reviewed 2026-12-12 (topic cards round 10, Drafts panel removed): the contract this spec asserts still holds.
// Reviewed 2026-12-12 (topic cards round 12, tiny yes/no): the contract this spec asserts still holds.
// Reviewed for round 14 (visual slot on the Feed card): the contract here still holds, run green 2026-12-13.

// Reviewed 2026-12-14 (round 15 deleted the Recap: Try again, the recap kind and the recap RPCs are gone; legacy cards still draw): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-14 (round 13 reminders): the contract still holds; run green with the reminder card added.
// Reviewed for the brain cards (tiny choices): the contract here still holds, run 2026-12-15.
// Re-run unchanged after the Feed and dashboard model were split into sibling files (pc-1983).

// Reviewed 2026-12-15 (Feed swipe: one action per side, the card over a static row; the tray lost its More button): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-15 (Feed swipe review fixes: a press mid-slide, dead menu press-toggle removed): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-15: Feed gate without a timer, History pages of ten; this spec ran green or is red on HEAD.
// Reviewed 2026-12-15 (ask-again review fixes: per-card box id, send errors, focus after send): the contract this spec asserts still holds.

// Feed card now has Reply and Close buttons and day-header Clear (2026-12-15): this spec's contract still holds, run green.
// Reviewed 2026-12-16 (History: smaller type per line, the filter moved to the Feed header's right end): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-16 (Feed contract round 5: a seen quiet card leaves for History at the day change, a shipped release card): the contract this spec asserts still holds, run green.

// Reviewed 2026-12-17 (the tiny yes/no card lost its inline reply field, Reply plus the bottom box answers it; chat-dashboard.ts and feed-card.ts gained an answer callback): the contract this spec asserts still holds, run after it.

// Reviewed 2026-12-18 (draft card D4: the opened card's bottom row, Send split with a caret menu, Check, send after a check): new cases added above, run after it.
// Reviewed when a draft card gained its Draft and Note tabs (docs/design/feed-draft-one-card-tabs/): the contract asserted here still holds.
// Reviewed 2026-12-21 (a report that lists a move for Joe is an amber only-you card, plainOf keeps a section label's colon, a page thumbnail fixture): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-21 (Feed kind icons: a card's mark carries a rich tip, a finish that only lists work left is a History note, Stop showing cards like this in the card menu): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-25 (never-blank loading states: Feed skeleton while loading, boot splash): 510/510 passed against the change.
// Reviewed 2026-12-26 (the Feed's Context fold reads a /compact as one quiet line with its hand-over behind a click and drops command stdout lines; contextLineOf added beside normalizeUserMessageText): the contract this spec asserts still holds, run green (auq-reply-slide's phone-page test is red on HEAD too).
// Reviewed 2026-12-26 (Jarvis home R5b: project faces on the Jarvis chat's Feed cards, a four-card Feed skeleton, Jarvis's own message box text): passes unchanged.
// Reviewed 2026-12-28 (going into a project from Jarvis, its Open, menu, phone line or Feed face, shows its dashboard page instead of one of its chats): nothing this spec asserts changed.
// Reviewed 2026-12-30 (the Jarvis Feed's question cards carry their options as answer buttons, askPickHtml and TinySource.answerPick): what this spec asserts is unchanged, run after the change (jarvis-screen's desktop Feed-order case is red on pristine HEAD too).
// Reviewed 2026-12-31 (another project's permission and secret cards on the Jarvis Feed answer in place: AskPick kind permission or secret, a masked secret field, feed-yesno.css strip rules): what this spec asserts is unchanged, run after the change; failures that remain here (feed-blockers:288, feed-faces phone :208) reproduce on pristine HEAD.
