// The Jarvis screen's three zone renderers (docs/design/jarvis-dashboard/plan.md slice S4, the pictures
// `layout-v6-projects-variants.png`, `layout-v10-projects-p2-status.png`, `layout-v7-needs-you-n1-line.png` and
// `layout-b2-tiles-three-projects.png`): Needs you as N1, the Projects card in its three looks and the project tiles
// of view B. Pure string builders over the model's states; the clicks are `data-act` rows the dashboard handles
// (chat-dashboard.ts `act`), and the hover totals of P2 and P3 patch their own line (`attachJarvisHover`).

import "./jarvis-card.css";
import { escapeHtml } from "../../../shared/escape-html";
import { chatKindGlyphHtml } from "../chat-kind-glyph";
import {
  ageWord, SLOTS, type Counts, type JarvisAsk, type JarvisAskKind, type JarvisChat, type JarvisProject, type JarvisSlot, type NeedsState,
  type ProjectRow, type ProjectsState, type Tile, type TilesState,
} from "../../../shared/chat/dashboard/jarvis-model";

const head = (icon: string, title: string, extra = ""): string =>
  `<h4 class="cdash-h"><i class="ph ${icon}"></i><span class="cdash-h-t">${escapeHtml(title)}</span>${extra}</h4>`;

/** An ask's icon: a question mark for what Joe answers, a triangle for what is stuck, a hand for what only he can do. */
const ASK_ICON: Record<JarvisAskKind, { icon: string; tone: "ask" | "stuck" }> = {
  question: { icon: "ph-seal-question", tone: "ask" },
  yes_no: { icon: "ph-seal-question", tone: "ask" },
  permission: { icon: "ph-shield-check", tone: "ask" },
  secret: { icon: "ph-key", tone: "ask" },
  stuck: { icon: "ph-warning", tone: "stuck" },
  only_you: { icon: "ph-hand-pointing", tone: "ask" },
  draft: { icon: "ph-paper-plane-tilt", tone: "ask" },
  reminder: { icon: "ph-bell", tone: "ask" },
};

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

// ---- Needs you (N1) ------------------------------------------------------------------------------------

function askRow(a: JarvisAsk): string {
  const k = ASK_ICON[a.kind] ?? ASK_ICON.question;
  return `<button type="button" class="jv-ask" data-act="jv-chat" data-id="${escapeHtml(a.chatId)}" data-tone="${k.tone}" title="${escapeHtml(`${a.projectName}, waiting ${ageWord(a.ageMs)}`)}">`
    + `<span class="jv-face">${face({ cwd: a.cwd, name: a.projectName, machineId: a.machineId })}</span>`
    + `<span class="jv-ask-body"><span class="jv-ask-t"><i class="ph ${k.icon}" aria-hidden="true"></i><b>${escapeHtml(a.title)}</b></span>`
    + `<span class="jv-ask-x">${escapeHtml(a.text)}</span></span>`
    + `<em class="jv-age">${escapeHtml(ageWord(a.ageMs))}</em></button>`;
}

/** Two ask-shaped shimmer rows while the queue's first read is out (jarvis-card.css). */
const SKELETON_ASKS = `<div class="jv-skel" aria-hidden="true">${[0, 1].map((i) => `<div class="jv-skel-row" style="--jv-i:${i}"><span class="jv-skel-face v-skeleton"></span><span class="jv-skel-lines"><span class="v-skeleton"></span><span class="v-skeleton"></span></span></div>`).join("")}</div>`;

export function renderJarvisNeeds(s: NeedsState): string {
  const count = s.asks.length > 0 ? `<span class="cdash-count">${s.asks.length}</span>` : "";
  const body = s.unavailable
    ? `<p class="jv-note">This window cannot read the queue of asks yet. Open the app on the PC to see it.</p>`
    : s.loading
      ? SKELETON_ASKS
      : `<div class="jv-asks">${s.asks.map(askRow).join("")}</div>`;
  return `<section class="cdash-zone cdash-card jv-needs">${head("ph-hand-waving", "Needs you", count)}${body}</section>`;
}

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

// ---- Project tiles (view B) ----------------------------------------------------------------------------

function tileHtml(t: Tile, n: number): string {
  const asks = t.asks.map((a) => {
    const k = ASK_ICON[a.kind] ?? ASK_ICON.question;
    return `<button type="button" class="jv-tile-ask" data-act="jv-chat" data-id="${escapeHtml(a.chatId)}" data-tone="${k.tone}">`
      + `<span class="jv-ask-t"><i class="ph ${k.icon}" aria-hidden="true"></i><b>${escapeHtml(a.title)}</b><em class="jv-age">${escapeHtml(ageWord(a.ageMs))}</em></span>`
      + `<span class="jv-ask-x">${escapeHtml(a.text)}</span></button>`;
  }).join("");
  const c = t.counts;
  const foot = c.working > 0 ? `${c.working} running` : c.finished > 0 ? `${c.finished} done` : c.queued > 0 ? `${c.queued} queued` : "nothing running";
  const icons = t.running.map((ch) => `<span class="jv-slot" data-state="${ch.state}" title="${escapeHtml(slotTitle(ch))}">${chatIcon(ch)}</span>`).join("");
  return `<section class="jv-tile" data-key="${escapeHtml(t.project.key)}">`
    + `<header><span class="jv-rank">${n}</span><button type="button" class="jv-face jv-face-sm" data-act="jv-chat" data-id="${escapeHtml(t.project.openId)}" title="Open ${escapeHtml(t.project.name)}">${face(t.project)}</button>`
    + `<span class="jv-tile-n">${escapeHtml(t.project.name)}</span>${t.asks.length > 0 ? `<span class="jv-badge">${t.asks.length}</span>` : ""}</header>`
    + `<div class="jv-tile-asks">${asks}</div><footer><span>${foot}</span><span class="jv-tile-ic">${icons}</span></footer></section>`;
}

export function renderJarvisTiles(s: TilesState): string {
  // The note stays above the tiles: a window that cannot read the queue draws tiles without asks, which must not read as "nothing asks".
  const note = s.unavailable ? `<p class="jv-note">This window cannot read the queue of asks yet. Open the app on the PC to see it.</p>` : "";
  const tiles = s.tiles.length > 0 ? `<div class="jv-tiles">${s.tiles.map((t, i) => tileHtml(t, i + 1)).join("")}</div>` : "";
  const body = note + tiles;
  return `<section class="cdash-zone cdash-card jv-tiles-card">${head("ph-squares-four", "Projects")}${body}</section>`;
}
