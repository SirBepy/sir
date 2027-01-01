// Reviewed 2027-01-01 (old Dashboard screen, Skills list, token tracker UI and Usage card chart button removed; router default is Chats, harness default route is a blank view): what this spec asserts is unchanged, run after it and passing except the cases red on untouched HEAD (feed-blockers, chat-dashboard, feed-rodge, continue-plan doors).
// Reviewed 2026-12-30 (a project page's Ship card, `ship` zone in dashboard-model.ts and dashboard-zones.ts, `ship` figures in project-scope-source.ts, shipPending in dash-sections.ts, a Settings switch in chat-defaults.ts): nothing this spec asserts changed; the zone draws only on a project's page; ran after the change, and failures that remain (chat-dashboard:176, jarvis-screen:20) reproduce on pristine HEAD.
// Reviewed 2026-12-25 (Settings S3): Chat defaults lost its default model, effort and offered-models fields to Models & effort; the compaction fields asserted here are untouched.
// Reviewed 2026-12-15 (a session review switch was added to Chat defaults): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-15 (a vault sync switch was added to Chat defaults): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-05 (pc-1929, plain-chat look and the Detailed / Normal view): run in the full view-harness after the change and passes.
// Reviewed 2026-12-05 (every put-away asks first, and the phone can reopen a put-away main chat): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-04 (the unused Subchats card was deleted): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-04 (character portraits, initials and the model battery gave way to the chat type icon, and the sub count line left the hover card): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-04 (Turn into main chat): chat-menu-items.ts offers it where no main chat covers the project and keeps Use subchats only on a main chat; nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-04 (phone reads for the dashboard: background re-reads and new phone transport rows): nothing asserted here changed, run after it and passing.
// Reviewed 2026-12-01 (project groups, step 7: project settings rows gained from-group tags and a Broker services row): nothing this spec asserts changed, and it passes.
// Reviewed 2026-11-25 (model and effort are words, not battery glyphs; the desktop chat header is one line with one text chip): nothing this spec asserts changed, and it passes in the full view-suite run.
// Reviewed 2026-11-23 (project settings gained a Payment group block; Models & providers' role sheet now mounts through sheet-controller.ts): nothing this spec asserts changed, and it passes in the run of every spec that depends on those files.
// Reviewed 2026-11-22 (Turn into a project, pc-1806 step 8): chat-menu-items.ts gained one menu item, shown only for a No project chat; nothing this spec asserts changed, and it passes in the run of every spec that depends on that file.
// Reviewed 2026-11-21 (put away, pc-1806 step 5): a project's main chat that the daemon put away (hidden_at) joins the Hidden view with a Paused badge, opens read-only, and its Close reads Put away; nothing this spec asserts changed (its chats carry no hidden_at), and it passes in the run of every spec that depends on those files.
// Reviewed 2026-12-04 (pc-1782: the offload switch's label and tooltip now cover test subs too): nothing this spec asserts changed; run after the change and it passes (the later wording of what stays home is tooltip text only).
// Reviewed 2026-11-15: Chat defaults gained a Dashboard: Autopilot picks switch; nothing this spec asserts changed, and it passes (full run of the dependent specs).
// Reviewed 2026-11-14 (pc-1744, the palette's per-project New chat in rows and their startNewSessionInProject/startNewChatInProject helpers are removed): nothing this spec asserts changed; run after the change and it passes.
// Reviewed 2026-11-13 (project settings lost the Check a sub's work row, Connectors became 'claude.ai connectors' with a hint, a group's divider skips hidden groups, a draft's rail holds only This chat): nothing this spec asserts changed, and it passes.
// Reviewed 2026-11-13 (chat view toggle): shortcuts.ts gains an unbound toggle-chat-view def (palette row "Toggle Dashboard / Messages", desktop-only, registered in sessions-dom-wiring.ts) and chat-defaults saves the Chat view through chat-view-pref's saveChatView; nothing this spec asserts changed, and it passes.
// Reviewed 2026-11-12: closeChat now resolves true or false instead of nothing and its callers ignore it; nothing this spec asserts changed (not run here).
// Reviewed 2026-11-12 (the /close quick-reply chip and the close-failed state are removed from the sessions list, hover card and chat chrome): nothing this spec asserts changed. It passes.
// asserts: src/views/sessions/chat-menu-items.ts, src/views/command-palette/sources.ts, src/views/settings/subviews/chat-defaults/chat-defaults.ts, src/views/sessions/project-dashboard/project-config/rows.ts, src/views/sessions/project-dashboard/project-config/project-settings.ts, src/shared/auto-compact.ts
// Rechecked with the project Browser setting (2026-12-08): this contract is unchanged.
// Reviewed 2026-12-15 (Chat defaults gained a Brain replaces Auto Memory switch): nothing this spec asserts changed, and it passes.
import { test, expect, type Page } from "@playwright/test";
import { capture, invokeCalls, mountView, openPaletteFor, paletteRow, SESSIONS_BASE_INVOKE, sessionInstance, userMsg, assistantMsg, openChat } from "./harness";

// "Compact now" sits in the chat menu (the palette carries the same rows) for a
// main chat only, and the compaction setting lives in Settings > Chat defaults
// and the project's config page. Unit tests cover the logic; this drives the
// real menu and pages.

const CWD = "C:/Projects/cv-site";
const MAIN = sessionInstance({ session_id: "main", name: "CV redesign", pid: 101, cwd: CWD });
const PLAIN = sessionInstance({ session_id: "plain", name: "Plain chat", pid: 110, cwd: CWD });

function history(id: string): unknown {
  const events = [userMsg(`ask for ${id}`), assistantMsg(`${id} says hello`)];
  return { events, oldest_seq: 0, newest_seq: events.length, has_more: false };
}

async function mountChat(page: Page, openId: string): Promise<void> {
  const sessions = [MAIN, PLAIN];
  await page.setViewportSize({ width: 1280, height: 800 });
  await mountView(page, {
    view: "sessions",
    invoke: {
      ...SESSIONS_BASE_INVOKE,
      list_instances: sessions,
      get_active_sessions: sessions,
      list_subchats_on: ["main"],
      list_pending_prompts: [],
      get_session_drafts: { composer: null, auq: null, held: [], held_updated_at: null },
      load_history_page: history(openId),
      context_status: { model: "claude-opus-5", window: 1_000_000, occupancy: 340_000, remaining: 660_000, pct_used: 34, pct_left: 66 },
      list_slash_commands: [],
      list_auto_accept: [],
      confirm_question_rendered: null,
      compact_now: { ok: true },
    },
  });
  await openChat(page, openId);
  await expect(page.locator("#session-pane .session-header .title")).toHaveText(openId === "main" ? "cv-site" : "Plain chat");
  await page.locator(".session-composer .cc-typing-input").waitFor({ state: "attached" });
}

test("a main chat's menu has Compact now and running it calls compact_now", async ({ page }) => {
  await mountChat(page, "main");
  await openPaletteFor(page, "Compact now");
  const row = paletteRow(page, "Compact now");
  await expect(row).toBeVisible();
  await capture(page, "compact-now-palette-main-chat");
  await row.click();
  await expect.poll(async () => (await invokeCalls(page)).filter((c) => c.cmd === "compact_now")).toEqual([
    { cmd: "compact_now", args: { sessionId: "main" } },
  ]);
});

test("a plain chat's Compact now is greyed out with its reason and calls nothing", async ({ page }) => {
  await mountChat(page, "plain");
  await openPaletteFor(page, "Compact now");
  const row = paletteRow(page, "Compact now");
  await expect(row).toBeVisible();
  await expect(row).toContainText("main chat");
  await row.click({ force: true });
  expect((await invokeCalls(page)).filter((c) => c.cmd === "compact_now")).toEqual([]);
});

test("the project's config page shows the compaction switch and size in force", async ({ page }) => {
  await page.setViewportSize({ width: 600, height: 1100 });
  const cwd = "C:/work/demo";
  await mountView(page, {
    view: "settings-appearance",
    invoke: {
      list_accounts: [],
      resolve_project_account: null,
      get_ticket_tracker: null,
      list_projects: [{ id: "p1", path: cwd }],
      get_settings: { autoCompact: { tokens: 400000, projects: { p1: { on: false } } } },
    },
  });
  await page.locator(".kit-row").first().waitFor();
  await page.evaluate(async (projectCwd) => {
    const { renderProjectSettings } = await import("/views/sessions/project-dashboard/project-config/project-settings.ts");
    const host = document.createElement("div");
    host.id = "project-config-host";
    host.style.width = "270px";
    document.body.appendChild(host);
    await renderProjectSettings(host, projectCwd);
  }, cwd);
  await page.locator("#project-config-host #chatDefaultModelControl .vs").waitFor({ state: "visible" });
  await expect(page.locator("#compactOn")).not.toBeChecked();
  await expect(page.locator("#compactK")).toHaveValue("400");
  await capture(page.locator("#project-config-host"), "compaction-project-settings");
});

test("Settings > Chat defaults shows the compaction switch and size", async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 1000 });
  await mountView(page, { view: "settings-chat-defaults", invoke: { get_settings: { autoCompact: { tokens: 350000 } } } });
  await page.locator(".view-settings-chat-defaults").waitFor();
  await expect(page.locator("#chatDefaultsCompactOn")).toBeChecked();
  await expect(page.locator("#chatDefaultsCompactK")).toHaveValue("350");
  await capture(page.locator(".view-settings-chat-defaults"), "compaction-chat-defaults");
});
// Checked after the visible app name became Sir: nothing here asserts the old name.
// Reviewed 2026-12-11 (the chat sheet status icon, behind the off-by-default chatSheet setting; the status line text moved into shared/chat/status-line.ts): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-11 (round 7: the chat sheet is on for every desktop chat, no setting, the 0.2.171 What's new entry): what this spec asserts is unchanged, and it passes.

// Reviewed 2026-12-11 (the phone draws no latest-message strip, and its Settings row is gone): what this spec asserts is unchanged, run after it and passing.

// Re-run green 2026-12-15 after the project rail's account, tracker, browser and payment group selects became cc-select; contract unchanged.

// Checked 2026-12-15: the Chat defaults review switch tooltip gained a sentence; nothing here asserts its text.

// Reviewed 2026-12-18 (a Plan card line opens its sub as a float window or one box under the line, Settings > Chat defaults > Open a sub as; the list is 324px): what this spec asserts is unchanged; run alone after the change, passing.
// S1f: re-checked, a Google (Harness) account changes none of this spec's contract.
// reviewed for the Jarvis screen zones (S4): the contract asserted here is unchanged
// Reviewed for the project settings Worktrees group (R4): this spec's contract is unaffected.
// Reviewed 2026-12-26 (Jarvis home R5a: every project's asks are Feed cards on the Jarvis chat only, sorted above the news; its Needs you, tiles and Plan card are gone): nothing this spec asserts changed for a chat that is not Jarvis.
// Reviewed 2026-12-29 (a project's page is Jarvis's dashboard scoped to the project, project-page.ts): what this spec asserts is unchanged, run after the change; failures that remain here reproduce without it.
// Reviewed 2026-12-30 (the project page's right column gains a Todos chart card, todos zone + ProjectStatsSource): what this spec asserts is unchanged, run after the change; failures that remain here reproduce on HEAD without it.
// Reviewed 2026-12-30 (a project page's Previews card, `previews` zone in dashboard-model.ts and dashboard-zones.ts, a Settings switch in chat-defaults.ts): nothing this spec asserts changed; the zone draws only on a project's page; ran after the change, and failures that remain here (feed-blockers, chat-dashboard, jarvis-screen, jarvis-feed-faces phone) reproduce on pristine HEAD.
// Reviewed 2026-12-30 (the project page's Chat-made cards zone, chat-dashboard/custom-cards-card.ts, and dash-cards.ts/paging.ts taking a narrower ctx): what this spec asserts is unchanged, run after the change; the zone draws only on a project's page, which this spec does not open. Failures that remain here (status-single held-count, feed-blockers, jarvis-screen, feed-faces) are on cards this change does not touch.
// Reviewed 2026-12-31 (pc-2125: the chat menu has no Pin to sidemenu, Instance.pinned_to_sidebar and the Ctrl-hold numbers hint are gone): what this spec asserts is unchanged, run after the change and passing (or red on pristine HEAD too).
// Reviewed 2027-01-01 (the Autopilot picks card, its settings row and its phone count are removed): nothing this spec asserts involves that card.
// Reviewed with the phone settings writes (setting-write.ts): this spec's contract still holds.
