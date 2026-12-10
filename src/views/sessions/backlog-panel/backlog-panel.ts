// The "Backlog" panel: the project's AI todos (.claude/todos/), grouped by
// PLAN.md's headings. Reader on the left next to the chat, list on the right.
// Reads work everywhere (phone and a peer's chat too); every write (reorder,
// move, archive, start a chat) is desktop-only and only for a chat this
// daemon hosts, because they edit files on this machine's disk.
//
// In a project group's main chat the list is the todos of every member repo
// (backlog-group.ts): each is read and written in its own repo's folder, and a
// row's identity is its key (repo id + todo id), since two repos both have a pc-0001.
//
// Rules live in backlog-model.ts, markup in backlog-render.ts, pointer drag
// in backlog-drag.ts; this module owns state, fetching and events.

import { invoke } from "../../../shared/ipc";
import { isRemote } from "../../../shared/transport";
import { escapeHtml } from "../../../shared/escape-html";
import { renderMarkdown } from "../../../shared/chat/chat-transforms";
import { markdownForDisplay } from "../../../shared/chat/file-surface";
import type { AiBacklog, AiTodoDoc, AiTodoEntry, ProjectConfig } from "../../../types/ipc.generated";
import { listCachedRepoGroups, onRepoGroupsChanged, refreshRepoGroups } from "../../../shared/repo-groups";
import { state } from "../state";
import { isMirrored } from "../sessions-helpers";
import {
  buildListGroups, canAct, isEmptyBacklog, normalizeQuery, searchListGroups, type TodoSearchResult,
} from "./backlog-model";
import {
  groupScopeFor, mergeBacklogs, repoCounts, repoOfTodo, todoKey, type GroupRepo, type GroupScope, type RepoTodo,
} from "./backlog-group";
import {
  activeFilterCount, filterTodos, hidesTodos,
} from "./backlog-filter";
import {
  listHtml, readerHtml, searchBarHtml,
} from "./backlog-render";
import { FilterController } from "./backlog-filter-control";
import { TodoMenu } from "./backlog-menu";
import { BacklogNotices } from "./backlog-notices";
import { searchGroup, searchListHtml } from "./backlog-search";
import { BacklogWrites, errText } from "./backlog-writes";
import { BACKLOG_OPEN_EVENT, takePendingTodoId } from "./backlog-open-event";
import { dueElsewhereNote, onDueHighlight } from "./due-highlight";
import { attachBacklogDrag } from "./backlog-drag";
import { PANEL_META } from "../pane-windows/panels";
import "./backlog-panel.css";

export interface BacklogPanelHandle {
  setSessionScope(sessionId: string | null, cwd: string | null): void;
  refresh(): void;
  /** Shows the todo `id` in the reader; says so quietly when the project has none. */
  openTodo(id: string): void;
  destroy(): void;
}

/** Quiet time after a keystroke before the text search asks the daemon. */
const SEARCH_DEBOUNCE_MS = 200;

const renderMd = (md: string): string => renderMarkdown(markdownForDisplay(md));

class BacklogPanel implements BacklogPanelHandle {
  private sessionId: string | null = null;
  private cwd: string | null = null;
  private backlog: AiBacklog | null = null;
  private docs = new Map<string, AiTodoDoc>();
  /** The row each project had open, for as long as this panel lives. In memory
   *  on purpose: nothing about it is worth surviving a restart. */
  private selectedByCwd = new Map<string, string>();
  /** Narrow layout only: whether the list or the reader fills the panel. */
  private view: "list" | "reader" = "list";
  private archiveOpen = false;
  private readonly writes: BacklogWrites;
  /** Set while the chat is a project group's main chat: the Backlog then merges
   *  the todos of every member repo (backlog-group.ts). Null for any other chat. */
  private scope: GroupScope | null = null;
  /** The raw backlog of each member repo (by repo id), for the writes that act
   *  on one repo's PLAN.md. `backlog` is their merge. */
  private parts = new Map<string, AiBacklog>();
  private readonly filterCtl: FilterController;
  private readonly menu: TodoMenu;
  private readonly notices: BacklogNotices;
  private disposeGroups: () => void = () => {};
  /** Last list markup written, so an unchanged refetch leaves the DOM (and the
   *  user's scroll and hover) alone. */
  private lastList = "";
  private disposeDue: () => void = () => {};
  private lastDoc = new Map<string, string>();
  /** Identifies the current scope (and ends at destroy), so a slow reply for a
   *  chat the user already left cannot paint over the current one. */
  private epoch = 0;
  /** A refetch that landed mid-drag and was dropped; replayed when the drag
   *  ends, so a cancelled drag does not leave the list stale. */
  private refetchDropped = false;
  /** A todo asked for before the list holding it was fetched (a new scope, a
   *  panel mounted by the click itself, or a todo filed after the last fetch). */
  private wantedId: string | null = null;
  /** The search box's text. In memory only: a search is a moment, not a setting. */
  private query = "";
  /** The daemon's last answer (body-text hits, archived todos in full). Kept
   *  until the next answer so the rows do not blink out between keystrokes. */
  private searchResult: TodoSearchResult | null = null;
  /** Archived todos a search listed, so the reader can show one without a read
   *  (`read_ai_todo` does not look in `done/`). */
  private archivedDocs = new Map<string, AiTodoDoc>();
  private searchPending = false;
  private searchTimer: ReturnType<typeof setTimeout> | null = null;
  private searchSeq = 0;
  private readonly searchHost: HTMLElement;
  private readonly panel: HTMLElement;
  private readonly listEl: HTMLElement;
  private readonly readerEl: HTMLElement;
  private readonly toastEl: HTMLElement;
  private readonly errorEl: HTMLElement;
  private readonly emptyEl: HTMLElement;
  private disposeDrag: () => void;
  private focusHandler = (): void => this.refresh();
  private resizeObs: ResizeObserver | null = null;
  private wasVisible = false;

  constructor(private readonly root: HTMLElement, private readonly onCount?: (n: number) => void) {
    root.classList.add("bl-root");
    root.innerHTML =
      `<div class="bl-panel" data-view="list"${isRemote() ? " data-phone" : ""}>` +
      `<div class="bl-reader-col">` +
      `<div class="bl-backbar"><button type="button" class="bl-back" data-bl-act="back"><i class="ph ph-arrow-left"></i>${PANEL_META.backlog.label}</button></div>` +
      `<div class="bl-reader"></div>` +
      `<div class="bl-error" role="status" hidden></div>` +
      `<div class="bl-toast" role="status" hidden></div>` +
      `</div>` +
      `<div class="bl-list-col"><div class="bl-search-host"></div><div class="bl-list"></div><div class="bl-empty v-empty" hidden><i class="ph ph-list-checks v-empty-icon" aria-hidden="true"></i><div class="v-empty-title">No todos</div><div class="v-empty-hint">Todos in .claude/todos show up here.</div></div></div>` +
      `</div>`;
    this.panel = root.querySelector<HTMLElement>(".bl-panel")!;
    this.listEl = root.querySelector<HTMLElement>(".bl-list")!;
    this.readerEl = root.querySelector<HTMLElement>(".bl-reader")!;
    this.toastEl = root.querySelector<HTMLElement>(".bl-toast")!;
    this.errorEl = root.querySelector<HTMLElement>(".bl-error")!;
    this.emptyEl = root.querySelector<HTMLElement>(".bl-empty")!;
    this.searchHost = root.querySelector<HTMLElement>(".bl-search-host")!;
    this.notices = new BacklogNotices(this.toastEl, this.errorEl, () => { this.writes.undoRecord = null; });
    this.writes = new BacklogWrites({
      notices: this.notices,
      epoch: () => this.epoch,
      backlog: () => this.backlog,
      setBacklog: (b) => { this.backlog = b; },
      scope: () => this.scope,
      part: (repoId) => this.parts.get(repoId),
      scopeArgs: () => this.scopeArgs(),
      targetOf: (key) => this.targetOf(key),
      selectedId: () => this.selectedId(),
      select: (key) => this.select(key),
      rowsInOrder: (prev) => this.listGroups(this.shownBacklog() ?? prev).flatMap((g) => g.items),
      forgetDoc: (key) => { this.docs.delete(key); },
      setArchiveOpen: (open) => { this.archiveOpen = open; },
      noteText: () => this.readerEl.querySelector<HTMLTextAreaElement>(".bl-note")?.value ?? "",
      onCount: (n) => this.onCount?.(n),
      renderList: () => this.renderList(),
      render: () => this.render(),
      loadDoc: () => this.loadDoc(),
      refresh: () => this.refresh(),
    });
    this.filterCtl = new FilterController({
      searchHost: this.searchHost,
      repoCounts: () => (this.scope && this.backlog ? repoCounts(this.scope, this.backlog) : null),
      closeMenu: () => this.menu.close(),
      changed: () => {
        this.ensureSelection();
        this.renderList();
        this.renderReader();
        this.loadDoc();
      },
    });
    this.menu = new TodoMenu(this.panel, {
      entryOf: (key) => this.backlog?.todos.find((t) => todoKey(t) === key),
      canAct: () => this.canAct(),
      moveGroupsFor: (entry) => this.moveGroupsFor(entry),
      closeFilter: () => this.filterCtl.close(),
    });
    root.addEventListener("click", this.onClick);
    root.addEventListener("contextmenu", this.onContextMenu);
    root.addEventListener("pointerover", this.menu.onHover);
    root.addEventListener("input", this.onInput);
    root.addEventListener("keydown", this.onKeydown);
    // Capture: an Escape that closes the menu or filter must not also reach the
    // split's own Escape (which closes the whole panel).
    document.addEventListener("keydown", this.onDocKeydown, true);
    document.addEventListener("pointerdown", this.onDocPointer);
    window.addEventListener(BACKLOG_OPEN_EVENT, this.onOpenRequest);
    this.wantedId = takePendingTodoId();
    this.disposeDue = onDueHighlight(() => this.renderList());
    this.disposeDrag = attachBacklogDrag({
      list: this.listEl,
      enabled: () => this.canDrag() && !this.writes.busy,
      onRowDrop: (id, spot) => void this.writes.dropRow(id, spot),
      onGroupDrop: (name, before) => void this.writes.dropGroup(name, before),
      // After a drop the write's own refresh covers it, and a refetch racing the
      // write would repaint the pre-write list over the optimistic one.
      onEnd: () => { if (this.refetchDropped && !this.writes.busy) this.refresh(); },
    });
    window.addEventListener("focus", this.focusHandler);
    if (!isRemote()) {
      this.disposeGroups = onRepoGroupsChanged(() => void this.rescopeIfGroupChanged());
      void refreshRepoGroups();
    }
    // Hidden panels have no size; the 0 -> visible edge is the panel being
    // opened, the moment its list may have gone stale (an AI wrote a todo).
    if (typeof ResizeObserver !== "undefined") {
      this.resizeObs = new ResizeObserver(() => {
        const visible = root.clientWidth > 0;
        if (visible && !this.wasVisible) this.refresh();
        this.wasVisible = visible;
      });
      this.resizeObs.observe(root);
    }
    this.render();
  }

  // ── Scope & data ─────────────────────────────────────────────────────────

  setSessionScope(sessionId: string | null, cwd: string | null): void {
    if (sessionId === this.sessionId && cwd === this.cwd) return;
    this.sessionId = sessionId;
    this.cwd = cwd;
    this.resetScope();
  }

  private resetScope(): void {
    this.epoch++;
    this.refetchDropped = false;
    this.backlog = null;
    this.scope = null;
    this.parts.clear();
    this.filterCtl.reset();
    this.menu.close();
    this.docs.clear();
    this.lastDoc.clear();
    this.lastList = "";
    this.view = "list";
    this.archiveOpen = false;
    this.resetSearch();
    this.notices.hideToast();
    this.notices.hideError();
    this.onCount?.(0);
    // Whether this chat is a group's main chat decides what to fetch, so the
    // first fetch waits for the answer; otherwise the list would paint one repo
    // and then swap to the group's.
    this.scopePending = this.mayBeGroupChat();
    this.render();
    if (this.scopePending) {
      const epoch = this.epoch;
      void this.lookupScope().then((scope) => {
        if (epoch !== this.epoch) return;
        this.scope = scope;
        this.scopePending = false;
        this.render();
        this.refresh();
      });
    } else this.refresh();
  }

  private scopePending = false;

  /** Cheap, synchronous test for "could be a group main chat": groups exist and
   *  this is a local chat. The project list (async) settles it. */
  private mayBeGroupChat(): boolean {
    return !isRemote() && !!this.sessionId && !!this.cwd && this.canAct() && listCachedRepoGroups().length > 0;
  }

  private async lookupScope(): Promise<GroupScope | null> {
    if (!this.mayBeGroupChat()) return null;
    try {
      const { api } = await import("../../../shared/api");
      const projects = ((await api.listProjects()) ?? []) as unknown as ProjectConfig[];
      return groupScopeFor(this.sessionId, listCachedRepoGroups(), projects);
    } catch (err) {
      console.warn("[backlog-panel] group lookup failed", err);
      return null;
    }
  }

  /** The groups changed (loaded, edited): start over only when this chat's own scope differs. */
  private async rescopeIfGroupChanged(): Promise<void> {
    if (!this.cwd) return;
    const epoch = this.epoch;
    const next = await this.lookupScope();
    if (epoch !== this.epoch || this.scopePending) return;
    if (JSON.stringify(next) === JSON.stringify(this.scope)) return;
    this.resetScope();
  }

  /** `mirroredSessionId` mirrors the statusbar chip's rule: only a chat hosted
   *  on a paired machine sends its session id, because the daemon forwards the
   *  read to that machine by it and `cwd` is a path on that machine's disk. */
  private scopeArgs(): Record<string, string> | null {
    if (!this.cwd) return null;
    return this.isMirroredNow() && this.sessionId ? { cwd: this.cwd, sessionId: this.sessionId } : { cwd: this.cwd };
  }

  private isMirroredNow(): boolean {
    if (!this.sessionId) return false;
    return isMirrored(state.sessions.find((s) => s.session_id === this.sessionId));
  }

  private canAct(): boolean {
    return canAct({ remote: isRemote(), mirrored: this.isMirroredNow() });
  }

  refresh(): void {
    if (this.scopePending) return;
    if (this.scope) {
      this.refreshGroup(this.scope);
      return;
    }
    const args = this.scopeArgs();
    if (!args) return;
    const epoch = this.epoch;
    void invoke<AiBacklog>("list_ai_backlog", args)
      .then((b) => {
        if (epoch !== this.epoch) return;
        this.applyFetched(b && Array.isArray(b.todos) ? { groups: Array.isArray(b.groups) ? b.groups : [], todos: b.todos } : { groups: [], todos: [] });
      })
      .catch((err) => {
        // Not worth a banner: the eager mount also fetches for a chat with no
        // todos folder, and the list simply stays as it was.
        console.warn("[backlog-panel] list_ai_backlog failed", err);
        // A request that never got an answer must not fire on a later refresh.
        if (epoch === this.epoch) this.wantedId = null;
      });
  }

  /** A fresh answer for the list (one repo's, or the merge of a group's). */
  private applyFetched(next: AiBacklog, parts?: ReadonlyArray<{ repo: GroupRepo; backlog: AiBacklog }>): void {
    // Mid-drag the list DOM is the user's hand; the drag's end replays this.
    if (this.listEl.classList.contains("is-reordering")) {
      this.refetchDropped = true;
      return;
    }
    this.refetchDropped = false;
    const before = this.backlog?.todos.map(todoKey).join("\n");
    if (parts) for (const p of parts) this.parts.set(p.repo.id, p.backlog);
    this.backlog = next;
    this.onCount?.(this.backlog.todos.length);
    // A todo archived, restored or filed since the last answer changes what
    // the open search should show; a same-list refetch (every window focus) does not.
    if (before !== undefined && before !== this.backlog.todos.map(todoKey).join("\n") && normalizeQuery(this.query) !== "") {
      this.scheduleSearch(true);
    }
    const jumped = this.showWanted();
    this.ensureSelection();
    this.renderList();
    if (jumped) this.renderReader();
    this.loadDoc();
  }

  /** A group's list: every member repo is read on its own and the answers are merged. */
  private refreshGroup(scope: GroupScope): void {
    const epoch = this.epoch;
    void Promise.all(
      scope.repos.map(async (repo) => {
        try {
          const b = await invoke<AiBacklog>("list_ai_backlog", { cwd: repo.cwd });
          const backlog: AiBacklog = b && Array.isArray(b.todos) ? { groups: Array.isArray(b.groups) ? b.groups : [], todos: b.todos } : { groups: [], todos: [] };
          return { repo, backlog };
        } catch (err) {
          console.warn("[backlog-panel] list_ai_backlog failed for", repo.name, err);
          // One repo failing must not blank the others: it keeps what it last showed.
          return { repo, backlog: this.parts.get(repo.id) ?? { groups: [], todos: [] } };
        }
      }),
    ).then((parts) => {
      if (epoch !== this.epoch) return;
      this.applyFetched(mergeBacklogs(parts), parts);
    });
  }

  openTodo(id: string): void {
    // With no project there is nothing to fetch or look in. Keeping the id would
    // make it fire on whatever unrelated scope arrives next.
    if (!this.scopeArgs()) return;
    this.wantedId = id;
    if (this.backlog?.todos.some((t) => t.id === id)) {
      this.showWanted();
      this.render();
      this.loadDoc();
    } else {
      // Not in the list we hold: it may be newer than the last fetch.
      this.refresh();
    }
  }

  /** Selects the wanted todo if the loaded list has it, else tells the user.
   *  True when the reader moved. */
  private showWanted(): boolean {
    const id = this.wantedId;
    if (!id || !this.backlog) return false;
    this.wantedId = null;
    // A todo id repeats across a group's repos; the first match is the home repo's.
    const found = this.backlog.todos.find((t) => t.id === id);
    if (!found) {
      this.notices.showError(`${id} is not in this project's backlog`);
      return false;
    }
    // Asked for from outside the filter (the Due card, a todo link): lift it so the todo is shown.
    if (filterTodos({ groups: [], todos: [found] }, this.filterCtl.filters).todos.length === 0) {
      this.filterCtl.clear();
    }
    this.select(todoKey(found));
    this.view = "reader";
    this.archiveOpen = false;
    this.notices.hideError();
    return true;
  }

  private selectedId(): string | null {
    return this.cwd ? this.selectedByCwd.get(this.cwd) ?? null : null;
  }

  private select(id: string | null): void {
    if (!this.cwd) return;
    if (id) this.selectedByCwd.set(this.cwd, id);
    else this.selectedByCwd.delete(this.cwd);
  }

  /** Keeps the remembered row while it still exists, else the first one shown. */
  private ensureSelection(): void {
    const shown = this.shownBacklog();
    if (!shown) return;
    const cur = this.selectedId();
    if (cur && (shown.todos.some((t) => todoKey(t) === cur) || this.archivedDocs.has(cur))) return;
    const first = this.listGroups(shown).flatMap((g) => g.items)[0];
    this.select(first ? todoKey(first) : null);
  }

  /** What the list shows: the backlog minus what the filter hides. */
  private shownBacklog(): AiBacklog | null {
    return this.backlog ? filterTodos(this.backlog, this.filterCtl.filters) : null;
  }

  /** Drag reorders one PLAN.md, so it needs the whole of it on screen: a group's
   *  merged list has no single plan to drop into, and a search or filter hides rows. */
  private canDrag(): boolean {
    return this.canAct() && !this.scope && normalizeQuery(this.query) === "" && !hidesTodos(this.filterCtl.filters);
  }

  /** A group's list drops empty plan groups: with no drag there is nothing to drop into them. */
  private listGroups(b: AiBacklog): ReturnType<typeof buildListGroups> {
    return this.scope ? searchListGroups(b) : buildListGroups(b);
  }

  /** The folder and plain todo id a row key stands for: the todo's own repo in a
   *  group, this chat's folder otherwise. Every read and write goes through it. */
  private targetOf(key: string): { id: string; args: Record<string, string> } | null {
    const todo: AiTodoEntry | undefined = this.backlog?.todos.find((t) => todoKey(t) === key) ?? this.archivedDocs.get(key)?.entry;
    const repo = todo ? repoOfTodo(todo) : null;
    if (todo && repo) return { id: todo.id, args: { cwd: repo.cwd } };
    const args = this.scopeArgs();
    return args ? { id: key, args } : null;
  }

  /** Fetches the open todo's document. The cached copy paints first so a
   *  refetch after an action does not blank the reader. */
  private loadDoc(): void {
    const id = this.selectedId();
    const target = id ? this.targetOf(id) : null;
    if (!id || !target) return;
    // A search hit from `done/` came with its document; there is nothing to read.
    if (this.isArchivedOpen(id)) {
      this.renderReader();
      return;
    }
    const epoch = this.epoch;
    void invoke<AiTodoDoc>("read_ai_todo", { ...target.args, id: target.id })
      .then((doc) => {
        if (epoch !== this.epoch || !doc) return;
        this.docs.set(id, doc);
        // Unchanged text keeps the reader's DOM, so a focus refetch does not
        // fold the sections the user just opened.
        const sig = JSON.stringify(doc);
        if (this.lastDoc.get(id) === sig && this.readerEl.firstElementChild) return;
        this.lastDoc.set(id, sig);
        if (this.selectedId() === id) this.renderReader();
      })
      .catch((err) => {
        console.warn("[backlog-panel] read_ai_todo failed", err);
        if (epoch !== this.epoch || this.selectedId() !== id || this.docs.has(id)) return;
        this.readerEl.innerHTML = `<p class="bl-quiet">This todo could not be read.</p>`;
      });
  }

  // ── Rendering ────────────────────────────────────────────────────────────

  private render(): void {
    this.renderList();
    this.renderReader();
  }

  private renderList(): void {
    this.renderSearchBar();
    const b = this.backlog;
    const searching = normalizeQuery(this.query) !== "";
    const none = !b || isEmptyBacklog(b);
    const loading = b === null && !!this.cwd;
    // While searching, an empty backlog still has archived todos to find.
    const empty = none && !loading && !searching;
    this.panel.toggleAttribute("data-empty", empty);
    // The last todo archived while its reader was open leaves nothing to read.
    if (empty) this.view = "list";
    this.panel.dataset.view = this.view;
    this.emptyEl.hidden = !empty;
    this.filterCtl.renderButton();
    const note = dueElsewhereNote(this.scope ? this.scope.repos.map((r) => r.cwd) : this.cwd);
    // The note is about other repos' todos, so an empty list here still shows it.
    this.listEl.hidden = none && !note && !searching;
    const shown = this.shownBacklog();
    const body = searching
      ? searchListHtml({
          backlog: shown, query: this.query, result: this.searchResult, canSearchText: this.canSearchText(),
          filters: this.filterCtl.filters, selectedId: this.selectedId(), cwd: this.cwd, pending: this.searchPending,
        })
      : shown && !none ? this.listBodyHtml(shown) : "";
    const html = (note ? `<p class="bl-quiet bl-due-note">${escapeHtml(note)}</p>` : "") + body;
    if (html !== this.lastList) {
      this.lastList = html;
      this.listEl.innerHTML = html;
    }
  }

  private listBodyHtml(shown: AiBacklog): string {
    const html = listHtml(this.listGroups(shown), { selectedId: this.selectedId(), draggable: this.canDrag(), cwd: this.cwd });
    if (html || !hidesTodos(this.filterCtl.filters)) return html;
    return `<p class="bl-quiet bl-nomatch">No todos match the filter.</p>`;
  }

  // ── Todo menu ────────────────────────────────────────────────────────────

  /** Right-click on a live row opens the menu there and opens that todo, so the
   *  actions and the reader are about the same todo. */
  private onContextMenu = (ev: MouseEvent): void => {
    const row = (ev.target as HTMLElement).closest<HTMLElement>(".bl-row");
    const key = row?.dataset.blId;
    if (!row || !key || row.hasAttribute("data-bl-archived") || !this.canAct() || !this.isLive(key)) return;
    ev.preventDefault();
    if (this.selectedId() !== key) {
      this.select(key);
      this.archiveOpen = false;
      this.render();
      this.loadDoc();
    }
    this.menu.open(key, ev.clientX, ev.clientY);
  };

  /** A press outside the panel closes the todo menu (clicks inside are handled by onClick). */
  private onDocPointer = (ev: PointerEvent): void => {
    if (this.root.contains(ev.target as Node)) return;
    this.menu.close();
  };

  // ── Search ───────────────────────────────────────────────────────────────

  /** Body text and `done/` live on this machine's disk, so only a desktop chat
   *  this daemon hosts can search them; elsewhere the box filters what the
   *  list already holds (id, title, summary). */
  private canSearchText(): boolean {
    return !!this.cwd && this.canAct();
  }

  private searchBarSig = "";

  /** The box is built once and only rebuilt when a project appears or goes,
   *  never per keystroke, so typing keeps focus. */
  private renderSearchBar(): void {
    const sig = `${!!this.cwd}`;
    if (sig === this.searchBarSig) return;
    this.searchBarSig = sig;
    const hadFocus = this.searchHost.contains(document.activeElement);
    this.searchHost.innerHTML = this.cwd
      ? searchBarHtml({ query: this.query, filterCount: activeFilterCount(this.filterCtl.filters), filterOpen: this.filterCtl.open })
      : "";
    if (hadFocus) this.searchInput()?.focus();
  }

  private searchInput(): HTMLInputElement | null {
    return this.searchHost.querySelector<HTMLInputElement>(".bl-search-input");
  }

  private focusSearch(): void {
    const input = this.searchInput();
    input?.focus();
    input?.select();
  }

  private isLive(id: string): boolean {
    return !!this.backlog?.todos.some((t) => todoKey(t) === id);
  }

  /** The reader is on a finished todo a search listed (not in the live backlog). */
  private isArchivedOpen(id: string): boolean {
    return !this.isLive(id) && this.archivedDocs.has(id);
  }

  private setQuery(v: string): void {
    this.query = v;
    const clear = this.searchHost.querySelector<HTMLElement>(".bl-search-clear");
    if (clear) clear.hidden = v === "";
    if (normalizeQuery(v) === "") {
      const sel = this.selectedId();
      const onArchived = !!sel && this.isArchivedOpen(sel);
      this.endSearch();
      // With no list yet, ensureSelection cannot pick a live row; do not leave
      // the reader on an id `read_ai_todo` cannot find.
      if (onArchived && !this.backlog) this.select(null);
      // An archived todo the reader was on has left the list with the search.
      this.ensureSelection();
      this.renderList();
      this.renderReader();
      this.loadDoc();
      return;
    }
    this.scheduleSearch(false);
    this.renderList();
  }

  private clearQuery(): void {
    const input = this.searchInput();
    if (input) input.value = "";
    this.setQuery("");
    input?.focus();
  }

  /** Forgets the daemon's answers and any search still in flight. */
  private endSearch(): void {
    if (this.searchTimer) clearTimeout(this.searchTimer);
    this.searchTimer = null;
    this.searchSeq++;
    this.searchPending = false;
    this.searchResult = null;
    this.archivedDocs.clear();
  }

  private resetSearch(): void {
    this.query = "";
    this.endSearch();
    this.searchBarSig = "";
  }

  private scheduleSearch(immediate: boolean): void {
    if (!this.canSearchText()) return;
    if (this.searchTimer) clearTimeout(this.searchTimer);
    // An answer already on its way is for an older query; it must not land
    // between this keystroke and the search it schedules.
    this.searchSeq++;
    this.searchPending = true;
    this.searchTimer = setTimeout(() => void this.runSearch(), immediate ? 0 : SEARCH_DEBOUNCE_MS);
  }

  private async runSearch(): Promise<void> {
    this.searchTimer = null;
    const args = this.scopeArgs();
    const q = this.query.trim();
    if (!args || !q) {
      this.searchPending = false;
      return;
    }
    const seq = ++this.searchSeq;
    const epoch = this.epoch;
    try {
      const r = this.scope
        ? await searchGroup(this.scope, q)
        : await invoke<TodoSearchResult>("search_ai_todos", { cwd: args.cwd, query: q, includeArchived: true });
      if (seq !== this.searchSeq || epoch !== this.epoch) return;
      const archived = Array.isArray(r?.archived) ? r.archived : [];
      this.searchResult = { live_ids: Array.isArray(r?.live_ids) ? r.live_ids : [], archived, archived_truncated: !!r?.archived_truncated };
      for (const d of archived) this.archivedDocs.set(todoKey(d.entry), d);
    } catch (err) {
      if (seq !== this.searchSeq || epoch !== this.epoch) return;
      console.warn("[backlog-panel] search_ai_todos failed", err);
      // The old query's body hits must not stay on screen under a query they
      // never matched.
      this.searchResult = null;
      this.notices.showError(`Could not search todo text: ${errText(err)}`);
    }
    this.searchPending = false;
    this.renderList();
  }

  /** The plan groups the move select offers for a todo: its own repo's PLAN.md in a group. */
  private moveGroupsFor(entry: AiTodoEntry): string[] {
    const r = this.scope ? repoOfTodo(entry) : null;
    return (r ? this.parts.get(r.id)?.groups : this.backlog?.groups) ?? [];
  }

  /** `read_ai_todo` answers with a plain entry; a group's reader needs the repo on it. */
  private docWithRepo(key: string, doc: AiTodoDoc): AiTodoDoc {
    const repo = this.scope ? this.backlog?.todos.find((t) => todoKey(t) === key) : undefined;
    const r = repo && repoOfTodo(repo);
    return r ? { ...doc, entry: { ...doc.entry, repoId: r.id, repoName: r.name, repoCwd: r.cwd } as RepoTodo } : doc;
  }

  private renderReader(): void {
    const id = this.selectedId();
    const archived = id ? this.isArchivedOpen(id) : false;
    const raw = id ? (archived ? this.archivedDocs.get(id) : this.docs.get(id)) : undefined;
    const doc = raw && id ? this.docWithRepo(id, raw) : raw;
    if (!doc) {
      this.readerEl.innerHTML = "";
      return;
    }
    // The note's draft is carried across the repaint while the Archive form is open.
    const keep = this.archiveOpen ? (this.readerEl.querySelector<HTMLTextAreaElement>(".bl-note")?.value ?? "") : "";
    this.readerEl.innerHTML = readerHtml(doc, { md: renderMd, actions: this.canAct(), archived });
    if (this.archiveOpen) {
      const box = this.readerEl.querySelector<HTMLElement>("[data-bl-archive]");
      const ta = box?.querySelector<HTMLTextAreaElement>(".bl-note");
      if (box && ta) {
        box.hidden = false;
        ta.value = keep;
      }
    }
  }

  // ── Events ───────────────────────────────────────────────────────────────

  private onOpenRequest = (): void => {
    const id = takePendingTodoId();
    if (id) this.openTodo(id);
  };

  private onClick = (ev: MouseEvent): void => {
    const t = ev.target as HTMLElement;
    // A relative link in a todo's markdown would load inside the webview.
    const a = t.closest<HTMLAnchorElement>(".bl-md a[href]");
    if (a) {
      if (!/^(https?:|mailto:|file:)/i.test(a.getAttribute("href") ?? "")) ev.preventDefault();
      return;
    }
    // A press on anything but the menu closes it.
    if (this.menu.isOpen && !t.closest(".bl-menu, [data-bl-act='menu']")) this.menu.close();
    const row = t.closest<HTMLElement>(".bl-row");
    if (row?.dataset.blId) {
      this.select(row.dataset.blId);
      this.view = "reader";
      this.archiveOpen = false;
      this.notices.hideError();
      this.render();
      this.loadDoc();
      return;
    }
    const actEl = t.closest<HTMLElement>("[data-bl-act]");
    const act = actEl?.dataset.blAct;
    if (!act || (actEl as HTMLButtonElement).disabled) return;
    if (act === "filter") this.filterCtl.toggle();
    else if (act === "menu") {
      const key = this.selectedId();
      if (this.menu.isOpen) this.menu.close();
      else if (key) {
        const r = actEl!.getBoundingClientRect();
        this.menu.open(key, r.right, r.bottom + 4, true);
      }
    } else if (act === "move-open") {
      this.menu.openSub(true);
    } else if (act === "move-to") {
      const key = this.menu.key;
      const group = actEl!.dataset.blGroup ?? "";
      const current = actEl!.classList.contains("is-on");
      this.menu.close();
      if (key && !current) this.writes.moveTo(key, group || null);
    } else if (act === "start") {
      // The menu was opened for one todo; a selection that moved since (a refetch) must not redirect the action.
      const key = this.menu.key;
      this.menu.close();
      if (key && key === this.selectedId()) void this.writes.startChat();
    } else if (act === "archive") {
      const key = this.menu.key;
      this.menu.close();
      if (key && key !== this.selectedId()) return;
      // The note box lives in the reader, so a narrow layout has to show it.
      this.view = "reader";
      this.panel.dataset.view = "reader";
      this.openArchive();
    } else if (act === "back") {
      this.view = "list";
      this.render();
    } else if (act === "search-clear") this.clearQuery();
    else if (act === "archive-cancel") this.closeArchive();
    else if (act === "archive-go") void this.writes.archive();
    else if (act === "undo") void this.writes.undo();
    else if (act === "toast-close") this.notices.hideToast();
  };

  private onInput = (ev: Event): void => {
    const el = ev.target as HTMLInputElement;
    if (el.classList.contains("bl-search-input")) this.setQuery(el.value);
  };

  private onKeydown = (ev: KeyboardEvent): void => {
    const t = ev.target as HTMLElement;
    // Arrow keys walk the buttons of an open menu (the filter dialog walks its own).
    const floating = t.closest(".bl-menu");
    if (floating && (ev.key === "ArrowDown" || ev.key === "ArrowUp")) {
      ev.preventDefault();
      const items = [...floating.querySelectorAll<HTMLButtonElement>("button:not([disabled])")];
      const at = items.indexOf(t as HTMLButtonElement);
      items[(at + (ev.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus();
      return;
    }
    // Right opens Move to...'s groups, Left leaves them.
    if (floating && ev.key === "ArrowRight" && t.dataset.blAct === "move-open") {
      ev.preventDefault();
      this.menu.openSub(true);
      return;
    }
    if (floating?.classList.contains("bl-submenu") && ev.key === "ArrowLeft") {
      ev.preventDefault();
      this.menu.closeSub(true);
      return;
    }
    if (t.classList.contains("bl-search-input")) {
      if (ev.key !== "Escape") return;
      // Escape clears a typed query first; with nothing typed it leaves the box.
      if (this.query !== "") {
        ev.preventDefault();
        ev.stopPropagation();
        this.clearQuery();
      } else t.blur();
      return;
    }
    // "/" jumps to the box from anywhere in the panel that is not a field. Only
    // inside the panel: from the page body the composer's type-anywhere relay
    // owns a bare "/" (it opens the slash menu there).
    if (ev.key === "/" && !ev.ctrlKey && !ev.metaKey && !ev.altKey && !isTextEntry(t)) {
      ev.preventDefault();
      ev.stopPropagation();
      this.focusSearch();
    }
  };

  /** Ctrl/Cmd+F while the panel is open and focus is in it or on nothing. */
  private onDocKeydown = (ev: KeyboardEvent): void => {
    if (ev.key === "Escape" && (this.menu.isOpen || this.filterCtl.open)) {
      // Only an Escape from this panel, its dialog or nowhere: another field's Escape is not ours to swallow.
      const from = ev.target;
      const ours = from instanceof Node && (this.root.contains(from) || !!this.filterCtl.contains(from));
      if (from instanceof Node && from !== document && from !== document.body && !ours) return;
      ev.preventDefault();
      ev.stopPropagation();
      // Escape in Move to...'s groups only steps back to the menu.
      if (this.menu.hasSub) {
        this.menu.closeSub(true);
        return;
      }
      const wasFilter = this.filterCtl.open;
      this.menu.close();
      this.filterCtl.close();
      // Focus goes back to what opened the dialog, so the keyboard is not lost.
      if (wasFilter) this.searchHost.querySelector<HTMLElement>(".bl-fbtn")?.focus();
      return;
    }
    if (!(ev.ctrlKey || ev.metaKey) || ev.altKey || ev.shiftKey || ev.key.toLowerCase() !== "f") return;
    if (this.root.clientWidth === 0) return;
    const t = ev.target as HTMLElement | null;
    if (!t || !(this.root.contains(t) || t === document.body)) return;
    if (!this.searchInput()) return;
    ev.preventDefault();
    this.focusSearch();
  };

  private openArchive(): void {
    // The flag first: a reader still loading has no box yet, and renderReader opens it once it draws.
    this.archiveOpen = true;
    const box = this.readerEl.querySelector<HTMLElement>("[data-bl-archive]");
    if (!box) return;
    box.hidden = false;
    box.querySelector<HTMLTextAreaElement>(".bl-note")?.focus();
  }

  private closeArchive(): void {
    this.archiveOpen = false;
    const box = this.readerEl.querySelector<HTMLElement>("[data-bl-archive]");
    if (box) box.hidden = true;
  }

  destroy(): void {
    this.epoch++;
    this.disposeDrag();
    this.resizeObs?.disconnect();
    window.removeEventListener("focus", this.focusHandler);
    window.removeEventListener(BACKLOG_OPEN_EVENT, this.onOpenRequest);
    this.disposeDue();
    this.disposeGroups();
    this.root.removeEventListener("click", this.onClick);
    this.root.removeEventListener("contextmenu", this.onContextMenu);
    this.root.removeEventListener("pointerover", this.menu.onHover);
    this.root.removeEventListener("input", this.onInput);
    this.root.removeEventListener("keydown", this.onKeydown);
    document.removeEventListener("keydown", this.onDocKeydown, true);
    document.removeEventListener("pointerdown", this.onDocPointer);
    this.filterCtl.reset();
    this.menu.close();
    if (this.searchTimer) clearTimeout(this.searchTimer);
    this.notices.dispose();
  }
}

/** A field a typed "/" belongs to. */
function isTextEntry(el: HTMLElement): boolean {
  return el.isContentEditable || el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement;
}

/** `onCount` is the open-todo count the split's strip shows quietly on the tab. */
export function mountBacklogPanel(root: HTMLElement, onCount?: (n: number) => void): BacklogPanelHandle {
  return new BacklogPanel(root, onCount);
}
