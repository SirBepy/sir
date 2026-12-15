// asserts: src/views/sessions/chat-dashboard/feed-draft-card.ts, src/views/sessions/chat-dashboard/feed-draft-card.css, src/views/sessions/chat-dashboard/feed-draft-html.ts, src/shared/chat/dashboard/draft-card-model.ts, src/views/sessions/chat-dashboard/feed-card.ts, src/views/sessions/chat-dashboard/feed-html.ts
import { test, expect, type Page } from "@playwright/test";
import { animationsDone, capture, installFeedMarks, invokeCalls, mountView, SESSIONS_BASE_INVOKE, sessionInstance } from "./harness";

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
        return Promise.resolve(null);
      }
      if (cmd === "set_draft_version") { orig(cmd, args); v.current = a.n ?? v.current; changed(); return Promise.resolve(null); }
      if (cmd === "set_draft_state") {
        orig(cmd, args);
        store.state = a.next ?? store.state;
        store.updated_at = "2026-12-12T16:40:00Z";
        changed();
        return Promise.resolve(null);
      }
      return orig(cmd, args);
    };
  }, draft);
}

async function openChat(page: Page): Promise<void> {
  await mountView(page, { view: "sessions", chatView: "dashboard", invoke: INVOKE });
  await installFeedMarks(page);
  await statefulStore(page, LENAR);
  await page.locator(`#sessions-list li[data-session-id="${SESSION.session_id}"]`).click();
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

  test("closed it names who it is for, reads in three lines and offers Copy, Mark sent and Open", async ({ page }) => {
    const c = card(page);
    await expect(c).toHaveCount(1);
    await expect(c.locator(".fd-dr-for")).toContainText("For Lenar Rakhmatulin, Shortcut");
    await expect(c.locator(".fd-dr-ver")).toContainText("3");
    await expect(c.locator(".fd-dr-text")).toContainText("Fixed in v0.2.150, out Thursday the 14th.");
    await expect(c.locator(".fd-dr-text")).toHaveCSS("-webkit-line-clamp", "3");
    await expect(c.locator(".fd-dr-btn")).toHaveText(["Copy", "Mark sent", "Open to edit"]);
    // There is no Drafts panel to open any more, so the closed card carries no button into one.
    await expect(c.locator(".fd-open-drafts")).toHaveCount(0);
    await capture(c, "feed-r9-draft-closed-desktop");
  });

  test("Open turns the wording into an editor in place, typing is written once and the version list holds every version", async ({ page }) => {
    const c = card(page);
    await c.locator("[data-act='fd-dr-open']").click();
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
    await c.locator("[data-act='fd-dr-open']").click();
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
    await c.locator("[data-act='fd-dr-open']").click();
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
    await c.locator("[data-act='fd-dr-sent']").hover();
    await c.locator("[data-act='fd-dr-sent']").click();
    await expect.poll(async () => (await writes(page, "set_draft_state")).map((a) => a.next)).toEqual(["copied"]);
    // Held under the pointer it stays one beat with its sent look: the time and the undo, one quiet line, no buttons.
    await expect(c.locator(".fd-dr-sent")).toContainText("Sent");
    await expect(c.locator(".fd-dr-acts")).toHaveCount(0);
    await expect(c.locator(".fd-dr-undo")).toHaveAttribute("aria-label", "Not sent after all");
    await capture(c, "feed-r9-draft-sent-desktop");
    await c.locator(".fd-dr-undo").click();
    await expect.poll(async () => (await writes(page, "set_draft_state")).map((a) => a.next)).toEqual(["copied", "needs-you"]);
    await expect(c.locator(".fd-dr-acts")).toHaveCount(1);
    await expect(c.locator(".fd-dr-sent")).toHaveCount(0);
    await pointerOff(page);
    await expect(card(page)).toHaveCount(1);
  });

  test("a sent draft leaves the list for History, which keeps its copied reason", async ({ page }) => {
    await card(page).locator("[data-act='fd-dr-sent']").click();
    await pointerOff(page);
    await expect(card(page)).toHaveCount(0);
    await feed(page).locator('.fd-tab[data-tab="history"]').click();
    await expect(feed(page).locator(".fd-hl[data-topic-kind='draft'] .fd-hl-t")).toHaveText("Fix shipped");
  });

  test("the opened bar has no way into a panel: every control on it does something here", async ({ page }) => {
    const c = card(page);
    await c.locator("[data-act='fd-dr-open']").click();
    await expect(c.locator(".fd-dr-bar")).toBeVisible();
    await expect(c.locator("[data-act='fd-drafts']")).toHaveCount(0);
    const acts = await c.locator(".fd-dr-bar [data-act]").evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.act));
    // The bar's controls: the version picker, Copy, Mark sent and Archive. Nothing named for a panel.
    for (const act of acts) expect(act).toMatch(/^fd-dr-/);
  });
});

test.describe("Feed draft card on a phone", () => {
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
    await expect(c.locator(".fd-dr-long")).toBeHidden();
    for (const b of await c.locator(".fd-dr-btn").all()) expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(31.5);
    await capture(c, "feed-r9-draft-closed-phone");
    await c.locator("[data-act='fd-dr-open']").click();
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
// Reviewed 2026-12-12 (topic cards round 10, Drafts panel removed): the contract this spec asserts still holds.
// Reviewed 2026-12-12 (topic cards round 12, tiny yes/no): the contract this spec asserts still holds.
// Reviewed for round 14 (visual slot on the Feed card): the contract here still holds, run green 2026-12-13.

// Reviewed 2026-12-14 (round 15 deleted the Recap: Try again, the recap kind and the recap RPCs are gone; legacy cards still draw): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-14 (round 13 reminders): the contract still holds; run green with the reminder card added.
// Reviewed for the brain cards (tiny choices): the contract here still holds, run 2026-12-15.
// Re-run unchanged after the Feed and dashboard model were split into sibling files (pc-1983).
<<<<<<< HEAD

// Reviewed 2026-12-15 (Feed swipe: one action per side, the card over a static row; the tray lost its More button): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-15 (Feed swipe review fixes: a press mid-slide, dead menu press-toggle removed): the contract this spec asserts still holds, run green.
=======
// Reviewed 2026-12-15: Feed gate without a timer, History pages of ten; this spec ran green or is red on HEAD.
>>>>>>> 9ffa3693c (FIX: the Feed never draws a cleared card on a project switch (no 1.5 s timer reveal; a chat seen before draws from its remembered marks; the phone's Needs you number waits for the marks) and History loads ten lines at a time as the list is scrolled (tests: chat-dashboard-feed-card.test.mjs, chat-dashboard-feed-history.test.mjs, chat-dashboard-phone.test.mjs, view spec chat-dashboard-feed-switch.view.spec.ts))
