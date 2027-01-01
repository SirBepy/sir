// Reviewed 2026-12-26 (an unnamed sub's header keeps its "Subchat of" line: the unnamed rule skips .is-sub-view): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-26 (no small icon on an avatar corner: the header, head and sub-row badges are gone, and an unnamed chat's header is its project alone): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-11 (a group main chat's Your Todos cards carry the Drafts panel's repo chip; repoChipHtml takes any row): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-08 (a repo group's face is its home repo's icon, the stack icon without one): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-06 (a switch to main chat that waits for the chat's work to end, and the open header following it in place): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-06 (the phone chat's controls: one bottom sheet, no FAB, the chat heads' buttons in a bottom bar, the desktop model chip in the statusline): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-04 (the unused Subchats card was deleted): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-04 (character portraits, initials and the model battery gave way to the chat type icon, and the sub count line left the hover card): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-04 (the phone draws a main chat as three swipe pages under a name-and-menu header): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-03 (shared message field: every box is one component, Send only sends, attachments sit inside the field): run after the change and it passes.
// asserts: src/views/sessions/session-header.ts, src/views/sessions/session-header.css, src/views/sessions/header-account-chip.ts
import { test, expect, type Page } from "@playwright/test";
import { capture, mountView, SESSIONS_BASE_INVOKE, sessionInstance, waitForPaneSettled, openChat } from "./harness";

// Project groups, step 6: a group main chat's header names the account the chat bills. A plain
// chat's header carries none. (The drafts of a group were listed with a repo chip in the Drafts
// panel, which round 10 of the topic cards removed; a draft is a Feed card now.)

const ACCOUNT = {
  id: "acct-1", label: "zirtue max", colour: "#4c9eff", icon: "sparkle", config_dir: "", chrome_profile_dir: "",
  email: "joe@example.com", org_uuid: "o", subscription_tier: "claude_max", created_at: "2026-01-01T00:00:00Z",
  fleet_eligible: false, kind: "subscription",
};
const SECOND = { ...ACCOUNT, id: "acct-2", label: "personal", colour: "#d97757" };
const MAIN = sessionInstance({ session_id: "main", name: "Main", pid: 201, cwd: "C:/work/zng-app", project_id: "p1", account_id: "acct-1" });
const PLAIN = sessionInstance({ session_id: "plain", name: "Fix the footer", pid: 202, cwd: "C:/work/zng-app", project_id: "p1", account_id: "acct-1" });
const SESSIONS = [MAIN, PLAIN];
const GROUP = {
  id: "g1", name: "Zirtue", repos: ["p1", "p2"], home_repo_id: "p1", created_at: 1760000000,
  defaults: { preferred_account_id: null, tracker: null, mcp_servers: [], broker_services: null },
};
const INVOKE = {
  ...SESSIONS_BASE_INVOKE,
  list_instances: SESSIONS, get_active_sessions: SESSIONS,
  list_accounts: [ACCOUNT],
  list_projects: [
    { id: "p1", path: "C:/work/zng-app", name: "zng-app", main_chat_id: "main" },
    { id: "p2", path: "C:/work/zng-api", name: "zng-api", main_chat_id: null },
  ],
  list_repo_groups: [GROUP],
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

test.describe("view-harness / header of a group main chat", () => {
  test("shows the group name and the account the chat bills", async ({ page }) => {
    await open(page, "main");
    const header = page.locator("#session-pane .session-header");
    await expect(header).toHaveClass(/is-group-main/);
    await expect(header.locator(".meta-proj")).toHaveText("Zirtue");
    const chip = header.locator(".meta-acct .header-account-chip");
    await expect(chip).toBeVisible();
    await expect(chip).toContainText("Zirtue max");
    await expect(chip).toHaveAttribute("title", "Billed to Zirtue max");
    await capture(page, "group-header-account");
  });

  // The statusline names the account once there are two to tell apart; the header's tag then
  // stands down. Counted over both places so "twice" and "nowhere" each fail.
  for (const width of [1280, 600]) {
    for (const [accounts, where] of [[[ACCOUNT, SECOND], ".session-statusbar .sb-account"], [[ACCOUNT], ".header-account-chip"]] as const) {
      test(`at ${width}px with ${accounts.length} account(s) the account shows once`, async ({ page }) => {
        await page.setViewportSize({ width, height: 800 });
        await mountView(page, { view: "sessions", invoke: { ...INVOKE, list_accounts: [...accounts] } });
        await openChat(page, "main");
        await page.locator("#session-pane .session-composer").waitFor();
        await waitForPaneSettled(page);
        // The phone-width main chat draws swipe pages with no header tag or statusline; pin the plain pane.
        await page.locator("#session-pane").evaluate((el) => el.closest(".session-pane")?.setAttribute("data-chat-view", "messages"));
        const pane = page.locator("#session-pane");
        await expect(pane.locator(where)).toBeVisible();
        await expect(pane.locator(".sb-account:visible, .header-account-chip:visible")).toHaveCount(1);
      });
    }
  }

  test("a plain chat's header has no account chip", async ({ page }) => {
    await open(page, "plain");
    await expect(page.locator("#session-pane .session-header .header-account-chip")).toHaveCount(0);
  });
});
// Reviewed 2026-12-12 (topic cards round 10, Drafts panel removed): the contract this spec asserts still holds.
// Reviewed 2026-12-18 (the header's project face fills its own icon after a repaint): what this spec asserts is unchanged.
// Reviewed 2026-12-23 (Google provider mark on the model chip and phone header, provider-marked slash rows): what this spec asserts is unchanged, run after it and passing.
// Round C3 (Codex UI): the provider split of harness accounts was re-run against this spec, contract unchanged.

// Reviewed 2026-12-26 (Round R3a: the chat heads are gone, syncChats replaces renderSidebar, Jarvis is the way into a chat): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-27 for round R3b (one back arrow a level up, Jarvis's header reads Jarvis alone, header and chips on the grid's edge): passes unchanged.
// Reviewed 2026-12-29 (a project's page is Jarvis's dashboard scoped to the project, project-page.ts): what this spec asserts is unchanged, run after the change; failures that remain here reproduce without it.

// Reviewed 2026-12-30 (a sub's back control is the arrow and its project's face in one pill, subchat-view.ts): what this spec asserts is unchanged, run after the change and passing.
// Reviewed 2026-12-30 (pc-2095: Jarvis's phone header gets a mic in its lead slot only where the Android voice bridge exists; phone-nav's recorder paint moved to a shared helper): nothing this spec asserts changed (fixtures reviewed, not run: another chat held the Playwright lock).

// Reviewed for the phone's three tabs and no bottom bar or header dials (2026-12-31): contract holds.
