// The Backlog's text search: the daemon call for a project group (every member
// repo asked on its own, answers merged) and the list markup for a typed query.

import { invoke } from "../../../shared/ipc";
import { escapeHtml } from "../../../shared/escape-html";
import type { AiBacklog, AiTodoDoc, AiTodoEntry } from "../../../types/ipc.generated";
import { archivedRows, filterBacklog, normalizeQuery, searchListGroups, type TodoSearchResult } from "./backlog-model";
import { repoOfTodo, type GroupRepo, type GroupScope, type RepoTodo } from "./backlog-group";
import type { TodoFilters } from "./backlog-filter";
import { archivedGroupHtml, listHtml } from "./backlog-render";

/** Every member repo is searched on its own; the answers come back as one, in
 *  row keys, with each archived todo tagged by its repo. */
export async function searchGroup(scope: GroupScope, query: string): Promise<TodoSearchResult> {
  const parts = await Promise.all(
    scope.repos.map(async (repo) => {
      const r = await invoke<TodoSearchResult>("search_ai_todos", { cwd: repo.cwd, query, includeArchived: true });
      return { repo, r };
    }),
  );
  const tag = (repo: GroupRepo, e: AiTodoEntry): AiTodoEntry => ({ ...e, repoId: repo.id, repoName: repo.name, repoCwd: repo.cwd }) as RepoTodo;
  return {
    live_ids: parts.flatMap(({ repo, r }) => (Array.isArray(r?.live_ids) ? r.live_ids : []).map((id) => `${repo.id}::${id}`)),
    archived: parts
      .flatMap(({ repo, r }) => (Array.isArray(r?.archived) ? r.archived : []).map((d) => ({ ...d, entry: tag(repo, d.entry) })))
      .sort((a, b) => b.entry.mtime_ms - a.entry.mtime_ms),
    archived_truncated: parts.some(({ r }) => !!r?.archived_truncated),
  };
}

/** What `list_archived_ai_todos` returns: the newest finished todos in full, and how many there are. */
export interface ArchivedList {
  archived: AiTodoDoc[];
  archived_total: number;
  archived_truncated: boolean;
}

/** Every member repo's finished todos as one list, newest first, each tagged by its repo. */
export async function listArchivedGroup(scope: GroupScope): Promise<ArchivedList> {
  // One repo that cannot be read leaves out its own rows only.
  const parts = await Promise.all(
    scope.repos.map(async (repo) => ({ repo, r: await invoke<ArchivedList>("list_archived_ai_todos", { cwd: repo.cwd }).catch(() => null) })),
  );
  const tag = (repo: GroupRepo, e: AiTodoEntry): AiTodoEntry => ({ ...e, repoId: repo.id, repoName: repo.name, repoCwd: repo.cwd }) as RepoTodo;
  return {
    archived: parts
      .flatMap(({ repo, r }) => (Array.isArray(r?.archived) ? r.archived : []).map((d) => ({ ...d, entry: tag(repo, d.entry) })))
      .sort((a, b) => b.entry.mtime_ms - a.entry.mtime_ms),
    archived_total: parts.reduce((n, { r }) => n + (r?.archived_total ?? 0), 0),
    archived_truncated: parts.some(({ r }) => !!r?.archived_truncated || (r?.archived_total ?? 0) > (r?.archived?.length ?? 0)),
  };
}

export interface SearchListInput {
  backlog: AiBacklog | null;
  query: string;
  result: TodoSearchResult | null;
  /** Whether body text and `done/` can be searched here at all. */
  canSearchText: boolean;
  filters: TodoFilters;
  selectedId: string | null;
  cwd: string | null;
  pending: boolean;
}

/** The list while a query is typed: live matches in plan order, then the
 *  archived ones under their own heading. Drag is off, since a filtered list
 *  cannot say where a drop would land in the whole plan. */
export function searchListHtml(i: SearchListInput): string {
  const b = i.backlog;
  const q = normalizeQuery(i.query);
  const bodyIds = new Set(i.result?.live_ids ?? []);
  const live = b ? searchListGroups(filterBacklog(b, q, bodyIds)) : [];
  const shownArchived = i.canSearchText && i.result
    ? archivedRows(i.result.archived, b ?? { groups: [], todos: [] })
        .filter((e) => !i.filters.hiddenRepos.has(repoOfTodo(e)?.id ?? ""))
    : [];
  const html =
    listHtml(live, { selectedId: i.selectedId, draggable: false, cwd: i.cwd }) +
    archivedGroupHtml(shownArchived, !!i.result?.archived_truncated, i.selectedId);
  if (html) return html;
  if (i.pending) return `<p class="bl-quiet bl-nomatch">Searching…</p>`;
  return `<p class="bl-quiet bl-nomatch">No todos match “${escapeHtml(i.query.trim())}”.</p>`;
}
