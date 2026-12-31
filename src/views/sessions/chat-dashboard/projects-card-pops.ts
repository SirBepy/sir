// The desktop Projects card's panels (docs/design/jarvis-projects-card/README.md round 8, its projects-card.js): a
// click on a row opens that project's own Plan list, its git chip the branch's commits, its todos chip the open todos.
// One panel at a time, beside the card at the row's height (the right when there is room, else the left), through the
// app's PopoverShell: an outside click or Escape closes it, and so does scrolling the card or the page; the row or chip
// that opened it toggles it. The row stays marked while its panel is open. The rows are redrawn by the dashboard
// whenever a figure lands, so `sync` hands the panel the new row after every draw. The Plan panel's Open and the row
// menu's Open project go into the project's dashboard page (open-project.ts), never one of its chats.

import { escapeHtml } from "../../../shared/escape-html";
import { fetchGroupParts } from "../backlog-panel/backlog-scope";
import { todoKey, type RepoTodo } from "../backlog-panel/backlog-group";
import { invoke } from "../../../shared/ipc";
import { state } from "../state";
import { normalizeKind } from "../../../shared/chat/chat-kinds";
import { openInCodeMode } from "../../../shared/chat/code-mode-bridge";
import { taskTitle, todoIdOf } from "../../../shared/chat/dashboard/dashboard-model";
import { activeChatOf, buildDoneFeatures, buildFeatures, trailSlots, type FeatureRow, type FeatureSource, type FeaturesState } from "../../../shared/chat/dashboard/features-model";
import type { SubCardItem, SubCardKind } from "../../../shared/chat/dashboard/subs-model";
import { DONE_WINDOW_MS, todoLines, type JarvisChat, type JarvisProject, type JarvisSlot, type ProjectRow } from "../../../shared/chat/dashboard/jarvis-model";
import type { AiBacklog, AiTodoEntry, Instance } from "../../../types/ipc.generated";
import { PopoverShell } from "../statusbar-popover-shell";
import { CommitsPane } from "../commits-pane";
import { BACKLOG_OPEN_EVENT, requestTodoOpen } from "../backlog-panel/backlog-open-event";
import { DONE_SHOWN, fillShortAgo, listHtml } from "./features-html";
import { chatRowsHtml } from "./features-popup";
import { collectSubItems } from "./subs-source";
import { homedIn } from "../chats-by-project-model";
import { arrowsHtml, face } from "./jarvis-zones";
import { closeProjectMenu, openProjectMenu } from "./projects-card-menu";
import { openProject } from "./open-project";
import "../commits-popover.css";
import "./features-card.css";

const esc = escapeHtml;
type Pop = "plan" | "git" | "todos";

/** Gap between the card and a panel, and the panel's least distance from the window's edges. */
const GAP = 8;
/** The browser's own scroll-into-view of a focused row lands right after the click that opened the panel. */
const SCROLL_GRACE_MS = 400;
/** Plan panel width (jarvis-card.css `.jpc-pop-plan`): a trail of chat icons fits it. */
const PLAN_LINE_PX = 376;

/** What the card tells the panels about a project row it drew: the model's own row. */
type ProjectRef = Pick<ProjectRow, "project" | "git" | "todos">;

/** Beside the card on the side with room, top at the row, kept inside the window. */
export function placeBeside(el: HTMLElement, row: HTMLElement): void {
  const card = row.closest<HTMLElement>(".jv-projects") ?? row;
  const c = card.getBoundingClientRect();
  const r = row.getBoundingClientRect();
  el.style.maxHeight = "";
  const w = el.offsetWidth;
  const h = el.offsetHeight;
  const x = c.right + GAP + w <= window.innerWidth - GAP ? c.right + GAP : c.left - w - GAP;
  el.style.left = `${Math.max(GAP, x)}px`;
  el.style.right = "";
  el.style.top = `${Math.max(GAP, Math.min(r.top - 6, window.innerHeight - h - GAP))}px`;
  el.style.maxHeight = `${window.innerHeight - 2 * GAP}px`;
}

const SUB_KIND: Record<JarvisSlot, SubCardKind> = { asking: "asking", working: "working", queued: "queued", finished: "finished" };

function plainItem(c: JarvisChat, inst: Instance | undefined): SubCardItem {
  return {
    id: c.id, name: c.name, kind: SUB_KIND[c.state], closing: false, model: inst?.model ?? "", effort: inst?.effort ?? "",
    progress: "", startedAt: inst?.started_at ?? null, finishedAt: null,
  };
}

/** The project's own Plan list: its chats grouped into jobs as its Plan card groups them, Running and Queued, then the
 *  jobs done in the past 48 hours (the counts chip's number), no Full history. */
export function planState(project: JarvisProject, sessions: readonly Instance[], now: number = Date.now()): FeaturesState {
  const byId = new Map(sessions.map((s) => [s.session_id, s]));
  const subs = new Map<string, SubCardItem>();
  const parents = new Set([project.openId, ...project.chats.map((c) => byId.get(c.id)?.subchat_of).filter((p): p is string => !!p)]);
  for (const parent of parents) {
    // Jarvis's subs run in every project: only the ones that ran in this project belong to its list.
    const jarvis = byId.get(parent)?.jarvis === true;
    for (const it of collectSubItems(parent, sessions, new Map())) {
      const inst = byId.get(it.id);
      if (it.id !== parent && (!jarvis || (inst && homedIn(inst, project.projectId, project.machineId)))) subs.set(it.id, it);
    }
  }
  const doneFrom = now - DONE_WINDOW_MS;
  const items = project.chats.map((c) => subs.get(c.id) ?? plainItem(c, byId.get(c.id)));
  const listed = new Set(items.map((i) => i.id));
  for (const it of subs.values()) {
    if (!listed.has(it.id) && it.kind === "finished" && it.finishedAt != null && it.finishedAt >= doneFrom) items.push(it);
  }
  const sources: FeatureSource[] = items.map((item) => ({
    item, todoId: todoIdOf(item.name, null), title: taskTitle(item.name) || item.name, storedKind: normalizeKind(item.subKind) ?? null,
  }));
  const rows = buildFeatures(sources)?.rows ?? [];
  const done = buildDoneFeatures(sources).filter((r) => (r.doneAt ?? 0) >= doneFrom).slice(0, DONE_SHOWN);
  return { rows, done };
}

function planListHtml(st: FeaturesState): string {
  return listHtml(st, { open: null, slots: trailSlots(PLAN_LINE_PX), selOf: activeChatOf });
}

function planHtml(ref: ProjectRef, list: string): string {
  const p = ref.project;
  // A group's home row stands for the group, so its panels carry the group's name.
  const name = p.group?.name ?? p.name;
  return `<h4 class="cdash-h jpc-plan-h">${face(p, "jpc-hface")}<span class="cdash-h-t">${esc(name)}</span>`
    + `<button type="button" class="jpc-hopen" data-jpc="open" aria-label="Open ${esc(name)}">Open<i class="ph ph-arrow-right" aria-hidden="true"></i></button></h4>`
    + `<div class="pf-host"><div class="pf-list">${list}</div></div>`;
}

/** The selector that finds the list line holding focus again after the list was rebuilt, or null when focus is elsewhere. */
function focusedLine(list: HTMLElement): string | null {
  const a = document.activeElement;
  if (!(a instanceof HTMLElement) || !list.contains(a)) return null;
  if (a.classList.contains("pf-pop-row")) return `.pf-pop-row[data-key="${CSS.escape(a.dataset.key ?? "")}"]`;
  const feat = a.closest<HTMLElement>(".pf-feat")?.dataset.feat;
  if (!feat) return null;
  const within = `.pf-feat[data-feat="${CSS.escape(feat)}"] `;
  if (a.classList.contains("pf-fold")) return `${within}.pf-fold`;
  if (a.dataset.chat) return `${within}.pf-ti[data-chat="${CSS.escape(a.dataset.chat)}"]`;
  return `${within}.pf-row`;
}

/** A feature's chats listed under its line, the way the Plan card's +N lists them (the fold button names the line). */
function foldChatsInto(list: HTMLElement, st: FeaturesState, key: string | null): void {
  for (const open of list.querySelectorAll(".pf-fold[aria-expanded='true']")) open.setAttribute("aria-expanded", "false");
  const row = key === null ? undefined : [...st.rows, ...(st.done ?? [])].find((r) => r.key === key);
  const feat = row ? list.querySelector<HTMLElement>(`.pf-feat[data-feat="${CSS.escape(row.key)}"]`) : null;
  if (!row || !feat) return;
  feat.insertAdjacentHTML("beforeend", `<div class="pf-fold-list" role="group" aria-label="${row.chats.length} chats">${chatRowsHtml(row.chats, activeChatOf(row).id)}</div>`);
  feat.querySelector(".pf-fold")?.setAttribute("aria-expanded", "true");
}

/** The branch and what it holds: commits to push and pull, or no upstream (a git panel opens only from a drawn chip). */
function gitHeader(ref: ProjectRef): string {
  const g = typeof ref.git === "object" ? ref.git : null;
  const said = !g ? "" : g.kind === "none" ? "no upstream"
    : `${arrowsHtml(g)} ${[g.ahead ? "to push" : "", g.behind ? "to pull" : ""].filter(Boolean).join(", ")}`;
  return `<div class="cp-header"><i class="ph ph-git-branch"></i><span class="jpc-hbranch">${esc(g?.branch ?? "")}</span><em>${said}</em></div>`;
}

export function todosHtml(ref: ProjectRef, todos: readonly AiTodoEntry[] | null | "failed"): string {
  const n = typeof ref.todos === "object" && ref.todos ? ref.todos : { open: Array.isArray(todos) ? todos.length : 0, claimed: 0 };
  const group = ref.project.group;
  const head = `<div class="cp-header"><i class="ph ph-list-checks"></i>${group ? esc(group.name) : "Todos"}<em>${n.open} open${n.claimed ? `, ${n.claimed} being worked on` : ""}</em></div>`;
  if (todos === null) return head + `<div class="cp-empty"><i class="ph ph-spinner-gap cp-spin"></i> Loading todos&hellip;</div>`;
  if (todos === "failed") return head + `<p class="jpc-pop-none">Could not read the todos.</p>`;
  if (todos.length === 0) return head + `<p class="jpc-pop-none">No open todos.</p>`;
  const home = group?.repos[0]?.id;
  const lines = todoLines(todos).map((t) => {
    const repo = (t as RepoTodo).repoName;
    // Ids repeat across a group's repos. The home repo's todo opens by its plain id, as it always did in a chat that
    // has only that repo's Backlog; another repo's by its repo-qualified key (the group Backlog's own row key).
    const id = (t as RepoTodo).repoId && (t as RepoTodo).repoId !== home ? todoKey(t) : t.id;
    return `<button type="button" class="jv-line jpc-todo" data-jpc="todo" data-id="${esc(id)}"${t.claimed ? ` data-claimed title="Being worked on"` : ""}>`
      + `<span class="jv-line-i"><i class="ph ${t.claimed ? "ph-circle-half" : "ph-circle"}" aria-hidden="true"></i></span><span class="jv-line-n">${esc(t.title)}</span>`
      + (repo ? `<span class="jpc-todo-repo" title="Todo in ${esc(repo)}">${esc(repo)}</span>` : "") + `</button>`;
  }).join("");
  return head + `<div class="jv-list">${lines}</div>`
    + `<div class="jv-list jpc-pop-more"><button type="button" class="jv-line" data-jpc="all-todos"><span class="jv-line-i"><i class="ph ph-arrow-square-out" aria-hidden="true"></i></span><span class="jv-line-n">All ${todos.length} todos</span></button></div>`;
}

/** Opens a project's chat, then acts inside it once it is selected (its Backlog panel, a commit in its Code mode). */
async function inChat(openId: string, then?: () => void): Promise<void> {
  const m = await import("../session-controls");
  await m.openChatByIdThen(openId);
  // A selection that failed, was queued for a later mount or was overtaken by another click acts in no other chat.
  if (state.selectedId === openId) then?.();
}

/** A panel opened from the keyboard takes focus, so Tab walks its lines; a pointer open leaves focus where it was.
 *  The shell's Escape hands focus back to the row or chip. */
function focusInto(el: HTMLElement, kbd: boolean): void {
  const was = document.activeElement;
  // On a repaint focus is only put back when the rebuild dropped it; one already elsewhere stays there.
  if (!kbd || (was && was !== document.body && !was.closest(".jpc-row"))) return;
  el.tabIndex = -1;
  el.focus({ preventScroll: true });
}

export class ProjectsCardPops {
  private shell = new PopoverShell();
  private open: { key: string; pop: Pop; at: number } | null = null;
  /** One number per open panel: a read that lands after its panel went sees a different number and cannot paint. */
  private gen = 0;
  /** The open panel came from the keyboard (Enter or Space on a focused row or chip). */
  private kbd = false;
  private refs = new Map<string, ProjectRef>();
  /** The open Plan panel's element and the list html it last drew: a pass whose html differs patches the list in place. */
  private panel: HTMLElement | null = null;
  private planSig = "";
  /** The feature whose chats the open Plan panel lists under its line (its +N was clicked). */
  private fold: string | null = null;
  private pane = new CommitsPane({
    paint: (html, wire) => this.paintGit(html, wire),
    header: () => {
      const ref = this.open ? this.refs.get(this.open.key) : undefined;
      return ref ? gitHeader(ref) : "";
    },
    onOpen: (sha, title) => {
      const ref = this.open ? this.refs.get(this.open.key) : undefined;
      this.close();
      if (ref) void inChat(ref.project.openId, () => openInCodeMode({ kind: "commit", sha, title }));
    },
  });

  private readonly onClick = (e: MouseEvent): void => {
    const t = e.target as Element;
    const chip = t.closest<HTMLElement>(".jpc-chip[data-pop]");
    const row = t.closest<HTMLElement>(".jpc-row");
    if (!row) return;
    const pop = (chip?.dataset.pop ?? "plan") as Pop;
    this.toggle(row.dataset.key ?? "", pop, chip ?? row);
  };

  private readonly onKey = (e: KeyboardEvent): void => {
    const t = e.target as Element;
    if ((e.key === "Enter" || e.key === " ") && t.matches?.(".jpc-row")) {
      e.preventDefault();
      (t as HTMLElement).click();
    }
  };

  /** A right-click on a row opens its menu; a panel open beside the card makes way for it. */
  private readonly onContext = (e: MouseEvent): void => {
    const row = (e.target as Element).closest<HTMLElement>(".jpc-row");
    const ref = row ? this.refs.get(row.dataset.key ?? "") : undefined;
    if (!row || !ref) return;
    this.close();
    openProjectMenu(e, ref.project, { open: () => openProject(ref.project) });
  };

  /** Only a scroll that moves the card (the page, a box holding the card, or its own list) closes the panel: a Feed
   *  or transcript scrolling beside it leaves the panel where its row still is. */
  private readonly onScroll = (e: Event): void => {
    if (!this.open) return;
    const t = e.target;
    const movesCard = t === document || (t instanceof Node && (t.contains(this.root) || this.root.contains(t)));
    if (!movesCard || performance.now() - this.open.at < SCROLL_GRACE_MS) return;
    this.close();
  };

  constructor(private readonly root: HTMLElement) {
    root.addEventListener("click", this.onClick);
    root.addEventListener("keydown", this.onKey);
    root.addEventListener("contextmenu", this.onContext);
    document.addEventListener("scroll", this.onScroll, true);
  }

  /** Every pass of the dashboard, drawn or not: the rows the panels read their project from. */
  setRows(refs: readonly ProjectRef[]): void {
    this.refs = new Map(refs.map((r) => [r.project.key, r]));
    this.refreshPlan(false);
  }

  /** The open Plan panel draws the project's chats as they are now. It patches its list in place, never through
   *  shell.open, so no entrance animation replays, focus stays on its line and the panel does not close. */
  private refreshPlan(force: boolean): void {
    const o = this.open;
    const list = o?.pop === "plan" ? this.panel?.querySelector<HTMLElement>(".pf-list") : null;
    const ref = o ? this.refs.get(o.key) : undefined;
    if (!o || !this.panel || !list || !ref) return;
    const st = planState(ref.project, state.sessions);
    const html = planListHtml(st);
    if (!force && html === this.planSig) return;
    this.planSig = html;
    const top = list.scrollTop;
    const line = focusedLine(list);
    list.innerHTML = html;
    foldChatsInto(list, st, this.fold);
    // A feature that left the list takes its opened chats with it.
    if (!list.querySelector(".pf-fold-list")) this.fold = null;
    fillShortAgo(this.panel);
    list.scrollTop = top;
    if (line) list.querySelector<HTMLElement>(line)?.focus({ preventScroll: true });
    // The panel's height followed its lines; the redraw's own sync puts it beside a moved row after this.
    const row = this.anchorOf(o.key, "plan");
    if (row?.isConnected) placeBeside(this.panel, row);
  }

  /** Before the card's html is replaced: returns what puts its list's scroll and its focused row or chip back. */
  keep(): () => void {
    const top = this.root.querySelector<HTMLElement>(".jpc-list")?.scrollTop ?? 0;
    const active = document.activeElement;
    const row = active instanceof HTMLElement && this.root.contains(active) ? active.closest<HTMLElement>(".jpc-row") : null;
    const focus = row ? { key: row.dataset.key ?? "", pop: (active as HTMLElement).dataset.pop as Pop | undefined } : null;
    return () => {
      const list = this.root.querySelector<HTMLElement>(".jpc-list");
      if (list) list.scrollTop = top;
      // That scroll is the redraw's own, never Joe's: it must not close the open panel.
      if (this.open) this.open.at = performance.now();
      if (focus) this.anchorOf(focus.key, focus.pop ?? "plan")?.focus({ preventScroll: true });
    };
  }

  /** After a draw replaced the rows: the open panel moves to its project's new row. */
  sync(): void {
    if (!this.open) return;
    const anchor = this.anchorOf(this.open.key, this.open.pop);
    if (!anchor || !this.refs.has(this.open.key)) {
      this.close();
      return;
    }
    this.mark(anchor, true);
    this.shell.reanchor(anchor);
  }

  private anchorOf(key: string, pop: Pop): HTMLElement | null {
    const row = [...this.root.querySelectorAll<HTMLElement>(".jpc-row")].find((r) => r.dataset.key === key) ?? null;
    return pop === "plan" ? row : row?.querySelector<HTMLElement>(`.jpc-chip[data-pop="${pop}"]`) ?? null;
  }

  private mark(anchor: HTMLElement, on: boolean): void {
    anchor.setAttribute("aria-expanded", String(on));
    anchor.closest(".jpc-row")?.classList.toggle("is-popped", on);
  }

  private toggle(key: string, pop: Pop, anchor: HTMLElement): void {
    const same = this.open?.key === key && this.open.pop === pop;
    this.close();
    const ref = this.refs.get(key);
    if (same || !ref) return;
    const gen = ++this.gen;
    this.kbd = anchor.matches(":focus-visible");
    this.open = { key, pop, at: performance.now() };
    this.mark(anchor, true);
    if (pop === "git") {
      this.pane.open(ref.project.cwd, ref.project.machineId ? ref.project.openId : null);
      return;
    }
    if (pop === "todos") {
      this.paint(anchor, todosHtml(ref, null), "jpc-pop jpc-pop-todos");
      const g = ref.project.group;
      // A group row lists the todos of every member repo, each tagged with its repo.
      const read: Promise<readonly AiTodoEntry[]> = g
        ? fetchGroupParts({ groupId: g.id, repos: g.repos }, () => undefined).then((r) => r.merged.todos)
        : invoke<AiBacklog>("list_ai_backlog", { cwd: ref.project.cwd, ...(ref.project.machineId ? { sessionId: ref.project.openId } : {}) }).then((b) => b?.todos ?? []);
      void read
        .then((todos): readonly AiTodoEntry[] | "failed" => todos)
        .catch(() => "failed" as const)
        .then((todos) => {
          if (gen !== this.gen) return;
          const now = this.anchorOf(key, pop);
          if (now) this.paint(now, todosHtml(ref, todos), "jpc-pop jpc-pop-todos");
        });
      return;
    }
    this.planSig = planListHtml(planState(ref.project, state.sessions));
    this.paint(anchor, planHtml(ref, this.planSig), "cdash-zone cdash-card cdash-plan is-features jpc-pop jpc-pop-plan");
  }

  private paint(anchor: HTMLElement, html: string, className: string): void {
    const opened = this.open;
    if (!opened) return;
    this.shell.open(anchor, html, {
      className,
      place: placeBeside,
      wire: (el) => {
        el.setAttribute("role", "dialog");
        const shown = this.refs.get(opened.key)?.project;
        el.setAttribute("aria-label", `${shown?.group?.name ?? shown?.name ?? ""} ${opened.pop}`);
        fillShortAgo(el);
        this.panel = el;
        el.addEventListener("click", (e) => this.onPanelClick(e, opened.key));
        focusInto(el, this.kbd);
      },
      onClose: () => this.closed(),
    });
  }

  private paintGit(html: string, wire: (el: HTMLElement) => void): void {
    const opened = this.open;
    const anchor = opened ? this.anchorOf(opened.key, "git") : null;
    if (!opened || !anchor) return;
    this.shell.open(anchor, html, {
      className: "cp-popover jpc-pop",
      place: placeBeside,
      wire: (el) => {
        el.setAttribute("role", "dialog");
        el.setAttribute("aria-label", `${this.refs.get(opened.key)?.project.name ?? ""} git`);
        wire(el);
        focusInto(el, this.kbd);
      },
      onClose: () => this.closed(),
    });
  }

  /** A click inside a panel does what the same click does on the Plan card or the Backlog: it opens that chat or todo. */
  private onPanelClick(e: MouseEvent, key: string): void {
    const ref = this.refs.get(key);
    if (!ref) return;
    const t = e.target as Element;
    const jpc = t.closest<HTMLElement>("[data-jpc]");
    const openId = ref.project.openId;
    if (jpc) {
      this.close();
      if (jpc.dataset.jpc === "open") openProject(ref.project);
      else if (jpc.dataset.jpc === "todo") void inChat(openId, () => requestTodoOpen(jpc.dataset.id ?? ""));
      else if (jpc.dataset.jpc === "all-todos") void inChat(openId, () => window.dispatchEvent(new CustomEvent(BACKLOG_OPEN_EVENT)));
      return;
    }
    // A feature's +N lists its chats under its line (a second click shuts the list); a chat in that list opens.
    const fold = t.closest<HTMLElement>("[data-act='pf-fold']")?.dataset.feat;
    if (fold) {
      // The list is rebuilt under the click, so its target leaves the panel: the shell's outside-click check would read
      // that as a click outside and close the panel.
      e.stopPropagation();
      this.fold = this.fold === fold ? null : fold;
      this.refreshPlan(true);
      return;
    }
    const chat = t.closest<HTMLElement>("[data-act='pf-chat']")?.dataset.chat ?? t.closest<HTMLElement>(".pf-pop-row")?.dataset.key;
    const feat = t.closest<HTMLElement>("[data-act='pf-feat']")?.dataset.feat;
    let id = chat ?? null;
    if (!id && feat) {
      const st = planState(ref.project, state.sessions);
      const row: FeatureRow | undefined = [...st.rows, ...(st.done ?? [])].find((r) => r.key === feat);
      id = row ? activeChatOf(row).id : null;
    }
    if (!id) return;
    this.close();
    void inChat(id);
  }

  close(): void {
    if (this.shell.isOpen) this.shell.close();
    else this.closed();
  }

  /** Every way a panel goes ends here (the shell's own outside click and Escape too). */
  private closed(): void {
    const was = this.open;
    this.open = null;
    this.panel = null;
    this.fold = null;
    this.gen++;
    this.pane.close();
    if (!was) return;
    for (const el of this.root.querySelectorAll<HTMLElement>(".jpc-row.is-popped, .jpc-row[aria-expanded='true'], .jpc-chip[aria-expanded='true']")) {
      el.classList.remove("is-popped");
      el.setAttribute("aria-expanded", "false");
    }
  }

  dispose(): void {
    this.close();
    this.root.removeEventListener("click", this.onClick);
    this.root.removeEventListener("keydown", this.onKey);
    this.root.removeEventListener("contextmenu", this.onContext);
    closeProjectMenu();
    document.removeEventListener("scroll", this.onScroll, true);
  }
}
