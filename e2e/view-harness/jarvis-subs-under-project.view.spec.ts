// Reviewed 2026-12-31 (the done count covers the past 48 hours, not since midnight; this spec asserts no done count): contract unchanged.
// Reviewed 2026-12-30 (jarvisProjects draws a waiting chat in the queued slot its own note, not "queued"; slots and counts unchanged): contract unchanged.
// Reviewed 2026-12-30 (jarvisProjects keeps a put-away project's asking chat; no fixture here is put away): contract unchanged.
// Reviewed 2026-12-29 (the phone reads the attention queue, so its Jarvis Feed draws every project's asks: jarvis-source.ts, jarvis-model.ts): contract unchanged, run and passing.
// asserts: src/views/sessions/chats-by-project-model.ts, src/views/sessions/chat-dashboard/jarvis-source.ts, src/views/sessions/chat-dashboard/projects-card-pops.ts
import { test, expect } from "@playwright/test";
import { sessionInstance } from "./harness";
import { openJarvis } from "./visual-review-scenes";

// Jarvis is the one main chat, so every sub's main chat is Jarvis. The Projects card listed them all under Jarvis's own
// folder (Joe, 2026-12-28: "Why the fuck isn't it in Claude Conductor? Where it should be?"). Each now sits on the row of
// the project it runs in, a group's member repos on the group's row, and Jarvis's folder draws no row.

const JV = "C:/Users/joe/AppData/Roaming/sir/jarvis-home";
const CC = "C:/Projects/claude_conductor";
const ZNG = "C:/Projects/zng-app";
const ZAPI = "C:/Projects/zirtue-api";
const proj = (id: string, name: string, path: string) => ({ id, name, path, avatar: null, created_at: "", last_active_at: null, main_chat_id: id === "p-jv" ? "jarvis" : null });
const row = (id: string, name: string, cwd: string, project_id: string, over: Record<string, unknown> = {}) =>
  sessionInstance({ session_id: id, name, cwd, project_id, busy: false, awaiting: null, subchat_of: "jarvis", ...over } as never);
const ROWS = [
  sessionInstance({ session_id: "jarvis", name: "Jarvis", cwd: JV, project_id: "p-jv", jarvis: true, busy: true } as never),
  row("cc1", "Sidebar grouping fix", `${CC}/.claude/worktrees/sub-1/tree`, "p-cc", { busy: true }),
  row("cc2", "Project dashboard fix", `${CC}/.claude/worktrees/sub-2/tree`, "p-cc", { awaiting: "question" }),
  row("z1", "Loan screen", ZNG, "p-zng", { busy: true }),
  row("z2", "Payments endpoint", ZAPI, "p-zapi", { busy: true }),
];

test("desktop: Jarvis's subs sit on their own project's row, the group's repos on the group's, and no jarvis-home row", async ({ page }) => {
  await openJarvis(page, "desktop", {
    facts: false,
    invoke: {
      list_instances: ROWS, get_active_sessions: ROWS, list_subchats_on: ["jarvis"], attention_queue: { items: [] },
      list_projects: [proj("p-jv", "jarvis-home", JV), proj("p-cc", "claude_conductor", CC), proj("p-zng", "zng-app", ZNG), proj("p-zapi", "zirtue-api", ZAPI)],
      list_repo_groups: [{ id: "g-z", name: "Zirtue", repos: ["p-zng", "p-zapi"], home_repo_id: "p-zng", defaults: {}, created_at: "" }],
    },
  });
  const pane = page.locator("#session-pane");
  const cc = pane.locator('.jpc-row[aria-label^="claude_conductor: "]');
  const zirtue = pane.locator('.jpc-row[aria-label^="Zirtue: "]');
  await expect(cc).toHaveCount(1);
  await expect(zirtue).toHaveCount(1);
  await expect(pane.locator(".jpc-row")).toHaveCount(2);
  await expect(pane.locator('.jpc-row[aria-label^="jarvis-home"]')).toHaveCount(0);
  await page.screenshot({ path: ".for_bepy/screenshots/4468-134429605451236216/jarvis-subs-projects-card.png" });

  // The row's Plan panel lists the project's own subs.
  await cc.click();
  const pop = page.locator(".jpc-pop-plan");
  await expect(pop).toContainText("Sidebar grouping fix");
  await expect(pop).toContainText("Project dashboard fix");
  await expect(pop).not.toContainText("Loan screen");
  // The panel fades in.
  await page.waitForTimeout(400);
  await page.screenshot({ path: ".for_bepy/screenshots/4468-134429605451236216/jarvis-subs-cc-plan.png" });
});
// Reviewed 2026-12-29 (a project's page is Jarvis's dashboard scoped to the project, project-page.ts): what this spec asserts is unchanged, run after the change; failures that remain here reproduce without it.
// Reviewed 2026-12-30 (pc-2100/2106/2097: a draft with no Jarvis and no main chat goes to Jarvis, one shared repoOfFolder helper): what this spec asserts is unchanged, run after the change and passing.
// Reviewed 2026-12-30 (a draft a Jarvis sub wrote in another project reaches the Jarvis Feed, and a sub's turnless finish joins its draft as one card; dashboard-feed.ts joinSub, jarvis-feed.ts jarvisAskCandidates): what this spec asserts is unchanged, run after the change and passing.
