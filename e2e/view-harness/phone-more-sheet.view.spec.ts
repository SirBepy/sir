// Reviewed 2027-01-01 (Joe's own todos panel, its dashboard card and its tool are removed): what this spec asserts is unchanged, run after it and passing except "the sheet fits the chat", whose sub chat now also gets a History tile (red on HEAD, the sub dashboard commit e842d53c8).
// Reviewed 2026-12-26 (no small icon on an avatar corner: the header, head and sub-row badges are gone, and an unnamed chat's header is its project alone): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-11 (the phone's bottom bar is one global navigation bar on the top-level screens only, and the phone has no burger menu): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-08 (chats by project: the shutdown pill splits into two buttons, the phone header gains a list button, the sidebar announces each render): nothing this spec asserts changed, run after it and passing.
// Reviewed 2026-12-08 (a group's chat head has no corner badge): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-08 (a repo group's face is its home repo's icon, the stack icon without one): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-08 (wide previews fit a phone, and the message box's "+" is a bottom sheet there): nothing this spec asserts changed, and it passes.
// asserts: src/views/sessions/more-sheet/more-sheet.ts, src/views/sessions/more-sheet/more-sheet.css, src/views/sessions/more-sheet/sheet-shell.ts, src/views/sessions/more-sheet/sheet-drag.ts, src/views/sessions/more-sheet/sheet-chips.ts, src/views/sessions/more-sheet/sheet-rows.ts, src/views/sessions/more-sheet/composer-pull.ts, src/shared/phone-nav.ts, src/shared/phone-nav.css, src/views/sessions/sessions-dom-wiring.ts
import { test, expect, type Page } from "@playwright/test";
import { capture, mountViewPhone, SESSIONS_BASE_INVOKE, sessionInstance, openChat, chatsLoaded } from "./harness";

// The phone's chat controls: the ⋮ in the header and a swipe up from the message
// box open one bottom sheet, and the places stand in a bottom bar while no chat is open.

const LONG_MODEL = "some-vendor/extremely-long-model-name-preview-2026-12";

const chat = (id: string, name: string, pid: number, model = "claude-opus-5-5") =>
  sessionInstance({ session_id: id, name, pid, model, cwd: "C:/Projects/conductor", project_id: "p-cc", account_id: "acc-1" });

const invoke = (model?: string) => {
  const sessions = [chat("a", "Fix the footer", 101, model), chat("b", "Bravo", 102)];
  return {
    ...SESSIONS_BASE_INVOKE,
    list_instances: sessions, get_active_sessions: sessions,
    get_project_icon: null,
    get_project_tech: null,
    list_accounts: [
      { id: "acc-1", label: "personal", icon: "user", colour: "#8b5cf6", kind: "subscription" },
      { id: "acc-2", label: "work", icon: "briefcase", colour: "#f59e0b", kind: "subscription" },
    ],
    get_git_info: { branch: "master", repo: "conductor", ahead: 3, behind: 0, sha: "abc1234", insertions: null, deletions: null },
    context_status: { pct_used: 34, occupancy: 68000, window: 200000, window_known: true },
  };
};

test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 800 } });

async function open(page: Page, model?: string): Promise<void> {
  await mountViewPhone(page, { view: "sessions", invoke: invoke(model) });
  await openChat(page, "a");
  await page.locator("#session-pane .session-composer textarea").waitFor();
}

const sheet = (page: Page) => page.locator(".msheet");
const opened = (page: Page) => page.locator('.msheet[data-state="open"]');
const chip = (page: Page, key: string) => page.locator(`.msheet-chip[data-chip="${key}"]`);
/** The sheet's spring has come to rest. */
const rested = (page: Page) => expect.poll(() => page.locator(".msheet").evaluate((el) => (el as HTMLElement).style.getPropertyValue("--msheet-at"))).toBe("1");
const boxes = (page: Page) => page.locator(".msheet-chip").evaluateAll((els) => els.map((el) => {
  const r = el.getBoundingClientRect();
  return { y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
}));

async function openSheet(page: Page): Promise<void> {
  await page.locator("#viewMoreBtn").tap();
  await expect(opened(page)).toBeVisible();
  await rested(page);
}

/** A finger on the message box going through `dys` (pixels from where it landed), lifting at the last. */
async function swipeFromBox(page: Page, dys: number[], midway?: () => Promise<void>): Promise<void> {
  const box = (await page.locator("#session-pane .session-composer textarea").boundingBox())!;
  const x = Math.round(box.x + box.width / 2);
  const y = Math.round(box.y + box.height / 2);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  let from = 0;
  for (const to of dys) {
    for (let i = 1; i <= 8; i++) {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: Math.round(y + from + ((to - from) * i) / 8) }] });
      await page.waitForTimeout(16);
    }
    from = to;
    await midway?.();
    midway = undefined;
  }
  // A finger that rests before lifting carries no flick.
  await page.waitForTimeout(120);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y + from }] });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

test.describe("view-harness / the phone's chat sheet", () => {
  test("the menu opens a sheet with the chips in one line, thumb-sized rows and the panel tiles", async ({ page }) => {
    await open(page);
    await expect(page.locator(".fab-dial-fab")).toHaveCount(0);
    await openSheet(page);
    await expect(page.locator(".msheet-chip")).toHaveCount(4);
    await expect(chip(page, "model")).toContainText("Opus 5.5");
    await expect(chip(page, "git")).toHaveText("↑3");
    await expect(chip(page, "context")).toHaveText("34%");
    await expect(chip(page, "account")).toHaveText("");
    expect(new Set((await boxes(page)).map((b) => b.y)).size).toBe(1);
    const rows = await page.locator('[data-rows="main"] .msheet-row').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height));
    expect(Math.min(...rows)).toBeGreaterThanOrEqual(48);
    await expect(page.locator(".msheet-tile")).toHaveText(["Preview", "Todos"]); // Todos is the project's list; a draft is a Feed card, with no tile
    // One size for every tile.
    const sizes = await page.locator(".msheet-tile").evaluateAll((els) => els.map((el) => {
      const r = el.getBoundingClientRect();
      return [Math.round(r.width), Math.round(r.height)];
    }));
    expect(new Set(sizes.map((s) => s.join("x"))).size).toBe(1);
    await capture(page, "phone-sheet");

    await chip(page, "git").tap();
    const branch = page.locator(".msheet-branch-popover");
    await expect(branch).toContainText("master");
    await expect(branch).toContainText("3 commits not pushed");
    await capture(page, "phone-sheet-branch");
    await chip(page, "git").tap();
    await expect(branch).toHaveCount(0);

    await chip(page, "model").tap();
    const both = page.locator(".sb-model-effort-popover");
    await expect(both).toBeInViewport();
    await expect(both.locator("input[type=range]")).toHaveCount(0);
    // Two rows of buttons, every one the same height.
    const heights = await both.locator(".sb-me-seg").evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().height)));
    expect(heights.length).toBeGreaterThan(5);
    expect(new Set(heights).size).toBe(1);
    // A popup in the middle of the screen over a dimmed backdrop, not pinned to the chip.
    await page.waitForTimeout(350);
    const at = (await both.boundingBox())!;
    const view = page.viewportSize()!;
    expect(Math.abs(at.x + at.width / 2 - view.width / 2)).toBeLessThan(2);
    expect(Math.abs(at.y + at.height / 2 - view.height / 2)).toBeLessThan(2);
    await expect(page.locator(".sb-popover-scrim")).toBeVisible();
    await capture(page, "phone-sheet-model");
    await page.keyboard.press("Escape");
    await expect(both).toHaveCount(0);
    await expect(page.locator(".sb-popover-scrim")).toHaveCount(0);
    await expect(opened(page)).toBeVisible();

    await page.locator('[data-row="more"]').tap();
    await expect(page.locator('[data-rows="more"] [data-row="code"]')).toBeInViewport();
    await page.waitForTimeout(350);
    await capture(page, "phone-sheet-more");
  });

  test("the Todos tile carries the open todo count, none at zero, capped at 99+", async ({ page }) => {
    await open(page);
    await openSheet(page);
    await expect(page.locator(".msheet-tile-count")).toHaveCount(0);
    const before = (await page.locator('.msheet-tile[data-tile="backlog"]').boundingBox())!;
    for (const [n, text] of [[7, "7"], [120, "99+"]] as const) {
      const other = await page.context().newPage();
      await mountViewPhone(other, { view: "sessions", invoke: { ...invoke(), count_ai_todos: n } });
      await openChat(other, "a");
      await other.locator("#session-pane .session-composer textarea").waitFor();
      await openSheet(other);
      const tile = other.locator('.msheet-tile[data-tile="backlog"]');
      await expect(tile.locator(".msheet-tile-count")).toHaveText(text);
      // The badge adds no size: the tile is where it was with no count.
      const after = (await tile.boundingBox())!;
      expect([Math.round(after.width), Math.round(after.height)]).toEqual([Math.round(before.width), Math.round(before.height)]);
      await capture(other, `phone-sheet-todo-count-${n}`);
    }
  });

  test("the chips keep their size whatever the model is called", async ({ page }) => {
    await open(page);
    await openSheet(page);
    await expect(page.locator(".msheet-chip")).toHaveCount(4);
    const short = await boxes(page);
    // A page of its own, so the first one's open sheet does not stand over this header.
    const other = await page.context().newPage();
    await open(other, LONG_MODEL);
    await openSheet(other);
    await expect(chip(other, "model")).toContainText("some-vendor");
    await expect(other.locator(".msheet-chip")).toHaveCount(4);
    expect(await boxes(other)).toEqual(short);
    await capture(other, "phone-sheet-long-model");
  });

  test("a swipe up from the message box pulls the sheet, and dragging back down cancels", async ({ page }) => {
    await open(page);
    const progress = () => page.locator(".msheet").evaluate((el) => Number((el as HTMLElement).style.getPropertyValue("--msheet-at")));
    await swipeFromBox(page, [-120, 0], async () => {
      // Under the finger, part of the way up.
      expect(await progress()).toBeGreaterThan(0.1);
      expect(await progress()).toBeLessThan(0.9);
      await capture(page, "phone-sheet-pulling");
    });
    await expect(sheet(page)).toHaveCount(0);

    await swipeFromBox(page, [-380]);
    await expect(opened(page)).toBeVisible();
    await rested(page);
  });

  test("Settings sits in the sheet and opens the Settings screen, which leads back; no bar stands", async ({ page }) => {
    await mountViewPhone(page, { view: "sessions", invoke: invoke() });
    await chatsLoaded(page);
    // Settings left the bar for ⋮ and the recorder's place is off (Joe 2026-12-28): Jarvis alone is no bar.
    await expect(page.locator("#phone-nav")).toBeHidden();
    await expect(page.locator("body")).toHaveAttribute("data-phone-nav", "off");
    await openChat(page, "a");
    await page.locator("#session-pane .session-composer textarea").waitFor();
    await openSheet(page);
    const row = page.locator('.msheet-row[data-row="settings"]');
    await expect(row).toBeVisible();
    await expect(row.locator(".msheet-row-label")).toHaveText("Settings");
    await capture(page, "phone-sheet-settings");
    await row.tap();
    await expect(page.locator(".view-settings")).toBeVisible();
    await expect(sheet(page)).toHaveCount(0);
    await expect(page.locator("#phone-nav")).toBeHidden();
    // With no bar, the Settings screen's own header is the way back.
    await page.locator('.view-settings .back-to-settings[data-back-to="sessions"]').tap();
    await expect(page.locator(".view-sessions")).toBeVisible();
  });

  test("the sheet fits the chat: a main chat, its sub and Jarvis each carry their own rows and tiles", async ({ page }) => {
    const at = { cwd: "C:/Projects/conductor", project_id: "p-cc", account_id: "acc-1" };
    const kinds = [
      sessionInstance({ session_id: "main", name: "Conductor", pid: 201, ...at }),
      sessionInstance({ session_id: "sub-1", name: "Footer sub", pid: 202, subchat_of: "main", ...at }),
      sessionInstance({ session_id: "jarvis", name: "Jarvis", pid: 900, cwd: "C:/data/jarvis-home", project_id: "p-jv", jarvis: true }),
    ];
    const withKinds = { ...invoke(), list_instances: kinds, get_active_sessions: kinds, list_subchats_on: ["main"] };
    const want = {
      // A main chat bound to its project says Put away; the harness binds none, so either word.
      main: { rows: ["Hide chat", "Project dashboard", "More", /^(Put away|Close session)$/, "Settings"], tiles: ["preview", "history", "backlog"] },
      "sub-1": { rows: ["Hide chat", "Project dashboard", "More", "Close session", "Settings"], tiles: ["preview", "history", "backlog"] },
      jarvis: { rows: ["More", "Settings"], tiles: ["preview", "history"] },
    } as const;
    for (const [id, { rows, tiles }] of Object.entries(want)) {
      const p = await page.context().newPage();
      await mountViewPhone(p, { view: "sessions", invoke: withKinds });
      await openChat(p, id);
      await p.locator("#session-pane .session-composer").waitFor();
      await openSheet(p);
      await expect(p.locator('[data-rows="main"] .msheet-row-label')).toHaveText([...rows]);
      await expect.poll(() => p.locator(".msheet-tile").evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.tile))).toEqual([...tiles]);
      await capture(p, `phone-sheet-kind-${id}`);
      // Jarvis's More page carries only what acts on Jarvis itself (pc-2096): no Code, Move or Dismiss.
      if (id === "jarvis") {
        await p.locator('[data-row="more"]').tap();
        await expect(p.locator('[data-rows="more"] .msheet-row-label')).toHaveText(["Auto-accept"]);
      }
      await p.close();
    }
  });
});

// Rechecked after the phone bar Chats button closed a stack with no fold (pc-1949).

// Reviewed 2026-12-11 (shared reduced-motion helper, dead .mp-lvl i rule): nothing this spec asserts changed, and it passes.

// Reviewed 2026-12-12 (chats-by-project header button removed): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-12 (topic cards round 10, Drafts panel removed): the contract this spec asserts still holds.

// Reviewed 2026-12-14 (a question for the open chat folds the phone's fanned stack): nothing this spec asserts changed, run after it and passing.
// pc-2007 round 2: reviewed, the phone's bar screens now stay mounted (router slots); this spec's contract holds.

// Reviewed 2026-12-16 (pc-2007 round 4: the recorder is a screen of the app, the voice change hook fans out to every listener): nothing this spec asserts changed, run after it and passing.

// pc-2007 P6: re-checked against the bar-screen slide transition (router.ts, phone-nav.css); contract unchanged.
// Reviewed 2026-12-27 for round R3b (one back arrow a level up, Jarvis's header reads Jarvis alone, header and chips on the grid's edge): passes unchanged.
// Reviewed 2027-01-01 (e842d53c8: a sub has the same chat sheet as every dashboard chat, so its tiles now include History): the sub-1 tiles in the kinds test say so.
// Reviewed 2026-12-30 (openChatById switches in place on Chats, a new-chat draft's header leads with the arrow to Jarvis, the phone's back leaves a project page and a draft): nothing this spec asserts changed; run after the change and it passes (changelog-assets was not run: it rewrites its pictures).
