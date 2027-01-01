// Reviewed 2027-01-01 (old Dashboard screen, Skills list, token tracker UI and Usage card chart button removed; router default is Chats, harness default route is a blank view): what this spec asserts is unchanged, run after it and passing except the cases red on untouched HEAD (feed-blockers, chat-dashboard, feed-rodge, continue-plan doors).
// Reviewed 2026-12-28 (a project's draft goes to Jarvis, tagged with the project, while a Jarvis runs): these specs run with no Jarvis chat, so what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-11 (the phone's bottom bar is one global navigation bar on the top-level screens only, and the phone has no burger menu): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-08 (a repo group's face is its home repo's icon, the stack icon without one): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-07 (the phone's Hidden chats and New chat stand under the stack behind a divider, and the bottom bar is navigation): nothing this spec asserts changed, run after it and passing.
// Reviewed 2026-12-07 (the model and effort picker is a row of buttons, a popup on a phone): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-06 (a chat waiting to become a main chat reads as one at once): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-05 (pc-1929, plain-chat look and the Detailed / Normal view): run in the full view-harness after the change and passes.
// Reviewed 2026-12-05 (every put-away asks first, and the phone can reopen a put-away main chat): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-04 (a main chat is titled by its project, and Change character is now Change sounds, which a sub does not have): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-04 (character portraits, initials and the model battery gave way to the chat type icon, and the sub count line left the hover card): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-04 (the phone draws a main chat as three swipe pages under a name-and-menu header): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-02 (one shared scrollbar, src/styles/scrollbar.css, replaces the per-surface scrollbar rules): nothing this spec asserts changed, and it passes.
// asserts: src/views/sessions/project-main-chats.ts, src/views/sessions/active-session-mount.ts, src/views/sessions/active-session-statusbar.ts, src/views/sessions/session-statusbar.css, src/views/sessions/group-git-resolve.ts
// Reviewed 2026-12-28 (Ctrl+N and the project page's "+ New main chat" open a main chat of the project's own, a draft flagged newMainChat that never routes to Jarvis): nothing this spec asserts changed; run after the change and it passes.
import { test, expect, type Page } from "@playwright/test";
import { chatsLoaded, mountView, openChat, SESSIONS_BASE_INVOKE, sessionInstance } from "./harness";

// A repo group's main chat is the main chat of its home repo (project-groups.md, steps 2 and 4):
// its statusbar draws one combined git chip instead of the repo's own. A plain chat in a member
// repo keeps the repo's own chip.

const HOME = "C:/Projects/zng-app";
const API = "C:/Projects/zng-api";
const SOLO = "C:/Projects/solo";

const MAIN = sessionInstance({ session_id: "main-1", name: "Group work", pid: 101, cwd: HOME, project_id: "p-app", awaiting: "done" });
const MEMBER_MAIN = sessionInstance({ session_id: "api-main", name: "Api work", pid: 102, cwd: API, project_id: "p-api", awaiting: "done" });
const MEMBER_PLAIN = sessionInstance({ session_id: "app-plain", name: "Plain in app", pid: 103, cwd: HOME, project_id: "p-app", awaiting: "done" });
const SOLO_MAIN = sessionInstance({ session_id: "solo-main", name: "Solo work", pid: 104, cwd: SOLO, project_id: "p-solo", awaiting: "done" });

const PROJECTS = [
  { id: "p-app", path: HOME, name: "zng-app", default_model: null, default_effort: null, main_chat_id: "main-1" },
  { id: "p-api", path: API, name: "zng-api", default_model: null, default_effort: null, main_chat_id: "api-main" },
  { id: "p-solo", path: SOLO, name: "solo", default_model: null, default_effort: null, main_chat_id: "solo-main" },
];
const GROUP = {
  id: "g1", name: "Zirtue", repos: ["p-app", "p-api"], home_repo_id: "p-app", created_at: 1760000000,
  defaults: { preferred_account_id: null, tracker: null, mcp_servers: [], broker_services: null },
};

async function open(page: Page, active: string): Promise<void> {
  const sessions = [MAIN, MEMBER_MAIN, MEMBER_PLAIN, SOLO_MAIN];
  await page.setViewportSize({ width: 1280, height: 800 });
  await mountView(page, {
    view: "sessions",
    invoke: {
      ...SESSIONS_BASE_INVOKE,
      list_instances: sessions,
      get_active_sessions: sessions,
      list_subchats_on: ["main-1", "api-main", "solo-main"],
      list_projects: PROJECTS,
      list_repo_groups: [GROUP],
      get_git_info: { branch: "main", ahead: 2, behind: 0, dirty: 0 },
      get_git_dirty: { dirty: 0 },
      load_history_page: { events: [], oldest_seq: 0, newest_seq: 0, has_more: false },
    },
  });
  await chatsLoaded(page, [active]);
}

test.describe("view-harness / a repo group's main chat", () => {
  test("the group's main chat swaps the repo's git chip for one group chip, a member's chat keeps its own", async ({ page }) => {
    await open(page, "main-1");
    await openChat(page, "main-1");
    await expect(page.locator("#session-pane .sb-group-git-btn")).toBeVisible();
    await expect(page.locator("#session-pane .sb-group-git-btn")).toContainText("Zirtue");
    await openChat(page, "app-plain");
    await expect(page.locator("#session-pane .sb-git-btn")).toBeVisible();
    await expect(page.locator("#session-pane .sb-group-git-btn")).toHaveCount(0);
  });
});

// Reviewed 2026-12-14 (a question for the open chat folds the phone's fanned stack): nothing this spec asserts changed, run after it and passing.
// Rechecked 2026-12-17: touch sizing now needs (pointer: coarse) too, and this spec's contract still holds.
// Reviewed 2026-12-21 (the phone's group chip: resolveGroupGit reads the groups from get_settings there): the desktop chip this spec asserts is unchanged, run after it and passing.
// Rechecked 2026-12-21 (the group popover resets when dismissed, and a settings reply with no groups is retried): the chip this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-23 (Google provider mark on the model chip and phone header, provider-marked slash rows): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-27 for round R3b (one back arrow a level up, Jarvis's header reads Jarvis alone, header and chips on the grid's edge): passes unchanged.
// Reviewed 2026-12-27: still holds with a chat open drawing only its newest 200 cached events (chat-open-window.ts).
// Reviewed 2026-12-27 for round R4 (on the desktop Jarvis has no bars across the top: its header shows only the detached window's menu button and its chips sit under the message box; a project's and a sub's chat keep both bars; Ctrl+Shift+D opens the project page in place): passes unchanged.
// Reviewed 2026-12-28 (Jarvis's subs list under the project they run in, chats-by-project-model.ts chatHome): contract unchanged, run and passing.
// Reviewed 2026-12-28 (the Jarvis chat's desktop dashboard is parked, not disposed, while another chat or a project page is open, and its transcript is pinned in the pane cache; any other chat's dashboard still goes with its pane): what this spec asserts is unchanged, run after it and passing (or red on pristine HEAD too).
// Reviewed 2026-12-29 (a project's page is Jarvis's dashboard scoped to the project, project-page.ts): what this spec asserts is unchanged, run after the change; failures that remain here reproduce without it.
// Reviewed 2026-12-30 (pc-2100/2106/2097: a draft with no Jarvis and no main chat goes to Jarvis, one shared repoOfFolder helper): what this spec asserts is unchanged, run after the change and passing.
