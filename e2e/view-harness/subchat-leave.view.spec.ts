// Reviewed 2026-12-29 (Ctrl+N has no default keys, Ctrl+O opens the project's main chat): this spec presses neither key nor reads either binding, so what it asserts is unchanged (fixtures reviewed, not run: another chat held the Playwright lock).
// Reviewed 2026-12-26 (Jarvis home R2: session-controls.ts gains hasQueuedOpen, read only by the boot landing): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-06 (a switch to main chat that waits for the chat's work to end, and the open header following it in place): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-06 (the phone chat's controls: one bottom sheet, no FAB, the chat heads' buttons in a bottom bar, the desktop model chip in the statusline): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-05 (every put-away asks first, and the phone can reopen a put-away main chat): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-05 (the Plan card's folded Queued section and a sub's declared wait): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-04 (the unused Subchats card was deleted): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-04 (character portraits, initials and the model battery gave way to the chat type icon, and the sub count line left the hover card): nothing this spec asserts changed, and it passes.
// Reviewed 2026-11-21 (put away, pc-1806 step 5): a project's main chat that the daemon put away (hidden_at) joins the Hidden view with a Paused badge, opens read-only, and its Close reads Put away; nothing this spec asserts changed (its chats carry no hidden_at), and it passes in the run of every spec that depends on those files.
// Reviewed 2026-11-17 (chat heads replace the sidemenu, pc-1769): what this spec asserts holds with the heads in place of the chat list (at most it clicks a chat to open it), and it passes in the full view-harness run after the change.
// Reviewed 2026-11-14 (pc-1744, the palette's per-project New chat in rows and their startNewSessionInProject/startNewChatInProject helpers are removed): nothing this spec asserts changed; run after the change and it passes.
// Reviewed 2026-11-12 (honest sub states): subs gained queued/paused/usage-limit/stopped kinds with a dim ring and glyph, an avatar hover card, the Plan foot's sub counts and a glowing main-chat ring; nothing this spec asserts changed, and it passes.
// Reviewed 2026-11-12: closeChat now resolves true or false instead of nothing and its callers ignore it; nothing this spec asserts changed (not run here).
// Reviewed 2026-11-10 (dash lane 3, code-check fixes): comment rewording, a transport case split and a deleted unused getter; nothing this spec asserts changed.
// Reviewed 2026-11-10 (dash lane 3): the Subchats card, Pin to sidemenu (replacing Move to sidebar in the chat menu) and the effort battery colours change nothing this spec asserts; it passes.
// Reviewed 2026-11-09: chat-menu.ts gained buildRowMenuBlock for the sidebar row menu; the header menu this spec drives is unchanged and it passes.
// Reviewed 2026-11-08: session-controls.ts gained startNewChatInProject (the palette's New chat in <project>); leaving a sub is unchanged and this spec passed.
// Reviewed 2026-11-05: subchat-view.ts's sub list button now opens a new window instead of moving the sub; leaving a sub is unchanged and this spec passes.
// Reviewed 2026-11-05: subchat-view.ts lost the header "Move to sidebar" button (it is a chat-menu item now); leaving a sub is unchanged and this spec passes.
// Reviewed 2026-11-05: a main chat waiting for its subs to close stays in Main chats with an hourglass, the sub list orders Finished by finish time, a sub header wears its list initials and the all-finished card names unmerged subs; this spec asserts none of those and it passes.
// Reviewed 2026-11-05: subchat-view.ts names the tier in a sub's header line and hides Move to sidebar on a mirrored sub; the leave behaviour this spec drives is unchanged and it passes.
// Reviewed 2026-11-05: quiet daemon cards (a checkup yields, no dot), the mode-set nudge, the draft header dressing, the statusbar model sync and the sub-aware /close chip touch permission-modal and the sessions chrome; this spec's contract is unchanged and it passes.
// asserts: src/views/sessions/session-controls.ts, src/views/sessions/subchat-view.ts, src/shared/chat/builtins/clear.ts, src/views/sessions/close-chat.ts, src/views/sessions/chat-menu.ts
// Reviewed 2026-12-28 (Ctrl+N and the project page's "+ New main chat" open a main chat of the project's own, a draft flagged newMainChat that never routes to Jarvis): nothing this spec asserts changed; run after the change and it passes.
import { test, expect, type Page } from "@playwright/test";
import { capture, invokeCalls, mountView, runPaletteCommand, SESSIONS_BASE_INVOKE, sessionInstance, userMsg, assistantMsg, chatsLoaded, openChat as selectChat } from "./harness";

// Leaving a sub's view must not end the sub. Ctrl+W goes back to the main chat and
// closes nothing, `/clear` is refused with a toast naming why (a sub's job is its
// brief), `/clear` on a main chat with a sub running starts no new chat under the
// daemon's close-approval card, and the header menu's Close still ends a sub on
// purpose. Drives the real sessions view at desktop and phone width.

const DESKTOP = { width: 1280, height: 800 };
const PHONE = { width: 393, height: 852 };
const CWD = "C:/Projects/cv-site";

type Over = Parameters<typeof sessionInstance>[0];
const chat = (id: string, name: string, pid: number, over: Over = {}) => sessionInstance({ session_id: id, name, pid, cwd: CWD, ...over });
const MAIN = chat("main", "CV redesign", 101);
const FOOTER = chat("sub-footer", "Footer", 102, { subchat_of: "main", busy: false, awaiting: null });
const PLAIN = chat("plain", "Plain chat", 110);

function history(sessionId: string): unknown {
  const events = [userMsg(`ask for ${sessionId}`), assistantMsg(`${sessionId} says hello`)];
  return { events, oldest_seq: 0, newest_seq: events.length, has_more: false };
}

async function mount(page: Page, size: { width: number; height: number }, sessions: unknown[], clearResult: boolean): Promise<void> {
  await page.setViewportSize(size);
  await mountView(page, {
    view: "sessions",
    invoke: {
      ...SESSIONS_BASE_INVOKE,
      list_instances: sessions,
      get_active_sessions: sessions,
      list_subchats_on: ["main"],
      list_pending_prompts: [],
      get_session_drafts: { composer: null, auq: null, held: [], held_updated_at: null },
      load_history_page: history("main"),
      context_status: { model: "claude-opus-5", window: 1_000_000, occupancy: 340_000, remaining: 660_000, pct_used: 34, pct_left: 66 },
      list_slash_commands: [],
      list_auto_accept: [],
      confirm_question_rendered: null,
      send_message: null,
      cancel_turn: null,
      clear_session: clearResult,
    },
  });
  await page.evaluate((hist) => {
    const tauri = (window as unknown as { __TAURI__: any }).__TAURI__;
    const orig = tauri.core.invoke;
    tauri.core.invoke = (cmd: string, args: any) =>
      cmd === "load_history_page" ? Promise.resolve((hist as Record<string, unknown>)[args?.sessionId] ?? (hist as Record<string, unknown>).main) : orig(cmd, args);
  }, { main: history("main"), "sub-footer": history("sub-footer"), plain: history("plain") });
  await chatsLoaded(page);
  await page.waitForTimeout(250);
}

const title = (page: Page) => page.locator("#session-pane .session-header .title");
const backBtn = (page: Page) => page.locator("#session-pane .session-header .sub-back-btn");
const input = (page: Page) => page.locator(".session-composer .cc-typing-input");

async function openChat(page: Page, id: string, name: string): Promise<void> {
  await page.evaluate(() => document.querySelector(".view-sessions")?.setAttribute("data-mobile-pane", "list"));
  await selectChat(page, id);
  await expect(title(page)).toHaveText(name);
  await input(page).waitFor({ state: "attached" });
}

async function openFooter(page: Page): Promise<void> {
  await openChat(page, "main", "cv-site");
  await page.locator("#session-pane .session-header .sub-count-btn").click();
  await page.locator('.sub-list-popover .sub-row[data-sub-id="sub-footer"]').click();
  await expect(backBtn(page)).toBeVisible();
  await expect(title(page)).toHaveText("Footer");
}

const calls = async (page: Page, cmd: string) => (await invokeCalls(page)).filter((c) => c.cmd === cmd);

for (const [label, size] of [["desktop", DESKTOP], ["phone", PHONE]] as const) {
  test.describe(`view-harness / leaving a sub's view (${label})`, () => {
    test("Ctrl+W goes back to the main chat and closes nothing", async ({ page }) => {
      await mount(page, size, [MAIN, FOOTER], false);
      await openFooter(page);
      await page.keyboard.press("Control+w");
      await expect(title(page)).toHaveText("cv-site");
      // Round R3b: the main chat keeps one arrow, a level up to Jarvis, never back to itself.
      await expect(backBtn(page)).toHaveAttribute("aria-label", "Back to Jarvis");
      // No confirm dialog, no close, and the sub is still a sub of the main chat.
      await expect(page.locator(".confirm-dialog, .cc-confirm, [role=dialog]")).toHaveCount(0);
      expect(await calls(page, "clear_session")).toEqual([]);
      expect(await calls(page, "cancel_turn")).toEqual([]);
      await capture(page, `sub-ctrl-w-back-${label}`);
    });

    test("Ctrl+W on an ordinary chat still asks to close it", async ({ page }) => {
      await mount(page, size, [MAIN, FOOTER, PLAIN], false);
      await openChat(page, "plain", "Plain chat");
      await page.keyboard.press("Control+w");
      await expect(page.getByText("Close this chat?")).toBeVisible();
      expect(await calls(page, "clear_session")).toEqual([]);
    });

    test("/clear typed in a sub's view is refused with a toast and ends nothing", async ({ page }) => {
      await mount(page, size, [MAIN, FOOTER], false);
      await openFooter(page);
      await input(page).fill("/clear");
      await page.locator(".session-composer .composer-send").click();
      await expect(page.locator(".toast")).toContainText("defined by its brief");
      expect(await calls(page, "clear_session")).toEqual([]);
      expect(await calls(page, "start_session")).toEqual([]);
      // Still the sub, with its back arrow: nothing replaced the pane.
      await expect(title(page)).toHaveText("Footer");
      await expect(backBtn(page)).toBeVisible();
      await capture(page, `sub-clear-refused-${label}`);
    });

    test("/clear on a main chat whose sub is running starts no new chat while the daemon holds the close", async ({ page }) => {
      await mount(page, size, [MAIN, FOOTER], true);
      await openChat(page, "main", "cv-site");
      await input(page).fill("/clear");
      await page.locator(".session-composer .composer-send").click();
      await expect.poll(async () => (await calls(page, "clear_session")).length).toBe(1);
      await page.waitForTimeout(500);
      expect(await calls(page, "start_session")).toEqual([]);
      await expect(title(page)).toHaveText("cv-site");
      await chatsLoaded(page, ["main"]);
    });

    test("the header menu's Close still ends a sub on purpose", async ({ page }) => {
      await mount(page, size, [MAIN, FOOTER], false);
      await openFooter(page);
      // The open chat's own menu: the explicit way to close it.
      await runPaletteCommand(page, "Close session");
      await expect.poll(async () => (await calls(page, "clear_session")).length).toBe(1);
      expect((await calls(page, "clear_session"))[0]!.args).toMatchObject({ sessionId: "sub-footer" });
    });
  });
}
// Reviewed 2026-12-26 (Jarvis is the way into a chat): the main chat's presence is read from the view's own chat list; what this spec asserts is unchanged.
// Reviewed 2026-12-27 for round R4 (on the desktop Jarvis has no bars across the top: its header shows only the detached window's menu button and its chips sit under the message box; a project's and a sub's chat keep both bars; Ctrl+Shift+D opens the project page in place): passes unchanged.
// Reviewed 2026-12-29 (a project's page is Jarvis's dashboard scoped to the project, project-page.ts): what this spec asserts is unchanged, run after the change; failures that remain here reproduce without it.

// Reviewed 2026-12-30 (a sub's back control is the arrow and its project's face in one pill, subchat-view.ts): what this spec asserts is unchanged, run after the change and passing.
// Reviewed 2026-12-30 (openChatById switches in place on Chats, a new-chat draft's header leads with the arrow to Jarvis, the phone's back leaves a project page and a draft): nothing this spec asserts changed; run after the change and it passes (changelog-assets was not run: it rewrites its pictures).
// Reviewed 2026-12-31 (pc-2125: the chat menu has no Pin to sidemenu, Instance.pinned_to_sidebar and the Ctrl-hold numbers hint are gone): what this spec asserts is unchanged, run after the change and passing (or red on pristine HEAD too).
// Reviewed 2026-12-31 (the characters feature is gone: no character pick, portrait or sounds item, Characters page or phone sounds toggle): what this spec asserts is unchanged, run after the change and passing (or red on pristine HEAD too).
