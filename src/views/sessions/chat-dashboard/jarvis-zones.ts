// The Jarvis screen's Projects card renderer (docs/design/jarvis-dashboard/plan.md slice S4, the pictures
// `layout-v6-projects-variants.png` and `layout-v10-projects-p2-status.png`) in its three looks. The asks are Feed
// cards (jarvis-feed.ts). Pure string builders over the model's state; the clicks are `data-act` rows the dashboard
// handles (chat-dashboard.ts `act`), and the hover totals of P2 and P3 patch their own line (`attachJarvisHover`).

import "./jarvis-card.css";
import { escapeHtml } from "../../../shared/escape-html";
import { chatKindGlyphHtml } from "../chat-kind-glyph";
import {
  SLOTS, type Counts, type JarvisChat, type JarvisProject, type JarvisSlot, type ProjectRow, type ProjectsState,
} from "../../../shared/chat/dashboard/jarvis-model";

const head = (icon: string, title: string, extra = ""): string =>
  `<h4 class="cdash-h"><i class="ph ${icon}"></i><span class="cdash-h-t">${escapeHtml(title)}</span>${extra}</h4>`;

const STATE_ICON: Record<Exclude<JarvisSlot, "working">, string> = {
  asking: "ph-seal-question", queued: "ph-hourglass", finished: "ph-check",
};

/** The project's own icon (hydrated into its logo after the draw), or its first letter until then. */
function face(p: Pick<JarvisProject, "cwd" | "name" | "machineId">): string {
  const machine = p.machineId ? ` data-proj-face-machine="${escapeHtml(p.machineId)}"` : "";
  return `<span class="proj-face" data-proj-face="${escapeHtml(p.cwd)}" data-proj-mono="${escapeHtml(p.name)}"${machine}><i class="ph ph-folder"></i></span>`;
}

/** What a chat's icon draws: a working chat its own type icon, the others one icon per state. */
function chatIcon(c: JarvisChat): string {
  return c.state === "working"
    ? chatKindGlyphHtml(c.id, c.name, c.isSub)
    : `<i class="ph ${STATE_ICON[c.state]}" aria-hidden="true"></i>`;
}

const slotTitle = (c: JarvisChat): string => `${c.name}: ${c.note}`;

// ---- Projects card -------------------------------------------------------------------------------------

const countLine = (c: Counts, withFinished: boolean): string => {
  const part = (state: Exclude<JarvisSlot, "asking">, n: number, word: string): string =>
    `<span class="jv-count" data-state="${state}">${state === "working" ? `<i class="ph ph-code" aria-hidden="true"></i>` : `<i class="ph ${STATE_ICON[state]}" aria-hidden="true"></i>`}${n} ${word}</span>`;
  return part("working", c.working, "running") + part("queued", c.queued, "queued") + (withFinished ? part("finished", c.finished, "finished") : "");
};

function openLines(p: JarvisProject): string {
  const lines = p.chats.map((c) =>
    `<button type="button" class="jv-line" data-act="jv-chat" data-id="${escapeHtml(c.id)}" data-state="${c.state}">`
    + `<span class="jv-line-i">${chatIcon(c)}</span><span class="jv-line-n">${escapeHtml(c.name)}</span><em>${escapeHtml(c.note)}</em></button>`).join("");
  return `<div class="jv-open" role="group" aria-label="${escapeHtml(p.name)}">`
    + `<button type="button" class="jv-line jv-line-main" data-act="jv-chat" data-id="${escapeHtml(p.openId)}"><span class="jv-line-i"><i class="ph ph-arrow-square-out" aria-hidden="true"></i></span><span class="jv-line-n">${escapeHtml(p.name)}</span><em>open chat</em></button>`
    + `${lines}</div>`;
}

function p1Row(r: ProjectRow, open: boolean): string {
  const slots = r.shown.map((c) =>
    `<button type="button" class="jv-slot" data-act="jv-chat" data-id="${escapeHtml(c.id)}" data-state="${c.state}" title="${escapeHtml(slotTitle(c))}" aria-label="${escapeHtml(slotTitle(c))}">${chatIcon(c)}</button>`);
  if (r.more) slots.push(`<button type="button" class="jv-more" data-state="${r.more.state}" data-act="jv-open" data-key="${escapeHtml(r.project.key)}" title="${r.more.n} more chats" aria-label="${r.more.n} more chats">+${r.more.n}</button>`);
  while (slots.length < SLOTS) slots.push(`<span class="jv-slot is-empty" aria-hidden="true"></span>`);
  return `<div class="jv-row${open ? " is-open" : ""}" data-key="${escapeHtml(r.project.key)}">`
    + `<button type="button" class="jv-ic" data-act="jv-open" data-key="${escapeHtml(r.project.key)}" aria-expanded="${open}" title="${escapeHtml(r.project.name)}" aria-label="${escapeHtml(r.project.name)}">${face(r.project)}</button>`
    + `<div class="jv-slots">${slots.join("")}</div></div>${open ? openLines(r.project) : ""}`;
}

function stripIcon(r: ProjectRow, look: "p2" | "p3", open: boolean): string {
  const dot = look === "p2" && r.worst ? `<i class="jv-dot" data-state="${r.worst}" aria-hidden="true"></i>` : "";
  const bar = look === "p3"
    ? `<span class="jv-bar" aria-hidden="true"><i class="w" style="flex:${r.bar.working}"></i><i class="q" style="flex:${r.bar.queued}"></i></span>` : "";
  const c = r.counts;
  return `<button type="button" class="jv-ic${open ? " is-open" : ""}" data-act="jv-open" data-key="${escapeHtml(r.project.key)}" aria-expanded="${open}" title="${escapeHtml(r.project.name)}" aria-label="${escapeHtml(r.project.name)}"`
    + ` data-run="${c.working}" data-que="${c.queued}" data-fin="${c.finished}" data-bar="${r.bar.working}:${r.bar.queued}">${face(r.project)}${dot}${bar}</button>`;
}

export function renderJarvisProjects(s: ProjectsState, openKey: string | null): string {
  const body = s.look === "p1"
    ? `<div class="jv-list">${s.rows.map((r) => p1Row(r, r.project.key === openKey)).join("")}</div>`
    : `<div class="jv-strip">${s.rows.map((r) => stripIcon(r, s.look as "p2" | "p3", r.project.key === openKey)).join("")}</div>`
      + `<div class="jv-totals" data-look="${s.look}" data-rest="${s.totals.working}:${s.totals.queued}:${s.totals.finished}">${countLine(s.totals, s.look === "p2")}</div>`
      + (() => {
        const row = s.rows.find((r) => r.project.key === openKey);
        return row ? openLines(row.project) : "";
      })();
  return `<section class="cdash-zone cdash-card jv-projects" data-look="${s.look}">${head("ph-kanban", "Projects", `<span class="cdash-count jv-all">All projects</span>`)}${body}</section>`;
}

/** P2 and P3: hovering a project's icon swaps the totals line for that project's own numbers, and leaving puts the totals
 *  back. A patch of the line only (a redraw of the card would restart the icons' loads). */
export function attachJarvisHover(root: HTMLElement): void {
  const line = (): HTMLElement | null => root.querySelector<HTMLElement>(".jv-totals");
  const say = (values: string | null): void => {
    const el = line();
    if (!el) return;
    const rest = el.dataset.rest ?? "0:0:0";
    const [run, que, fin] = (values ?? rest).split(":").map((n) => Number(n) || 0);
    const withFinished = el.dataset.look === "p2";
    el.innerHTML = countLine({ asking: 0, working: run ?? 0, queued: que ?? 0, finished: fin ?? 0 }, withFinished);
  };
  root.addEventListener("mouseover", (e) => {
    const ic = (e.target as HTMLElement).closest<HTMLElement>(".jv-strip .jv-ic");
    if (ic) say(`${ic.dataset.run}:${ic.dataset.que}:${ic.dataset.fin}`);
  });
  root.addEventListener("mouseout", (e) => {
    const from = (e.target as HTMLElement).closest(".jv-strip .jv-ic");
    const to = (e.relatedTarget as HTMLElement | null)?.closest?.(".jv-strip .jv-ic");
    if (from && !to) say(null);
  });
}

