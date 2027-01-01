// Reviewed 2026-12-29 (a draft bound for Jarvis hides its Plain chat switch): these specs run with no Jarvis chat, so their drafts keep the switch and nothing they assert changed (fixtures reviewed, not run).
// Reviewed 2026-12-28 (a project's draft goes to Jarvis, tagged with the project, while a Jarvis runs): these specs run with no Jarvis chat, so what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-22 (the draft's Use subchats switch keeps a Google account's own model and effort): these specs use Claude accounts, so what this spec asserts is unchanged.
// Reviewed 2026-12-06 (a chat waiting to become a main chat reads as one at once): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-05 (every put-away asks first, and the phone can reopen a put-away main chat): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-04 (a main chat is titled by its project, and Change character is now Change sounds, which a sub does not have): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-04: a failed draft or held send keeps one copy of its text; what this spec asserts is unchanged.
// Reviewed 2026-12-03 (one unanswered send per chat on the phone, src/shared/send-lane.ts): only the phone transport's sends enter that lane; nothing asserted here changed, run after it and passing.
// Reviewed 2026-12-01 (project groups: a group's main chat draws the stack face and badge in the heads rail and a combined git chip in the statusbar, group-main-chat-face.view.spec.ts): nothing this spec asserts changed, and it passes in the run of every spec that depends on those files.
// asserts: src/views/sessions/draft-subchats.ts, src/views/sessions/new-chat-config.ts, src/views/sessions/draft-subchats.css, src/views/sessions/pending-pane-composer.ts, src/views/sessions/project-main-chats.ts
// Reviewed 2026-12-28 (Ctrl+N and the project page's "+ New main chat" open a main chat of the project's own, a draft flagged newMainChat that never routes to Jarvis): nothing this spec asserts changed; run after the change and it passes.
import { test, expect, type Page } from "@playwright/test";
import { capture, invokeCalls, mountView, SESSIONS_BASE_INVOKE, sessionInstance } from "./harness";

// A draft in the "No project" folder (the Obsidian vault) is a plain chat by default. Its one way
// into main-chat mode is the "Make this a main chat" switch, which makes THAT chat a main chat of
// its own: it never sends the message into another main chat, even when one is open (pc-1806 step 7
// shared one scratch main chat, replaced 2026-11-23). The dashboard door that lists them is covered in tests/scratch-main-chat.test.mjs.

const VAULT = "C:/Users/tecno/Documents/ObsidianVault";
const SCRATCH = sessionInstance({ session_id: "scratch-1", name: "Scratch pad", pid: 101, cwd: VAULT, project_id: "p-vault", busy: false, awaiting: "done" });
const POINTED = [{ id: "p-vault", path: VAULT, name: "ObsidianVault", default_model: null, default_effort: null, main_chat_id: "scratch-1" }];
const UNPOINTED = [{ ...POINTED[0], main_chat_id: null }];

function invoke(sessions: unknown[], on: string[], projects: unknown[]) {
  return {
    ...SESSIONS_BASE_INVOKE,
    list_instances: sessions,
    get_active_sessions: sessions,
    list_subchats_on: on,
    list_projects: projects,
    // A group's dashboard has no settings rail, so the switch is the row above the box.
    dashboard_list_targets: [{
      target: { kind: "group", id: "g-vault", name: "ObsidianVault", repos: [{ cwd: VAULT, name: "ObsidianVault", project_id: null }] },
      last_active_ms: 0, live_count: 0, question_count: 0, working_count: 0,
    }],
    start_session: "real-new",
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

async function openDraft(page: Page, size: { width: number; height: number }, sessions: unknown[], on: string[], projects: unknown[]): Promise<void> {
  await page.setViewportSize(size);
  await mountView(page, { view: "sessions", invoke: invoke(sessions, on, projects) });
  await page.waitForFunction(() => typeof (window as unknown as { __launchDraftForTest?: unknown }).__launchDraftForTest === "function");
  // The draft's own config opens plain in the vault, so this is the config `resolveNewChatConfig` hands it.
  await page.evaluate((p) => {
    (window as unknown as { __launchDraftForTest: (p: { path: string; name: string }, c: Record<string, unknown>) => void })
      .__launchDraftForTest({ path: p, name: "ObsidianVault" }, { model: "sonnet", effort: "low", accountId: "acc1", subchatsOn: false, plainChat: true });
  }, VAULT);
  await page.locator("#session-pane .session-composer .composer-textarea").waitFor();
}

const route = (page: Page) => page.locator("#session-pane .draft-main-route");
const useRow = (page: Page) => page.locator("#session-pane .draft-subchats");
const send = async (page: Page, text: string): Promise<void> => {
  await page.locator("#session-pane .session-composer .composer-textarea").fill(text);
  await page.locator("#session-pane .session-composer .composer-send").click();
};
const startArgs = async (page: Page) => (await invokeCalls(page)).find((c) => c.cmd === "start_session")!.args;

for (const [label, size] of [["desktop", { width: 1280, height: 800 }], ["phone", { width: 393, height: 852 }]] as const) {
  test.describe(`view-harness / the scratch main chat switch (${label})`, () => {
    test("the vault draft shows the switch off above the box, with no Use subchats row", async ({ page }) => {
      await openDraft(page, size, [], [], UNPOINTED);
      await expect(route(page)).toBeVisible();
      await expect(route(page).locator(".dmr-switch-label")).toHaveText("Make this a main chat");
      await expect(route(page).locator("input")).not.toBeChecked();
      await expect(route(page).locator(".dmr-line")).toHaveText("A plain chat");
      await expect(useRow(page)).toBeHidden();
      // Sits right above the message box and is never clipped at this width.
      const box = (await route(page).boundingBox())!;
      const boxTop = (await page.locator("#session-pane .composer-shell").boundingBox())!.y;
      expect(box.y + box.height).toBeLessThanOrEqual(boxTop + 1);
      expect(box.x + box.width).toBeLessThanOrEqual(size.width);
      await capture(page.locator("#session-pane"), `scratch-switch-off-${label}`);
    });

    test("left off, the first send starts a plain chat", async ({ page }) => {
      await openDraft(page, size, [], [], UNPOINTED);
      await send(page, "what is the time in Zagreb");
      await expect.poll(async () => (await invokeCalls(page)).some((c) => c.cmd === "start_session")).toBe(true);
      expect(await startArgs(page)).toMatchObject({ subchatsOn: false });
      expect((await invokeCalls(page)).some((c) => c.cmd === "send_message")).toBe(false);
    });

    test("switching on makes the first spawn a main chat of its own", async ({ page }) => {
      await openDraft(page, size, [], [], UNPOINTED);
      await route(page).locator(".slider").click();
      await expect(route(page).locator("input")).toBeChecked();
      await expect(route(page).locator(".dmr-line")).toHaveText("A main chat of its own");
      await capture(page.locator("#session-pane"), `scratch-switch-on-new-${label}`);
      await send(page, "start the scratch pad");
      await expect.poll(async () => (await invokeCalls(page)).some((c) => c.cmd === "start_session")).toBe(true);
      expect(await startArgs(page)).toMatchObject({ subchatsOn: true });
    });

    test("with another main chat open in the folder, the switch still starts a main chat of its own and sends nothing into it", async ({ page }) => {
      await openDraft(page, size, [SCRATCH], ["scratch-1"], POINTED);
      await expect(route(page).locator(".dmr-line")).toHaveText("A plain chat");
      await expect(route(page).locator("input")).not.toBeChecked();

      await route(page).locator(".slider").click();
      await expect(route(page).locator(".dmr-line")).toHaveText("A main chat of its own");
      await capture(page.locator("#session-pane"), `scratch-switch-on-existing-${label}`);
      await send(page, "start another one");
      await expect.poll(async () => (await invokeCalls(page)).some((c) => c.cmd === "start_session")).toBe(true);
      const calls = await invokeCalls(page);
      expect(calls.some((c) => c.cmd === "send_message")).toBe(false);
      expect(await startArgs(page)).toMatchObject({ subchatsOn: true });
    });
  });
}
// Reviewed 2026-12-23 (Google provider mark on the model chip and phone header, provider-marked slash rows): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-26 (pc-1988: the held list keeps the page's order over a re-push, and its busy check reads the chat the pane was mounted for, not the selection): nothing this spec asserts changed, run after it and passing.
// Reviewed 2026-12-26 (Round R3a: the chat heads are gone, syncChats replaces renderSidebar, Jarvis is the way into a chat): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-28 (Jarvis's subs list under the project they run in, chats-by-project-model.ts chatHome): contract unchanged, run and passing.
// Reviewed 2026-12-29 (a project's page is Jarvis's dashboard scoped to the project, project-page.ts): what this spec asserts is unchanged, run after the change; failures that remain here reproduce without it.
// Reviewed 2026-12-30 (pc-2100/2106/2097: a draft with no Jarvis and no main chat goes to Jarvis, one shared repoOfFolder helper): what this spec asserts is unchanged, run after the change and passing.
// Reviewed 2026-12-31 (the characters feature is gone: no character pick, portrait or sounds item, Characters page or phone sounds toggle): what this spec asserts is unchanged, run after the change and passing (or red on pristine HEAD too).
