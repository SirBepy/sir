// A Feed card's visuals (PLAN-topic-cards.md round 14, frame q4-charts.png): the slot on the right of the
// body holds a small picture of the first chart, and a tap on it opens the whole charts under the body.
// There is no "Look at" button. Pure string builders like feed-card-anatomy.ts; the charts themselves are
// the transcript's (message-visuals-render.ts), so a chart looks the same in both places.
//
// The small picture follows the chart rules too: one accent plus grey, thin rounded bars, a split bar
// where the full chart has one, and a line with a soft fill. It is decoration for the tap target (the
// button carries the words), so it is hidden from a screen reader.

import { escapeHtml } from "../../../shared/escape-html";
import type { Visual } from "../../../shared/chat/message-visuals";
import { renderVisuals } from "../../../shared/chat/message-visuals-render";

const COLORS = ["var(--color-primary)", "var(--color-secondary)", "var(--color-success)", "var(--color-warning)", "var(--color-info)"];

const W = 72;
const H = 44;

/** What a visual is called in the button's label and tooltip. */
const NAMES: Readonly<Record<Visual["type"], string>> = {
  table: "table",
  bar: "bar chart",
  line: "line chart",
  donut: "split bar",
  timeline: "timeline",
};

/** Phosphor icons for the two kinds that have no small chart: a table and a timeline read as a symbol. */
const ICONS: Partial<Record<Visual["type"], string>> = { table: "ph-table", timeline: "ph-clock" };

const f1 = (n: number): string => n.toFixed(1);

function miniBars(v: Extract<Visual, { type: "bar" }>): string {
  const data = v.data.slice(0, 8);
  const max = Math.max(...data.map((d) => d.value), 0);
  const hi = max > 0 ? data.findIndex((d) => d.value === max) : -1;
  const slot = W / data.length;
  const bw = Math.min(slot * 0.55, 9);
  const bars = data.map((d, i) => {
    const h = max > 0 ? Math.max((d.value / max) * (H - 6), d.value > 0 ? 2 : 0) : 0;
    return `<rect class="${i === hi ? "is-hi" : "is-grey"}" x="${f1(i * slot + (slot - bw) / 2)}" y="${f1(H - 3 - h)}" width="${f1(bw)}" height="${f1(h)}" rx="2"/>`;
  });
  return `<svg viewBox="0 0 ${W} ${H}" class="fd-vis-svg">${bars.join("")}</svg>`;
}

function miniLine(v: Extract<Visual, { type: "line" }>): string {
  const s = v.series[0]!;
  const top = Math.max(...s.values, 0) || 1;
  const n = s.values.length;
  const x = (i: number) => 4 + (i * (W - 12)) / (n - 1);
  const y = (val: number) => 6 + (H - 12) * (1 - val / top);
  const pts = s.values.map((val, i) => `${f1(x(i))},${f1(y(val))}`).join(" ");
  const area = `${f1(x(0))},${H - 3} ${pts} ${f1(x(n - 1))},${H - 3}`;
  return `<svg viewBox="0 0 ${W} ${H}" class="fd-vis-svg"><polygon class="fd-vis-area" points="${area}"/><polyline class="fd-vis-line" points="${pts}"/><circle class="fd-vis-dot" cx="${f1(x(n - 1))}" cy="${f1(y(s.values[n - 1]!))}" r="3"/></svg>`;
}

function miniSplit(v: Extract<Visual, { type: "donut" }>): string {
  const segs = v.data.map((d, i) => `<span style="flex:${d.value} 1 0;background:${COLORS[i % COLORS.length]}"></span>`).join("");
  return `<span class="fd-vis-split">${segs}</span>`;
}

/** The small picture of one visual. */
function miniHtml(v: Visual): string {
  const icon = ICONS[v.type];
  if (icon) return `<i class="ph ${icon} fd-vis-ico"></i>`;
  switch (v.type) {
    case "bar": return miniBars(v);
    case "line": return miniLine(v);
    case "donut": return miniSplit(v);
    default: return "";
  }
}

/** The slot of a card with no visuals: empty, and an empty slot takes no room. */
export const EMPTY_SLOT = `<div class="fd-vis"></div>`;

/** (4) The slot on the right of the body: the first visual as a small tap target, a count when there are more. */
export function visualSlotHtml(visuals: readonly Visual[] | undefined, open: boolean): string {
  const first = visuals?.[0];
  if (!first) return EMPTY_SLOT;
  const label = visuals!.length > 1 ? `${visuals!.length} charts and tables` : `The ${NAMES[first.type]}`;
  const more = visuals!.length > 1 ? `<span class="fd-vis-n">${visuals!.length}</span>` : "";
  return `<div class="fd-vis"><button type="button" class="fd-vis-t" data-act="fd-vis" aria-expanded="${open}" aria-label="${escapeHtml(label)}" title="${escapeHtml(label)}">${miniHtml(first)}${more}</button></div>`;
}

/** The whole visuals, under the body: closed until the slot is tapped. The content is always drawn so a close can play; the wrapper hides it from the keyboard once shut. */
export function visualFoldHtml(visuals: readonly Visual[] | undefined, open: boolean): string {
  if (!visuals?.length) return "";
  return `<div class="fd-visf${open ? " is-open" : ""}"><div class="fd-visf-w"><div class="fd-visf-in">${renderVisuals(visuals)}</div></div></div>`;
}
