// asserts: src/views/sessions/chat-menu-items.ts, src/views/sessions/sidebar-ctx-menu.ts
import { test, expect } from "@playwright/test";
import { SESSIONS_BASE_INVOKE, sessionInstance, mountView, chatsLoaded, openChat } from "./harness";

// The chat menu drawn by the real sessions view, opened the way the app opens it: a right-click on
// the open chat's header title, which carries data-chat-menu-id.

function instance(over: Parameters<typeof sessionInstance>[0] = {}) {
  return sessionInstance({
    cwd: "C:/Projects/claude_usage_in_taskbar", name: "Session card round six chips", ...over,
  });
}

const SESSIONS = [
  instance(),
  instance({ session_id: "s2", cwd: "C:/Projects/zng-app", name: "TruStage flag scope", model: "claude-sonnet-5" }),
];

async function mountSessions(page: import("@playwright/test").Page): Promise<void> {
  await mountView(page, {
    view: "sessions",
    invoke: { ...SESSIONS_BASE_INVOKE, list_instances: SESSIONS, get_active_sessions: SESSIONS },
  });
  await chatsLoaded(page);
}

test.describe("view-harness / chat menu", () => {
  test("right-click on the open chat's title opens the flat three-item menu, with no Freeze item", async ({ page }) => {
    await mountSessions(page);
    await openChat(page, "s1");
    const title = page.locator("#session-pane .session-header .title");
    await expect(title).toHaveAttribute("data-chat-menu-id", "s1");
    await title.click({ button: "right" });
    await expect(page.locator(".session-ctx-menu")).toBeVisible();
    await expect(page.locator(".session-ctx-menu .smore-item")).toHaveText(["Copy PID", "Hide chat", "Close session"]);
  });
});

// S1f: re-checked, a Google (Harness) account changes none of this spec's contract.
// Reviewed 2026-12-29 (a project's page is Jarvis's dashboard scoped to the project, project-page.ts): what this spec asserts is unchanged, run after the change; failures that remain here reproduce without it.
// Reviewed 2026-12-31 (pc-2125: the chat menu has no Pin to sidemenu, Instance.pinned_to_sidebar and the Ctrl-hold numbers hint are gone): what this spec asserts is unchanged, run after the change and passing (or red on pristine HEAD too).
// Reviewed 2026-12-31 (the characters feature is gone: no character pick, portrait or sounds item, Characters page or phone sounds toggle): what this spec asserts is unchanged, run after the change and passing (or red on pristine HEAD too).
