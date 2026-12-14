// The "What's new" block on the empty session screen: a button, and under it
// (open) a plain list of every release with its day, and next to it the chosen
// release's card grid. A card that carries a detail list opens it in place; a
// card with only a picture opens the picture in the lightbox. Part of
// paneEmptyStateHtml, so every surface that draws the empty state gets it.
import "./whats-new.css";
import { ENTRIES, type ChangelogEntry, type ChangelogItem } from "../../../changelog/entries";
import { escapeHtml } from "../../../shared/escape-html";
import { openWhatsNewCard, type PicturedItem } from "./whats-new-lightbox";
import { autoOpenWanted, clearPending, latestEntry, PENDING_EVENT } from "./whats-new-state";

// Module state, not DOM state: the empty state is re-rendered whole when the
// daemon connects or stalls, and the open panel must survive that.
let open = false;
let shownVersion: string | null = null;
// Index of the card whose detail list is showing, or null for the grid.
let detailIdx: number | null = null;
let installed = false;
// True from the moment the panel is opened until its first paint is done, so
// only that one draw carries `is-opening` (the grow-in). Every later redraw of
// the open panel (daemon change, tab switch) is drawn without it and stays still.
let opening = false;
// Same idea for the card area: only the draw that follows a version pick or a
// card open/back fades it in, a daemon-driven redraw never replays it.
let swapping = false;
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

/** Every picture of a card, the main one first. */
function picturesOf(item: ChangelogItem): PicturedItem[] {
  const all = [item.image ? { image: item.image, alt: item.alt ?? item.title } : null, ...(item.more ?? [])];
  return all.filter((p): p is { image: string; alt: string } => p !== null).map((p) => ({ image: p.image, alt: p.alt, title: item.title, caption: item.caption }));
}

const hasDetails = (item: ChangelogItem): boolean => (item.details?.length ?? 0) > 0;

/** The card is a button: it opens its detail list, or (a picture-only card) its picture in the lightbox. */
function cardHtml(item: ChangelogItem, index: number): string {
  const details = hasDetails(item);
  const popup = details ? "" : ` aria-haspopup="dialog"`;
  const label = details ? `Open ${item.title}` : `View ${item.title} fullscreen`;
  const open = ` data-wn="card" data-wn-idx="${index}" role="button" tabindex="0"${popup} aria-label="${escapeHtml(label)}"`;
  // A card with no picture gets a tile of its icon in the picture's place, so a row of cards stays one height.
  const shot = item.image
    ? `<img class="wn-shot" src="${escapeHtml(item.image)}" alt="${escapeHtml(item.alt ?? item.title)}" loading="lazy">`
    : `<div class="wn-tile" aria-hidden="true"><i class="ph ${escapeHtml(item.icon)}"></i></div>`;
  const count = item.details?.length ?? 0;
  const more = details ? `<span class="wn-card-more">${count} ${count === 1 ? "change" : "changes"}<i class="ph ph-caret-right"></i></span>` : "";
  return `<article class="wn-card is-openable${item.image ? "" : " is-plain"}"${open}>
    ${shot}
    <div class="wn-card-body">
      <i class="ph ${escapeHtml(item.icon)} wn-card-icon"></i>
      <h3 class="wn-card-title">${escapeHtml(item.title)}</h3>
      <p class="wn-card-caption">${escapeHtml(item.caption)}</p>
      ${more}
    </div>
  </article>`;
}

function detailHtml(entry: ChangelogEntry, item: ChangelogItem): string {
  const shots = picturesOf(item).map((p, i) => `<button type="button" class="wn-detail-shot" data-wn="shot" data-wn-pic="${i}" aria-haspopup="dialog" aria-label="View picture ${i + 1} of ${escapeHtml(item.title)} fullscreen"><img src="${escapeHtml(p.image)}" alt="${escapeHtml(p.alt)}" loading="lazy"></button>`).join("");
  const list = (item.details ?? []).map((d) => `<li>${escapeHtml(d)}</li>`).join("");
  return `<div class="wn-detail${shots ? " has-shots" : ""}">
    <button type="button" class="wn-back" data-wn="back"><i class="ph ph-arrow-left"></i><span>All changes in v${escapeHtml(entry.version)}</span></button>
    <div class="wn-detail-head">
      <i class="ph ${escapeHtml(item.icon)} wn-detail-icon"></i>
      <div><h3 class="wn-detail-title">${escapeHtml(item.title)}</h3><p class="wn-detail-caption">${escapeHtml(item.caption)}</p></div>
    </div>
    ${shots ? `<div class="wn-detail-shots">${shots}</div>` : ""}
    <ul class="wn-detail-list">${list}</ul>
  </div>`;
}

// Fixed ids: one empty screen exists per document, and the opener and the
// versions all point at these through aria-controls.
const PANEL_ID = "wn-panel";
const TABPANEL_ID = "wn-tabpanel";
const tabId = (version: string): string => `wn-tab-${version.replace(/[^\w-]/g, "_")}`;

function panelHtml(entry: ChangelogEntry, entries: ChangelogEntry[]): string {
  const tabbed = entries.length > 1;
  const newestYear = latestEntry(entries)?.date.slice(0, 4);
  // Roving tabindex: only the selected row is in the Tab order, arrows move between rows.
  const versions = tabbed
    ? `<div class="wn-versions" role="tablist" aria-orientation="vertical" aria-label="Releases">${entries.map((e) => {
      const active = e.version === entry.version;
      return `<button type="button" role="tab" id="${tabId(e.version)}" class="wn-ver${active ? " is-active" : ""}" aria-selected="${active}" aria-controls="${TABPANEL_ID}" tabindex="${active ? 0 : -1}" data-wn="version" data-wn-version="${escapeHtml(e.version)}"><span class="wn-ver-name">v${escapeHtml(e.version)}</span><span class="wn-ver-date">${escapeHtml(dateLabel(e.date, e.date.slice(0, 4) !== newestYear))}</span></button>`;
    }).join("")}</div>`
    : "";
  const mainAttrs = tabbed ? ` role="tabpanel" aria-labelledby="${tabId(entry.version)}"` : "";
  const item = detailIdx !== null ? entry.items[detailIdx] : undefined;
  const inner = item && hasDetails(item)
    ? detailHtml(entry, item)
    : `<div class="wn-grid">${entry.items.map((it, i) => cardHtml(it, i)).join("")}</div>`;
  return `<section class="wn-panel${opening ? " is-opening" : ""}" id="${PANEL_ID}" aria-label="What's new">
    <header class="wn-head">
      <div class="wn-title"><i class="ph ph-sparkle"></i><h2>What's new in v${escapeHtml(entry.version)}</h2></div>
    </header>
    <div class="wn-body${tabbed ? " has-versions" : ""}">
      ${versions}
      <div class="wn-main${swapping ? " is-swapping" : ""}" id="${TABPANEL_ID}"${mainAttrs}>${inner}</div>
    </div>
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
  requestAnimationFrame(() => requestAnimationFrame(() => { opening = false; swapping = false; }));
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
    if (opening || swapping) clearMotionAfterPaint();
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
type FocusTarget = "back" | "open" | { tab: string } | { card: number };

function refreshHosts(refocus?: { host: HTMLElement; target: FocusTarget }): void {
  // A redraw nobody asked focus for (the update event, a daemon-driven repaint)
  // still keeps the user on the control they were on.
  if (!refocus) {
    const active = document.activeElement as HTMLElement | null;
    const host = active?.closest<HTMLElement>(".wn-host") ?? null;
    if (active && host) {
      if (active.dataset.wn === "open") refocus = { host, target: "open" };
      else if (active.dataset.wn === "back") refocus = { host, target: "back" };
      else if (active.dataset.wn === "version") refocus = { host, target: { tab: active.dataset.wnVersion ?? "" } };
      else if (active.dataset.wn === "card") refocus = { host, target: { card: Number(active.dataset.wnIdx) } };
    }
  }
  document.querySelectorAll<HTMLElement>(".wn-host").forEach((host) => {
    host.innerHTML = innerHtml(ENTRIES);
  });
  if (!refocus || !refocus.host.isConnected) return;
  const t = refocus.target;
  const sel = t === "back" ? ".wn-back" : t === "open" ? ".wn-btn" : "tab" in t ? `#${tabId(t.tab)}` : `.wn-card[data-wn-idx="${t.card}"]`;
  refocus.host.querySelector<HTMLElement>(sel)?.focus({ preventScroll: true });
}

/** The version a tablist key moves to (arrows wrap, Home/End jump), or null for any other key. */
function tabKeyTarget(el: HTMLElement, key: string): string | null {
  const tabs = [...(el.closest(".wn-versions")?.querySelectorAll<HTMLElement>("[role='tab']") ?? [])];
  const at = tabs.indexOf(el);
  if (at < 0) return null;
  const next = key === "ArrowDown" ? (at + 1) % tabs.length
    : key === "ArrowUp" ? (at - 1 + tabs.length) % tabs.length
    : key === "Home" ? 0
    : key === "End" ? tabs.length - 1
    : -1;
  return next < 0 ? null : tabs[next]!.dataset.wnVersion ?? null;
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
          detailIdx = idx;
          swapping = true;
          target = "back";
          break;
        }
        // No redraw: the panel and the card's focus stay exactly where they are behind the lightbox.
        const pics = picturesOf(item);
        if (pics.length) void openWhatsNewCard(pics, 0);
        return;
      }
      case "shot": {
        const item = detailIdx !== null ? entry?.items[detailIdx] : undefined;
        if (item) void openWhatsNewCard(picturesOf(item), Number(el.dataset.wnPic));
        return;
      }
      case "back": target = { card: detailIdx ?? 0 }; detailIdx = null; swapping = true; break;
      // A click is a look: spend the flag so a later redraw cannot reopen what was just closed.
      case "open": open = true; opening = true; detailIdx = null; shownVersion = latestEntry(ENTRIES)?.version ?? null; clearPending(); target = { tab: shownVersion ?? "" }; break;
      case "version": {
        const next = el.dataset.wnVersion ?? shownVersion;
        if (next !== shownVersion) { detailIdx = null; swapping = true; }
        shownVersion = next;
        target = { tab: shownVersion ?? "" };
        break;
      }
      default: return;
    }
    refreshHosts({ host, target });
  });
  document.addEventListener("keydown", (e) => {
    // A key event dispatched on the document itself has no closest().
    const from = e.target instanceof Element ? e.target : null;
    const host = from?.closest<HTMLElement>(".wn-host") ?? null;
    if (!from || !host) return;
    const card = from.closest<HTMLElement>(".wn-card[data-wn='card']");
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
        swapping = true;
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
    const el = from.closest<HTMLElement>("[role='tab'][data-wn='version']");
    if (!el) return;
    // Alt+Arrow is the browser's back/forward and Ctrl+Home/End scroll the page: not ours.
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const version = tabKeyTarget(el, e.key);
    if (version === null) return;
    e.preventDefault();
    if (version !== shownVersion) { detailIdx = null; swapping = true; }
    shownVersion = version;
    refreshHosts({ host, target: { tab: version } });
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
  detailIdx = null;
  shownVersion = null;
  if (spendTimer !== null) clearTimeout(spendTimer);
  spendTimer = null;
}
