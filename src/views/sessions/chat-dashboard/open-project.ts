// Going into a project from the Jarvis screen (a Projects card row's Open, its menu's Open project, the phone's project
// line, a Feed card's face) shows the project's dashboard page, its group's when it has one. Jarvis is the one main
// chat, so most projects have no main chat of their own: the chat a project row names (`openId`) is then one of its
// subs or plain chats, and opening it dropped Joe into that chat instead of the project (Joe, 2026-12-28).

import { isNoProjectPath } from "../../../shared/no-project";
import { state } from "../state";

export interface ProjectDoor {
  cwd: string;
  projectId?: string | null;
  machineId: string | null;
  /** The project's chat: opened instead where there is no page to show. */
  openId: string;
}

/** Where a project opens: its dashboard page, or a chat where the page cannot stand for it. Another machine's project
 *  has no folder on this PC for the page to read; the "No project" folder has no single project behind it; Jarvis's
 *  own row is Jarvis, not a project. */
export function projectDoorOf(p: ProjectDoor, sessions: readonly { session_id: string; jarvis?: boolean | null }[] = state.sessions):
  | { kind: "dashboard"; cwd: string; projectId: string | null }
  | { kind: "chat"; id: string }
  | null {
  const isJarvis = sessions.some((s) => s.session_id === p.openId && s.jarvis === true);
  if (p.cwd && !p.machineId && !isJarvis && !isNoProjectPath(p.cwd)) return { kind: "dashboard", cwd: p.cwd, projectId: p.projectId || null };
  return p.openId ? { kind: "chat", id: p.openId } : null;
}

export function openProject(p: ProjectDoor): void {
  const door = projectDoorOf(p);
  if (!door) return;
  // Loaded on demand, as every Jarvis card's open is: a static import pulls the whole chat pane into the card.
  void import("../session-controls").then((m) => {
    if (door.kind === "dashboard") m.openProjectDashboard(door.cwd, door.projectId);
    else m.openChatById(door.id);
  });
}
