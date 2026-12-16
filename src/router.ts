import "./shared/view-slots.css";
import { VIEW_VISIBILITY_EVENT } from "./shared/view-visibility";
import { setActiveView, showView } from "./shared/navigation";
import { opensInGlobalPanel } from "./shared/global-panel";
import { closeSettingsPopup, opensInSettingsPopup, showInSettingsPopup } from "./shared/settings-popup";
import { noteNavigation } from "./shared/back-button";
import { captureControlsBaseline } from "./shared/settings-save";
import { isRemote } from "./shared/transport";
import { noteView } from "./shared/on-screen-chat";
import { syncAppRail } from "./shared/app-rail";
import { syncPhoneNav } from "./shared/phone-nav";

type RenderFn = (
  root: HTMLElement,
) => void | Promise<void> | (() => void) | Promise<() => void>;

const views = new Map<string, RenderFn>();

export function registerView(name: string, render: RenderFn): void {
  views.set(name, render);
}

export function isMigrated(name: string): boolean {
  return views.has(name);
}

let currentRoot: HTMLElement | null = null;

// Every screen mounts into its own slot inside the root, so a screen can stay mounted while
// another one shows. Bar screens (the phone's bottom bar: Chats and Dashboard) stay mounted but
// hidden when left, so returning is an unhide: no teardown, no remount, no loading skeleton and
// no fade-in. Phone only: the desktop's Chats window is too heavy to keep a second screen's
// listeners and timers alive beside it, and has no bar to switch between.
const KEEP_ALIVE = new Set(["sessions", "dashboard"]);

interface Slot {
  el: HTMLElement;
  name: string;
  /** Null until the view's render settles, and for a view that returns none. */
  teardown: (() => void) | null;
  /** The teardown already ran (a screen left while it was still mounting). */
  torn: boolean;
}

/** The screen on show. */
let activeSlot: Slot | null = null;
/** Kept screens, shown or hidden. */
const keptSlots = new Map<string, Slot>();

function keepsAlive(name: string): boolean {
  return KEEP_ALIVE.has(name) && isRemote();
}

function createSlot(name: string, root: HTMLElement): Slot {
  const el = document.createElement("div");
  el.className = "view-slot";
  el.dataset.slot = name;
  // Out of sight until it paints, so the screen being left stays up meanwhile.
  el.dataset.hidden = "";
  root.appendChild(el);
  return { el, name, teardown: null, torn: false };
}

function announce(slot: Slot, visible: boolean): void {
  slot.el.dispatchEvent(new CustomEvent(VIEW_VISIBILITY_EVENT, { detail: { visible } }));
}

function showSlot(slot: Slot): void {
  slot.el.removeAttribute("data-hidden");
  slot.el.inert = false;
  if (keptSlots.get(slot.name) === slot) announce(slot, true);
}

function runTeardown(slot: Slot): void {
  if (slot.torn) return;
  slot.torn = true;
  const td = slot.teardown;
  slot.teardown = null;
  try { td?.(); } catch (e) { console.error("router: teardown failed", e); }
}

/** A screen left: a kept one hides, any other is torn down and removed. */
function retire(slot: Slot): void {
  if (keptSlots.get(slot.name) === slot) {
    cancelEnter((slot.el.firstElementChild as HTMLElement | null) ?? slot.el);
    slot.el.dataset.hidden = "";
    slot.el.inert = true;
    announce(slot, false);
    return;
  }
  runTeardown(slot);
  slot.el.remove();
}

// The phone's bar order, left to right (shared/phone-nav.ts BUTTONS): moving to a screen further
// along the bar slides the new one in from the right, back along it from the left.
const BAR_ORDER = ["sessions", "voice", "dashboard"];

type DocWithTransition = Document & { startViewTransition?: (cb: () => void) => { finished: Promise<void> } };

/** Runs a screen swap inside a view transition when both screens are bar screens on the phone: a
 *  slide whose direction follows the bar order. The bar keeps still (its own transition name) and
 *  reduced motion swaps at once, as does any browser without the API. */
function swapWithSlide(from: string | undefined, to: string, apply: () => void): void {
  const a = from === undefined ? -1 : BAR_ORDER.indexOf(from);
  const b = BAR_ORDER.indexOf(to);
  const doc = document as DocWithTransition;
  if (!isRemote() || a < 0 || b < 0 || a === b || !doc.startViewTransition
    || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    apply();
    return;
  }
  const root = document.documentElement;
  root.dataset.slide = b > a ? "forward" : "back";
  const clear = (): void => { delete root.dataset.slide; };
  try {
    doc.startViewTransition(apply).finished.then(clear, clear);
  } catch {
    clear();
    apply();
  }
}

/** Calls `swap` once, when `slot` first holds an element (the view's first synchronous render) or
 *  when `settled` runs, whichever comes first: the screen being left stays up until the new one has
 *  something to show, which is the blank-gap rule the old in-place render kept. */
function whenPainted(slot: Slot, swap: () => void): { settled: () => void } {
  let done = false;
  const once = (): void => {
    if (done) return;
    done = true;
    observer.disconnect();
    swap();
  };
  const observer = new MutationObserver(() => { if (slot.el.firstElementChild) once(); });
  observer.observe(slot.el, { childList: true });
  if (slot.el.firstElementChild) once();
  return { settled: once };
}

export function mountRouter(root: HTMLElement): void {
  currentRoot = root;
  (window as unknown as {
    navigateTo: (name: string) => Promise<void>;
    isMigratedView: (name: string) => boolean;
  }).navigateTo = navigateTo;
  (window as unknown as {
    isMigratedView: (name: string) => boolean;
  }).isMigratedView = isMigrated;
  // Chats is the only screen phone users open regularly, so the remote/phone
  // PWA lands there directly instead of the desktop's Dashboard default.
  const initial = window.location.hash.replace(/^#/, "") || (isRemote() ? "sessions" : "dashboard");
  // The popup sits over a view, so a reload that lands on Settings needs Chats under it.
  if (opensInSettingsPopup(initial)) void navigateTo("sessions").then(() => navigateTo(initial));
  else void navigateTo(initial);
}

function hideAllLegacyViews(): void {
  document
    .querySelectorAll<HTMLElement>("body > .view")
    .forEach((el) => el.classList.add("hidden"));
}

function showLegacyView(name: string): void {
  const el = document.getElementById(`view-${name}`);
  if (el) el.classList.remove("hidden");
}

// Restarts the .v-enter fade/rise on a freshly-shown view container: removing
// then re-adding a running CSS animation's class is a no-op without a reflow
// in between to flush the "removed" state to the render tree first.
function retriggerEnter(el: HTMLElement): void {
  cancelEnter(el);
  void el.offsetWidth;
  el.classList.add("v-enter");
  // The class is dropped once the fade has played: a kept screen is re-laid out each time it is
  // unhidden, and a class still on it would start the fade again on every return.
  const done = (e: AnimationEvent): void => {
    if (e.target === el && e.animationName === "v-enter") cancelEnter(el);
  };
  enterDone.set(el, done);
  el.addEventListener("animationend", done);
}

const enterDone = new WeakMap<HTMLElement, (e: AnimationEvent) => void>();

/** Ends the fade (and its listener) where it stands: a screen that is hidden mid-fade comes back
 *  fully drawn instead of finishing the fade on return. */
function cancelEnter(el: HTMLElement): void {
  el.classList.remove("v-enter");
  const done = enterDone.get(el);
  if (done) el.removeEventListener("animationend", done);
  enterDone.delete(el);
}

// One navigation at a time. A view renders async and only hands back its
// teardown once that settles, so a second navigation arriving mid-render would
// find no teardown to run and mount a second copy of the view over the first,
// whose teardown is then lost (two chat splits, each answering the Dashboard
// panel). A navigation that arrives while another is still running waits for
// it; one that arrives with none running starts in the same tick, because
// callers like openProjectDashboard call showView and then use the pane the
// view just mounted.
let navTail: Promise<void> | null = null;

// How long a queued navigation may take before the next one stops waiting on it.
let navTimeoutMs = 10_000;

/** Lets a spec shorten the wait instead of sitting through ten seconds. */
export function setNavigationTimeoutMs(ms: number): void {
  navTimeoutMs = ms;
}

export function navigateTo(name: string): Promise<void> {
  const run = navTail
    ? navTail.then(() => navigateWithTimeout(name))
    : navigateWithTimeout(name);
  const tail: Promise<void> = run
    .then(() => {}, () => {})
    .then(() => {
      if (navTail === tail) navTail = null;
    });
  navTail = tail;
  return run;
}

// Starts navigateNow in the same tick, then stops waiting on it after
// navTimeoutMs: a render stuck on an IPC call that never answers must not hold
// every later navigation behind it. The stalled one keeps running, and
// navigateNow drops its result if it ever finishes (see navGen).
function navigateWithTimeout(name: string): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      console.warn(`router: navigation to "${name}" did not finish within ${navTimeoutMs} ms; letting the next one proceed`);
      resolve();
    }, navTimeoutMs);
  });
  const run = navigateNow(name);
  const clear = () => clearTimeout(timer);
  run.then(clear, clear);
  return Promise.race([run, expired]);
}

// Counts started navigations. Only a navigation that timed out can find it
// changed after its render settles: it then owns no teardown slot, hash or rail
// state any more, because a newer navigation already took them over.
let navGen = 0;

async function navigateNow(name: string): Promise<void> {
  const gen = ++navGen;
  if (!currentRoot) return;
  // The tray, the overlay card and the cold-start drain call this directly
  // rather than through showView; they land in the Chats window's panel too.
  if (opensInGlobalPanel(name)) {
    showView(name);
    return;
  }
  // Settings and its subpages render into a popup over whatever view is active,
  // which stays mounted: no active-view, hash or history change.
  const popupView = opensInSettingsPopup(name) ? views.get(name) : undefined;
  if (popupView) {
    await showInSettingsPopup(name, popupView, (v) => void navigateTo(v));
    return;
  }
  // Any other screen takes over from the popup.
  closeSettingsPopup();
  setActiveView(name);
  noteView(name);
  // Feed the back-button view stack so the phone's hardware back can step back
  // through screens (no-op recording on desktop).
  noteNavigation(name);
  const leaving = activeSlot;
  // A screen that is not kept is torn down before the next one mounts: both own module state
  // (a second Chats mount would have the first one's teardown clear it). Its DOM stays up until
  // the next screen paints. A kept screen hides at that moment instead.
  if (leaving && keptSlots.get(leaving.name) !== leaving) runTeardown(leaving);
  const view = views.get(name);
  if (view) {
    hideAllLegacyViews();
    currentRoot.style.display = "";
    const again = keepsAlive(name) ? keptSlots.get(name) : undefined;
    if (again) {
      // Back to a kept screen: unhide it. It repaints from what it already holds and revalidates itself
      // when it hears it is shown (VIEW_VISIBILITY_EVENT).
      swapWithSlide(leaving?.name, name, () => {
        if (leaving && leaving !== again) retire(leaving);
        activeSlot = again;
        showSlot(again);
      });
    } else {
      const slot = createSlot(name, currentRoot);
      if (keepsAlive(name)) keptSlots.set(name, slot);
      let swapped = false;
      const swap = (): void => {
        if (swapped || gen !== navGen) return;
        swapped = true;
        const old = activeSlot;
        swapWithSlide(old?.name, name, () => {
          activeSlot = slot;
          showSlot(slot);
          if (old && old !== slot) retire(old);
          retriggerEnter(slot.el.firstElementChild as HTMLElement | null ?? slot.el);
        });
      };
      const painted = whenPainted(slot, swap);
      // Don't clear the screen being left before the async render: the blank gap between
      // the clear and the first lit paint is the white-screen window. The view's own
      // render() call fills its slot, and the swap happens on that first paint.
      captureControlsBaseline();
      let result: Awaited<ReturnType<typeof view>>;
      try {
        result = await view(slot.el);
      } catch (err) {
        // A render that threw leaves half a screen: a kept slot must not be reused on the next visit.
        if (keptSlots.get(name) === slot) keptSlots.delete(name);
        if (activeSlot !== slot) { runTeardown(slot); slot.el.remove(); }
        throw err;
      }
      if (typeof result === "function") {
        slot.teardown = result;
        // A newer navigation already ran this slot's teardown while it was still null: run it now.
        if (slot.torn) { slot.torn = false; runTeardown(slot); }
      }
      if (gen !== navGen) {
        // A newer navigation took over while this one rendered. A kept screen stays mounted but
        // hidden for its next visit (unless a visit already put it on show); any other is torn down.
        if (!swapped) {
          if (keptSlots.get(name) === slot) {
            if (activeSlot !== slot) { slot.el.dataset.hidden = ""; slot.el.inert = true; }
          } else { runTeardown(slot); slot.el.remove(); }
        }
        return;
      }
      painted.settled();
    }
  } else {
    if (leaving) retire(leaving);
    activeSlot = null;
    currentRoot.style.display = "none";
    hideAllLegacyViews();
    showLegacyView(name);
    const legacyEl = document.getElementById(`view-${name}`);
    if (legacyEl) retriggerEnter(legacyEl);
  }
  const updateActive = (window as unknown as {
    updateSidemenuActive?: (n: string) => void;
  }).updateSidemenuActive;
  updateActive?.(name);
  syncAppRail(name);
  syncPhoneNav(name);
  // Update the hash WITHOUT adding a browser history entry. Pushing one (via
  // `location.hash = name`) is what let the phone's back button walk off the
  // SPA and close the app; the back-button trap owns history now. The hash
  // still drives deep-link / refresh restore (mountRouter reads it on boot).
  if (typeof history !== "undefined" && history.replaceState) {
    history.replaceState(history.state, "", `#${name}`);
  } else {
    window.location.hash = name;
  }
}
