// The Due, Next up and Running cards on a project's page (Joe, 2026-12-30, Project page additions: the old stats page's built-in
// cards come back to the right column). Each is its own card whose rows are the old page's own (project-dashboard/dash-sections.ts
// dueParts, nextUpParts, runningParts), so a day cell, a plan row and a server row read and act as they did there. Owns its DOM
// inside the zone's `.plc-host` and patches it with lit, so a click or a re-read never rebuilds a card under the pointer.

import "../project-dashboard/pd-dashboard.css";
import "../project-dashboard/pd-cards.css";
import "./project-list-cards.css";
import { html, nothing, render, type TemplateResult } from "lit-html";
import type { DueState, NextUpState, RunningState } from "../../../shared/chat/dashboard/dashboard-model";
import { api } from "../../../shared/api";
import { showToast } from "../../../shared/toast";
import { openFileWindow } from "../../../shared/open-file";
import { startCardChat } from "../project-dashboard/dash-actions";
import { dueParts, nextUpParts, runningParts, type CardParts } from "../project-dashboard/dash-sections";
import { doAllIdsIn, doAllMessage, reconcileSelection, selectionIds, toggleSelection } from "../project-dashboard/due-model";
import type { DashActions } from "../project-dashboard/dash-parts";
import { BACKLOG_OPEN_EVENT } from "../backlog-panel/backlog-open-event";
import { dueSelection, onDueHighlight, setDueHighlight } from "../backlog-panel/due-highlight";

export type ListKind = "due" | "nextUp" | "running";

const HEAD: Record<ListKind, { icon: string; title: string }> = {
  due: { icon: "ph-calendar-check", title: "Due" },
  nextUp: { icon: "ph-list-checks", title: "Next up" },
  running: { icon: "ph-play-circle", title: "Running" },
};

interface ListStates { due: DueState; nextUp: NextUpState; running: RunningState }

export class ProjectListCards {
  private hosts = new Map<ListKind, HTMLElement>();
  private states: Partial<ListStates> = {};
  private cwd = "";
  private name = "";
  /** The pager page per card, in memory only: one click to redo. */
  private pages = new Map<string, number>();
  private offHighlight: (() => void) | null = null;
  /** The Due card holds the Backlog panel's highlight, so leaving it (or the project) lets the highlight go. */
  private owner = false;

  private readonly act: Pick<DashActions, "setPage" | "openUrl" | "openFile" | "toggleDue" | "runDueAll"> = {
    setPage: (key, page) => { this.pages.set(key, Math.max(0, page)); this.paintAll(); },
    openUrl: (url) => { void api.openExternal(url).catch((err) => showToast(`Could not open the link: ${String(err)}`)); },
    openFile: (path) => openFileWindow(path),
    toggleDue: (sel) => {
      const due = this.states.due;
      if (!due) return;
      const next = toggleSelection(dueSelection(), sel);
      setDueHighlight(next, selectionIds(due.due, next));
      this.owner = next !== null;
      // No id in the event: the panel just opens, and keeps the row it had.
      if (next) window.dispatchEvent(new CustomEvent(BACKLOG_OPEN_EVENT));
    },
    runDueAll: () => {
      const due = this.states.due;
      const message = due ? doAllMessage(due.due, this.cwd) : null;
      if (!message) { showToast("Nothing due belongs to this project's folder, so there is nothing to start."); return; }
      // startCardChat opens a plain chat of its own that never inherits auto-accept.
      void startCardChat({ leave: () => {} }, { cwd: this.cwd, name: this.name }, message);
    },
  };

  /** The zone is drawn: paint its host (the same host again patches in place). */
  update<K extends ListKind>(kind: K, host: HTMLElement, zone: ListStates[K], cwd: string, name: string): void {
    if (cwd !== this.cwd) {
      this.pages.clear();
      this.clearHighlight();
    }
    this.cwd = cwd;
    this.name = name;
    this.hosts.set(kind, host);
    this.states = { ...this.states, [kind]: zone };
    if (kind === "due") this.keepHighlight((zone as DueState).due);
    this.offHighlight ??= onDueHighlight(() => { if (this.hosts.has("due")) this.paint("due"); });
    this.paint(kind);
  }

  /** The zone is gone (another page, the phone layout, nothing left to show). */
  detach(kind: ListKind): void {
    const host = this.hosts.get(kind);
    if (host) render(nothing, host);
    this.hosts.delete(kind);
    delete this.states[kind];
    if (kind === "due") this.clearHighlight();
    if (this.hosts.size === 0) {
      this.offHighlight?.();
      this.offHighlight = null;
    }
  }

  /** A snapshot re-read keeps the highlight where it still points and re-aims it at the day's current ids. */
  private keepHighlight(due: DueState["due"]): void {
    if (!this.owner) return;
    const keep = reconcileSelection(due, dueSelection());
    setDueHighlight(keep, selectionIds(due, keep));
    if (keep === null) this.owner = false;
  }

  private clearHighlight(): void {
    if (!this.owner) return;
    this.owner = false;
    setDueHighlight(null, []);
  }

  private paintAll(): void {
    for (const k of this.hosts.keys()) this.paint(k);
  }

  private parts(kind: ListKind): CardParts | null {
    // A project's page lists one repo, so no row needs a repo tag.
    const tag = (): typeof nothing => nothing;
    const ctx = { pages: this.pages, act: this.act, nowMs: Date.now() };
    const { due, nextUp, running } = this.states;
    if (kind === "due") return due ? dueParts(this.act, due.due, doAllIdsIn(due.due, this.cwd).length, dueSelection()) : null;
    if (kind === "nextUp") return nextUp ? nextUpParts(ctx, nextUp.plan, nextUp.scheduled, this.cwd, tag) : null;
    return running ? runningParts(ctx, running.servers, tag) : null;
  }

  private paint(kind: ListKind): void {
    const host = this.hosts.get(kind);
    const p = this.parts(kind);
    if (!host || !p) return;
    const h = HEAD[kind];
    render(html`
      <h4 class="cdash-h"><i class="ph ${h.icon}"></i><span class="cdash-h-t">${h.title}</span>${this.tools(p)}</h4>
      <div class="plc-body">${p.body}</div>`, host);
  }

  private tools(p: CardParts): TemplateResult | typeof nothing {
    if (!p.count && p.trailing === nothing) return nothing;
    return html`<span class="cdash-count plc-tools">${p.count ? html`<span class="plc-n">${p.count}</span>` : nothing}${p.trailing}</span>`;
  }
}
