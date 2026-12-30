// Reviewed 2026-12-26 (an unnamed sub's header keeps its "Subchat of" line: the unnamed rule skips .is-sub-view): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-08 (one account tag on a group main chat, no GROUP word pill): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-08 (a repo group's face is its home repo's icon, the stack icon without one): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-06 (a switch to main chat that waits for the chat's work to end, and the open header following it in place): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-06 (desktop: the header model and effort chip became a statusline chip): the chip test reads it from the statusline.
// Reviewed 2026-12-04 (the unused Subchats card was deleted): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-04 (the phone draws a main chat as three swipe pages under a name-and-menu header): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-01 (project groups, step 6: a group main chat's header gained an account chip, the Drafts list a repo chip): nothing this spec asserts changed, and it passes.
// Reviewed 2026-11-25 (model and effort are words, not battery glyphs; the desktop chat header is one line with one text chip): nothing this spec asserts changed, and it passes in the full view-suite run.
// asserts: src/views/sessions/session-header.ts, src/views/sessions/session-header.css
import { test, expect, type Page } from "@playwright/test";
import { capture, fireEvent, mountView, SESSIONS_BASE_INVOKE, sessionInstance, waitForPaneSettled, openChat } from "./harness";

// Joe 2026-11-17: a project's main chat is drawn as the project, with no character, so
// its header drops the character and the chat name ("main chat of <project>") and shows the
// project's face and name. Every other chat keeps today's header.

const MAIN = sessionInstance({ session_id: "main", name: "Main of the project", pid: 201, cwd: "C:/Projects/rodge", project_id: "p-rodge" });
const PLAIN = sessionInstance({ session_id: "plain", name: "Fix the footer", pid: 202, cwd: "C:/Projects/rodge", project_id: "p-rodge" });
const SUB = sessionInstance({ session_id: "sub-1", name: "Footer sub", pid: 203, cwd: "C:/Projects/rodge", project_id: "p-rodge", subchat_of: "main" });
const SESSIONS = [MAIN, PLAIN, SUB];

const INVOKE = {
  ...SESSIONS_BASE_INVOKE,
  list_instances: SESSIONS, get_active_sessions: SESSIONS,
  list_session_characters: { main: "ada", plain: "ada" },
  character_asset_url: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAoMBgDTD2qgAAAAASUVORK5CYII=",
  list_subchats_on: ["main"],
  get_project_icon: null,
  get_project_tech: null,
  load_history_page: { events: [], oldest_seq: 0, newest_seq: 0, has_more: false },
};

async function open(page: Page, id: string): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 800 });
  await mountView(page, { view: "sessions", invoke: INVOKE });
  await openChat(page, id);
  await page.locator("#session-pane .session-composer").waitFor();
  await waitForPaneSettled(page);
}

const header = (page: Page) => page.locator("#session-pane .session-header");

test.describe("view-harness / header of a project's main chat", () => {
  test("shows only the project: its face and name, no character, no chat-name line", async ({ page }) => {
    await open(page, "main");
    await expect(header(page)).toHaveClass(/is-project-main/);
    await expect(header(page).locator(".meta-proj")).toHaveText("rodge");
    await expect(header(page).locator(".session-header-project-face .proj-face")).toBeVisible();
    await expect(header(page).locator("img.char-avatar")).toHaveCount(0);
    await expect(header(page).locator(".session-header-avatar")).toHaveCount(0);
    // The chat's name is gone from the screen (the node stays for the title updates).
    await expect(header(page).locator(".title")).toBeHidden();
    const text = await header(page).innerText();
    expect(text).not.toContain("Main of the project");
    // The project face hydrates from the project's icon: with none it is the monogram.
    await expect(header(page).locator(".proj-face")).toHaveClass(/is-monogram/);
    await capture(page, "session-header-main-chat");
  });

  // Joe 2026-12-18 ("we didnt show any icon here"): a pointer re-read repaints the header's face, and the
  // new placeholder must be filled with the project's own icon, never left as the bare folder.
  test("the face keeps the project's own icon after the pointers are re-read", async ({ page }) => {
    // A visible stand-in for the project's own icon (an orange burst), so the picture shows it.
    const spokes = Array.from({ length: 12 }, (_, i) => `<rect x="14.5" y="2" width="3" height="11" rx="1.5" transform="rotate(${i * 30} 16 16)"/>`).join("");
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" fill="#d97757">${spokes}</svg>`;
    const icon = { mime: "image/svg+xml", base64: Buffer.from(svg).toString("base64"), hash: "h1" };
    await page.setViewportSize({ width: 1280, height: 800 });
    await mountView(page, { view: "sessions", invoke: { ...INVOKE, get_project_icon: icon } });
    await openChat(page, "main");
    await page.locator("#session-pane .session-composer").waitFor();
    await waitForPaneSettled(page);
    const face = header(page).locator(".session-header-project-face .proj-face img");
    await expect(face).toHaveCount(1);
    await fireEvent(page, "subchats-on-changed", [{}]);
    // The re-read repaints the face; the icon must come back, never settle on the folder.
    await expect(face).toHaveCount(1);
    await expect(header(page).locator(".session-header-project-face .ph-folder")).toHaveCount(0);
    await capture(header(page), "session-header-main-chat-icon");
  });

  test("the name still opens the project's dashboard and the model chips stay", async ({ page }) => {
    await open(page, "main");
    await expect(header(page).locator(".meta-proj")).toHaveClass(/is-link/);
    // The model and effort chip stands in the statusline next to the account chip, not in the header.
    await expect(header(page).locator(".meta-cfg")).toBeHidden();
    await expect(page.locator("#session-pane .session-statusbar .sb-model-effort")).toBeVisible();
  });

  test("a plain chat shows its chat type icon and chat name", async ({ page }) => {
    await open(page, "plain");
    await expect(header(page)).not.toHaveClass(/is-project-main/);
    await expect(header(page).locator(".session-header-avatar .chat-kind-glyph")).toBeVisible();
    await expect(header(page).locator("img.char-avatar")).toHaveCount(0);
    await expect(header(page).locator(".title")).toHaveText("Fix the footer");
    await capture(header(page), "session-header-plain-chat");
  });

  test("the header is as tall as a plain chat's, so switching chats moves nothing below it", async ({ page }) => {
    await open(page, "main");
    const main = (await header(page).boundingBox())!.height;
    await openChat(page, "plain");
    await expect(header(page)).not.toHaveClass(/is-project-main/);
    // The title is what gives a plain header its height, so wait until it is drawn.
    await expect(header(page).locator(".title")).toHaveText("Fix the footer");
    await waitForPaneSettled(page);
    // 1px of slack for font rounding; the shift this pins was 4px.
    await expect.poll(async () => Math.abs((await header(page).boundingBox())!.height - main)).toBeLessThanOrEqual(1);
  });
});
// Reviewed 2026-12-12 (topic cards round 10, Drafts panel removed): the contract this spec asserts still holds.
// Reviewed 2026-12-23 (Google provider mark on the model chip and phone header, provider-marked slash rows): what this spec asserts is unchanged, run after it and passing.
// Round C3 (Codex UI): the provider split of harness accounts was re-run against this spec, contract unchanged.
// Reviewed 2026-12-27 for round R3b (one back arrow a level up, Jarvis's header reads Jarvis alone, header and chips on the grid's edge): passes unchanged.
// Reviewed 2026-12-29 (a project's page is Jarvis's dashboard scoped to the project, project-page.ts): what this spec asserts is unchanged, run after the change; failures that remain here reproduce without it.

// Reviewed 2026-12-30 (a sub's back control is the arrow and its project's face in one pill, subchat-view.ts): what this spec asserts is unchanged, run after the change and passing.
// Reviewed 2026-12-30 (pc-2095: Jarvis's phone header gets a mic in its lead slot only where the Android voice bridge exists; phone-nav's recorder paint moved to a shared helper): nothing this spec asserts changed (fixtures reviewed, not run: another chat held the Playwright lock).
