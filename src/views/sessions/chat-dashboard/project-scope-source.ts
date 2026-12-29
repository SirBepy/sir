// The project a project's page (project-page.ts) is scoped to, read off the instance list for the Jarvis dashboard's input
// (shared/chat/dashboard/project-scope.ts holds the pure rules). A project's chats are the ones `chatsByProject` lists under
// it: its own chats and the subs Jarvis ran there, a group's member repo under the group's home repo.

import type { Instance } from "../../../types/ipc.generated";
import { chatIdsHomedIn, type ProjectScope } from "../../../shared/chat/dashboard/project-scope";
import { groupOfProject, listCachedRepoGroups } from "../../../shared/repo-groups";
import { cwdToProjectName } from "../sessions-helpers";
import { chatsByProject, homedIn } from "../chats-by-project-model";
import { projectAt } from "../project-main-chats";

export interface ProjectPageRef {
  cwd: string;
  projectId: string | null;
}

/** The scope for the page on `ref`, or null for a folder that is no configured project (nothing then lists under it). */
export function scopeOf(ref: ProjectPageRef, sessions: readonly Instance[], hidden: ReadonlySet<string>): ProjectScope | null {
  const known = ref.projectId ? { id: ref.projectId, name: null } : projectAt(ref.cwd);
  if (!known) return null;
  const group = groupOfProject(listCachedRepoGroups(), known.id);
  // A group's page is its home repo's, as every chat of a member repo lists there (chatHome).
  const projectId = group?.home_repo_id ?? known.id;
  const listed = chatsByProject(sessions, hidden).find((p) => p.projectId === projectId && !p.machineId);
  return {
    key: listed?.key ?? `project::${projectId}`,
    cwd: ref.cwd,
    projectId,
    machineId: null,
    name: group?.name ?? known.name ?? cwdToProjectName(ref.cwd),
    // Jarvis lists under no project, so a project it shares a folder with does not take its own cards.
    chatIds: chatIdsHomedIn(sessions.filter((s) => s.jarvis !== true), (s) => homedIn(s, projectId, null)),
  };
}
