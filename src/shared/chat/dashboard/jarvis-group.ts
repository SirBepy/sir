// A project group on the Projects card (docs/architecture/project-groups.md). The group's home repo owns the row, so the
// row stands for the whole group: its todo count sums every member repo, and its panels name the group and list every
// member's todos. Pure rules only (no DOM, no IPC), so they unit-test without a browser.

import type { ProjectConfig, RepoGroup } from "../../../types/ipc.generated";
import { reposOfGroup } from "../../repo-groups";
import type { JarvisFacts } from "./jarvis-model";

/** A group's member repo as the card reads it: where its figures and todos are read from. */
export interface JarvisGroupRepo {
  id: string;
  name: string;
  cwd: string;
}

export interface JarvisGroup {
  id: string;
  name: string;
  /** Home repo first, then the group's own order (`reposOfGroup`). */
  repos: JarvisGroupRepo[];
}

const samePath = (a: string, b: string): boolean => {
  const norm = (p: string): string => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  return norm(a) === norm(b);
};

/** The group a project row stands for: the row of a group's HOME repo, when the group has more than one repo here.
 *  A repo's row keeps its own figures in every other case (a plain project, a member that is not the home). The
 *  home repo's own cwd is the row's `cwd`, so its figures are read once, under the key the row already uses. */
export function groupOfRow(
  row: { projectId: string; cwd: string },
  groups: readonly RepoGroup[],
  projects: readonly ProjectConfig[],
): JarvisGroup | null {
  const home = projects.find((p) => (row.projectId ? p.id === row.projectId : samePath(String(p.path), row.cwd)));
  if (!home) return null;
  const group = groups.find((g) => g.home_repo_id === home.id);
  if (!group) return null;
  const repos = reposOfGroup(group, projects).map((p) => ({
    id: p.id,
    name: p.name,
    cwd: p.id === home.id ? row.cwd : String(p.path),
  }));
  return repos.length > 1 ? { id: group.id, name: group.name, repos } : null;
}

/** The facts a group row draws: the home repo's branch, and the todo counts of every member added up. A figure that
 *  has not landed for any member leaves the row in its shimmer (undefined); a member whose read failed counts none. */
export function groupFactsOf(
  group: JarvisGroup,
  facts: Readonly<Record<string, JarvisFacts | null>> | undefined,
): JarvisFacts | undefined {
  const parts = group.repos.map((r) => facts?.[r.cwd]);
  if (parts.some((f) => f === undefined)) return undefined;
  const todos = { open: 0, claimed: 0 };
  for (const f of parts) {
    if (!f) continue;
    todos.open += f.todos.open;
    todos.claimed += f.todos.claimed;
  }
  return { git: parts[0]?.git ?? null, todos };
}
