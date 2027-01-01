// Reviewed 2026-12-29 (a draft bound for Jarvis hides its Plain chat switch): these specs run with no Jarvis chat, so their drafts keep the switch and nothing they assert changed (fixtures reviewed, not run).
// Reviewed 2026-12-28 (a project's draft goes to Jarvis, tagged with the project, while a Jarvis runs): these specs run with no Jarvis chat, so what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-26 (Jarvis home R2: openQueued refreshes the list once when the queued chat is not in it yet, for a Jarvis spawned a moment ago): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-22 (the draft's Use subchats switch keeps a Google account's own model and effort): these specs use Claude accounts, so what this spec asserts is unchanged.
// Reviewed 2026-12-11 (the phone's bottom bar is one global navigation bar on the top-level screens only, and the phone has no burger menu): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-08 (a repo group's face is its home repo's icon, the stack icon without one): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-07 (the phone's Hidden chats and New chat stand under the stack behind a divider, and the bottom bar is navigation): nothing this spec asserts changed, run after it and passing.
// Reviewed 2026-12-06 (a chat waiting to become a main chat reads as one at once): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-05 (every put-away asks first, and the phone can reopen a put-away main chat): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-04 (the unused Subchats card was deleted): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-04 (character portraits, initials and the model battery gave way to the chat type icon, and the sub count line left the hover card): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-04 (the phone draws a main chat as three swipe pages under a name-and-menu header): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-04: a failed draft or held send keeps one copy of its text; what this spec asserts is unchanged.
// Reviewed 2026-12-03 (one unanswered send per chat on the phone, src/shared/send-lane.ts): only the phone transport's sends enter that lane; nothing asserted here changed, run after it and passing.
// Reviewed 2026-11-25 (model and effort are words, not battery glyphs; the desktop chat header is one line with one text chip): nothing this spec asserts changed, and it passes in the full view-suite run.
// Reviewed 2026-11-23 (the No project dashboard door lists every main chat there, put-away ones too, and the Open main chat button passes its element on): a project's single door is unchanged and passes.
// Reviewed 2026-11-23 (No project main chats each stand alone): only a draft in the No project (vault) folder and its own main chats changed (covered in scratch-main-chat.view.spec.ts); nothing this spec asserts changed, and it passes.
// Reviewed 2026-11-21 (scratch main chat, pc-1806 step 7): only a draft in the No project (vault) folder changed (plain by default, its own switch, covered in scratch-main-chat.view.spec.ts); these drafts are in a project folder, so nothing this spec asserts changed, and it passes.
// Reviewed 2026-11-21 (put away, pc-1806 step 5): a project's main chat that the daemon put away (hidden_at) joins the Hidden view with a Paused badge, opens read-only, and its Close reads Put away; nothing this spec asserts changed (its chats carry no hidden_at), and it passes in the run of every spec that depends on those files.
// Reviewed 2026-11-14 (pc-1740, the sidebar project filter rail and the phone Filter by project submenu are removed): nothing this spec asserts changed; run after the change and it passes.
// Reviewed 2026-11-13 (project settings lost the Check a sub's work row, Connectors became 'claude.ai connectors' with a hint, a group's divider skips hidden groups, a draft's rail holds only This chat): nothing this spec asserts changed, and it passes.
// Reviewed 2026-11-13: sessions-wiring now wires the rate-limit banner to changeAccountForSession (setOnSwitchAccount) instead of setOnMoved; nothing this spec drives changed.
// Reviewed 2026-11-13 (suggestion rows hide while the box holds text or an attachment: composer-typing.ts, draft chip row `data-typing`): nothing this spec asserts changed, and it passes.
// Reviewed 2026-11-12 (the /close quick-reply chip and the close-failed state are removed from the sessions list, hover card and chat chrome; a sub card's Close calls closeChat): nothing this spec asserts changed. It passes.
// asserts: src/views/sessions/draft-subchats.ts, src/views/sessions/project-main-chats.ts, src/views/sessions/pending-pane-composer.ts, src/views/sessions/sessions-wiring.ts, src/views/sessions/sessions-initial-load.ts
// Reviewed 2026-12-28 (Ctrl+N and the project page's "+ New main chat" open a main chat of the project's own, a draft flagged newMainChat that never routes to Jarvis): nothing this spec asserts changed; run after the change and it passes.
import { test, expect, type Page } from "@playwright/test";
import { capture, invokeCalls, mountView, SESSIONS_BASE_INVOKE, sessionInstance } from "./harness";

// A project knows its main chat (D1): a new chat in a project that has a live main
// chat shows "Goes to <title>, <project>'s main chat" where Use subchats sits, with a
// Plain chat instead switch; sending goes to that main chat.

const CWD = "C:/Projects/alpha";
const OTHER_CWD = "C:/Projects/beta";

const MAIN = sessionInstance({ session_id: "main-1", name: "CV redesign", pid: 101, cwd: CWD, project_id: "p-alpha", busy: false, awaiting: "done" });
const PLAIN = sessionInstance({ session_id: "plain", name: "Plain chat", pid: 103, cwd: CWD, project_id: "p-alpha", busy: false, awaiting: "done" });

const PROJECTS = [
  { id: "p-alpha", path: CWD, name: "alpha", default_model: null, default_effort: null, main_chat_id: "main-1" },
  { id: "p-beta", path: OTHER_CWD, name: "beta", default_model: null, default_effort: null, main_chat_id: "beta-main" },
];

function invoke(sessions: unknown[], on: string[], projects: unknown[] = PROJECTS) {
  return {
    ...SESSIONS_BASE_INVOKE,
    list_instances: sessions,
    get_active_sessions: sessions,
    list_subchats_on: on,
    list_projects: projects,
    // A group's dashboard has no settings rail, so the slot is the row above the box.
    dashboard_list_targets: [{
      target: { kind: "group", id: "g-alpha", name: "alpha", repos: [{ cwd: CWD, name: "alpha", project_id: null }] },
      last_active_ms: 0, live_count: 0, question_count: 0, working_count: 0,
    }],
    start_session: "real-new",
    ensure_jarvis_session: { session_id: "jarvis-1" },
    send_message: null,
    set_auto_accept: null,
    set_composer_draft: { updated_at: "2026-11-06T00:00:00.000Z" },
    clear_composer_draft: { updated_at: "2026-11-06T00:00:00.000Z" },
    get_session_drafts: { composer: null, auq: null, held: [], held_updated_at: null },
    load_history_page: { events: [], oldest_seq: 0, newest_seq: 0, has_more: false },
    context_status: null,
    list_slash_commands: [],
    list_auto_accept: [],
  };
}

async function openDraft(page: Page, sessions: unknown[], on: string[], projects?: unknown[]): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 800 });
  await mountView(page, { view: "sessions", invoke: invoke(sessions, on, projects) });
  await page.waitForFunction(() => typeof (window as unknown as { __launchDraftForTest?: unknown }).__launchDraftForTest === "function");
  await page.evaluate(() => {
    (window as unknown as { __launchDraftForTest: (p: { path: string; name: string }, c: Record<string, unknown>) => void })
      .__launchDraftForTest({ path: "C:/Projects/alpha", name: "alpha" }, { model: "sonnet", effort: "low", accountId: "acc1", subchatsOn: true });
  });
  await page.locator("#session-pane .session-composer .composer-textarea").waitFor();
}

const route = (page: Page) => page.locator("#session-pane .draft-main-route");
const useRow = (page: Page) => page.locator("#session-pane .draft-subchats");
const plainSwitch = (page: Page) => route(page).locator(".slider");
const send = async (page: Page, text: string): Promise<void> => {
  await page.locator("#session-pane .session-composer .composer-textarea").fill(text);
  await page.locator("#session-pane .session-composer .composer-send").click();
};

test.describe("view-harness / a new chat goes to the project's main chat", () => {
  test("the draft shows where it goes in place of Use subchats", async ({ page }) => {
    await openDraft(page, [MAIN, PLAIN], ["main-1"]);
    await expect(route(page)).toBeVisible();
    await expect(route(page).locator(".dmr-line")).toHaveText("Goes to alpha's main chat");
    await expect(route(page).locator("input")).not.toBeChecked();
    await expect(useRow(page)).toBeHidden();
    await capture(page.locator("#session-pane"), "draft-goes-to-main-chat");
  });

  test("sending goes to the main chat, starts nothing, and opens that chat", async ({ page }) => {
    await openDraft(page, [MAIN, PLAIN], ["main-1"]);
    await send(page, "add a contact form");
    await expect.poll(async () => (await invokeCalls(page)).some((c) => c.cmd === "send_message")).toBe(true);
    const calls = await invokeCalls(page);
    expect(calls.some((c) => c.cmd === "start_session")).toBe(false);
    const sent = calls.find((c) => c.cmd === "send_message")!.args as { sessionId: string };
    expect(sent.sessionId).toBe("main-1");
    // The draft is gone and the main chat is the open pane.
    await expect(page.locator("#session-pane .draft-main-route")).toHaveCount(0);
    await expect(page.locator("#session-pane .session-header .title")).toHaveAttribute("data-chat-menu-id", "main-1");
  });

  test("a frozen main chat is woken before the message goes to it", async ({ page }) => {
    await openDraft(page, [{ ...MAIN, frozen: true }, PLAIN], ["main-1"]);
    await page.evaluate(() => {
      const w = window as unknown as { __ccInvokeCalls: unknown[]; __TAURI__: { core: { invoke: (c: string, a?: unknown) => Promise<unknown> } } };
      const core = w.__TAURI__.core;
      const orig = core.invoke;
      core.invoke = (cmd, args) => {
        if (cmd !== "unfreeze_session") return orig(cmd, args);
        w.__ccInvokeCalls.push({ cmd, args });
        return Promise.resolve(null);
      };
    });
    await send(page, "wake up and add a footer");
    await expect.poll(async () => (await invokeCalls(page)).some((c) => c.cmd === "send_message")).toBe(true);
    const cmds = (await invokeCalls(page)).map((c) => c.cmd);
    expect(cmds.indexOf("unfreeze_session")).toBeGreaterThanOrEqual(0);
    expect(cmds.indexOf("unfreeze_session")).toBeLessThan(cmds.indexOf("send_message"));
  });

  test("Plain chat instead starts a chat of its own with the mode off", async ({ page }) => {
    await openDraft(page, [MAIN, PLAIN], ["main-1"]);
    await plainSwitch(page).click();
    await expect(route(page).locator("input")).toBeChecked();
    await expect(route(page).locator(".dmr-line")).toHaveText("A plain chat, not alpha's main chat");
    await capture(page.locator("#session-pane"), "draft-plain-chat-instead");
    await send(page, "quick question");
    await expect.poll(async () => (await invokeCalls(page)).some((c) => c.cmd === "start_session")).toBe(true);
    const calls = await invokeCalls(page);
    expect(calls.some((c) => c.cmd === "send_message")).toBe(false);
    expect(calls.find((c) => c.cmd === "start_session")!.args).toMatchObject({ subchatsOn: false });
  });

  test("a folder that is no project keeps the Use subchats switch and starts its own chat", async ({ page }) => {
    await openDraft(page, [PLAIN], [], []);
    await expect(useRow(page)).toBeVisible();
    await expect(route(page)).toBeHidden();
    await send(page, "build the site");
    await expect.poll(async () => (await invokeCalls(page)).some((c) => c.cmd === "start_session")).toBe(true);
    expect((await invokeCalls(page)).some((c) => c.cmd === "send_message")).toBe(false);
  });

  // pc-2100: with no Jarvis and no main chat the draft used to become a parentless plain chat. It now says it goes
  // to Jarvis, and the send starts Jarvis and messages it, tagged with the project.
  test("a project with no main chat and no Jarvis goes to Jarvis: the send starts it and starts no chat of its own", async ({ page }) => {
    await openDraft(page, [PLAIN], [], [{ ...PROJECTS[0], main_chat_id: null }]);
    await expect(route(page).locator(".dmr-line")).toHaveText("Goes to Jarvis, for alpha");
    await expect(route(page).locator(".switch")).toBeHidden();
    await expect(useRow(page)).toBeHidden();
    await send(page, "build the site");
    await expect.poll(async () => (await invokeCalls(page)).some((c) => c.cmd === "send_message")).toBe(true);
    const calls = await invokeCalls(page);
    const cmds = calls.map((c) => c.cmd);
    expect(cmds.indexOf("ensure_jarvis_session")).toBeGreaterThanOrEqual(0);
    expect(cmds.indexOf("ensure_jarvis_session")).toBeLessThan(cmds.indexOf("send_message"));
    expect(calls.some((c) => c.cmd === "start_session")).toBe(false);
    expect(calls.find((c) => c.cmd === "send_message")!.args).toMatchObject({ sessionId: "jarvis-1" });
    expect(JSON.stringify(calls.find((c) => c.cmd === "send_message")!.args)).toContain("For project alpha (C:/Projects/alpha):");
  });

  test("a draft opened with its own message (a card chat, /pickup) starts a fresh chat, not a message to the main chat", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await mountView(page, { view: "sessions", invoke: invoke([MAIN, PLAIN], ["main-1"]) });
    await page.waitForFunction(() => typeof (window as unknown as { __launchDraftForTest?: unknown }).__launchDraftForTest === "function");
    await page.evaluate(() => {
      (window as unknown as { __launchDraftForTest: (p: { path: string; name: string }, c: Record<string, unknown>) => void })
        .__launchDraftForTest({ path: "C:/Projects/alpha", name: "alpha" }, { model: "sonnet", effort: "low", accountId: "acc1", subchatsOn: true, autoAccept: false, initialMessage: "/pickup" });
    });
    await expect.poll(async () => (await invokeCalls(page)).some((c) => c.cmd === "start_session")).toBe(true);
    expect((await invokeCalls(page)).some((c) => c.cmd === "send_message")).toBe(false);
  });

  test("a pointer to a chat that closed is ignored: the draft goes to Jarvis instead", async ({ page }) => {
    const closed = { ...MAIN, ended_at: "2026-11-12T10:00:00Z" };
    await openDraft(page, [closed, PLAIN], ["main-1"]);
    await expect(route(page).locator(".dmr-line")).toHaveText("Goes to Jarvis, for alpha");
    await expect(useRow(page)).toBeHidden();
  });
});

// Reviewed 2026-12-14 (a question for the open chat folds the phone's fanned stack): nothing this spec asserts changed, run after it and passing.

// Reviewed 2026-12-15 (sub hover card gains job type and model words, Feed sub icons hover too): what this spec asserts is unchanged, run after it and passing.
// pc-2007 round 2: reviewed, the phone's bar screens now stay mounted (router slots); this spec's contract holds.
// Reviewed 2026-12-23 (Google provider mark on the model chip and phone header, provider-marked slash rows): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-26 (pc-1988: the held list keeps the page's order over a re-push, and its busy check reads the chat the pane was mounted for, not the selection): nothing this spec asserts changed, run after it and passing.
// Reviewed 2026-12-27 (Jarvis home R6: a Usage card above Projects on desktop Jarvis, the phone's header dial row moved into Jarvis's header, one shared usage source): passes unchanged.
// Reviewed 2026-12-28 (Jarvis's subs list under the project they run in, chats-by-project-model.ts chatHome): contract unchanged, run and passing.
// Reviewed 2026-12-29 (a project's page is Jarvis's dashboard scoped to the project, project-page.ts): what this spec asserts is unchanged, run after the change; failures that remain here reproduce without it.

// Reviewed 2026-12-29 (Jarvis's box lists projects on @, a new project picker row in the caret popup): what this spec asserts is unchanged, run after the change.
// Reviewed 2026-12-30 (pc-2100/2106/2097: a project draft with no Jarvis and no main chat goes to Jarvis, which the send starts; a stale plain-chat mark no longer keeps a Jarvis-bound draft plain): the no-main-chat and closed-pointer tests now assert that, run after the change and passing.
// Reviewed 2026-12-30 (long main-thread blocks are named: the chats window wraps event handlers and the instances-changed sync steps in perf phases): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-31 (the characters feature is gone: no character pick, portrait or sounds item, Characters page or phone sounds toggle): what this spec asserts is unchanged, run after the change and passing (or red on pristine HEAD too).

// Reviewed for the phone's three tabs and no bottom bar or header dials (2026-12-31): contract holds.
