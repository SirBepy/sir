// Which chats get a repo group's combined git chip (group-git.ts), decided off the
// critical path of a chat open: the groups and the project list are read after the
// statusbar is up, and the chip swaps in when they land.

import { api } from "../../shared/api";
import { isRemote } from "../../shared/transport";
import { groupOfProject, listCachedRepoGroups, refreshRepoGroups, reposOfGroup, setCachedRepoGroups } from "../../shared/repo-groups";
import type { Instance, ProjectConfig, RepoGroup } from "../../types/ipc.generated";
import type { GroupGitSpec } from "./group-git";
import { isPointedMainChat } from "./project-main-chats";

/** The spec for `sess` when it is the main chat of a group's home repo, else null. A plain
 *  chat in a member repo keeps its own repo's chip, since it only touches that repo; the
 *  group's repos come home first. */
export function groupGitSpecFor(sess: Pick<Instance, "project_id">, projects: readonly ProjectConfig[]): GroupGitSpec | null {
  const group = groupOfProject(listCachedRepoGroups(), sess.project_id);
  if (!group || group.home_repo_id !== sess.project_id) return null;
  const repos = reposOfGroup(group, projects).map((p) => ({ id: p.id, name: p.name, path: String(p.path) }));
  // One repo left is a plain project again: its own chip says the same thing.
  return repos.length < 2 ? null : { name: group.name, repos };
}

let groupsLoaded: Promise<unknown> | null = null;

/** Reads the groups into the shared cache once per app run; whoever edits a group
 *  pushes the new list into the cache after that. */
function ensureRepoGroupsLoaded(): Promise<unknown> {
  groupsLoaded ??= isRemote() ? loadGroupsForPhone() : refreshRepoGroups();
  // A failed read must not stick: the next chat open asks again.
  groupsLoaded.catch(() => { groupsLoaded = null; });
  return groupsLoaded;
}

/** Test seam: forgets that the groups were read. */
export function resetGroupGitResolveForTest(): void {
  groupsLoaded = null;
}

/** The phone's transport has no `list_repo_groups` row, but `get_settings` is open to it and
 *  carries the same `repo_groups` the daemon holds, so the groups still come from the daemon. */
async function loadGroupsForPhone(): Promise<void> {
  const settings = (await api.getSettings()) as { repo_groups?: RepoGroup[] } | null;
  // A settings reply with no list is a failed read, not "no groups": the next chat open asks again.
  const groups = settings?.repo_groups;
  if (!Array.isArray(groups)) throw new Error("get_settings carried no repo_groups");
  setCachedRepoGroups(groups);
}

/** The chip's spec for the chat on screen. Null for a chat on a paired machine (its disk is
 *  not this one's) or that is not the pointed main chat of a group's home repo; the cheap
 *  checks come first so a plain chat reads nothing. */
export async function resolveGroupGit(sess: Instance, sessions: readonly Instance[]): Promise<GroupGitSpec | null> {
  if (sess.machine || !isPointedMainChat(sess, sessions)) return null;
  try {
    await ensureRepoGroupsLoaded();
    if (!groupOfProject(listCachedRepoGroups(), sess.project_id)) return null;
    // api.ts types a project loosely (id and path only); the generated type is what the list really is.
    return groupGitSpecFor(sess, (await api.listProjects()) as unknown as ProjectConfig[]);
  } catch (e) {
    console.warn("[group-git] resolve failed", e);
    return null;
  }
}
