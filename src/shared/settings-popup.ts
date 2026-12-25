// Settings in the desktop Chats window: a full-screen page over the chat, with a
// search field and the section list on the left and the open section on the
// right (Joe's Settings redesign, 2026-12-25, pictures in docs/design/settings-redesign/).
// Only the desktop Chats window does this: the phone and the pop-out windows keep
// the router views, where Settings is its list and then a page.
//
// The page does not change the active view: the Chats view stays mounted
// underneath. The router still owns the views' render functions, so it hands
// each one in here (showInSettingsPopup) rather than this module importing the
// router, whose import chain already reaches this file.

import { lockInputToHost } from "./modal-input-lock";
import { captureControlsBaseline } from "./settings-save";
import { isTextEntryElement } from "./text-entry";
import { isRemote } from "./transport";
import { isChatsWindow } from "./window-roles";
import { SETTINGS_PAGES } from "../views/command-palette/settings-index";
import { mountSettingsNav, type SettingsNav } from "../views/settings/settings-nav";
import "./settings-popup.css";

type RenderFn = (root: HTMLElement) => void | Promise<void> | (() => void) | Promise<() => void>;

/** Router views that live inside the page: Settings, every subpage, and the
 *  skill / character pages that hang off it (app-rail.ts's railActiveFor). */
export function opensInSettingsPopup(view: string): boolean {
  if (isRemote() || !isChatsWindow()) return false;
  return (
    view === "settings" ||
    view.startsWith("settings-") ||
    view === "characters" ||
    view === "character-detail" ||
    view === "skills" ||
    view === "skill-detail"
  );
}

/** Skills and Characters head their page with a burger, which opens a side
 *  menu the Chats window does not have; the page swaps it for a way back. */
const BURGER_PAGES = new Set(["skills", "characters"]);

/** The Settings root is the sidebar here, so asking for it opens a section instead:
 *  the one open last (in memory only, a fresh app starts on the first), else the first. */
const FIRST_SECTION = SETTINGS_PAGES[0]!.route;
let lastSection: string | null = null;

/** Exit runs a little faster than the 200ms entrance (--motion-base). */
const CLOSE_MS = 160;

let host: HTMLElement | null = null;
let viewRoot: HTMLElement | null = null;
let backBtn: HTMLButtonElement | null = null;
let loading: HTMLElement | null = null;
let loadingWatch: MutationObserver | null = null;
let nav: SettingsNav | null = null;
let teardown: (() => void) | null = null;
let seq = 0;
let returnFocus: HTMLElement | null = null;
let navigateBack: (() => void) | null = null;
let unlockInput: (() => void) | null = null;
let focusKeeper: MutationObserver | null = null;
const listeners = new Set<() => void>();

export function isSettingsPopupOpen(): boolean {
  return host !== null;
}

/** The rail repaints its pressed entry from this. */
export function onSettingsPopupChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function notify(): void {
  for (const fn of [...listeners]) fn();
}

function card(): HTMLElement | null {
  return host?.querySelector<HTMLElement>(".settings-page") ?? null;
}

/** Renders `view` into the page, opening it first when it is closed. Resolves
 *  once the view has rendered (or was superseded / closed meanwhile). `resolve`
 *  looks up another view's render, for "settings" landing on a section. */
export async function showInSettingsPopup(
  view: string,
  render: RenderFn,
  goTo: (view: string) => void,
  resolve?: (view: string) => RenderFn | undefined,
): Promise<void> {
  if (view === "settings" && resolve) {
    const target = lastSection ?? FIRST_SECTION;
    const targetRender = resolve(target);
    if (targetRender) {
      view = target;
      render = targetRender;
    }
  }
  if (host === null) {
    open(goTo);
    notify();
  }
  const main = host!.querySelector<HTMLElement>(".sp-main")!;
  const mine = ++seq;

  teardown?.();
  teardown = null;
  // A fresh root per page: lit remembers what it rendered into a node, and the
  // views mix lit and innerHTML.
  viewRoot?.remove();
  const root = document.createElement("div");
  root.className = "settings-popup-view v-enter";
  root.dataset.view = view;
  main.insertBefore(root, loading);
  viewRoot = root;
  card()!.dataset.view = view;
  backBtn!.hidden = !BURGER_PAGES.has(view);
  navigateBack = () => goTo("settings");
  if (SETTINGS_PAGES.some((p) => p.route === view)) lastSection = view;
  nav?.setActive(view);
  showLoading(root, view);

  // The page's controls read the settings cache as it renders.
  captureControlsBaseline();
  let result: Awaited<ReturnType<RenderFn>>;
  try {
    result = await render(root);
  } catch (err) {
    // A section that failed says so in its pane, rather than leaving the loading
    // rows up as if it were still coming.
    if (mine === seq && host !== null) {
      root.replaceChildren(loadFailedNote(view));
      hideLoading();
    }
    throw err;
  }
  const fn = typeof result === "function" ? result : null;
  // Closed, or another page took over, while this one was loading.
  if (mine !== seq || host === null) {
    fn?.();
    return;
  }
  teardown = fn;
  hideLoading();
}

function sectionTitle(view: string): string {
  return SETTINGS_PAGES.find((p) => p.route === view)?.title ?? "Settings";
}

function loadFailedNote(view: string): HTMLElement {
  const note = document.createElement("div");
  note.className = "view sp-load-failed";
  note.innerHTML = `<div class="view-header"><h2></h2></div><p class="sp-load-failed-text">This section did not load. Open it again from the list.</p>`;
  note.querySelector("h2")!.textContent = sectionTitle(view);
  return note;
}

/** The section's title and quiet shimmer rows hold the pane while a page's first
 *  paint is out (Joe: never a blank screen). They leave the moment the page puts
 *  anything into its root, which for most pages is the same frame. */
function showLoading(root: HTMLElement, view: string): void {
  if (!loading) return;
  loading.querySelector("h2")!.textContent = sectionTitle(view);
  loading.classList.add("on");
  loadingWatch?.disconnect();
  loadingWatch = new MutationObserver(() => {
    if (root.childElementCount > 0) hideLoading();
  });
  loadingWatch.observe(root, { childList: true });
}

function hideLoading(): void {
  loadingWatch?.disconnect();
  loadingWatch = null;
  loading?.classList.remove("on");
}

export function closeSettingsPopup(): void {
  if (!host) return;
  seq++;
  teardown?.();
  teardown = null;
  window.removeEventListener("keydown", onKey);
  unlockInput?.();
  unlockInput = null;
  focusKeeper?.disconnect();
  focusKeeper = null;
  hideLoading();
  nav?.dispose();
  nav = null;
  // The page fades out on its way: it stops being "the" page now (isSettingsPopupOpen,
  // the .settings-page marker) and leaves the DOM once the fade is over. Its look
  // hangs off .sp-card, which it keeps, so nothing reflows while it fades.
  const leaving = host;
  const leavingCard = card();
  leavingCard?.classList.remove("settings-page");
  leavingCard?.setAttribute("inert", "");
  leaving.classList.add("closing");
  setTimeout(() => leaving.remove(), CLOSE_MS);
  host = null;
  viewRoot = null;
  backBtn = null;
  loading = null;
  navigateBack = null;
  const back = returnFocus;
  returnFocus = null;
  if (back?.isConnected) back.focus({ preventScroll: true });
  notify();
}

/** Locks background input to the page and to whatever a section puts on top of
 *  it. A popover appended to <body> (the device icon picker) focuses its first
 *  button the moment it opens, before anything could register it as a host, so
 *  the lock's focus half would blur it and leave its Arrow keys dead. This
 *  adopts any later <body> child the focus lands in, ahead of that blur. */
function lockPopupInput(bd: HTMLElement): () => void {
  const unlockHost = lockInputToHost(bd);
  const adopted = new Map<HTMLElement, () => void>();
  const onFocusIn = (e: FocusEvent): void => {
    let top: Node | null = e.target instanceof Node ? e.target : null;
    while (top && top.parentNode !== document.body) top = top.parentNode;
    if (!(top instanceof HTMLElement) || top === bd || adopted.has(top)) return;
    if (!(bd.compareDocumentPosition(top) & Node.DOCUMENT_POSITION_FOLLOWING)) return;
    adopted.set(top, lockInputToHost(top));
  };
  const release = (el: HTMLElement): void => {
    adopted.get(el)?.();
    adopted.delete(el);
  };
  const removals = new MutationObserver(() => {
    for (const el of [...adopted.keys()]) if (!el.isConnected) release(el);
  });
  removals.observe(document.body, { childList: true });
  // Capture phase on window runs ahead of the lock's own document-level focusin.
  window.addEventListener("focusin", onFocusIn, true);
  return () => {
    window.removeEventListener("focusin", onFocusIn, true);
    removals.disconnect();
    for (const el of [...adopted.keys()]) release(el);
    unlockHost();
  };
}

const FOCUSABLE =
  'a[href], button, input:not([type="hidden"]), select, textarea, [contenteditable="true"], [tabindex]:not([tabindex="-1"])';

/** Tab stops in DOM order. A hidden control (the Back button on most pages) has
 *  no client rects, so it drops out without a separate check. */
function tabStops(el: HTMLElement): HTMLElement[] {
  return [...el.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (c) => !c.matches(":disabled") && !c.closest("[inert]") && c.getClientRects().length > 0,
  );
}

/** Keeps Tab / Shift+Tab inside the page: the chat and the rail behind it are
 *  still in the document, so the browser would walk onto them. */
function trapTab(e: KeyboardEvent, el: HTMLElement): void {
  const target = e.target instanceof Node ? e.target : null;
  // A modal opened from a section (a confirm, the add-account wizard) sits outside
  // the page and owns its own Tab order.
  if (target && target !== document.body && target !== document.documentElement && !el.contains(target)) return;
  const stops = tabStops(el);
  if (stops.length === 0) {
    e.preventDefault();
    el.focus({ preventScroll: true });
    return;
  }
  const first = stops[0]!;
  const last = stops[stops.length - 1]!;
  const active = document.activeElement;
  const outside = !(active instanceof Node) || !el.contains(active) || active === el;
  if (e.shiftKey && (outside || active === first)) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && (outside || active === last)) {
    e.preventDefault();
    first.focus();
  }
}

/** Window bubble phase, so a modal opened from a section (a confirm, the add-account
 *  wizard, the role panel) that handles Escape on `document` gets it first and claims it. */
function onKey(e: KeyboardEvent): void {
  if (e.defaultPrevented) return;
  const el = card();
  if (e.key === "Tab") {
    if (el) trapTab(e, el);
    return;
  }
  if (e.key !== "Escape") return;
  e.preventDefault();
  // Escape in a field first leaves the field (the field's own handler, which
  // runs before this one, has already reverted an unsaved edit); the next
  // Escape closes the page. Focus goes to the page, not to <body>: the input
  // lock swallows every key aimed at <body>, so Tab would be dead from there.
  const active = document.activeElement;
  if (active instanceof HTMLElement && isTextEntryElement(active) && host?.contains(active)) {
    el?.focus({ preventScroll: true });
    return;
  }
  closeSettingsPopup();
}

function open(goTo: (view: string) => void): void {
  returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const bd = document.createElement("div");
  bd.className = "settings-page-host";
  bd.innerHTML =
    `<div class="sp-card settings-page" role="dialog" aria-modal="true" aria-label="Settings" tabindex="-1">` +
    `<aside class="sp-nav"></aside>` +
    `<main class="sp-main">` +
    `<button type="button" class="icon-btn settings-popup-back" title="Back" aria-label="Back" hidden>` +
    `<i class="ph ph-arrow-left"></i></button>` +
    `<button type="button" class="icon-btn settings-popup-close" title="Close settings" aria-label="Close settings">` +
    `<i class="ph ph-x"></i></button>` +
    `<div class="sp-loading" aria-hidden="true"><div class="view-header"><h2>Settings</h2></div>` +
    `<div class="sp-loading-rows"><span class="v-skeleton"></span><span class="v-skeleton"></span><span class="v-skeleton"></span></div></div>` +
    `</main>` +
    `</div>`;
  backBtn = bd.querySelector<HTMLButtonElement>(".settings-popup-back")!;
  backBtn.addEventListener("click", () => navigateBack?.());
  bd.querySelector(".settings-popup-close")!.addEventListener("click", () => closeSettingsPopup());
  loading = bd.querySelector<HTMLElement>(".sp-loading");
  nav = mountSettingsNav(bd.querySelector<HTMLElement>(".sp-nav")!, { pages: SETTINGS_PAGES, go: goTo });
  document.body.appendChild(bd);
  host = bd;
  // The page leaves the Chats view active, so without the lock the chat's
  // sessions-context shortcuts (close chat, new chat) keep firing behind it.
  unlockInput = lockPopupInput(bd);
  window.addEventListener("keydown", onKey);
  const el = bd.querySelector<HTMLElement>(".settings-page")!;
  el.focus({ preventScroll: true });
  // A page swap or a page's own re-render that removes the focused control drops
  // focus to <body> without any focus event, where the lock would eat Tab. The
  // observer callback runs right after the removal, before any key can arrive.
  focusKeeper = new MutationObserver(() => {
    if (document.activeElement === document.body) el.focus({ preventScroll: true });
  });
  focusKeeper.observe(el, { childList: true, subtree: true });
}
