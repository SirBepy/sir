// The Backlog's writes (desktop, local chats only): reorder, move, start a
// chat, archive and its Undo. Each repaints optimistically or after the call,
// then asks the panel to re-fetch for the truth.

import { invoke } from "../../../shared/ipc";
import type { AiBacklog, AiTodoArchived, AiTodoEntry } from "../../../types/ipc.generated";
import {
  applyGroupOrder, applyMove, buildListGroups, isNoopMove, moveForDrop, reorderedGroups, type DropSpot, type PlanMove,
} from "./backlog-model";
import { splitTodoKey, todoKey, type GroupScope } from "./backlog-group";
import type { BacklogNotices } from "./backlog-notices";

/** What the writes need from the panel that owns the state. */
export interface WriteHost {
  readonly notices: BacklogNotices;
  /** Identifies the current scope; a write that outlives it must not paint over the new one. */
  epoch(): number;
  backlog(): AiBacklog | null;
  setBacklog(b: AiBacklog | null): void;
  scope(): GroupScope | null;
  part(repoId: string): AiBacklog | undefined;
  scopeArgs(): Record<string, string> | null;
  targetOf(key: string): { id: string; args: Record<string, string> } | null;
  selectedId(): string | null;
  select(key: string | null): void;
  /** The rows in the order the list shows them (what archive hands the reader to next). */
  rowsInOrder(prev: AiBacklog): AiTodoEntry[];
  forgetDoc(key: string): void;
  setArchiveOpen(open: boolean): void;
  noteText(): string;
  onCount(n: number): void;
  renderList(): void;
  render(): void;
  loadDoc(): void;
  refresh(): void;
}

export class BacklogWrites {
  busy = false;
  /** What Undo hands back to ai_todo_unarchive; kept only while the toast shows. */
  undoRecord: AiTodoArchived | null = null;
  /** Where the archived todo lived (its own repo's folder in a group) and its row key. */
  private undoCwd: string | null = null;
  private undoKey: string | null = null;

  constructor(private readonly h: WriteHost) {}

  /** The todo goes to the end of `group` (null = Unplanned). */
  moveTo(key: string, group: string | null): void {
    const backlog = this.h.backlog();
    if (!backlog) return;
    // PLAN.md is per repo: a group's move acts on the todo's own repo's plan.
    const { repoId, id } = this.h.scope() ? splitTodoKey(key) : { repoId: null, id: key };
    const own = repoId ? this.h.part(repoId) : backlog;
    if (!own) return;
    void this.commitMove(moveForDrop(buildListGroups(own), id, { group, beforeId: null }), repoId);
  }

  async dropRow(id: string, spot: DropSpot): Promise<void> {
    const backlog = this.h.backlog();
    if (!backlog) return;
    await this.commitMove(moveForDrop(buildListGroups(backlog), id, spot));
  }

  async dropGroup(name: string, before: string | null): Promise<void> {
    const args = this.h.scopeArgs();
    const prev = this.h.backlog();
    if (!args || !prev) return;
    // The headings the list actually shows: todos can name a group PLAN.md
    // lacks, and the drop's `before` may be one of those.
    const shown = buildListGroups(prev).flatMap((g) => (g.name == null ? [] : [g.name]));
    const next = reorderedGroups(shown, name, before);
    if (next.join("\n") === shown.join("\n")) return;
    await this.write(
      () => { this.h.setBacklog(applyGroupOrder(prev, next)); this.h.renderList(); },
      () => invoke<void>("ai_todo_plan_reorder_groups", { cwd: args.cwd, groups: next }),
      "reorder the groups",
    );
  }

  /** `repoId` names the member repo whose PLAN.md moves (a group's list); null is this chat's own folder. */
  private async commitMove(move: PlanMove, repoId: string | null = null): Promise<void> {
    const cwd = repoId ? this.h.scope()?.repos.find((r) => r.id === repoId)?.cwd : this.h.scopeArgs()?.cwd;
    const prev = repoId ? this.h.part(repoId) : this.h.backlog();
    if (!cwd || !prev || isNoopMove(buildListGroups(prev), move)) return;
    await this.write(
      // The merged list has no single order to repaint; the refetch after the write shows the move.
      () => { if (!repoId) { this.h.setBacklog(applyMove(prev, move)); this.h.renderList(); } },
      () => invoke<void>("ai_todo_plan_move", { cwd, id: move.id, group: move.group, index: move.index }),
      "move it",
    );
  }

  /** Optimistic write: repaint first, call the command, then re-fetch for the
   *  truth; on failure put the old list back and say so quietly. */
  private async write(optimistic: () => void, call: () => Promise<unknown>, what: string): Promise<void> {
    const prev = this.h.backlog();
    const epoch = this.h.epoch();
    this.busy = true;
    optimistic();
    try {
      await call();
    } catch (err) {
      if (epoch === this.h.epoch()) {
        this.h.setBacklog(prev);
        this.h.renderList();
        this.h.notices.showError(`Could not ${what}: ${errText(err)}`);
      }
    } finally {
      this.busy = false;
      this.h.refresh();
    }
  }

  async startChat(): Promise<void> {
    const key = this.h.selectedId();
    const target = key ? this.h.targetOf(key) : null;
    if (!target || this.busy) return;
    const epoch = this.h.epoch();
    this.busy = true;
    try {
      // In a group the chat opens in the todo's own repo, and that repo's folder holds the claim.
      const sessionId = await invoke<string>("ai_todo_start_chat", { cwd: target.args.cwd, id: target.id });
      // The user moved to another chat meanwhile: opening this one would yank
      // them off what they are now looking at. The new chat still shows up in
      // the sidebar through the normal instances refresh.
      if (epoch !== this.h.epoch()) return;
      // The new chat is not in the sessions list until the registry is re-read,
      // and selectSession refuses an id it does not know.
      const { refreshSessions } = await import("../sidebar");
      await refreshSessions();
      if (epoch !== this.h.epoch()) return;
      const { openChatById } = await import("../session-controls");
      openChatById(sessionId);
    } catch (err) {
      if (epoch === this.h.epoch()) this.h.notices.showError(`Could not start a chat: ${errText(err)}`);
    } finally {
      this.busy = false;
      this.h.refresh();
    }
  }

  async archive(): Promise<void> {
    const id = this.h.selectedId();
    const target = id ? this.h.targetOf(id) : null;
    const prev = this.h.backlog();
    if (!id || !target || !prev || this.busy) return;
    const note = this.h.noteText().trim();
    const epoch = this.h.epoch();
    this.busy = true;
    try {
      const archived = await invoke<AiTodoArchived>("ai_todo_archive", { cwd: target.args.cwd, id: target.id, note: note || null });
      // The chat changed while the backend worked: `prev` and `id` belong to
      // the old project, and a toast here would offer an Undo that the new
      // scope's cwd makes the backend refuse. The finally refresh repaints.
      if (epoch !== this.h.epoch()) return;
      this.h.setArchiveOpen(false);
      this.undoRecord = archived;
      this.undoCwd = target.args.cwd ?? null;
      this.undoKey = id;
      // Next row takes over so the reader is never left on a file that moved.
      const order = this.h.rowsInOrder(prev);
      const at = order.findIndex((t) => todoKey(t) === id);
      const next = order[at + 1] ?? order[at - 1];
      const left = { groups: prev.groups, todos: prev.todos.filter((t) => todoKey(t) !== id) };
      this.h.setBacklog(left);
      this.h.forgetDoc(id);
      this.h.select(next ? todoKey(next) : null);
      this.h.onCount(left.todos.length);
      this.h.render();
      this.h.loadDoc();
      this.h.notices.showToast(archived.id);
    } catch (err) {
      if (epoch === this.h.epoch()) this.h.notices.showError(`Could not archive: ${errText(err)}`);
    } finally {
      this.busy = false;
      this.h.refresh();
    }
  }

  async undo(): Promise<void> {
    const rec = this.undoRecord;
    const cwd = this.undoCwd;
    const key = this.undoKey ?? rec?.id ?? null;
    if (!rec || !cwd) return;
    const epoch = this.h.epoch();
    this.undoRecord = null;
    this.h.notices.hideToast();
    try {
      await invoke<void>("ai_todo_unarchive", { cwd, archived: rec });
      // After a chat switch `select` would act on the new project; the restore
      // already ran against the cwd captured at archive time.
      if (epoch !== this.h.epoch()) return;
      this.h.select(key);
    } catch (err) {
      if (epoch === this.h.epoch()) this.h.notices.showError(`Could not undo: ${errText(err)}`);
    }
    if (epoch === this.h.epoch()) this.h.refresh();
  }
}

export function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
