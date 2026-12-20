// The "What's new" block on the empty session screen: a button, and under it
// (open) the chosen release's card grid with a quiet version picker (a cc-select
// showing the version and the day it came out). The entry's cards split by their
// own data: a card with a picture is a preview tile in the top section, a card
// without one is a quiet row in the section below (no empty tile). A card that carries a
// detail list opens it in a side pane beside the cards, and a change in that list
// can open to say more and show a picture; a card with only a picture opens the
// picture in the lightbox. Part of paneEmptyStateHtml, so every surface that draws the empty
// state gets it.
import "./whats-new.css";
import { ENTRIES, type ChangelogDetail, type ChangelogEntry, type ChangelogItem } from "../../../changelog/entries";
import { escapeHtml } from "../../../shared/escape-html";
import "../../../shared/cc-select/cc-select";
import type { CcSelect } from "../../../shared/cc-select/cc-select";
import { openWhatsNewCard, type PicturedItem } from "./whats-new-lightbox";
import { autoOpenWanted, clearPending, latestEntry, PENDING_EVENT } from "./whats-new-state";

// Module state, not DOM state: the empty state is re-rendered whole when the
// daemon connects or stalls, and the open panel must survive that.
let open = false;
let shownVersion: string | null = null;
// Index of the card whose changes show in the side pane, or null for no pane.
let detailIdx: number | null = null;
// Rows of that list that are opened. A set, so a redraw keeps them open; a row
// toggles in place (no redraw) so its open/close can animate.
let openRows = new Set<number>();
let installed = false;
// True from the moment the panel is opened until its first paint is done, so
// only that one draw carries `is-opening` (the grow-in). Every later redraw of
// the open panel (daemon change, tab switch) is drawn without it and stays still.
let opening = false;
// Same idea for the card area: only the draw that follows a version pick or a
// card open/back fades it in, a daemon-driven redraw never replays it.
let swapping = false;
// The side pane slides in only on the draw that opened it or switched its card.
let paneIn = false;
let spendTimer: ReturnType<typeof setTimeout> | null = null;

/** How long an auto-opened panel must stay on screen before the pending flag
 *  is spent. The empty state is often drawn for a moment and replaced (the last
 *  chat is restored right after the daemon connects); spending the flag on that
 *  draw would lose the changelog the user never saw. */
export const SEEN_AFTER_MS = 500;

function shownEntry(entries: ChangelogEntry[]): ChangelogEntry | null {
  return entries.find((e) => e.version === shownVersion) ?? latestEntry(entries);
}

/** "Dec 14"; the year is added for a release from another year than the newest. */
function dateLabel(iso: string, withYear: boolean): string {
  const d = new Date(`${iso}T12:00:00`);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("en-US", withYear ? { month: "short", day: "numeric", year: "numeric" } : { month: "short", day: "numeric" });
}

interface DetailRow { text: string; more?: string; image?: string; alt?: string }

const rowsOf = (item: ChangelogItem): DetailRow[] =>
  (item.details ?? []).map((d: ChangelogDetail) => (typeof d === "string" ? { text: d } : d));

/** Every picture of a card for the lightbox: its main one, then each change's own. */
function picturesOf(item: ChangelogItem): PicturedItem[] {
  const out: PicturedItem[] = [];
  if (item.image) out.push({ image: item.image, alt: item.alt ?? item.title, title: item.title, caption: item.caption });
  for (const r of rowsOf(item)) if (r.image) out.push({ image: r.image, alt: r.alt ?? r.text, title: item.title, caption: r.text });
  return out;
}

const hasDetails = (item: ChangelogItem): boolean => (item.details?.length ?? 0) > 0;

/** The attributes that make a card or a row a button: it opens its detail list, or (a picture-only card) its picture in the lightbox. */
function openAttrs(item: ChangelogItem, index: number): { attrs: string; selected: boolean } {
  const details = hasDetails(item);
  const selected = details && detailIdx === index;
  // A card with changes is a disclosure of the side pane; a picture-only one opens a dialog.
  const popup = details ? ` aria-expanded="${selected}" aria-controls="${PANE_ID}"` : ` aria-haspopup="dialog"`;
  const label = details ? `Open ${item.title}` : `View ${item.title} fullscreen`;
  return { attrs: ` data-wn="card" data-wn-idx="${index}" role="button" tabindex="0"${popup} aria-label="${escapeHtml(label)}"`, selected };
}

const moreHtml = (item: ChangelogItem): string => {
  const count = item.details?.length ?? 0;
  return count ? `<span class="wn-card-more">${count} ${count === 1 ? "change" : "changes"}<i class="ph ph-caret-right"></i></span>` : "";
};

/** A visual change: a preview tile over its icon, title and caption. */
function cardHtml(item: ChangelogItem, index: number): string {
  const { attrs, selected } = openAttrs(item, index);
  return `<article class="wn-card is-openable${selected ? " is-selected" : ""}"${attrs}>
    <img class="wn-shot" src="${escapeHtml(item.image ?? "")}" alt="${escapeHtml(item.alt ?? item.title)}" loading="lazy">
    <div class="wn-card-body">
      <i class="ph ${escapeHtml(item.icon)} wn-card-icon"></i>
      <h3 class="wn-card-title">${escapeHtml(item.title)}</h3>
      <p class="wn-card-caption">${escapeHtml(item.caption)}</p>
      ${moreHtml(item)}
    </div>
  </article>`;
}

/** A change with nothing to look at: one compact row, no preview tile. */
function itemHtml(item: ChangelogItem, index: number): string {
  const { attrs, selected } = openAttrs(item, index);
  return `<article class="wn-item is-openable${selected ? " is-selected" : ""}"${attrs}>
    <i class="ph ${escapeHtml(item.icon)} wn-item-icon"></i>
    <div class="wn-item-text">
      <h3 class="wn-item-title">${escapeHtml(item.title)}</h3>
      <p class="wn-item-caption">${escapeHtml(item.caption)}</p>
    </div>
    ${moreHtml(item)}
  </article>`;
}

function rowHtml(row: DetailRow, i: number, pictureAt: number): string {
  if (!row.more && !row.image) return `<li class="wn-d">${escapeHtml(row.text)}</li>`;
  const open = openRows.has(i);
  const shot = row.image
    ? `<button type="button" class="wn-d-shot" data-wn="shot" data-wn-pic="${pictureAt}" aria-haspopup="dialog" aria-label="View the picture for ${escapeHtml(row.text)} fullscreen"><img src="${escapeHtml(row.image)}" alt="${escapeHtml(row.alt ?? row.text)}"></button>`
    : "";
  const body = `${row.more ? `<p>${escapeHtml(row.more)}</p>` : ""}${shot}`;
  // The body stays in the DOM when shut (grid rows 0fr) so opening can animate; `inert` keeps its controls out of the Tab order.
  return `<li class="wn-d is-expandable${open ? " is-open" : ""}" data-wn-row="${i}">
    <button type="button" class="wn-d-head" data-wn="row" aria-expanded="${open}" aria-controls="wn-row-${i}"><span>${escapeHtml(row.text)}</span><i class="ph ph-caret-down" aria-hidden="true"></i></button>
    <div class="wn-d-more" id="wn-row-${i}"${open ? "" : " inert"}><div class="wn-d-more-in">${body}</div></div>
  </li>`;
}

function paneHtml(item: ChangelogItem): string {
  let pic = item.image ? 1 : 0;
  const list = rowsOf(item).map((r, i) => rowHtml(r, i, r.image ? pic++ : -1)).join("");
  const shot = item.image
    ? `<div class="wn-detail-shots"><button type="button" class="wn-detail-shot" data-wn="shot" data-wn-pic="0" aria-haspopup="dialog" aria-label="View the picture of ${escapeHtml(item.title)} fullscreen"><img src="${escapeHtml(item.image)}" alt="${escapeHtml(item.alt ?? item.title)}"></button></div>`
    : "";
  return `<aside class="wn-pane wn-detail${paneIn ? " is-entering" : ""}" id="${PANE_ID}" aria-label="${escapeHtml(item.title)}, changes">
    <header class="wn-detail-head">
      <i class="ph ${escapeHtml(item.icon)} wn-detail-icon"></i>
      <div><h3 class="wn-detail-title">${escapeHtml(item.title)}</h3><p class="wn-detail-caption">${escapeHtml(item.caption)}</p></div>
      <button type="button" class="wn-pane-close" data-wn="pane-close" aria-label="Close the changes of ${escapeHtml(item.title)}"><i class="ph ph-x" aria-hidden="true"></i></button>
    </header>
    ${shot}
    <ul class="wn-detail-list">${list}</ul>
  </aside>`;
}

// Fixed ids: one empty screen exists per document, and the opener points at the panel through aria-controls.
const PANEL_ID = "wn-panel";
const PANE_ID = "wn-pane";

/** Card positions split by the entry's own data: a card with a picture is visual, one without is plain.
 *  Each group keeps the entry's order. Positions (not items) so `data-wn-idx` and the side pane keep pointing at `entry.items`. */
export function splitByPicture(items: ChangelogItem[]): { visual: number[]; plain: number[] } {
  const at = items.map((_, i) => i);
  return { visual: at.filter((i) => items[i]!.image), plain: at.filter((i) => !items[i]!.image) };
}

/** The two sections of an entry. A section with nothing in it is not drawn, and the labels
 *  only appear when there are two sections to tell apart. */
function sectionsHtml(entry: ChangelogEntry): string {
  const { visual, plain } = splitByPicture(entry.items);
  const label = (text: string): string => (visual.length && plain.length ? `<p class="wn-sec-label">${text}</p>` : "");
  const tiles = visual.length ? `<div class="wn-sec">${label("You can see these")}<div class="wn-grid">${visual.map((i) => cardHtml(entry.items[i]!, i)).join("")}</div></div>` : "";
  const rows = plain.length ? `<div class="wn-sec">${label("Also in this version")}<div class="wn-list">${plain.map((i) => itemHtml(entry.items[i]!, i)).join("")}</div></div>` : "";
  return tiles + rows;
}

function panelHtml(entry: ChangelogEntry, entries: ChangelogEntry[]): string {
  const newestYear = latestEntry(entries)?.date.slice(0, 4);
  // One quiet control: the version and its day. Picking another is the only way to look at an older release.
  const pick = entries.length > 1
    ? `<span class="wn-pick"><cc-select quiet data-wn="pick" aria-label="Change version">${entries.map((e) => {
      const label = `v${e.version} · ${dateLabel(e.date, e.date.slice(0, 4) !== newestYear)}`;
      return `<option value="${escapeHtml(e.version)}"${e.version === entry.version ? " selected" : ""}>${escapeHtml(label)}</option>`;
    }).join("")}</cc-select></span>`
    : `<span class="wn-pick wn-pick-one">v${escapeHtml(entry.version)} \u00b7 ${escapeHtml(dateLabel(entry.date, false))}</span>`;
  const item = detailIdx !== null ? entry.items[detailIdx] : undefined;
  const pane = item && hasDetails(item) ? paneHtml(item) : "";
  const inner = `<div class="wn-split${pane ? " has-pane" : ""}"><div class="wn-cards">${sectionsHtml(entry)}</div>${pane}</div>`;
  return `<section class="wn-panel${opening ? " is-opening" : ""}" id="${PANEL_ID}" aria-label="What's new">
    <header class="wn-head">
      <div class="wn-title"><i class="ph ph-sparkle"></i><h2>What's new</h2></div>
      ${pick}
    </header>
    <div class="wn-main${swapping ? " is-swapping" : ""}">${inner}</div>
  </section>`;
}

/** Spends the pending flag once a panel is still attached after a moment, so
 *  the next launch starts closed. A draw that was replaced at once leaves the
 *  flag set and the panel opens on the next empty-state draw. */
function spendWhenSeen(): void {
  // One timer, restarted by every draw: a draw that was replaced must not let
  // its successor be counted as seen for the full wait.
  if (spendTimer !== null) clearTimeout(spendTimer);
  spendTimer = setTimeout(() => {
    spendTimer = null;
    // A hidden window (tray, minimized) has not shown the panel to anyone.
    if (document.visibilityState === "hidden") return;
    if (document.querySelector(".wn-host .wn-panel")) clearPending();
  }, SEEN_AFTER_MS);
}

/** The grow-in and the card-area fade belong to the draw that started them:
 *  once that draw has been painted, the next one is drawn without the class. */
function clearMotionAfterPaint(): void {
  requestAnimationFrame(() => requestAnimationFrame(() => { opening = false; swapping = false; paneIn = false; }));
}

function innerHtml(entries: ChangelogEntry[]): string {
  const entry = shownEntry(entries);
  if (!entry) return "";
  if (!open && autoOpenWanted(entries)) {
    open = true;
    opening = true;
    shownVersion = entry.version;
  }
  if (open) {
    // Every draw of the open panel while the flag is set may be the one that stays.
    if (autoOpenWanted(entries)) spendWhenSeen();
    const html = panelHtml(entry, entries);
    if (opening || swapping || paneIn) clearMotionAfterPaint();
    return html;
  }
  // The button always names the newest entry, whatever release was last looked at.
  const newest = latestEntry(entries) ?? entry;
  return `<button type="button" class="wn-btn" data-wn="open" aria-expanded="false" aria-controls="${PANEL_ID}"><i class="ph ph-sparkle"></i><span>What's new</span><span class="wn-btn-ver">v${escapeHtml(newest.version)}</span></button>`;
}

/** Markup for the empty state's changelog block ("" when there are no entries).
 *  The host element stays put so a click re-renders only its own contents. */
export function whatsNewHtml(entries: ChangelogEntry[] = ENTRIES): string {
  if (entries.length === 0) return "";
  return `<div class="wn-host">${innerHtml(entries)}</div>`;
}

/** Where keyboard focus lands after a redraw that replaced the control the
 *  user was on (replacing innerHTML drops focus to the body otherwise). */
type FocusTarget = "close" | "open" | "pick" | { card: number };

function refreshHosts(refocus?: { host: HTMLElement; target: FocusTarget }): void {
  // A redraw nobody asked focus for (the update event, a daemon-driven repaint)
  // still keeps the user on the control they were on.
  if (!refocus) {
    const active = document.activeElement as HTMLElement | null;
    const host = active?.closest<HTMLElement>(".wn-host") ?? null;
    if (active && host) {
      if (active.dataset.wn === "open") refocus = { host, target: "open" };
      else if (active.dataset.wn === "pane-close") refocus = { host, target: "close" };
      else if (active.closest<HTMLElement>("cc-select")?.dataset.wn === "pick") refocus = { host, target: "pick" };
      else if (active.dataset.wn === "card") refocus = { host, target: { card: Number(active.dataset.wnIdx) } };
    }
  }
  document.querySelectorAll<HTMLElement>(".wn-host").forEach((host) => {
    host.innerHTML = innerHtml(ENTRIES);
  });
  if (!refocus || !refocus.host.isConnected) return;
  const t = refocus.target;
  const sel = t === "close" ? ".wn-pane-close" : t === "open" ? ".wn-btn" : t === "pick" ? ".wn-pick cc-select" : `[data-wn="card"][data-wn-idx="${t.card}"]`;
  refocus.host.querySelector<HTMLElement>(sel)?.focus({ preventScroll: true });
}

/** One document-level listener (the pane's markup is replaced wholesale, so
 *  per-element listeners would be lost) plus the update-detected refresh. */
export function setupWhatsNew(): void {
  if (installed) return;
  installed = true;
  document.addEventListener("click", (e) => {
    const el = (e.target as Element | null)?.closest<HTMLElement>("[data-wn]");
    if (!el || !el.closest(".wn-host")) return;
    const host = el.closest<HTMLElement>(".wn-host")!;
    const entry = shownEntry(ENTRIES);
    let target: FocusTarget;
    switch (el.dataset.wn) {
      case "card": {
        const idx = Number(el.dataset.wnIdx);
        const item = entry?.items[idx];
        if (!item) return;
        if (hasDetails(item)) {
          // The opened card is a toggle: a second click puts the pane away.
          if (detailIdx === idx) {
            detailIdx = null;
            target = { card: idx };
          } else {
            detailIdx = idx;
            openRows = new Set();
            paneIn = true;
            target = "close";
          }
          break;
        }
        // No redraw: the panel and the card's focus stay exactly where they are behind the lightbox.
        const pics = picturesOf(item);
        if (pics.length) void openWhatsNewCard(pics, 0);
        return;
      }
      case "row": {
        // Toggled in place, not redrawn: the open/close is a transition on the same node.
        const li = el.closest<HTMLElement>("[data-wn-row]");
        if (!li) return;
        const i = Number(li.dataset.wnRow);
        const now = !openRows.has(i);
        if (now) openRows.add(i); else openRows.delete(i);
        li.classList.toggle("is-open", now);
        el.setAttribute("aria-expanded", String(now));
        li.querySelector(".wn-d-more")?.toggleAttribute("inert", !now);
        return;
      }
      case "shot": {
        const item = detailIdx !== null ? entry?.items[detailIdx] : undefined;
        if (item) void openWhatsNewCard(picturesOf(item), Number(el.dataset.wnPic));
        return;
      }
      case "pane-close": target = { card: detailIdx ?? 0 }; detailIdx = null; break;
      // A click is a look: spend the flag so a later redraw cannot reopen what was just closed.
      case "open": open = true; opening = true; detailIdx = null; shownVersion = latestEntry(ENTRIES)?.version ?? null; clearPending(); target = "pick"; break;
      default: return;
    }
    refreshHosts({ host, target });
  });
  document.addEventListener("keydown", (e) => {
    // A key event dispatched on the document itself has no closest().
    const from = e.target instanceof Element ? e.target : null;
    const host = from?.closest<HTMLElement>(".wn-host") ?? null;
    if (!from || !host) return;
    const card = from.closest<HTMLElement>("[data-wn='card']");
    if (card && from === card && (e.key === "Enter" || e.key === " ")) {
      // Space would otherwise scroll the pane, and the composer's stray-input relay would type it.
      e.preventDefault();
      e.stopPropagation();
      card.click();
      return;
    }
    // Escape is the way out now there is no close button: it steps back from a
    // card's details first, then folds the panel to its button. Chat screens
    // and the composer have their own Escape, so only a key aimed at the panel counts.
    if (e.key === "Escape" && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && host.querySelector(".wn-panel")) {
      e.preventDefault();
      e.stopPropagation();
      if (detailIdx !== null) {
        const idx = detailIdx;
        detailIdx = null;
        refreshHosts({ host, target: { card: idx } });
      } else {
        open = false;
        opening = false;
        shownVersion = null;
        clearPending();
        refreshHosts({ host, target: "open" });
      }
      return;
    }
  });
  // The version picker is a cc-select: its change is the only version switch.
  document.addEventListener("change", (e) => {
    const sel = e.target instanceof Element ? e.target.closest<CcSelect>("cc-select[data-wn='pick']") : null;
    const host = sel?.closest<HTMLElement>(".wn-host");
    if (!sel || !host || sel.value === shownVersion) return;
    shownVersion = sel.value;
    detailIdx = null;
    swapping = true;
    refreshHosts({ host, target: "pick" });
  });
  // Wrapped: the listener receives the Event, which refreshHosts would read as a refocus request.
  window.addEventListener(PENDING_EVENT, () => refreshHosts());
  // A panel drawn while the window was hidden is seen when the window shows:
  // nothing redraws it then, so the wait restarts here.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && autoOpenWanted(ENTRIES) && document.querySelector(".wn-host .wn-panel")) spendWhenSeen();
  });
}

// Installed on import: every window that can draw the empty state (main, chats,
// the phone page) imports sessions-helpers, so none needs its own boot call.
if (typeof document !== "undefined") setupWhatsNew();

/** Test seam: forget the in-memory panel state. */
export function resetWhatsNewForTests(): void {
  open = false;
  opening = false;
  swapping = false;
  paneIn = false;
  detailIdx = null;
  openRows = new Set();
  shownVersion = null;
  if (spendTimer !== null) clearTimeout(spendTimer);
  spendTimer = null;
}
