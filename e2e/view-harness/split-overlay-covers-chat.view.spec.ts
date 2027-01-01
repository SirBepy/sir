// Reviewed 2027-01-01 (Joe's own todos panel, its dashboard card and its tool are removed): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2027-01-01 (old Dashboard screen, Skills list, token tracker UI and Usage card chart button removed; router default is Chats, harness default route is a blank view): what this spec asserts is unchanged, run after it and passing except the cases red on untouched HEAD (feed-blockers, chat-dashboard, feed-rodge, continue-plan doors).
// Reviewed 2026-12-30 (the Jarvis preview panel and Feed rows list and open every project's pages (preview-panel-selection.ts, shared-mockup-scope.ts, feed-html.ts)): contract unchanged, not re-run: the change only widens the Jarvis chat's preview list.
// Reviewed 2026-12-26 (no small icon on an avatar corner: the header, head and sub-row badges are gone, and an unnamed chat's header is its project alone): what this spec asserts is unchanged, run after it and passing.
// asserts: src/views/sessions/split-panels/split.ts, src/views/sessions/split-panels/split.css, src/views/sessions/preview-panel-selection.ts, src/views/sessions/rail-panel.ts, src/views/sessions/chat-dashboard/status-icon.css
import { test, expect, type Page } from "@playwright/test";
import { capture, mountView, SESSIONS_BASE_INVOKE, sessionInstance, waitForPaneSettled, openChat } from "./harness";

// A narrow desktop window (769px up; below that the app is in phone layout) cannot hold the chat and a panel side by side, so the Preview panel opens OVER the
// chat. The chat's own floating part (the status icon at the composer's corner) sits above the panel
// in z-order, so it is hidden while the panel covers the chat. And the Preview
// tab is never a dead end: with no preview in the chat the tab is dim and opens nothing, and a stored
// "Preview" choice lands on the chat instead of an empty page. Pictures carry SHOT_TAG so a before
// and an after of the same state sit side by side.

const TAG = process.env.SHOT_TAG ?? "now";
const MAIN = sessionInstance({ session_id: "main", name: "Conductor", pid: 201, cwd: "C:/Projects/conductor", project_id: "p-cc", busy: false, awaiting: null });
const SNAP = {
  id: "snap-1", slug: "fixture", title: "Login flow", source: "chat",
  session_id: "main", version: 3, created_at: new Date().toISOString(),
};
const SNAP_FULL = { ...SNAP, html: "<p>hi</p>" };

const invoke = (extra: Record<string, unknown> = {}) => ({
  ...SESSIONS_BASE_INVOKE,
  get_settings: { theme: "void", chatView: "dashboard" },
  list_instances: [MAIN], get_active_sessions: [MAIN],
  list_subchats_on: ["main"],
  get_project_icon: null, get_project_tech: null,
  list_slash_commands: [],
  list_previews: [],
  load_history_page: { events: [], oldest_seq: 0, newest_seq: 0, has_more: false },
  get_session_drafts: { composer: null, auq: null, held: [], held_updated_at: null },
  ...extra,
});

const pane = (page: Page) => page.locator("#session-pane");
const previewTab = (page: Page) => pane(page).locator('.sp-tab[data-sp-k="preview"]');
const panel = (page: Page) => pane(page).locator(".sp-panel");

async function open(page: Page, width: number, extra: Record<string, unknown> = {}, stored?: unknown) {
  await page.setViewportSize({ width, height: 720 });
  await mountView(page, { view: "sessions", chatView: "dashboard", invoke: invoke(extra) });
  if (stored !== undefined) {
    // The old shape: the panel choice remembered per chat, written before the chat lost its previews.
    await page.evaluate((v) => localStorage.setItem("cc.split.active", JSON.stringify(v)), stored);
  }
  await openChat(page, "main");
  await pane(page).locator(".session-composer").first().waitFor();
  await waitForPaneSettled(page);
  await page.waitForTimeout(250);
}

/** Whether the element at the centre of `sel` is the element itself (nothing covers it). */
const onTop = (page: Page, sel: string) =>
  page.evaluate((s) => {
    const el = document.querySelector(s) as HTMLElement | null;
    if (!el) return null;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || getComputedStyle(el).visibility === "hidden") return false;
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return !!hit && (el === hit || el.contains(hit));
  }, sel);

test.describe("split overlay / narrow window (780)", () => {
  test("Preview over the chat hides the chat's floating icon; closing it brings it back", async ({ page }) => {
    await open(page, 780, { list_previews: [SNAP], get_preview: SNAP_FULL });
    await expect(previewTab(page)).not.toHaveAttribute("aria-disabled", "true");
    await expect(pane(page).locator(".cs-ib")).toBeVisible();
    await capture(page, `overlay-${TAG}-780-chat`);

    await previewTab(page).click();
    await expect(panel(page)).toBeVisible();
    await page.waitForTimeout(300);
    await capture(page, `overlay-${TAG}-780-preview-open`);
    // Nothing of the chat's own floating icon draws over the panel.
    expect(await onTop(page, "#session-pane .cs-ib")).not.toBe(true);
    await expect(pane(page).locator(".cs-ib")).toBeHidden();

    await panel(page).locator('[data-sp-act="close"]').click();
    await expect(panel(page)).toBeHidden();
    await expect(pane(page).locator(".cs-ib")).toBeVisible();
  });

  test("with no preview the tab is dim and opens nothing; the chat stays usable", async ({ page }) => {
    await open(page, 780);
    await expect(previewTab(page)).toHaveAttribute("aria-disabled", "true");
    await expect(previewTab(page)).toHaveClass(/is-empty/);
    await capture(page, `overlay-${TAG}-780-no-preview`);
    // force: the tab is aria-disabled (not the disabled attribute), so a real click lands.
    await previewTab(page).click({ force: true });
    await expect(panel(page)).toBeHidden();
    await expect(page.locator(".toast")).toContainText("No previews");
    await expect(pane(page).locator(".cs-ib")).toBeVisible();
    await pane(page).locator(".session-composer .composer-textarea").first().fill("still typing here");
    await expect(pane(page).locator(".session-composer .composer-textarea").first()).toHaveValue("still typing here");
  });

  test("a stored Preview choice for a chat that has no previews lands on the chat", async ({ page }) => {
    await open(page, 780, {}, { main: { panel: "preview", at: Date.now() } });
    await expect(panel(page)).toBeHidden();
    await expect(pane(page).locator(".cs-ib")).toBeVisible();
    await capture(page, `overlay-${TAG}-780-stored-preview`);
  });
});

test.describe("split overlay / wide window", () => {
  test("beside the chat (not over it) the chat icon stays", async ({ page }) => {
    await open(page, 1280, { list_previews: [SNAP], get_preview: SNAP_FULL });
    await previewTab(page).click();
    await expect(panel(page)).toBeVisible();
    await expect(pane(page).locator(".cs-ib")).toBeVisible();
    expect(await onTop(page, "#session-pane .cs-ib")).toBe(true);
  });
});
// Reviewed 2026-12-26 (the working light turns with transform only in a .cs-light child, and a hidden page pauses every animation): what this spec asserts is unchanged, run after it; a red here is also red or flaky on pristine HEAD.
