// The built-in dashboard cards: Your todos, Due, Next up, Ship state, Running
// (Chats and Reports have their own files). Each returns nothing when its builtin id is hidden.
// Due, Next up and Running are built from `*Parts` functions that take plain figures, so the merged project page
// (chat-dashboard/project-list-cards.ts) draws the same rows and cells in its own card frames.
import { html, nothing, type TemplateResult } from "lit-html";
import { shortAgo, summarize, whenLabel } from "./format";
import { pageSlice } from "./paging";
import {
  card, dot, hidden, icon, isGroup, kv, quiet, repoTag, row, type DashActions, type DashCtx,
} from "./dash-parts";
import type { CommitRow, DueSummary, PlanItem, RepoShip, ScheduledRow, ServerRow } from "./types";
import { dayLabel, doAllIds, doAllIdsIn, dueTotal, dueVisible, MISSED_SELECTION } from "./due-model";
import { state } from "../state";
import { userTodosSwitch } from "../../../shared/user-todos-switch";
import { dueSelection } from "../backlog-panel/due-highlight";

export function yourTodos(c: DashCtx): TemplateResult | typeof nothing {
  if (!userTodosSwitch.shown || hidden(c, "your_todos")) return nothing;
  if (c.snap.your_todos.length === 0) return nothing;
  const { slice, pager } = pageSlice(c, "your_todos", c.snap.your_todos);
  const rows = slice.map((t) => {
    const done = c.doneTodos.has(t.id);
    return html`<label class="pd-row pd-todo ${done ? "is-done" : ""}" .pdCtx=${{ kind: "todo", todo: t }}>
      <input type="checkbox" .checked=${done} @change=${() => c.act.toggleTodo(t)}>
      <span class="pd-t">${t.text}</span>${repoTag(c, t.repo_cwd)}
      ${t.by_ai ? html`<span class="pd-m">from a chat</span>` : nothing}
    </label>`;
  });
  return card("Your todos", rows, { id: "your_todos", trailing: pager });
}

/** What a card's frame needs from its body: the rows, what sits at the heading's right, and the number beside the title. */
export interface CardParts {
  body: TemplateResult | TemplateResult[];
  trailing: TemplateResult | typeof nothing;
  count?: number;
}

/** The Due card's body: five day counts, a pill for the missed, and one button for everything owed now. `owed` is how many
 *  todos "Do all due" hands over (the caller knows which repo a chat would start in); `picked` is the highlighted selection. */
export function dueParts(act: Pick<DashActions, "toggleDue" | "runDueAll">, due: DueSummary, owed: number, picked: string | null): CardParts {
  const missed = due.missed_ids.length;
  const cells = due.days.map((d, i) => html`<button type="button" class="pd-due-day ${i === 0 ? "is-today" : ""} ${picked === d.date ? "on" : ""} ${d.count === 0 ? "is-zero" : ""}"
    data-pd-due-day=${d.date} @click=${() => act.toggleDue(d.date)}>
    <span class="pd-due-n">${d.count}</span><span class="pd-due-l">${dayLabel(d.date, i)}</span></button>`);
  const doAll = owed > 0
    ? html`<button type="button" class="pd-chip" data-pd-due-all
        @click=${(e: Event) => act.runDueAll(e.currentTarget as HTMLElement)}>Do all due (${owed})</button>`
    : nothing;
  const pill = missed > 0
    ? html`<button type="button" class="pd-due-missed ${picked === MISSED_SELECTION ? "on" : ""}" data-pd-due-missed
        @click=${() => act.toggleDue(MISSED_SELECTION)}>${missed} missed</button>`
    : nothing;
  return { body: html`<div class="pd-due-days">${cells}</div>${pill}`, trailing: doAll, count: dueTotal(due) };
}

/** Todos with a due date: five day counts, a pill for the missed, and one button for everything owed now.
 *  Absent unless something is due soon or missed, so a quiet project shows no empty card. */
export function dueCard(c: DashCtx): TemplateResult | typeof nothing {
  if (hidden(c, "due")) return nothing;
  const due = c.snap.due;
  if (!due || !dueVisible(due)) return nothing;
  // A draft starts in its own folder, and runDueAll sends only that repo's ids, so the label counts the same ones.
  const owed = c.mode === "draft"
    ? (state.pendingNewSession ? doAllIdsIn(due, state.pendingNewSession.projectPath).length : 0)
    : doAllIds(due).length;
  const p = dueParts(c.act, due, owed, dueSelection());
  return card("Due", p.body, { id: "due", trailing: p.trailing, count: p.count });
}

// The plan is long and mostly prose, so the card shows only what is next: a few
// items cut to their headline, paged. The full text stays in each row's tooltip.
const PLAN_ROWS = 3;
const SCHEDULED_ROWS = 2;

/** The Next up card's body: the first plan items, then the scheduled ones. `planDir` is the repo whose PLAN.md the heading's
 *  link opens (null for a group, which has several). */
export function nextUpParts(
  c: { pages: Map<string, number>; act: Pick<DashActions, "setPage" | "openFile">; nowMs: number },
  plan: PlanItem[], scheduled: ScheduledRow[], planDir: string | null, tag: (cwd: string) => TemplateResult | typeof nothing,
): CardParts {
  const soon = scheduled.slice(0, SCHEDULED_ROWS);
  const { slice, pager } = pageSlice(c, "next_up", plan, PLAN_ROWS);
  const body: TemplateResult[] = slice.map((p) => row(icon(p.priority ? "star" : "circle"),
    p.id ? `#${p.id} ${summarize(p.text)}` : summarize(p.text),
    { tag: tag(p.repo_cwd), title: p.text, ctx: { kind: "plan", id: p.id, text: p.text } }));
  body.push(...soon.map((s, i) => row(icon("alarm"), s.label,
    { tag: tag(s.repo_cwd), meta: whenLabel(s.fire_at_ms, c.nowMs), gap: i === 0 && body.length > 0 })));
  if (!body.length) body.push(quiet("Nothing queued"));
  const link = planDir
    ? html`<a class="pd-link" @click=${() => c.act.openFile(`${planDir}/.claude/todos/PLAN.md`)}>PLAN.md</a>`
    : nothing;
  return { body, trailing: html`${pager}${link}` };
}

export function nextUp(c: DashCtx): TemplateResult | typeof nothing {
  if (hidden(c, "next_up")) return nothing;
  const p = nextUpParts({ pages: c.pages, act: c.act, nowMs: c.nowMs }, c.snap.plan, c.snap.scheduled,
    !isGroup(c) ? c.snap.target.repos[0]?.cwd ?? null : null, (cwd) => repoTag(c, cwd));
  return card("Next up", p.body, { id: "next_up", trailing: p.trailing });
}

const UNPUSHED_ROWS = 3;
const PUSHED_ROWS = 2;

function commitRow(m: CommitRow, c: DashCtx): TemplateResult {
  // The hash is only ever wanted on the clipboard, so a click copies it rather than the row showing it.
  return row(icon("git-commit"), m.message, {
    meta: shortAgo(m.timestamp_ms, c.nowMs),
    title: `${m.message}\nClick to copy ${m.short_sha}`,
    onClick: () => c.act.copyText(m.short_sha, "commit hash"),
    ctx: { kind: "commit", sha: m.short_sha },
  });
}

/** One repo's state, then its recent commits split under Unpushed (N) and
 *  Pushed. The count is the branch's real ahead count, which can exceed the
 *  rows the snapshot carries. With no upstream nothing is known to be pushed,
 *  so every commit sits under Unpushed. */
function shipDetail(r: RepoShip, c: DashCtx): TemplateResult[] {
  const out: TemplateResult[] = [
    kv("Working tree", r.dirty_count > 0 ? `${r.dirty_count} changed` : "clean", r.dirty_count > 0 ? "warn" : "good"),
  ];
  if (r.behind > 0) out.push(kv("Behind", `${r.behind} commit${r.behind === 1 ? "" : "s"}`, "warn"));
  const unpushed = r.recent_commits.filter((m) => !m.pushed).slice(0, UNPUSHED_ROWS);
  const pushed = r.recent_commits.filter((m) => m.pushed).slice(0, PUSHED_ROWS);
  if (!r.has_upstream || r.ahead > 0) {
    const label = r.has_upstream ? `Unpushed (${r.ahead})` : "Unpushed (no upstream)";
    out.push(html`<div class="pd-sub" data-pd-commits="unpushed">${label}</div>`, ...unpushed.map((m) => commitRow(m, c)));
  }
  if (pushed.length) out.push(html`<div class="pd-sub" data-pd-commits="pushed">Pushed</div>`, ...pushed.map((m) => commitRow(m, c)));
  return out;
}

/** What a repo has not shipped yet, as words ("41 unpushed, 2 changed"); empty when it is level and clean. */
export function shipPending(r: RepoShip): string {
  return [
    !r.has_upstream ? "no upstream" : r.ahead > 0 ? `${r.ahead} unpushed` : "",
    r.dirty_count > 0 ? `${r.dirty_count} changed` : "",
  ].filter(Boolean).join(", ");
}

/** A group's repos, one row each: name, branch, and what is not shipped yet. */
function shipRows(ship: RepoShip[]): TemplateResult[] {
  return ship.map((r) => {
    const pending = shipPending(r);
    return row(icon("git-branch"), html`${r.name} <code class="pd-branch">${r.branch}</code>`, {
      trailing: html`<span class="pd-m ${pending ? "warn" : ""}">${pending || "clean"}</span>`,
    });
  });
}

export function shipState(c: DashCtx): TemplateResult | typeof nothing {
  if (hidden(c, "ship")) return nothing;
  const ship = c.snap.ship;
  let body: TemplateResult | TemplateResult[];
  if (ship.length === 0) body = quiet("No git state");
  else if (ship.length === 1) body = shipDetail(ship[0]!, c);
  else body = shipRows(ship);
  return card("Ship state", body, { id: "ship" });
}

/** The Running card's body: one row per dev server, each opening its page. */
export function runningParts(
  c: { pages: Map<string, number>; act: Pick<DashActions, "setPage" | "openUrl"> },
  all: ServerRow[], tag: (cwd: string) => TemplateResult | typeof nothing,
): CardParts {
  const { slice: servers, pager } = pageSlice(c, "running", all);
  const body: TemplateResult[] = servers.map((s) => row(dot("ok"),
    html`${s.name} <span class="pd-muted">:${s.port}</span>`, {
      tag: tag(s.repo_cwd),
      onClick: () => c.act.openUrl(`http://localhost:${s.port}`),
      title: `Open http://localhost:${s.port}`,
      ctx: { kind: "server", port: s.port },
    }));
  if (!body.length) body.push(quiet("Nothing running"));
  return { body, trailing: pager, count: all.length };
}

export function running(c: DashCtx): TemplateResult | typeof nothing {
  if (hidden(c, "running")) return nothing;
  const p = runningParts(c, c.snap.servers, (cwd) => repoTag(c, cwd));
  return card("Running", p.body, { id: "running", trailing: p.trailing, count: p.count });
}
