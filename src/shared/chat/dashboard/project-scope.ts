// A project's page is the Jarvis dashboard scoped to one project (Joe, 2026-12-29: one project dashboard holding the Feed,
// the running and queued work and the Plan card). Jarvis is the one main chat, so the project's cards are rows Jarvis's
// Feed already holds; this file says which of them belong to the project. Pure: no DOM, no daemon.

import type { FeedCandidate } from "./feed-model";
import type { CardView, DueSummary, PlanItem, RepoShip, ScheduledRow, ServerRow, TodoStats } from "../../../types/ipc.generated";

export interface ProjectScope {
  /** The project's row key in `chatsByProject` (a main chat's id, or `project:<machine>:<id>`): where its other chats list. */
  key: string;
  cwd: string;
  projectId: string;
  machineId: string | null;
  name: string;
  /** Every open chat that lists under the project (its own chats and the subs Jarvis ran there). */
  chatIds: ReadonlySet<string>;
}

/** What a project's page reads off the daemon's dashboard snapshot of the project (project-scope-source.ts). The side is absent
 *  from the input until the first read lands; `todoStats` is null for a project with no todos folder or a read that failed, and
 *  `ship`, `cards`, `servers`, `plan` and `scheduled` are empty for a project with none, or a read that failed, and `due` is
 *  null for a read that failed (a project with nothing due carries five zero days). */
export interface ProjectStatsSide {
  todoStats: TodoStats | null;
  ship: RepoShip[];
  /** The cards chats made for the project, enabled or not (the zone drops the disabled). */
  cards: CardView[];
  servers: ServerRow[];
  /** The PLAN.md items, in plan order. */
  plan: PlanItem[];
  scheduled: ScheduledRow[];
  due: DueSummary | null;
  /** The built-in card ids Joe had Jarvis hide on this project's page (`dashboard_card` action `builtins`); empty shows them all. */
  hiddenBuiltins?: string[];
}

/** The ids of the chats `homed` says list under the project. The caller passes `homedIn` (chats-by-project-model.ts), which
 *  reads the project groups and so cannot live in this pure file. */
export function chatIdsHomedIn<S extends { session_id: string }>(sessions: readonly S[], homed: (s: S) => boolean): Set<string> {
  return new Set(sessions.filter(homed).map((s) => s.session_id));
}

/** Whether a Feed row belongs to the project: it was written by one of the project's chats (a sub's card, its tiny yes/no) or
 *  waits in one (an ask). Jarvis's own cards name no project, so they stay off a project's page. */
export function inProject(c: FeedCandidate, scope: ProjectScope): boolean {
  const ids = [c.ask?.chatId, c.tiny?.asker, c.writer.id];
  return ids.some((id) => !!id && scope.chatIds.has(id));
}

export function scopeFeed<C extends FeedCandidate>(cands: readonly C[], scope: ProjectScope | undefined): C[] {
  return scope ? cands.filter((c) => inProject(c, scope)) : [...cands];
}
