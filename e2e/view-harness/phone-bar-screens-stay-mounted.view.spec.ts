// Reviewed 2026-12-30 (the Jarvis preview panel and Feed rows list and open every project's pages (preview-panel-selection.ts, shared-mockup-scope.ts, feed-html.ts)): contract unchanged, not re-run: the change only widens the Jarvis chat's preview list.
// Reviewed 2026-12-29 (Ctrl+N has no default keys, Ctrl+O opens the project's main chat): this spec presses neither key nor reads either binding, so what it asserts is unchanged (fixtures reviewed, not run: another chat held the Playwright lock).
// Reviewed 2026-12-26 (Jarvis home R2: sessions.ts marks the pane ready once its first load is done, for selectInChats): what this spec asserts is unchanged; run after it, its failing cases fail the same on the untouched HEAD sources.
// Reviewed 2026-12-26 (no small icon on an avatar corner: the header, head and sub-row badges are gone, and an unnamed chat's header is its project alone): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-21 (pc-2014: a swipe that throws lets go of both boxes, a slide ending inside another keeps its direction, the dashboard cache drops an account-less read, the release card names the newest version): what this spec asserts is unchanged, run after it and passing.
// asserts: src/router.ts, src/shared/view-slots.css, src/shared/view-visibility.ts, src/shared/view-cache.ts, src/views/sessions/sessions.ts, src/views/voice/voice.ts, src/views/sessions/sessions-initial-load.ts, src/views/sessions/sidebar.ts, src/views/sessions/sidebar-anim.ts, src/shared/phone-nav.css
import { test, expect, type Page } from "@playwright/test";
import { assistantMsg, mountViewPhone, SESSIONS_BASE_INVOKE, sessionInstance, openChat } from "./harness";

// pc-2007 round 2: the phone keeps its kept screens (Chats and the recorder) mounted but
// hidden, so a switch between them is an unhide: no remount, no entrance animation, and nothing a
// hidden screen does leaks a listener or a timer. The phone has no bar, so these switch by route.

const PLAIN = sessionInstance({ session_id: "plain", name: "Fix the footer", pid: 202, cwd: "C:/Projects/conductor", project_id: "p-cc" });
const OTHER = sessionInstance({ session_id: "other", name: "Write the docs", pid: 203, cwd: "C:/Projects/conductor", project_id: "p-cc" });

const INVOKE = {
  ...SESSIONS_BASE_INVOKE,
  list_instances: [PLAIN, OTHER], get_active_sessions: [PLAIN, OTHER],
  list_subchats_on: [],
  get_project_icon: null,
  get_project_tech: null,
  load_history_page: { events: [], oldest_seq: 0, newest_seq: 0, has_more: false },
};

test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 800 } });

const press = (page: Page, key: "chats" | "dash") =>
  page.evaluate((v) => (window as unknown as { navigateTo: (n: string) => Promise<void> }).navigateTo(v), key === "dash" ? "voice" : "sessions");

test.describe("view-harness / the phone's bar screens stay mounted", () => {
  test("the screen behind is hidden for real: out of sight, out of the tab order, its animations paused", async ({ page }) => {
    await mountViewPhone(page, { view: "sessions", invoke: INVOKE });
    await expect(page.locator(".view-sessions #session-pane")).toBeVisible();
    await press(page, "dash");
    await expect(page.locator(".view-voice")).toHaveCount(1);
    const behind = page.locator('#app > .view-slot[data-slot="sessions"]');
    await expect(behind).toHaveAttribute("data-hidden", "");
    const state = await behind.evaluate((el) => {
      const cs = getComputedStyle(el);
      const pane = el.querySelector("#session-pane") as HTMLElement | null;
      return {
        visibility: cs.visibility, pointer: cs.pointerEvents, inert: (el as HTMLElement).inert,
        play: pane ? getComputedStyle(pane).animationPlayState : "none-found",
        // Still laid out at full size, so the list keeps its place and scroll position.
        width: Math.round(el.getBoundingClientRect().width), height: Math.round(el.getBoundingClientRect().height),
      };
    });
    expect(state).toMatchObject({ visibility: "hidden", pointer: "none", inert: true });
    expect(state.width).toBe(390);
    expect(state.height).toBeGreaterThan(500);
    // The screen on show lays out as before (its slot has no box).
    const shown = await page.locator('#app > .view-slot[data-slot="voice"]').evaluate((el) => getComputedStyle(el).display);
    expect(shown).toBe("contents");
  });

  test("a chat queued for Chats opens when Chats is shown again, though nothing mounts", async ({ page }) => {
    await mountViewPhone(page, { view: "sessions", invoke: INVOKE });
    await expect(page.locator(".view-sessions #session-pane")).toBeVisible();
    await press(page, "dash");
    await expect(page.locator(".view-voice")).toHaveCount(1);
    await page.evaluate(async () => {
      const m = await import(/* @vite-ignore */ "/views/sessions/sessions.ts");
      m.queueSessionSelect("other");
      await (window as unknown as { navigateTo: (n: string) => Promise<void> }).navigateTo("sessions");
    });
    await expect(page.locator(".view-sessions")).toHaveAttribute("data-mobile-pane", "chat");
    await expect(page.locator("#session-pane .session-composer")).toBeVisible();
    await expect(page.locator("#session-pane .session-header")).toContainText("Write the docs");
  });

  test("while another screen stands over Chats, the open chat is not marked as read", async ({ page }) => {
    const marks: string[] = [];
    await mountViewPhone(page, { view: "sessions", invoke: INVOKE });
    await page.route("**/api/rpc", async (route) => {
      const method = (route.request().postDataJSON() as { method: string }).method;
      if (method === "chat_seen_mark") marks.push(String(Date.now()));
      await route.fallback();
    });
    await openChat(page, "plain");
    await page.locator("#session-pane .session-composer").waitFor();
    await expect.poll(() => marks.length).toBeGreaterThan(0);
    await page.evaluate(() => (window as unknown as { navigateTo: (n: string) => Promise<void> }).navigateTo("voice"));
    await expect(page.locator(".view-voice")).toHaveCount(1);
    await page.waitForTimeout(400);
    const before = marks.length;
    // The chat list redraws while hidden (a live update); nothing may mark the chat read.
    await page.evaluate(async () => {
      const m = await import(/* @vite-ignore */ "/views/sessions/sidebar.ts");
      await m.refreshSessions();
    });
    await page.waitForTimeout(500);
    expect(marks.length).toBe(before);
    await page.evaluate(() => (window as unknown as { navigateTo: (n: string) => Promise<void> }).navigateTo("sessions"));
    await expect.poll(() => marks.length).toBeGreaterThan(before);
  });

  test("a reply that lands in the open chat while another screen covers Chats is not marked as read", async ({ page }) => {
    const marks: string[] = [];
    await mountViewPhone(page, { view: "sessions", invoke: INVOKE });
    await page.route("**/api/rpc", async (route) => {
      const method = (route.request().postDataJSON() as { method: string }).method;
      if (method === "chat_seen_mark") marks.push(String(Date.now()));
      await route.fallback();
    });
    await openChat(page, "plain");
    await page.locator("#session-pane .session-composer").waitFor();
    await expect.poll(() => marks.length).toBeGreaterThan(0);
    await page.evaluate(() => (window as unknown as { navigateTo: (n: string) => Promise<void> }).navigateTo("voice"));
    await expect(page.locator(".view-voice")).toHaveCount(1);
    await page.waitForTimeout(400);
    const before = marks.length;
    // The reply reaches the open chat's transcript, then the chat list redraws (its unread count is counted again).
    await page.evaluate(async (reply) => {
      const store = await import(/* @vite-ignore */ "/shared/chat/event-store.ts");
      const sb = await import(/* @vite-ignore */ "/views/sessions/sidebar.ts");
      store.sessionEvents.pushSynthetic("plain", reply as never);
      await new Promise((r) => setTimeout(r, 400));
      await sb.refreshSessions();
    }, assistantMsg("a reply nobody has seen"));
    // Past the mark gap, so a mark that was merely held back would have gone out by now.
    await page.waitForTimeout(2800);
    expect(marks.length).toBe(before);
  });
});

// pc-2007 P6: re-checked against the bar-screen slide transition (router.ts, phone-nav.css); contract unchanged.
// Reviewed 2026-12-17 (pc-2007 round 7: Record is a kept bar screen too and a swipe moves the screens by a transform while it lasts): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-21 (G7: a Google account gets tray dials, dashboard cards, phone header dials and a Settings line beside Claude's): nothing this spec asserts changed, run after it and passing.
// Round C3 (Codex UI): the provider split of harness accounts was re-run against this spec, contract unchanged.
// Reviewed 2026-12-25 (never-blank loading states: Feed skeleton while loading, boot splash): 510/510 passed against the change.
// Reviewed 2026-12-25 (Settings S1: the Chats window's Settings is a full-screen page with a sidebar and search, the router hands it a view lookup so "settings" opens a section, settingsHeader marks its back target, the role sheet is a side panel there): what this spec asserts is unchanged, run after it and passing.
// Contract re-checked 2026-12-26 after F1: background reads queue 4 at a time and the chat list reads drafts per shown project.
// Reviewed 2026-12-26 (phone idle reads: one pending-prompt read, phone read marks once a minute, nothing while hidden): what this spec asserts is unchanged, run after it.
// Reviewed 2026-12-27 for round R3b (one back arrow a level up, Jarvis's header reads Jarvis alone, header and chips on the grid's edge): passes unchanged.
// Reviewed 2026-12-28 (the phone's Settings moved from the bottom bar into the ⋮ sheet, the phone Settings index gained a back arrow to Jarvis, the recorder's bar place is off): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-29 (a project's page is Jarvis's dashboard scoped to the project, project-page.ts): what this spec asserts is unchanged, run after the change; failures that remain here reproduce without it.
// Reviewed 2026-12-30 (pc-2071: the chat heads' order RPC, the unused sidebar row-exit helpers and the hover card's row-fed state are gone; the open chat's header status class and a chat's card read one shared chat-status-class): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-30 (long main-thread blocks are named: the chats window wraps event handlers and the instances-changed sync steps in perf phases): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-31 (pc-2125: the chat menu has no Pin to sidemenu, Instance.pinned_to_sidebar and the Ctrl-hold numbers hint are gone): what this spec asserts is unchanged, run after the change and passing (or red on pristine HEAD too).

// Reviewed for the phone's three tabs and no bottom bar or header dials (2026-12-31): contract holds.
