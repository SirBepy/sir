// The merged Plan card's lines as markup (features-card.ts owns the DOM around it). Pure: strings in,
// strings out, so a spec reads the same HTML the card draws. One ordered list (Running, Queued, Done
// by day) of section lines and one line per feature: the title, a trail of one kind icon per chat
// coloured by the chat-state tokens, and a short age behind a divider. A line's ticket and todo ids live in its right-click menu (features-menu.ts).

import { escapeHtml } from "../../../shared/escape-html";
import { chatMenuAttr } from "../../../shared/chat/chat-menu-target";
import { CHAT_KIND_INFO } from "../../../shared/chat/chat-kinds";
import { shortDateTime } from "../../../shared/formatters";
import { dayLabel } from "../project-dashboard/format";
import { foldTrail, mostUrgent, shortAge, trailSlots, type ChatState, type FeatureChat, type FeatureRow, type FeaturesState } from "../../../shared/chat/dashboard/features-model";

const esc = escapeHtml;

/** Done lines the card lists before "Full history". */
export const DONE_SHOWN = 20;

export interface FeaturesHtmlCtx {
  /** Key of the opened line, or null. */
  open: string | null;
  /** Icon slots a trail has at the card's width (`trailSlots`); unset reads as the widest. */
  slots?: number;
  /** The chat a line shows: Joe's pick, else the one that needs him or works. */
  selOf(row: FeatureRow): FeatureChat;
}

const STEP_ICON: Record<string, string> = { done: "ph-check-circle", active: "ph-circle-notch", pending: "ph-circle", skipped: "ph-minus-circle" };

/** A chat's steps, read only: the cursor and the text stay as they are on hover. A finished chat's
 *  step that was never ticked off reads as left open. */
export function stepListHtml(steps: readonly { text: string; status: string }[], finished: boolean): string {
  return `<div class="cdash-steps pf-steps">${steps.map((st) => {
    const left = finished && (st.status === "pending" || st.status === "active");
    const status = left ? "left" : st.status;
    const icon = left ? "ph-circle-dashed" : (STEP_ICON[st.status] ?? "ph-circle");
    return `<div class="cdash-step cdash-step--${esc(status)}"><i class="ph ${icon}"></i><span class="cdash-step-b"><span class="cdash-step-l">${esc(st.text)}</span></span></div>`;
  }).join("")}</div>`;
}

/** A time column that holds a mark instead of an age. */
const markHtml = (icon: string, word: string): string =>
  `<span class="pf-when" data-tip="${word}" aria-label="${word}"><i class="ph ph-${icon} pf-nodate"></i></span>`;

/** What a Queued line waits for, in words: the lines it follows by title, then waits no line holds. */
export function waitNames(row: FeatureRow, titleOf: (key: string) => string | null): string[] {
  return [...(row.after ?? []).map((k) => titleOf(k)).filter((t): t is string => t !== null), ...(row.outside ?? [])];
}

/** The time column: how long ago the feature started, or finished for a Done line (the text is
 *  filled by `fillShortAgo`), the full date on hover. A line Joe paused, or gaming mode parked, shows that instead. A
 *  Queued line keeps the column and its divider: its start says nothing about its wait, so the column holds an arrow
 *  that says what the line waits for while it is pointed at or tapped (features-waits.ts). */
export function whenHtml(row: FeatureRow, verb?: string): string {
  if (row.inQueue) return `<span class="pf-when"><span class="pf-wait" data-act="pf-wait" data-wait="${esc(row.key)}" role="button" tabindex="0" aria-label="What this line waits for"><i class="ph ph-arrow-bend-left-up"></i></span></span>`;
  if (row.paused) return markHtml("pause", row.gaming ? "Paused while you game" : "Paused");
  const at = row.doneAt ?? row.startedAt;
  if (at === null) return markHtml("minus", "No date");
  return `<span class="pf-when" data-tip="${verb ?? (row.doneAt !== null ? "Finished" : "Started")} ${esc(shortDateTime(at))}"><span class="pf-ago" data-ms="${at}"></span></span>`;
}

/** Writes the age into every line's time column under `root`. */
export function fillShortAgo(root: ParentNode, now = Date.now()): void {
  for (const el of root.querySelectorAll<HTMLElement>(".pf-ago[data-ms]")) {
    const text = shortAge(Number(el.dataset.ms), now);
    if (el.textContent !== text) el.textContent = text;
  }
}

/** What a chat has to say for itself in a list: "5/8" while it lives, its verdict once only the
 *  history knows it. */
export const chatNote = (c: FeatureChat): string => c.item.progress || (c.state === "done" ? "Finished" : "");

function iconHtml(row: FeatureRow, c: FeatureChat, ctx: FeaturesHtmlCtx): string {
  const on = ctx.open === row.key && ctx.selOf(row).id === c.id;
  const info = CHAT_KIND_INFO[c.kind];
  const note = chatNote(c);
  return `<button type="button" class="pf-ti${on ? " is-sel" : ""}" data-st="${c.state}" data-act="pf-chat" data-feat="${esc(row.key)}" data-chat="${esc(c.id)}"${c.gone ? ` title="${esc(c.name)}"` : chatMenuAttr(c.id)} aria-pressed="${on}" aria-label="${esc(info.label)}: ${esc(c.name)}${note ? `, ${esc(note)}` : ""}"><i class="ph ph-${info.icon}"></i></button>`;
}

const STATE_WORD: Record<ChatState, string> = { asking: "asking", working: "working", queued: "queued", idle: "idle", done: "finished" };

/** "1 working, 3 finished": the states inside a +N, in the trail's order. */
function summary(chats: readonly FeatureChat[]): string {
  const n = new Map<string, number>();
  for (const c of chats) n.set(STATE_WORD[c.state], (n.get(STATE_WORD[c.state]) ?? 0) + 1);
  return [...n].map(([w, k]) => `${k} ${w}`).join(", ");
}

/** The +N a trail starts with: the chats that do not fit, coloured by the most urgent one inside. It
 *  opens the line's chat dropdown. */
function foldHtml(row: FeatureRow, ctx: FeaturesHtmlCtx, list: readonly FeatureChat[]): string {
  const sel = ctx.open === row.key && list.some((c) => c.id === ctx.selOf(row).id);
  const tip = summary(list);
  return `<button type="button" class="pf-fold${sel ? " is-sel" : ""}" data-st="${mostUrgent(list)}" data-act="pf-fold" data-feat="${esc(row.key)}" data-tip="${esc(tip)}" aria-haspopup="dialog" aria-label="${list.length} more chats: ${esc(tip)}">+${list.length}</button>`;
}

/** One icon per chat, in the line's order; the ones that do not fit the card's width fold into a +N
 *  at the start (`foldTrail`). The same trail opened or shut, so nothing moves when a line opens. */
export function trailHtml(row: FeatureRow, ctx: FeaturesHtmlCtx): string {
  const f = foldTrail(row.chats, ctx.slots ?? trailSlots(0));
  return `<span class="pf-trail">${f.rest.length > 0 ? foldHtml(row, ctx, f.rest) : ""}${f.shown.map((c) => iconHtml(row, c, ctx)).join("")}</span>`;
}

/** One line: the title, the trail, the time. The caller names the click (`act`) and what the trail
 *  holds. */
export function lineHtml(row: FeatureRow, o: { act: string; open: boolean; trail: string; verb?: string; say?: string }): string {
  // A line of several chats says what its chats are doing on hover ("Game polish round: 1 working, 18
  // queued"), since its trail may fold most of them into a +N.
  const tip = row.chats.length > 1 ? `${row.title}: ${summary(row.chats)}` : row.title;
  return `<div class="pf-row" role="button" tabindex="0" aria-expanded="${o.open}" data-act="${o.act}" data-feat="${esc(row.key)}">`
    + `<span class="pf-rmain"><span class="pf-title" title="${esc(tip)}">${esc(row.title)}</span></span>${o.trail}${o.say ?? ""}${whenHtml(row, o.verb)}</div>`;
}

/** A Queued line's "after <job>", drawn over its trail only while its arrow is pointed at or tapped. */
function sayHtml(row: FeatureRow, titleOf: (key: string) => string | null): string {
  if (!row.inQueue) return "";
  const names = waitNames(row, titleOf);
  const words = names.length > 0 ? `after ${names.map((n) => `<b>${esc(n)}</b>`).join(", ")}` : "waiting its turn";
  return `<span class="pf-say">${words}</span>`;
}

export function featureHtml(row: FeatureRow, ctx: FeaturesHtmlCtx, o: { done?: boolean; titleOf?: (key: string) => string | null } = {}): string {
  const open = ctx.open === row.key;
  return `<div class="pf-feat${open ? " is-open" : ""}${o.done ? " is-done" : ""}" data-feat="${esc(row.key)}">${lineHtml(row, { act: "pf-feat", open, trail: trailHtml(row, ctx), say: sayHtml(row, o.titleOf ?? (() => null)) })}</div>`;
}

const HISTORY_HTML = `<button type="button" class="pf-hist" data-act="pf-history" aria-haspopup="dialog"><i class="ph ph-clock-counter-clockwise"></i><span>Full history</span><i class="ph ph-arrow-square-out pf-hist-go"></i></button>`;

const EMPTY_HTML = `<div class="pf-empty"><i class="ph ph-circle-dashed"></i><span>No chats yet</span></div>`;

/** "<b>17</b> chats in <b>12</b> jobs": what a section line says on hover. */
export function countHtml(rows: readonly FeatureRow[]): string {
  const chats = rows.reduce((n, r) => n + r.chats.length, 0);
  return `<b>${chats}</b> ${chats === 1 ? "chat" : "chats"} in <b>${rows.length}</b> ${rows.length === 1 ? "job" : "jobs"}`;
}

/** A section's line: its word and the count sentence, which features-card-lines.css shows after a pause on hover and
 *  a tap shows on a phone (the line's own `pf-sec` act). */
function sectionHtml(id: string, word: string, rows: readonly FeatureRow[]): string {
  return `<div class="pf-sec" data-act="pf-sec" data-sec="${esc(id)}"><span class="pf-sec-w">${esc(word)}</span><span class="pf-sec-n">${countHtml(rows)}</span></div>`;
}

/** The card's one list: RUNNING lines, then QUEUED, then Done under a line per local day (Today,
 *  Yesterday, the date), then the way into every day, drawn only while there is a line the list does
 *  not show. A section with no lines is not drawn; no lines at all draws the empty state. */
export function listHtml(state: FeaturesState, ctx: FeaturesHtmlCtx, now: number = Date.now()): string {
  const running = state.rows.filter((r) => !r.inQueue);
  const queued = state.rows.filter((r) => r.inQueue);
  const all = state.done ?? [];
  const done = all.slice(0, DONE_SHOWN);
  const out: string[] = [];
  const titles = new Map(state.rows.map((r) => [r.key, r.title]));
  const titleOf = (key: string): string | null => titles.get(key) ?? null;
  const section = (id: string, word: string, rows: readonly FeatureRow[], isDone = false): void => {
    if (rows.length === 0) return;
    out.push(sectionHtml(id, word, rows), ...rows.map((r) => featureHtml(r, ctx, { done: isDone, titleOf })));
  };
  section("running", "Running", running);
  section("queued", "Queued", queued);
  // `done` arrives newest first, so a day's lines are one run; a day label is a fresh section line
  // whenever it differs from the line before.
  let from = 0;
  while (from < done.length) {
    const label = doneDay(done[from]!, now);
    let to = from + 1;
    while (to < done.length && doneDay(done[to]!, now) === label) to++;
    section(`day:${label}`, label, done.slice(from, to), true);
    from = to;
  }
  const history = all.length > DONE_SHOWN || state.olderDone ? HISTORY_HTML : "";
  if (out.length === 0) return EMPTY_HTML + history;
  return out.join("") + history;
}

function doneDay(row: FeatureRow, now: number): string {
  const at = row.doneAt ?? row.startedAt;
  return at === null ? "Earlier" : dayLabel(at, now);
}
