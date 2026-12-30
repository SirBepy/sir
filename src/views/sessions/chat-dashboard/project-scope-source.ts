// The project a project's page (project-page.ts) is scoped to, read off the instance list for the Jarvis dashboard's input
// (shared/chat/dashboard/project-scope.ts holds the pure rules). A project's chats are the ones `chatsByProject` lists under
// it: its own chats and the subs Jarvis ran there, a group's member repo under the group's home repo.

import type { CardView, Instance, RepoShip, TodoStats } from "../../../types/ipc.generated";
import { invoke } from "../../../shared/ipc";
import { chatIdsHomedIn, type ProjectScope, type ProjectStatsSide } from "../../../shared/chat/dashboard/project-scope";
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

/** The page's figures are read again once the last read is this old. */
export const STATS_TTL_MS = 120_000;
/** A read that has not answered by then counts as failed (the chips' read, jarvis-facts.ts, uses the same bound). */
export const STATS_TIMEOUT_MS = 15_000;

/** The daemon's dashboard snapshot of the page's project (the read the old project page and the Projects card's chips make,
 *  so no daemon method of its own): the project page draws its Todos chart, Ship card and chat-made cards from it. One read at a time, repeated only
 *  once the last is TTL old, with no timer of its own: a draw asks, and a stale figure stays on screen while the next read runs. */
export class ProjectStatsSource {
  // Keyed by project: a read that lands after Joe moved to another project's page fills its own slot and cannot clobber the
  // page's figures or clear the in-flight mark of the read that page started.
  private got = new Map<string, { at: number; todoStats: TodoStats | null; ship: RepoShip[]; cards: CardView[] }>();
  private reading = new Set<string>();
  private disposed = false;

  constructor(private readonly onChange: () => void) {}

  /** The figures for `cwd`, or undefined until its first read lands. Starts a read when there is none or the last is old. */
  side(cwd: string, now: number = Date.now()): ProjectStatsSide | undefined {
    const had = this.got.get(cwd);
    if (!had || now - had.at >= STATS_TTL_MS) void this.read(cwd);
    return had ? { todoStats: had.todoStats, ship: had.ship, cards: had.cards } : undefined;
  }

  private async read(cwd: string): Promise<void> {
    if (this.disposed || this.reading.has(cwd)) return;
    this.reading.add(cwd);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let todoStats: TodoStats | null;
    let ship: RepoShip[];
    let cards: CardView[];
    try {
      const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("dashboard_snapshot timed out")), STATS_TIMEOUT_MS); });
      const snap = await Promise.race([invoke<{ todo_stats?: TodoStats; ship?: RepoShip[]; cards?: CardView[] } | null>("dashboard_snapshot", { target: { kind: "project", id: cwd } }, { background: true }), late]);
      todoStats = snap?.todo_stats ?? null;
      ship = snap?.ship ?? [];
      cards = snap?.cards ?? [];
    } catch {
      // A failed read keeps the figures it had and tries again after the gap.
      todoStats = this.got.get(cwd)?.todoStats ?? null;
      ship = this.got.get(cwd)?.ship ?? [];
      cards = this.got.get(cwd)?.cards ?? [];
    } finally {
      clearTimeout(timer);
      this.reading.delete(cwd);
    }
    if (this.disposed) return;
    const prev = this.got.get(cwd);
    const figures = (v: { todoStats: TodoStats | null; ship: RepoShip[]; cards: CardView[] }): string => JSON.stringify([v.todoStats, v.ship, v.cards]);
    const before = prev ? figures(prev) : undefined;
    this.got.set(cwd, { at: Date.now(), todoStats, ship, cards });
    if (before !== figures({ todoStats, ship, cards })) this.onChange();
  }

  dispose(): void {
    this.disposed = true;
  }
}
