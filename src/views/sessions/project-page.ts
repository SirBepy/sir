// A project's page: the Jarvis dashboard scoped to the project (Joe, 2026-12-29, merging the main-chat dashboard with the old
// project page). Jarvis is the one main chat, so there is no project main chat to open: the page is Jarvis's own pane (its Feed,
// its Plan card, its message box) showing only the project's cards, and a message sent from it goes to Jarvis tagged with
// the project. The phone keeps the old stats page, which reads its folder on this PC.

import { invoke } from "../../shared/ipc";
import { isRemote } from "../../shared/transport";
import { showToast } from "../../shared/toast";
import type { ContentBlock } from "../../types/ipc.generated";
import { jarvisTag, projectAt } from "./project-main-chats";
import { mentionedProjects } from "../../shared/chat/project-mentions";
import { blocksToText } from "../../shared/chat/content-blocks";
import { cwdToProjectName } from "./sessions-helpers";
import { chatHome } from "./chats-by-project-model";
import { state } from "./state";

/** Fired on `window` when the scoped project changes, so the open Jarvis dashboard redraws. */
export const PROJECT_PAGE_EVENT = "cc-project-page";

function notify(): void {
  window.dispatchEvent(new Event(PROJECT_PAGE_EVENT));
  // The message box names the project: a box already mounted on Jarvis re-reads its placeholder.
  state.composer?.refreshBlockedState();
}

/** The project id an open chat of the folder `cwd` carries, for a folder the project list has not loaded yet. */
function projectIdOfChats(cwd: string): string | null {
  const key = (p: string): string => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  return state.sessions.find((s) => s.project_id && key(chatHome(s).cwd) === key(cwd))?.project_id ?? null;
}

async function jarvisIdNow(): Promise<string | null> {
  const open = state.sessions.find((s) => s.jarvis === true && !s.ended_at);
  if (open) return open.session_id;
  try {
    return (await invoke<{ session_id?: string } | null>("ensure_jarvis_session"))?.session_id ?? null;
  } catch (err) {
    showToast(`Couldn't open Jarvis: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

/** Shows the page for the project at `cwd` (its group's, when it has one). The phone gets the old stats page. */
export async function openProjectPage(cwd: string, projectId: string | null = null): Promise<void> {
  if (isRemote()) {
    const { openDashboardPage } = await import("./project-dashboard/dashboard-page");
    await openDashboardPage(cwd, projectId);
    return;
  }
  const known = projectId ?? projectAt(cwd)?.id ?? projectIdOfChats(cwd);
  // A folder that is no configured project has no chats to list under it: the stats page is all there is.
  if (!known) {
    const { openDashboardPage } = await import("./project-dashboard/dashboard-page");
    await openDashboardPage(cwd, null);
    return;
  }
  const id = await jarvisIdNow();
  if (!id) return;
  // Before the select, so Jarvis mounts already scoped; setActiveSession leaves the page for any other chat.
  state.projectPage = { cwd, projectId: known, jarvisId: id };
  notify();
  // Loaded on demand: session-controls reaches this file, so a static import would be a cycle.
  const { selectInChats } = await import("./session-controls");
  selectInChats(id);
}

/** The page's project as the message box names it, while Jarvis `sessionId` has the page open; null elsewhere. */
export function pageProjectFor(sessionId: string): { name: string; path: string } | null {
  const page = state.projectPage;
  if (!page || page.jarvisId !== sessionId) return null;
  return { name: projectAt(page.cwd)?.name ?? cwdToProjectName(page.cwd), path: page.cwd };
}

/** A message typed on a project's page goes to Jarvis tagged with the project, as a new-chat draft's does, so Jarvis starts
 *  its work in that repo and never guesses which project the ask is about. */
export function withProjectTag(blocks: ContentBlock[], sessionId: string): ContentBlock[] {
  const project = pageProjectFor(sessionId);
  if (!project) return blocks;
  return [{ type: "text", text: `${jarvisTag(project.name, project.path)}\n\n` } as ContentBlock, ...blocks];
}

/** A message that names a project with "@name" (the picker in Jarvis's box) goes tagged with it, one line per
 *  project, so Jarvis starts the work in that repo and never guesses. The project a page already tags is skipped. */
export function withMentionTags(blocks: ContentBlock[], projects: readonly { name: string; path: string }[], skipPath: string | null = null): ContentBlock[] {
  const tags = mentionedProjects(blocksToText(blocks), projects)
    .filter((p) => !skipPath || p.path !== skipPath)
    .map((p) => jarvisTag(p.name, p.path));
  if (!tags.length) return blocks;
  return [{ type: "text", text: `${tags.join("\n")}\n\n` } as ContentBlock, ...blocks];
}

/** Back to Jarvis's own screen. */
export function leaveProjectPage(): void {
  if (!state.projectPage) return;
  state.projectPage = null;
  notify();
}
