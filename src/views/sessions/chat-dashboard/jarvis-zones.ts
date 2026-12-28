// The Jarvis screen's Projects card renderer. The desktop draws round 8 of docs/design/jarvis-projects-card/README.md
// (pictures r8-*.png): per project a row of its face, a git chip when it has commits to push or pull (a struck cloud
// with no upstream), its todos chip on hover, and one segmented chip of running, queued and done-today chats. The phone
// keeps the P1 rows (seven chat slots, plan.md slice S4). The asks are Feed cards (jarvis-feed.ts). Pure string
// builders over the model's state: the phone's clicks are `data-act` rows the dashboard handles (chat-dashboard.ts
// `act`), the desktop's panels are projects-card-pops.ts.

import "./jarvis-card.css";
import { escapeHtml } from "../../../shared/escape-html";
import { chatKindGlyphHtml } from "../chat-kind-glyph";
import {
  LIST_CAP, SLOTS, segCellWords, segWords, type GitChip, type JarvisChat, type JarvisProject, type JarvisSlot, type ProjectRow, type ProjectsState, type SegCounts,
} from "../../../shared/chat/dashboard/jarvis-model";

const esc = escapeHtml;

const head = (icon: string, title: string, extra = ""): string =>
  `<h4 class="cdash-h"><i class="ph ${icon}"></i><span class="cdash-h-t">${esc(title)}</span>${extra}</h4>`;

const STATE_ICON: Record<Exclude<JarvisSlot, "working">, string> = {
  asking: "ph-seal-question", queued: "ph-hourglass", finished: "ph-check",
};

/** The project's own icon (hydrated into its logo after the draw), or its first letter until then. `data-proj-fit`
 *  trims the icon so every face fills its tile alike (project-icon-fit.ts). */
export function face(p: Pick<JarvisProject, "cwd" | "name" | "machineId">, extraClass = ""): string {
  const machine = p.machineId ? ` data-proj-face-machine="${esc(p.machineId)}"` : "";
  return `<span class="proj-face${extraClass ? ` ${extraClass}` : ""}" data-proj-face="${esc(p.cwd)}" data-proj-mono="${esc(p.name)}" data-proj-fit${machine}><i class="ph ph-folder"></i></span>`;
}

/** What a chat's icon draws: a working chat its own type icon, the others one icon per state. */
function chatIcon(c: JarvisChat): string {
  return c.state === "working"
    ? chatKindGlyphHtml(c.id, c.name, c.isSub)
    : `<i class="ph ${STATE_ICON[c.state]}" aria-hidden="true"></i>`;
}

const slotTitle = (c: JarvisChat): string => `${c.name}: ${c.note}`;

// ---- Phone: P1, seven chat slots per project ------------------------------------------------------------

function openLines(p: JarvisProject): string {
  const lines = p.chats.map((c) =>
    `<button type="button" class="jv-line" data-act="jv-chat" data-id="${esc(c.id)}" data-state="${c.state}">`
    + `<span class="jv-line-i">${chatIcon(c)}</span><span class="jv-line-n">${esc(c.name)}</span><em>${esc(c.note)}</em></button>`).join("");
  return `<div class="jv-open" role="group" aria-label="${esc(p.name)}">`
    // The project's own line goes into its dashboard page (open-project.ts), never one of its chats.
    + `<button type="button" class="jv-line jv-line-main" data-act="jv-project" data-id="${esc(p.openId)}" data-cwd="${esc(p.cwd)}" data-project="${esc(p.projectId)}"${p.machineId ? ` data-machine="${esc(p.machineId)}"` : ""}><span class="jv-line-i"><i class="ph ph-arrow-square-out" aria-hidden="true"></i></span><span class="jv-line-n">${esc(p.name)}</span><em>open project</em></button>`
    + `${lines}</div>`;
}

function p1Row(r: ProjectRow, open: boolean): string {
  const slots = r.shown.map((c) =>
    `<button type="button" class="jv-slot" data-act="jv-chat" data-id="${esc(c.id)}" data-state="${c.state}" title="${esc(slotTitle(c))}" aria-label="${esc(slotTitle(c))}">${chatIcon(c)}</button>`);
  if (r.more) slots.push(`<button type="button" class="jv-more" data-state="${r.more.state}" data-act="jv-open" data-key="${esc(r.project.key)}" title="${r.more.n} more chats" aria-label="${r.more.n} more chats">+${r.more.n}</button>`);
  while (slots.length < SLOTS) slots.push(`<span class="jv-slot is-empty" aria-hidden="true"></span>`);
  return `<div class="jv-row${open ? " is-open" : ""}" data-key="${esc(r.project.key)}">`
    + `<button type="button" class="jv-ic" data-act="jv-open" data-key="${esc(r.project.key)}" aria-expanded="${open}" title="${esc(r.project.name)}" aria-label="${esc(r.project.name)}">${face(r.project)}</button>`
    + `<div class="jv-slots">${slots.join("")}</div></div>${open ? openLines(r.project) : ""}`;
}

// ---- Desktop: round 8 rows ------------------------------------------------------------------------------

const arrow = (dir: "up" | "down", n: number): string =>
  `<span class="jpc-${dir}"><i class="ph-bold ph-arrow-${dir}" aria-hidden="true"></i>${n}</span>`;

/** The commits to push (arrow up) and to pull (arrow down), each only when non-zero: icon arrows in the chip's own grey,
 *  the size of the counts (Joe picked variant A, 2026-12-28). */
export function arrowsHtml(g: { ahead: number; behind: number }): string {
  return `${g.ahead ? arrow("up", g.ahead) : ""}${g.behind ? arrow("down", g.behind) : ""}`;
}

/** The arrows alone say git; no upstream is a quiet struck cloud. */
function gitChipHtml(g: GitChip): string {
  const quiet = g.kind === "none";
  return `<button type="button" class="jpc-chip${quiet ? " is-quiet" : ""}" data-pop="git" aria-haspopup="dialog" aria-expanded="false" title="${esc(g.title)}" aria-label="${esc(g.title)}">`
    + (quiet ? `<i class="ph ph-cloud-slash" aria-hidden="true"></i>` : arrowsHtml(g)) + `</button>`;
}

/** The middle of a row: a shimmer in a chip's size until the project's figures land, then the git and todos chips. */
function chipsHtml(r: ProjectRow): string {
  if (r.git === "loading" || r.todos === "loading") return `<span class="v-skeleton jpc-sk-chip" aria-hidden="true"></span>`;
  const todos = r.todos
    ? `<button type="button" class="jpc-chip" data-pop="todos" aria-haspopup="dialog" aria-expanded="false" title="${esc(r.todos.title)}" aria-label="${esc(r.todos.title)}"><i class="ph ph-list-checks" aria-hidden="true"></i>${r.todos.open}</button>`
    : "";
  return (r.git ? gitChipHtml(r.git) : "") + todos;
}

const SEG_KINDS = ["run", "queue", "done"] as const;

/** No column icons over the counts: each cell's own tooltip says what it counts. */
function segHtml(s: SegCounts): string {
  // Not a button of its own: the whole row opens the Plan panel, the counts included. The row's aria-label carries them all.
  return `<span class="jpc-seg">`
    + SEG_KINDS.map((kind) => {
      const n = s[kind];
      const words = segCellWords(s, kind);
      return `<span class="jpc-seg-n${n ? "" : " is-zero"}" data-kind="${kind}"${kind === "run" && s.asks ? " data-asks" : ""} title="${esc(words)}">${n}</span>`;
    }).join("") + `</span>`;
}

function desktopRow(r: ProjectRow): string {
  const p = r.project;
  // A role="button" reads its children as plain content, so the counts ride in the row's own name.
  return `<div class="jv-row jpc-row" data-key="${esc(p.key)}" data-pop="plan" role="button" tabindex="0" aria-haspopup="dialog" aria-expanded="false" aria-label="${esc(`${p.group?.name ?? p.name}: ${segWords(r.seg)}`)}">`
    + `<span class="jv-ic">${face(p)}</span><div class="jpc-mid">${chipsHtml(r)}</div>${segHtml(r.seg)}</div>`;
}

const EMPTY_HTML = `<p class="jv-note jpc-empty"><i class="ph ph-check-circle" aria-hidden="true"></i>No project has a chat open.</p>`;

export function renderJarvisProjects(s: ProjectsState, openKey: string | null): string {
  // A real button: it opens the project picker (chat-dashboard.ts `act` "jv-all"), as the sidebar's New chat does.
  const all = `<button type="button" class="cdash-count jv-all" data-act="jv-all" aria-haspopup="dialog">All projects</button>`;
  if (s.phone) {
    return `<section class="cdash-zone cdash-card jv-projects" data-look="p1">${head("ph-kanban", "Projects", all)}`
      + (s.rows.length === 0 ? EMPTY_HTML : `<div class="jv-list">${s.rows.map((r) => p1Row(r, r.project.key === openKey)).join("")}</div>`) + `</section>`;
  }
  const body = s.rows.length === 0 ? EMPTY_HTML : `<div class="jv-list jpc-list">${s.rows.map(desktopRow).join("")}</div>`;
  // The list scrolls inside the card past LIST_CAP rows (jarvis-card.css `[data-cap]`).
  return `<section class="cdash-zone cdash-card jv-projects" data-cap="${LIST_CAP}">${head("ph-kanban", "Projects", all)}${body}</section>`;
}
