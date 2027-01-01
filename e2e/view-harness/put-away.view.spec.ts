// Reviewed 2026-12-28 (a project's draft goes to Jarvis, tagged with the project, while a Jarvis runs): these specs run with no Jarvis chat, so what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-11 (the phone's bottom bar is one global navigation bar on the top-level screens only, and the phone has no burger menu): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-08 (a repo group's face is its home repo's icon, the stack icon without one): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-06 (a chat waiting to become a main chat reads as one at once): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-05 (pc-1929, plain-chat look and the Detailed / Normal view): run in the full view-harness after the change and passes.
// Reviewed 2026-12-05 (the Plan card's folded Queued section and a sub's declared wait): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-04 (the chat card's Chat view holds its chat's live feed with the pane, pages its own pictures, and is skipped by the dashboard's row passes): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-04 (the unused Subchats card was deleted): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-04 (the open header's type icon follows a rename, and Change character no longer redraws the chat list): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-04 (character portraits, initials and the model battery gave way to the chat type icon, and the sub count line left the hover card): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-04: a card header's asker is now the chat name alone, with the chat card on hover (from-hover.ts); nothing this spec asserts changed, and it passes (run of every dependent spec).
// Reviewed 2026-12-04 (Turn into main chat): chat-menu-items.ts offers it where no main chat covers the project and keeps Use subchats only on a main chat; nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-04 (phone reads for the dashboard: background re-reads and new phone transport rows): nothing asserted here changed, run after it and passing.
// Reviewed 2026-12-03 (one unanswered send per chat on the phone, src/shared/send-lane.ts): only the phone transport's sends enter that lane; nothing asserted here changed, run after it and passing.
// Reviewed 2026-12-03 (shared message field: every box is one component, Send only sends, attachments sit inside the field): run after the change and it passes.
// Reviewed 2026-12-02 (one shared scrollbar, src/styles/scrollbar.css, replaces the per-surface scrollbar rules): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-02 (opened sub tabs): the composer's idle placeholder is now "Type a message"; the cases here pass unchanged.
// Reviewed 2026-12-02: a question card that arrives while Joe is typing mounts as its bar (startMinimized) and opens on send, after 10 s of quiet or on a click, and the desktop card covers the composer again; nothing this spec asserts changed, and it passes (run of every dependent spec).
// Reviewed 2026-11-25 (model and effort are words, not battery glyphs; the desktop chat header is one line with one text chip): nothing this spec asserts changed, and it passes in the full view-suite run.
// Reviewed 2026-11-24: a chat open surfaces a parked question after the transcript mounts on the desktop and before it on the phone; nothing this spec asserts changed, and it passes (run of every dependent spec).
// Reviewed 2026-11-23 (the No project dashboard door lists every main chat there, put-away ones too, and the Open main chat button passes its element on): a project's single door is unchanged and passes.
// Reviewed 2026-11-23 (No project main chats each stand alone): only a draft in the No project (vault) folder and its own main chats changed (covered in scratch-main-chat.view.spec.ts); nothing this spec asserts changed, and it passes.
// Reviewed 2026-11-22 (Turn into a project, pc-1806 step 8): chat-menu-items.ts gained one menu item, shown only for a No project chat; nothing this spec asserts changed, and it passes in the run of every spec that depends on that file.
// Reviewed 2026-11-21 (the closed toggle's number no longer counts hidden chats, put-away ones included): the waiting-card case asserts that now.
// asserts: src/views/sessions/put-away.ts, src/views/sessions/close-chat.ts, src/views/sessions/chat-menu.ts, src/views/sessions/chat-menu-items.ts, src/views/sessions/chat-menu-ctx.ts, src/views/sessions/sidebar-ctx-menu.ts, src/views/sessions/sidebar-hover-card.ts, src/views/sessions/active-session.ts, src/views/sessions/active-session-composer.ts, src/views/sessions/subchat-view.ts, src/views/sessions/project-main-chats.ts, src/views/sessions/sessions.css, src/views/command-palette/sources.ts, src/shared/chat/composer.ts
// Reviewed 2026-12-28 (Ctrl+N and the project page's "+ New main chat" open a main chat of the project's own, a draft flagged newMainChat that never routes to Jarvis): nothing this spec asserts changed; run after the change and it passes.
import { test, expect, type Page } from "@playwright/test";
import { capture, invokeCalls, mountView, mountViewPhone, SESSIONS_BASE_INVOKE, sessionInstance, chatsLoaded, openChat } from "./harness";

// Put away (pc-1806 step 5): closing a project's main chat puts it away. It opens read-only without
// waking anything, and its Close reads "Put away" in the menu and on Ctrl+W. Drives the real
// sessions view at desktop and phone width. History never lists it (an open row): daemon test
// `a_put_away_main_chat_is_never_a_past_chat` in ipc/chat/history_list.rs.

const DESKTOP = { width: 1280, height: 800 };
const PHONE = { width: 393, height: 852 };
const CWD = "C:/Projects/cv-site";
const AWAY = "2026-11-21T10:00:00Z";

type Over = Parameters<typeof sessionInstance>[0];
const chat = (id: string, name: string, pid: number, over: Over = {}) =>
  sessionInstance({ session_id: id, name, pid, cwd: CWD, ...over });
const sub = (id: string, name: string, pid: number, over: Over = {}) =>
  chat(id, name, pid, { subchat_of: "main", busy: false, awaiting: null, ...over });

const PROJECTS = [{ id: "p1", path: CWD, name: "cv-site", main_chat_id: "main" }];
const OTHER = sessionInstance({ session_id: "plain", name: "Plain chat", pid: 110, cwd: "C:/Projects/other", project_id: "p2" });
const MAIN = chat("main", "CV redesign", 101);
const AWAY_MAIN = chat("main", "CV redesign", 101, { hidden_at: AWAY, frozen: true });
// The pause froze the subs that had work left; a finished one stays finished.
const SUBS = [
  sub("sub-footer", "Footer", 102, { frozen: true }),
  sub("sub-contact", "Contact", 103, { frozen: true }),
  sub("sub-done", "Header", 104, { subchat_finished: true, awaiting: "done" }),
];

function invokeFor(sessions: unknown[]) {
  return {
    ...SESSIONS_BASE_INVOKE,
    list_projects: PROJECTS,
    list_instances: sessions,
    get_active_sessions: sessions,
    list_subchats_on: ["main"],
    get_session_drafts: { composer: null, auq: null, held: [], held_updated_at: null },
    load_history_page: { events: [], oldest_seq: 0, newest_seq: 0, has_more: false },
    context_status: { model: "claude-opus-5", window: 1_000_000, occupancy: 340_000, remaining: 660_000, pct_used: 34, pct_left: 66 },
    list_slash_commands: [],
    list_auto_accept: [],
    confirm_question_rendered: null,
    clear_session: true,
    cancel_turn: null,
    send_message: null,
    unfreeze_session: null,
  };
}

async function mount(page: Page, phone: boolean, size: { width: number; height: number }, sessions: unknown[]): Promise<void> {
  await page.setViewportSize(size);
  await (phone ? mountViewPhone : mountView)(page, { view: "sessions", invoke: invokeFor(sessions) });
  await chatsLoaded(page);
  // The pointers and the mode flags hydrate after boot and redraw the list.
  await page.waitForTimeout(300);
}

// A right-click on the open chat's header avatar (it carries data-chat-menu-id; a main chat's title is hidden) opens that chat's menu.
async function openMenuOf(page: Page, id: string): Promise<void> {
  await openChat(page, id);
  const face = page.locator("#session-pane .session-header .session-header-avatar-wrap");
  await expect(face).toHaveAttribute("data-chat-menu-id", id);
  await face.click({ button: "right" });
}
const title = (page: Page) => page.locator("#session-pane .session-header .title");
const calls = async (page: Page, cmd: string) => (await invokeCalls(page)).filter((c) => c.cmd === cmd);

for (const [label, size, phone] of [["desktop", DESKTOP, false], ["phone", PHONE, true]] as const) {
  test.describe(`view-harness / put away (${label})`, () => {
    test("opening it is read-only: a banner says why, the composer is off, and nothing wakes it", async ({ page }) => {
      const rpcMethods: string[] = [];
      page.on("request", (r) => {
        if (r.url().endsWith("/api/rpc")) rpcMethods.push((r.postDataJSON() as { method: string }).method);
      });
      await mount(page, phone, size, [AWAY_MAIN, ...SUBS, OTHER]);
      await openChat(page, "main");
      await expect(title(page)).toHaveText("cv-site");
      const banner = page.locator("#session-pane .readonly-banner.put-away-banner");
      await expect(banner).toBeVisible();
      await expect(banner).toContainText("Put away, 2 subs paused");
      await expect(banner).toContainText("Read-only");
      // The one button is the way back (Reopen, pc-1806 step 6), on the PC and the phone.
      await expect(banner.locator("button")).toHaveText(["Reopen"]);
      await expect(page.locator(".session-composer .composer-textarea")).toBeDisabled();
      await expect(page.locator(".session-composer .composer-textarea")).toHaveAttribute("placeholder", /Put away/);
      await expect(page.locator(".session-composer .composer-send")).toBeDisabled();
      await page.waitForTimeout(400);
      // The phone has no Tauri mock to read calls from: its daemon calls are the /api/rpc requests.
      const sent = phone ? rpcMethods : (await invokeCalls(page)).map((c) => c.cmd);
      expect(sent).not.toContain("unfreeze_session");
      expect(sent).not.toContain("send_message");
      await page.waitForTimeout(500);
      await capture(page, `put-away-read-only-${label}`);
    });
  });
}

test.describe("view-harness / put away (desktop only: menu and keys)", () => {
  test("a project's main chat has a Put away menu item, and clicking it asks the daemon to close it", async ({ page }) => {
    await mount(page, false, DESKTOP, [MAIN, ...SUBS, OTHER]);
    await openMenuOf(page, "main");
    const menu = page.locator(".session-ctx-menu");
    await expect(menu).toBeVisible();
    await expect(menu.locator(".smore-item")).toHaveText(["Copy PID", "Hide chat", "Put away"]);
    await expect(menu.locator(".smore-danger")).toHaveCount(0);
    await capture(page, "put-away-menu");
    await menu.locator(".smore-item", { hasText: "Put away" }).click();
    await expect(page.locator(".app-confirm-title")).toHaveText("Put away cv-site's main chat?");
    expect(await calls(page, "clear_session")).toEqual([]);
    await page.locator(".app-confirm-ok").click();
    await expect.poll(async () => (await calls(page, "clear_session")).length).toBe(1);
    expect((await calls(page, "clear_session"))[0]!.args).toEqual({ sessionId: "main", via: "row menu" });
    // The daemon held it (true): no cancel, and the chat is not reported closed.
    expect(await calls(page, "cancel_turn")).toEqual([]);
    await expect(page.locator(".toast")).toContainText("away");
  });

  test("any other chat still says Close session", async ({ page }) => {
    await mount(page, false, DESKTOP, [MAIN, OTHER]);
    await openMenuOf(page, "plain");
    await expect(page.locator(".session-ctx-menu .smore-item")).toHaveText(["Copy PID", "Hide chat", "Close session"]);
  });

  test("an already put-away chat's menu has no close item and its Hide is off", async ({ page }) => {
    await mount(page, false, DESKTOP, [AWAY_MAIN, ...SUBS, OTHER]);
    await openMenuOf(page, "main");
    const items = page.locator(".session-ctx-menu .smore-item");
    await expect(items).toHaveText(["Copy PID", "Hide chat"]);
    await expect(items.nth(1)).toHaveClass(/is-disabled/);
  });

  test("Ctrl+W on the main chat asks before putting it away, title over the sentence, the safe button focused", async ({ page }) => {
    await mount(page, false, DESKTOP, [MAIN, ...SUBS, OTHER]);
    await openChat(page, "main");
    await expect(title(page)).toHaveText("cv-site");
    await page.locator("body").click({ position: { x: 2, y: 2 } });
    await page.keyboard.press("Control+w");
    const question = page.locator(".app-confirm-title");
    const sentence = page.locator(".app-confirm-text");
    await expect(question).toHaveText("Put away cv-site's main chat?");
    // The finished sub is not paused, so two of the three are counted.
    await expect(sentence).toHaveText("The chat leaves your list and its 2 subs are paused. Nothing is deleted.");
    await expect(page.locator(".app-confirm-cancel")).toBeFocused();
    await page.waitForTimeout(500);
    const above = (await question.boundingBox())!;
    const below = (await sentence.boundingBox())!;
    expect(below.y).toBeGreaterThanOrEqual(above.y + above.height - 1);
    expect(Math.abs(below.x - above.x)).toBeLessThan(2);
    await capture(page, "put-away-confirm");
    await page.locator(".app-confirm-cancel").click();
    await expect(page.locator(".app-confirm-overlay")).toHaveCount(0);
    expect(await calls(page, "clear_session")).toEqual([]);
    expect(await calls(page, "cancel_turn")).toEqual([]);
  });

  test("Ctrl+W on any other chat is still the plain Close prompt", async ({ page }) => {
    await mount(page, false, DESKTOP, [MAIN, OTHER]);
    await openChat(page, "plain");
    await expect(title(page)).toHaveText("Plain chat");
    await page.locator("body").click({ position: { x: 2, y: 2 } });
    await page.keyboard.press("Control+w");
    await expect(page.getByText("Close this chat?")).toBeVisible();
    await expect(page.locator(".app-confirm-ok")).toHaveText("Close");
  });
});

test.describe("view-harness / put away (phone: close wording)", () => {
  test("a main chat's header menu says Put away on the phone too", async ({ page }) => {
    await mount(page, true, PHONE, [MAIN, ...SUBS, OTHER]);
    await openChat(page, "main");
    await expect(title(page)).toHaveText("cv-site");
    await page.locator("#viewMoreBtn").click();
    const sheet = page.locator('.msheet[data-state="open"]');
    await expect(sheet.locator(".msheet-row", { hasText: "Put away" })).toBeVisible();
    await expect(sheet.locator(".msheet-row", { hasText: "Close session" })).toHaveCount(0);
    await page.waitForTimeout(500);
    await capture(page, "put-away-phone-menu");
    await sheet.locator(".msheet-row", { hasText: "Put away" }).click();
    await expect(page.locator(".app-confirm-title")).toHaveText("Put away cv-site's main chat?");
    await page.waitForTimeout(500);
    await capture(page, "put-away-phone-confirm");
  });
});

// Reviewed 2026-12-14 (a question for the open chat folds the phone's fanned stack): nothing this spec asserts changed, run after it and passing.

// Reviewed 2026-12-15 (sub hover card gains job type and model words, Feed sub icons hover too): what this spec asserts is unchanged, run after it and passing.
// Checked against the reconnecting-marker slot added to the chat view (2026-12-16): contract unchanged.
// Rechecked 2026-12-17: touch sizing now needs (pointer: coarse) too, and this spec's contract still holds.
// S1f: re-checked, a Google (Harness) account changes none of this spec's contract.
// Reviewed 2026-12-21 (G7: a Google account gets tray dials, dashboard cards, phone header dials and a Settings line beside Claude's): nothing this spec asserts changed, run after it and passing.
// Reviewed 2026-12-23 (Google provider mark on the model chip and phone header, provider-marked slash rows): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-25 (an open sub's own held auto-flush asks the PC what it already sent before sending; held queues are saved across a daemon restart): nothing this spec asserts changed.
// Reviewed 2026-12-26 (pc-1988: the held list keeps the page's order over a re-push, and its busy check reads the chat the pane was mounted for, not the selection): nothing this spec asserts changed, run after it and passing.
// Reviewed 2026-12-26 (pc-1986: mountStatusbar moved, unchanged, into active-session-statusbar.ts; this spec's contract is unchanged and it passes).
// Reviewed 2026-12-26 (Jarvis home R5b: project faces on the Jarvis chat's Feed cards, a four-card Feed skeleton, Jarvis's own message box text): passes unchanged.
// Reviewed 2026-12-27 for round R3b (one back arrow a level up, Jarvis's header reads Jarvis alone, header and chips on the grid's edge): passes unchanged.
// Reviewed 2026-12-27 (Jarvis home R6: a Usage card above Projects on desktop Jarvis, the phone's header dial row moved into Jarvis's header, one shared usage source): passes unchanged.
// Reviewed 2026-12-27 (Jarvis home R4: the desktop has no top bar, the rail is Jarvis / Schedule / Settings with the when-done countdown at its foot, the phone bar is recorder / Jarvis / Settings and stands over Jarvis, go-home opens Jarvis): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-27 (Jarvis home R8): sessions.css gives the phone header dial placeholders a base darker than the header; this spec does not draw them.
// Reviewed 2026-12-28 (Jarvis's subs list under the project they run in, chats-by-project-model.ts chatHome): contract unchanged, run and passing.
// Reviewed 2026-12-28 (the Jarvis chat's desktop dashboard is parked, not disposed, while another chat or a project page is open, and its transcript is pinned in the pane cache; any other chat's dashboard still goes with its pane): what this spec asserts is unchanged, run after it and passing (or red on pristine HEAD too).
// Reviewed 2026-12-29 (a project's page is Jarvis's dashboard scoped to the project, project-page.ts): what this spec asserts is unchanged, run after the change; failures that remain here reproduce without it.

// Reviewed 2026-12-29 (Jarvis's box lists projects on @, a new project picker row in the caret popup): what this spec asserts is unchanged, run after the change.

// Reviewed 2026-12-30 (a sub's back control is the arrow and its project's face in one pill, subchat-view.ts): what this spec asserts is unchanged, run after the change and passing.
// Reviewed 2026-12-30 (openChatById switches in place on Chats, a new-chat draft's header leads with the arrow to Jarvis, the phone's back leaves a project page and a draft): nothing this spec asserts changed; run after the change and it passes (changelog-assets was not run: it rewrites its pictures).
// Reviewed 2026-12-30 (pc-2100/2106/2097: a draft with no Jarvis and no main chat goes to Jarvis, one shared repoOfFolder helper): what this spec asserts is unchanged, run after the change and passing.
// Reviewed 2026-12-30 (pc-2071: the chat heads' order RPC, the unused sidebar row-exit helpers and the hover card's row-fed state are gone; the open chat's header status class and a chat's card read one shared chat-status-class): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-31 (pc-2125: the chat menu has no Pin to sidemenu, Instance.pinned_to_sidebar and the Ctrl-hold numbers hint are gone): what this spec asserts is unchanged, run after the change and passing (or red on pristine HEAD too).
// Reviewed 2026-12-31 (pc-2062: Jarvis's box lists projects on # instead of @, @ stays on files): what this spec asserts is unchanged, run after the change and passing.
// Reviewed 2026-12-31 (the characters feature is gone: no character pick, portrait or sounds item, Characters page or phone sounds toggle): what this spec asserts is unchanged, run after the change and passing (or red on pristine HEAD too).

// Reviewed for the phone's three tabs and no bottom bar or header dials (2026-12-31): contract holds.
