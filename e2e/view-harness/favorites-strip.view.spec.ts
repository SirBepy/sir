// Reviewed 2027-01-01 (old Dashboard screen, Skills list, token tracker UI and Usage card chart button removed; router default is Chats, harness default route is a blank view): what this spec asserts is unchanged, run after it and passing except the cases red on untouched HEAD (feed-blockers, chat-dashboard, feed-rodge, continue-plan doors).
// Reviewed 2026-12-29 (Ctrl+N has no default keys, Ctrl+O opens the project's main chat): this spec presses neither key nor reads either binding, so what it asserts is unchanged (fixtures reviewed, not run: another chat held the Playwright lock).
// Reviewed 2026-12-11 (the phone's bottom bar is one global navigation bar on the top-level screens only, and the phone has no burger menu): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-08 (chats by project: the shutdown pill splits into two buttons, the phone header gains a list button, the sidebar announces each render): nothing this spec asserts changed, run after it and passing.
// Reviewed 2026-12-08: boot.ts only added the when-done cards wiring; nothing asserted here changes.
// Reviewed 2026-12-08 (a repo group's face is its home repo's icon, the stack icon without one): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-07 (the phone's Hidden chats and New chat stand under the stack behind a divider, and the bottom bar is navigation): nothing this spec asserts changed, run after it and passing.
// Reviewed 2026-12-05 (every put-away asks first, and the phone can reopen a put-away main chat): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-01 (repo groups in the Ctrl+N picker): this spec has no repo group, so rows, slots and the shortcut path are unchanged; re-ran, still passes.
// Reviewed 2026-11-13 (chat view toggle): shortcuts.ts gains an unbound toggle-chat-view def (palette row "Toggle Dashboard / Messages", desktop-only, registered in sessions-dom-wiring.ts) and chat-defaults saves the Chat view through chat-view-pref's saveChatView; nothing this spec asserts changed, and it passes.
// Reviewed 2026-11-10 (question-card-ask): the Ask panel and its strip/dial entries are gone, a question card's Ask (shown only in Dashboard view) minimizes the card and opens a thread in the Answers card, and the thread classes moved from ask-* to ax-*; nothing this spec asserts changed, and it passes.
// Reviewed 2026-11-09: sessions-dom-wiring.ts only wires the three-dots button when it exists (phone only now); this spec drives the Ctrl-held hints and passed.
// Reviewed 2026-11-08: sessions-dom-wiring.ts routes the desktop three-dots button to the command palette; the Ctrl+Shift favourites strip this spec drives is unchanged and it passed.
// Reviewed 2026-11-08: shortcuts.ts gained the command-palette def (Ctrl+Shift+P) and hasHandler/fire; the Ctrl+Shift hold hint this spec drives is unchanged and it passed.
// Reviewed 2026-10-27 (shortcuts.ts sets an Alt-held model hint on keydown): this spec drives the Ctrl/Ctrl+Shift hints only and passed after the change, so its contract is unaffected.
// Reviewed 2026-10-25 (desktop split): sessions-dom-wiring.ts only had wirePreviewPanel's doc comment reworded for the desktop split; nothing this spec drives changed.
// Reviewed 2026-10-25 (project dashboard moved into new-chat drafts and a page opened from the chat header's project name; the Projects tab, Projects page and project page are gone): this spec drives none of those surfaces and passed after the change, so its contract is unaffected.
// Reviewed 2026-10-22: sessions-dom-wiring.ts passes the FAB a Code-mode opener; this spec asserts the favorites strip only, so its contract is unaffected.
// Reviewed 2026-12-28 (Ctrl+N and the project page's "+ New main chat" open a main chat of the project's own, a draft flagged newMainChat that never routes to Jarvis): nothing this spec asserts changed; run after the change and it passes.
import { test, expect, type Page } from "@playwright/test";
import { mountView, SESSIONS_BASE_INVOKE, sessionInstance, capture, openChat } from "./harness";

// Holding Ctrl+Shift in a chat shows the favourite project slots (Joe, 2026-10-05), floating just above the composer
// box with no hold delay (Joe, 2026-10-07), and on screens with no composer.
// The hold timing and strip markup are unit-tested in
// tests/modifier-hint.test.mjs and tests/favorites-strip.test.mjs; this covers
// what only a browser can: real key events reaching the body-level strip
// through the booted app, on a live chat and with no chat selected.
//
// asserts: src/shared/boot.ts, src/shared/shortcuts.ts, src/shared/modifier-hint.ts, src/views/sessions/sessions-dom-wiring.ts, src/views/sessions/favorites-strip.ts, src/views/sessions/project-favorites.ts
// (ctrl+w's label/description changed in shortcuts.ts for todo-driven close-chat confirm work; unrelated to the favourites strip this spec covers)
// Reviewed 2026-10-25: shortcuts.ts gained range helpers (setRangeFromCombo etc.) for the Settings > Shortcuts page; the default ctrl+shift+1-9 bindings this spec covers are unchanged.
// (new-chat's suppressInInput flipped to false so Ctrl+N fires from inside an
// input/textarea too; unrelated to the Ctrl+Shift favourites strip this spec covers)
// (close-chat row-removal fix touched wireDocumentListeners's cc:session-closed
// handler only - unrelated to the Ctrl+Shift favourites strip this spec covers)

const FAVORITES_KEY = "claude_companion_project_favorites";

function proj(name: string, emoji: string) {
  return {
    id: name, path: `C:/Projects/${name}`, name, parent_segment: null,
    avatar: { kind: "emoji", value: emoji }, tokens_7d: 0, live: 0,
    any_automated: false, last_active_at: null,
    path_exists: true, worktrees: [], last_worktree_path: null, last_start_folder_rel: null,
  };
}

const PROJECTS = [proj("zng-app", "⚡"), proj("countoff", "⏱️"), proj("fibo", "🌀")];
const STRIP = "body > .favorites-strip";

async function mountChat(page: Page, favorites: (string | null)[]): Promise<void> {
  await page.addInitScript(([k, v]) => localStorage.setItem(k, JSON.stringify(v)), [FAVORITES_KEY, favorites] as const);
  const instance = sessionInstance();
  await mountView(page, {
    view: "sessions",
    invoke: {
      ...SESSIONS_BASE_INVOKE,
      list_project_groups: PROJECTS,
      list_instances: [instance],
      get_active_sessions: [instance],
      load_history_page: { events: [], oldest_seq: 0, newest_seq: 0, has_more: false },
    },
  });
  await openChat(page, "s1");
  await page.locator("#session-pane .session-composer").waitFor();
}

const SEEDED = ["C:/Projects/zng-app", null, "C:/Projects/countoff", "C:/Projects/fibo", null, null, null, null, null];

test("a still Ctrl+Shift hold shows the favourites in the composer", async ({ page }) => {
  await page.setViewportSize({ width: 1359, height: 900 });
  await mountChat(page, SEEDED);
  const shellHeight = (await page.locator("#session-pane .composer-shell").boundingBox())!.height;

  await page.keyboard.down("Control");
  await page.keyboard.down("Shift");

  const strip = page.locator(STRIP);
  await expect(strip).toBeVisible();
  const tiles = strip.locator(".pp-fav-slot");
  await expect(tiles).toHaveCount(9);
  await expect(tiles.nth(0).locator(".favorites-strip-name")).toHaveText("zng-app");
  await expect(tiles.nth(1)).toHaveClass(/is-empty/);

  // Floats above the composer box at its width, and never pushes it: the
  // shell keeps the height it had before the strip opened.
  const shell = page.locator("#session-pane .composer-shell");
  const stripBox = (await strip.boundingBox())!;
  const shellBox = (await shell.boundingBox())!;
  expect(stripBox.y + stripBox.height).toBeLessThanOrEqual(shellBox.y + 1);
  expect(Math.abs(stripBox.width - shellBox.width)).toBeLessThan(3);
  expect(shellBox.height).toBeCloseTo(shellHeight, 0);
  await page.waitForTimeout(400);
  await capture(page.locator("#session-pane"), "favorites-strip-held");

  await page.keyboard.up("Shift");
  await expect(page.locator(STRIP)).toHaveCount(0);
  await page.keyboard.up("Control");
});

test("Ctrl+Shift+Arrow word selection never shows the strip", async ({ page }) => {
  await mountChat(page, SEEDED);
  await page.locator("#session-pane .session-composer .composer-textarea").fill("one two three");
  await page.keyboard.down("Control");
  await page.keyboard.down("Shift");
  await page.keyboard.press("ArrowLeft");
  await page.waitForTimeout(700);
  await expect(page.locator(STRIP)).toHaveCount(0);
  await page.keyboard.up("Shift");
  await page.keyboard.up("Control");
});

test("the strip shows with no chat selected, where there is no composer to sit above", async ({ page }) => {
  await page.addInitScript(([k, v]) => localStorage.setItem(k, JSON.stringify(v)), [FAVORITES_KEY, SEEDED] as const);
  await mountView(page, {
    view: "sessions",
    invoke: { ...SESSIONS_BASE_INVOKE, list_project_groups: PROJECTS, list_instances: [], get_active_sessions: [] },
  });
  await expect(page.locator("#session-pane .composer-shell")).toHaveCount(0);
  await page.keyboard.down("Control");
  await page.keyboard.down("Shift");
  await expect(page.locator(STRIP)).toBeVisible();
  await expect(page.locator(`${STRIP} .pp-fav-slot`)).toHaveCount(9);
  await page.keyboard.up("Shift");
  await page.keyboard.up("Control");
});

test("no favourites set means no strip at all", async ({ page }) => {
  await mountChat(page, [null, null, null, null, null, null, null, null, null]);
  await page.keyboard.down("Control");
  await page.keyboard.down("Shift");
  await page.waitForTimeout(700);
  await expect(page.locator(STRIP)).toHaveCount(0);
  await page.keyboard.up("Shift");
  await page.keyboard.up("Control");
});

// Rechecked after the phone bar Chats button closed a stack with no fold (pc-1949).

// Reviewed 2026-12-12 (chats-by-project header button removed): nothing this spec asserts changed, and it passes.

// Reviewed 2026-12-15 (sub hover card gains job type and model words, Feed sub icons hover too): what this spec asserts is unchanged, run after it and passing.

// Reviewed 2026-12-16 (pc-2007 round 4: the recorder is a screen of the app, the voice change hook fans out to every listener): nothing this spec asserts changed, run after it and passing.
// Checked after the mode popup, the Mode shortcut and Settings > Modes landed: this spec's contract still holds.
// Checked against boot.ts when the mode popup's command opened on a phone: nothing asserted here changed.
// Reviewed 2026-12-27 for round R3b (one back arrow a level up, Jarvis's header reads Jarvis alone, header and chips on the grid's edge): passes unchanged.
// Reviewed 2026-12-27 (Jarvis home R4: the desktop has no top bar, the rail is Jarvis / Schedule / Settings with the when-done countdown at its foot, the phone bar is recorder / Jarvis / Settings and stands over Jarvis, go-home opens Jarvis): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-30 (openChatById switches in place on Chats, a new-chat draft's header leads with the arrow to Jarvis, the phone's back leaves a project page and a draft): nothing this spec asserts changed; run after the change and it passes (changelog-assets was not run: it rewrites its pictures).
// Reviewed 2026-12-31 (pc-2125: the chat menu has no Pin to sidemenu, Instance.pinned_to_sidebar and the Ctrl-hold numbers hint are gone): what this spec asserts is unchanged, run after the change and passing (or red on pristine HEAD too).
// Reviewed 2026-12-31 (the characters feature is gone: no character pick, portrait or sounds item, Characters page or phone sounds toggle): what this spec asserts is unchanged, run after the change and passing (or red on pristine HEAD too).
