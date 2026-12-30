// The Todos chart on a project's page (agreed mock "Project page additions", Joe, 2026-12-30: "little charts for how many to-dos
// we have left"): the open count with its claimed share, then the old project page's own chart (project-dashboard/dash-todo-chart.ts,
// drawn by dash-line-chart.ts) under 7d / 30d / All words. Owns its DOM inside the zone's `.td-host` and patches it with lit, so a
// range pick or a re-read touches only what changed and the chart's lines draw in once per range, never on a data tick.

import "./todos-card.css";
import { html, nothing, render, type TemplateResult } from "lit-html";
import type { TodosState } from "../../../shared/chat/dashboard/dashboard-model";
import { rangeTabs, type DashRange } from "../project-dashboard/dash-parts";
import { todoLines } from "../project-dashboard/dash-todo-chart";

export class TodosCard {
  private host: HTMLElement | null = null;
  private state: TodosState | null = null;
  private cwd = "";
  /** The range Joe picked, kept in memory only: one click to redo, nothing worth persisting. */
  private range: DashRange = "30d";

  /** The zone is drawn: paint its host (the same host again patches in place). */
  update(host: HTMLElement, state: TodosState, cwd: string): void {
    this.host = host;
    this.state = state;
    this.cwd = cwd;
    this.paint();
  }

  /** The zone is gone (another page, the phone layout). */
  detach(): void {
    if (this.host) render(nothing, this.host);
    this.host = null;
    this.state = null;
  }

  private pick = (range: DashRange): void => {
    this.range = range;
    this.paint();
  };

  private paint(): void {
    if (!this.host || !this.state) return;
    const stats = this.state.stats;
    render(html`
      <h4 class="cdash-h"><i class="ph ph-chart-line"></i><span class="cdash-h-t">Todos</span>${stats ? html`<span class="cdash-count td-ranges">${rangeTabs(this.range, this.pick)}</span>` : nothing}</h4>
      ${stats ? this.body(stats) : html`<div class="td-body td-skel" aria-busy="true" aria-label="Loading todos"><span class="v-skeleton td-skel-n"></span><span class="v-skeleton td-skel-chart"></span></div>`}`, this.host);
  }

  private body(stats: NonNullable<TodosState["stats"]>): TemplateResult {
    return html`<div class="td-body">
      <div class="td-open"><span class="td-big">${stats.open_now}</span><span class="td-sub">open${stats.claimed_now ? html`, ${stats.claimed_now} claimed` : nothing}</span></div>
      ${todoLines(stats, this.range, this.cwd)}
    </div>`;
  }
}
