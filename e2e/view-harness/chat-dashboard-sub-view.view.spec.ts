// asserts: src/views/sessions/chat-dashboard/chat-dashboard.ts, src/views/sessions/chat-dashboard/dashboard-zones.ts, src/views/sessions/chat-dashboard/dashboard-extras.css, src/views/sessions/chat-dashboard/phone-pages.ts, src/views/sessions/chat-dashboard/chat-view-pref.ts, src/views/sessions/chat-dashboard/chat-sheet-gate.ts, src/views/sessions/chat-dashboard/sub-brief-source.ts, src/views/sessions/chat-dashboard/dashboard-chat-info.ts, src/shared/chat/dashboard/dashboard-model.ts, src/shared/chat/dashboard/sub-view-model.ts, src/shared/chat/dashboard/links-model.ts
import { test, expect, type Page } from "@playwright/test";
import { capture, mountView, mountViewPhone, SESSIONS_BASE_INVOKE, sessionInstance, openChat } from "./harness";

// pc-2054, variant C (Joe, 2026-12-31): an opened sub draws its own dashboard, Brief, Changes with +/- and Checks, and the
// icon in its message box opens its chat. On the phone the sub pages as Feed and Progress and opens on Progress.
// The built pictures are docs/design/sub-dashboard/*.png.

const CWD = "C:/Projects/conductor";
const MAIN = sessionInstance({ session_id: "main", name: "Conductor", pid: 201, cwd: CWD, project_id: "p-cc" });
const SUB = sessionInstance({ session_id: "sub-1", name: "Footer sub", pid: 203, cwd: CWD, project_id: "p-cc", subchat_of: "main", busy: false, awaiting: null });
const SESSIONS = [MAIN, SUB];

let n = 0;
const tool = (tool_name: string, input: Record<string, unknown>, isError = false, id = `t${++n}`) => [
  { type: "tool_use", tool_name, input, id, timestamp: 0, parent_tool_use_id: null },
  { type: "tool_result", tool_use_id: id, output: { type: "text", text: isError ? "exit 1" : "ok" }, is_error: isError, timestamp: 0 },
];
const user = (text: string) => ({ type: "user_message", content: [{ type: "text", text }], timestamp: 0, remote_echo: false, is_meta: false });
const HISTORY = [
  user("Build the footer"),
  ...tool("Edit", { file_path: "C:/Projects/conductor/src/footer.ts", old_string: "a\nb", new_string: "a\nb\nc\nd\ne" }),
  ...tool("Write", { file_path: "C:/Projects/conductor/src/footer.css", content: "one\ntwo\nthree" }),
  ...tool("Bash", { command: "pnpm run typecheck" }),
  ...tool("Bash", { command: "pnpm vitest run tests/footer.test.mjs" }, true),
];

const BRIEF = { task: "Build the footer with a links row", goal: "The footer matches the mock.", done_when: "Tests pass and it is committed.", kind: "build" };

const INVOKE = {
  ...SESSIONS_BASE_INVOKE,
  list_instances: SESSIONS, get_active_sessions: SESSIONS,
  list_subchats_on: ["main"],
  get_project_icon: null, get_project_tech: null,
  load_history_page: { events: HISTORY, oldest_seq: 0, newest_seq: HISTORY.length, has_more: false },
  load_dashboard_digest: { events: [] },
  list_subchat_cards: [], list_session_images: { images: [] }, list_chat_questions: { questions: [] },
  list_done_history: { subs: [], total: 0 }, list_previews: [],
  get_sub_brief: { brief: BRIEF },
  get_session_drafts: { composer: null, auq: null, held: [], held_updated_at: null },
};

const pane = (page: Page) => page.locator("#session-pane");

test.describe("an opened sub's own dashboard, desktop", () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await mountView(page, { view: "sessions", chatView: "dashboard", invoke: INVOKE });
    await openChat(page, "sub-1");
    await pane(page).locator(".cdash").waitFor();
  });

  test("draws Brief, Changes with +/- and Checks in the right column, in that order", async ({ page }) => {
    const right = pane(page).locator(".cdash-right");
    await expect(right.locator(".cdash-brief")).toBeVisible();
    await expect(right.locator(".cdash-brief-k")).toHaveText(["Task", "Goal", "Done when"]);
    await expect(right.locator(".cdash-brief-v").first()).toHaveText("Build the footer with a links row");
    const files = right.locator(".cdash-change");
    await expect(files).toHaveCount(2);
    await expect(files.nth(0).locator(".is-add")).toHaveText("+3");
    await expect(files.nth(0).locator(".is-del")).toHaveText("\u22120");
    await expect(files.nth(1).locator(".is-add")).toHaveText("+3");
    await expect(right.locator(".cdash-diff-total")).toHaveText("+6\u22120");
    // Failed runs stand out: the red line is the one to read first.
    const checks = right.locator(".cdash-check");
    await expect(checks).toHaveCount(2);
    await expect(checks.nth(0)).toHaveAttribute("data-st", "failed");
    await expect(checks.nth(1)).toHaveAttribute("data-st", "passed");
    await expect(checks.nth(0).locator("code")).toHaveText("pnpm vitest run tests/footer.test.mjs");

    const y = async (sel: string) => (await right.locator(sel).first().boundingBox())!.y;
    expect(await y(".cdash-brief")).toBeLessThan(await y(".cdash-change"));
    expect(await y(".cdash-change")).toBeLessThan(await y(".cdash-check"));
    await capture(pane(page), "sub-dashboard-desktop");
  });

  test("the message box has the chat icon, and it opens the sub's chat over the dashboard", async ({ page }) => {
    await expect(pane(page)).toHaveAttribute("data-chat-sheet", "");
    const icon = pane(page).locator(".composer-shell .cs-ib");
    await expect(icon).toHaveCount(1);
    await icon.click();
    await expect(pane(page).locator(".cs-dock")).toHaveAttribute("data-open", "");
    await expect(pane(page).locator(".cs-panel .session-messages")).toContainText("Build the footer");
    await capture(pane(page), "sub-dashboard-desktop-chat");
    await icon.click();
    await expect(pane(page).locator(".cs-dock")).not.toHaveAttribute("data-open", "");
  });

  test("a check's lines stay on one line and the card does not move when the pointer crosses it", async ({ page }) => {
    const card = pane(page).locator(".cdash-checks");
    const rest = (await card.boundingBox())!;
    await pane(page).locator(".cdash-check").first().hover();
    expect(await card.boundingBox()).toEqual(rest);
    const one = await pane(page).locator(".cdash-check code").first().evaluate((el) => getComputedStyle(el).whiteSpace);
    expect(one).toBe("nowrap");
  });

  test("the Brief fades in once, and a reduced-motion user gets a plain fade", async ({ page }) => {
    const card = pane(page).locator(".cdash-brief");
    expect(await card.evaluate((el) => getComputedStyle(el).animationName)).toBe("cdash-sub-in");
    await page.emulateMedia({ reducedMotion: "reduce" });
    expect(await card.evaluate((el) => getComputedStyle(el).animationName)).toBe("cdash-sub-fade");
  });
});

test.describe("an opened sub's own dashboard, phone", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 800 } });

  test.beforeEach(async ({ page }) => {
    await mountViewPhone(page, { view: "sessions", invoke: INVOKE });
    await openChat(page, "sub-1");
    await pane(page).locator(".session-composer").waitFor();
  });

  test("pages as Feed and Progress, opens on Progress with Brief, Changes and Checks, and has no Dashboard tab", async ({ page }) => {
    await expect(pane(page).locator(".cdp-tab")).toHaveText([/^Feed/, /^Progress/]);
    await expect(pane(page).locator('.cdp-tab[data-key="progress"]')).toHaveAttribute("aria-selected", "true");
    const right = pane(page).locator(".cdash-right");
    await expect(right.locator(".cdash-brief")).toBeInViewport();
    await expect(right.locator(".cdash-change")).toHaveCount(2);
    await expect(right.locator(".cdash-check")).toHaveCount(2);
    await capture(page, "sub-dashboard-phone");
  });

  test("the icon in the message box opens the sub's chat as a sheet", async ({ page }) => {
    const icon = pane(page).locator(".composer-shell .cs-ib");
    await expect(icon).toHaveCount(1);
    await icon.tap();
    await expect(pane(page).locator(".cs-dock")).toHaveAttribute("data-open", "");
    await expect(pane(page).locator(".cs-panel .session-messages")).toBeInViewport();
    await page.waitForTimeout(450);
    await capture(page, "sub-dashboard-phone-chat");
  });
});
