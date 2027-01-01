// Reviewed 2026-12-30 (the Jarvis preview panel and Feed rows list and open every project's pages (preview-panel-selection.ts, shared-mockup-scope.ts, feed-html.ts)): contract unchanged, not re-run: the change only widens the Jarvis chat's preview list.
// Reviewed 2026-12-29 (Ctrl+N has no default keys, Ctrl+O opens the project's main chat): this spec presses neither key nor reads either binding, so what it asserts is unchanged (fixtures reviewed, not run: another chat held the Playwright lock).
// Reviewed 2026-12-26 (Jarvis home R2: sessions.ts marks the pane ready once its first load is done, for selectInChats): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-26 (no small icon on an avatar corner: the header, head and sub-row badges are gone, and an unnamed chat's header is its project alone): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-06 (the phone chat's controls: one bottom sheet, no FAB, the chat heads' buttons in a bottom bar, the desktop model chip in the statusline): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-04 (the Plan card's chat card has a Chat view, selected while a chat has no steps; the pane's card handlers skip its rows): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-01 (Chats clears its root before each mount so no listener outlives a mount): nothing this spec asserts changed; it passes with the change.
// Reviewed 2026-11-17 (chat heads replace the sidemenu, pc-1769): what this spec asserts holds with the heads in place of the chat list (at most it clicks a chat to open it), and it passes in the full view-harness run after the change.
// Reviewed 2026-11-14 (pc-1740, the sidebar project filter rail and the phone Filter by project submenu are removed): nothing this spec asserts changed; run after the change and it passes.
// Reviewed 2026-11-12 (quotes as reply bubbles): renderMarkdown tags every blockquote .md-quote and lifts a leading **Name:** onto a speaker line, the transcript no longer wraps a quote in a copy card (.card-block is gone), and the draft editor's blockquote rule moved into the shared one; nothing this spec asserts changed, and it passes (chat-message-cards and subchat-passed fail their phone-width overflow tests on pristine HEAD too).
// Reviewed 2026-11-10 (question-card-ask): the Ask panel and its strip/dial entries are gone, a question card's Ask (shown only in Dashboard view) minimizes the card and opens a thread in the Answers card, and the thread classes moved from ask-* to ax-*; nothing this spec asserts changed, and it passes.
// Reviewed 2026-11-05: renderMessage gained a "passed" row kind (the quiet "Passed to X" line); every other kind renders as before - this spec's contract is unchanged and it passes.
// Reviewed 2026-10-28: a chip outside the chat's repo now opens the app's Files window instead of VS Code (covered in code-mode.view.spec.ts and tests/file-refs.test.mjs); this spec asserts the chips' look, which is unchanged. Passed after the change.
// Reviewed 2026-10-26: a chip click now opens Code mode instead of the editor (covered in code-mode.view.spec.ts); this spec only asserts how chips render, which did not change.
// asserts: src/shared/chat/file-refs.ts, src/shared/chat/file-ref-match.ts, src/shared/chat/chat-messages-blocks.css
import { test, expect } from "@playwright/test";
import { invokeCalls, mountView } from "./harness";

// Paths in an assistant message render as quiet chips through the real chat CSS.

const SHOTS = ".for_bepy/screenshots/37904-134373906274173600";

test("absolute paths in an assistant message render as file chips", async ({ page }) => {
  await mountView(page, { invoke: { list_slash_commands: [] } });
  await page.evaluate(async () => {
    await import("/views/sessions/sessions.ts");
    const { linkifyFilePaths } = await import("/shared/chat/file-refs.ts");
    const host = document.createElement("div");
    host.id = "file-ref-harness";
    host.className = "chat-messages";
    host.style.cssText = "padding:16px;max-width:720px";
    host.innerHTML =
      `<div class="msg assistant"><p>Changed <code>C:\\Users\\tecno\\proj\\src\\app.ts:42</code> and ` +
      `/home/joe/project/src/lib.rs, plus C:/Users/tecno/proj/README.md.</p></div>`;
    document.body.replaceChildren(host);
    linkifyFilePaths(host);
  });
  const chips = page.locator("#file-ref-harness .file-ref");
  await expect(chips).toHaveCount(3);
  await expect(chips.first()).toHaveAttribute("title", "C:\\Users\\tecno\\proj\\src\\app.ts:42");
  await page.locator("#file-ref-harness").screenshot({ path: `${SHOTS}/file-ref-chips.png` });
});

// Joe's report: a chip for C:\Users\tecno\.claude\settings.json opened
// C:\Users\tecno.claude\settings.json in the Files window, "file not found".
test("clicking a chip for a dot-folder path written in prose opens that exact path", async ({ page }) => {
  await mountView(page, { invoke: { list_slash_commands: [], open_file_window: null } });
  await page.evaluate(async () => {
    await import("/views/sessions/sessions.ts");
    const { linkifyFilePaths, handleFileRefClick } = await import("/shared/chat/file-refs.ts");
    const { renderMarkdown } = await import("/shared/chat/chat-transforms.ts");
    const host = document.createElement("div");
    host.id = "file-ref-harness";
    host.className = "chat-messages";
    const msg = document.createElement("div");
    msg.className = "msg assistant";
    msg.innerHTML = renderMarkdown("So the only route is the file. Open C:\\Users\\tecno\\.claude\\settings.json, find line 8.");
    host.appendChild(msg);
    document.body.replaceChildren(host);
    linkifyFilePaths(host);
    host.addEventListener("click", handleFileRefClick);
  });
  await page.locator("#file-ref-harness .file-ref", { hasText: "settings.json" }).click();
  const opens = async () => (await invokeCalls(page)).filter((c) => c.cmd === "open_file_window");
  await expect.poll(async () => (await opens()).length).toBe(1);
  expect((await opens())[0]!.args).toEqual({ path: "C:\\Users\\tecno\\.claude\\settings.json", line: null });
});

// Re-run green 2026-12-10 after the when-done and linked-page leftovers (pc-1954, pc-1955); contract unchanged.
// Reviewed 2026-12-12 (topic cards round 10, Drafts panel removed): the contract this spec asserts still holds.
// pc-2007 round 2: reviewed, the phone's bar screens now stay mounted (router slots); this spec's contract holds.

// Reviewed 2026-12-26 (Round R3a: the chat heads are gone, syncChats replaces renderSidebar, Jarvis is the way into a chat): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-27 for round R3b (one back arrow a level up, Jarvis's header reads Jarvis alone, header and chips on the grid's edge): passes unchanged.
// Reviewed 2026-12-31 (the characters feature is gone: no character pick, portrait or sounds item, Characters page or phone sounds toggle): what this spec asserts is unchanged, run after the change and passing (or red on pristine HEAD too).

// Reviewed for the phone's three tabs and no bottom bar or header dials (2026-12-31): contract holds.
