// Which repos the Backlog panel reads: the group-scope lookup and the fetch of
// one repo's list or of every member repo's (backlog-group.ts holds the merge).

import { invoke } from "../../../shared/ipc";
import type { AiBacklog, ProjectConfig } from "../../../types/ipc.generated";
import { state } from "../state";
import { listCachedRepoGroups } from "../../../shared/repo-groups";
import { groupScopeFor, mergeBacklogs, type GroupRepo, type GroupScope } from "./backlog-group";

export type RepoBacklog = { repo: GroupRepo; backlog: AiBacklog };

/** A daemon answer with any missing field filled in, so the panel never holds a half list. */
export function normalizeBacklog(b: AiBacklog | null | undefined): AiBacklog {
  return b && Array.isArray(b.todos) ? { groups: Array.isArray(b.groups) ? b.groups : [], todos: b.todos } : { groups: [], todos: [] };
}

/** The group scope of a chat, or null when it is not a top-level chat of a group's home repo or the lookup fails. */
export async function lookupGroupScope(sessionId: string | null): Promise<GroupScope | null> {
  try {
    const { api } = await import("../../../shared/api");
    const projects = ((await api.listProjects()) ?? []) as unknown as ProjectConfig[];
    const inst = state.sessions.find((s) => s.session_id === sessionId);
    return groupScopeFor(sessionId, listCachedRepoGroups(), projects, { projectId: inst?.project_id, isSub: !!inst?.subchat_of });
  } catch (err) {
    console.warn("[backlog-panel] group lookup failed", err);
    return null;
  }
}

/** Every member repo is read on its own; one failing keeps what it last showed
 *  (`prior`) so it cannot blank the others. */
export async function fetchGroupParts(
  scope: GroupScope,
  prior: (repoId: string) => AiBacklog | undefined,
): Promise<{ parts: RepoBacklog[]; merged: AiBacklog }> {
  const parts = await Promise.all(
    scope.repos.map(async (repo): Promise<RepoBacklog> => {
      try {
        return { repo, backlog: normalizeBacklog(await invoke<AiBacklog>("list_ai_backlog", { cwd: repo.cwd })) };
      } catch (err) {
        console.warn("[backlog-panel] list_ai_backlog failed for", repo.name, err);
        return { repo, backlog: prior(repo.id) ?? { groups: [], todos: [] } };
      }
    }),
  );
  return { parts, merged: mergeBacklogs(parts) };
}
