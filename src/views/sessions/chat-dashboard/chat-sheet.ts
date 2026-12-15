// The chat sheet (docs/architecture/chat-dashboard.md "Chat sheet"): the chat's own
// transcript, revealed upward from the message box over the dashboard.
//
// The sheet MOVES the pane's real `.session-messages` into its panel and never
// hides it with display:none: ChatRenderer pins to the bottom and paginates by
// measuring that node, so it stays laid out at full size all the time and only its
// frame is clipped (clip-path). A shut sheet is `inert` and `visibility:hidden`
// after the exit, so nothing in it is tabbable or readable.

import { isSettingsPopupOpen } from "../../../shared/settings-popup";
import { isAnyModalOpen } from "../../../shared/modal-input-lock";
import { registerOverlayBack } from "../../../shared/back-button";
import { ACTIVE_QUESTION_EVENT, activeCardFor } from "../permission-modal/question-state";
import "./chat-sheet.css";

export interface ChatSheetDeps {
  /** The chat window; it carries `data-sheet-open` while the sheet is up. */
  pane: HTMLElement;
  /** The dashboard root: the sheet and its scrim are drawn over it. */
  host: HTMLElement;
  /** The pane's real `.session-messages` (the renderer's container). */
  messages: HTMLElement;
  sessionId: () => string | null;
  /** True while something nearer than the sheet should take Escape first (the Plan card's list, with
   *  focus in it); the later rounds add the sub pane's step list and the pane itself here. */
  yieldEscape?: () => boolean;
  /** Called after every open or close, for the icon's chevron. */
  onChange: (open: boolean) => void;
  /** Called when the split opens or shuts (the pane beside the sheet), whichever way it happened. */
  onSplit?: (open: boolean) => void;
}

/** Set on the pane while the sheet is up: the message box squares its top corners to join it. */
export const SHEET_OPEN_ATTR = "data-sheet-open";
/** Set on the pane while the sheet is split: the message box narrows to the chat's half. */
export const SHEET_SPLIT_ATTR = "data-sheet-split";
/** The split needs this much room in the dashboard (decided in PLAN-desktop-chat.md: under it the
 *  click opens the sub the old way). */
export const SPLIT_MIN_WIDTH = 900;
/** How long the split's layout transition runs; the pinned bottom and the dock's edges follow it. */
const SPLIT_MS = 340;

export class ChatSheet {
  private readonly dock: HTMLElement;
  private readonly panel: HTMLElement;
  private readonly scrim: HTMLElement;
  /** The foot of the panel, under the transcript: the status line lives here (sheet-now-line.ts). */
  readonly nowHost: HTMLElement;
  /** The sub pane's slot, beside the panel (sub-pane.ts). Not inside the panel: the panel's reveal clips it. */
  readonly subHost: HTMLElement;
  private sizes: ResizeObserver | null = null;
  private watched: Element | null = null;
  private frame = 0;
  private opened = false;
  private split = false;
  /** Until this time the row is moving (the box narrows with the split), so its edges say nothing about the dock. */
  private settlingUntil = 0;
  private settleTimer: ReturnType<typeof setTimeout> | null = null;
  /** While the split's transition runs the transcript is held at its newest message if it was there. */
  private holdPinUntil = 0;
  private disposed = false;
  /** Android Back closes the open sheet (the phone's only way out besides the icon and the scrim);
   *  registered while it is up, so any overlay opened over it is asked first. */
  private unregisterBack: (() => void) | null = null;

  /** A question card covers the message box (and with it the icon), so the sheet gives way to it. */
  private readonly onQuestion = (): void => {
    // The card announces itself from inside its own constructor, before its `isMinimized` can
    // answer (activeCardFor would throw there), so the look happens once it has finished building.
    queueMicrotask(() => {
      const sid = this.deps.sessionId();
      if (this.opened && !this.disposed && sid && activeCardFor(sid)) this.close();
    });
  };
  private readonly onScrim = (): void => this.close();

  constructor(private readonly deps: ChatSheetDeps) {
    const { host, messages } = deps;
    this.scrim = document.createElement("div");
    this.scrim.className = "cs-scrim";
    this.dock = document.createElement("div");
    this.dock.className = "cs-dock";
    this.panel = document.createElement("div");
    this.panel.className = "cs-panel";
    this.panel.setAttribute("inert", "");
    this.dock.appendChild(this.panel);
    host.append(this.scrim, this.dock);
    this.panel.appendChild(messages);
    this.nowHost = document.createElement("div");
    this.nowHost.className = "cs-now";
    this.panel.appendChild(this.nowHost);
    this.subHost = document.createElement("div");
    this.subHost.className = "cs-sub";
    this.subHost.setAttribute("inert", "");
    this.dock.appendChild(this.subHost);
    this.scrim.addEventListener("click", this.onScrim);
    window.addEventListener(ACTIVE_QUESTION_EVENT, this.onQuestion);
    document.addEventListener("keydown", this.onKey, true);
    if (typeof ResizeObserver !== "undefined") {
      this.sizes = new ResizeObserver(() => this.relayout());
      this.sizes.observe(host);
    }
    this.relayout();
    // Moving the node reset its scroll offset.
    this.pin();
  }

  get isOpen(): boolean {
    return this.opened;
  }

  /** Runs once the panel's exit transition has finished (or at once when it is not moving). */
  whenShut(fn: () => void): () => void {
    let done = false;
    const run = (): void => {
      if (done) return;
      done = true;
      this.panel.removeEventListener("transitionend", onEnd);
      clearTimeout(timer);
      fn();
    };
    const onEnd = (e: TransitionEvent): void => {
      if (e.target === this.panel && e.propertyName === "clip-path") run();
    };
    // transitionend never fires when motion is off or the panel is not rendered; the timer is the net.
    const timer = setTimeout(run, 320);
    this.panel.addEventListener("transitionend", onEnd);
    return () => {
      done = true;
      this.panel.removeEventListener("transitionend", onEnd);
      clearTimeout(timer);
    };
  }

  /** A question card is on screen, which the sheet must never cover or open behind. */
  private blocked(): boolean {
    const sid = this.deps.sessionId();
    return !!sid && !!activeCardFor(sid);
  }

  open(): void {
    if (this.opened || this.disposed || this.blocked()) return;
    this.opened = true;
    this.unregisterBack = registerOverlayBack(() => {
      if (!this.opened) return false;
      this.close();
      return true;
    });
    this.relayout();
    this.panel.removeAttribute("inert");
    this.dock.dataset.open = "";
    this.scrim.dataset.open = "";
    this.deps.pane.setAttribute(SHEET_OPEN_ATTR, "");
    // After the reveal has started, so the measure sees the final layout; an older scroll is never restored.
    cancelAnimationFrame(this.frame);
    this.frame = requestAnimationFrame(() => {
      if (this.opened) this.pin();
    });
    this.deps.onChange(true);
  }

  get isSplit(): boolean {
    return this.split;
  }

  /** True when the dashboard is wide enough to carry the pane beside the sheet. */
  canSplit(): boolean {
    return this.deps.host.getBoundingClientRect().width >= SPLIT_MIN_WIDTH;
  }

  /** Narrows the sheet to the left and slides the sub pane in beside it (or the way back). The chat's
   *  transcript keeps its newest message in view while it narrows, and the message box narrows with it. */
  setSplit(on: boolean): void {
    if (this.disposed || on === this.split || (on && !this.opened)) return;
    this.split = on;
    const m = this.deps.messages;
    const pinned = m.scrollHeight - m.scrollTop - m.clientHeight < 40;
    // Freeze the dock's edges before the row starts to move: its rect is the unsplit one right now.
    this.relayout();
    this.settlingUntil = Date.now() + SPLIT_MS;
    this.holdPinUntil = this.settlingUntil;
    if (this.settleTimer) clearTimeout(this.settleTimer);
    this.settleTimer = setTimeout(() => {
      this.settleTimer = null;
      this.relayout();
    }, SPLIT_MS);
    this.dock.toggleAttribute("data-split", on);
    this.deps.pane.toggleAttribute(SHEET_SPLIT_ATTR, on);
    if (on) this.subHost.removeAttribute("inert");
    else {
      // `inert` would drop focus held in the sub's box to the body, where the next Escape closes the sheet.
      if (this.subHost.contains(document.activeElement)) this.focusChatBox();
      this.subHost.setAttribute("inert", "");
    }
    if (pinned) {
      const hold = (): void => {
        if (this.disposed || Date.now() > this.holdPinUntil) return;
        this.pin();
        requestAnimationFrame(hold);
      };
      requestAnimationFrame(hold);
    }
    this.deps.onSplit?.(on);
  }

  /** The chat's own message box: the sub pane's box (inside the dock) carries the same class. */
  private focusChatBox(): void {
    const own = Array.from(this.deps.pane.querySelectorAll<HTMLElement>(".composer-textarea")).find((el) => !this.dock.contains(el));
    own?.focus({ preventScroll: true });
  }

  close(): void {
    if (!this.opened) return;
    this.setSplit(false);
    this.opened = false;
    this.unregisterBack?.();
    this.unregisterBack = null;
    cancelAnimationFrame(this.frame);
    // Focus inside the panel would be dropped by `inert`; the draft box gets it instead.
    if (this.panel.contains(document.activeElement)) {
      this.focusChatBox();
    }
    this.panel.setAttribute("inert", "");
    delete this.dock.dataset.open;
    delete this.scrim.dataset.open;
    this.deps.pane.removeAttribute(SHEET_OPEN_ATTR);
    this.deps.onChange(false);
  }

  toggle(): void {
    if (this.opened) this.close();
    else this.open();
  }

  /** Escape closes the sheet. Capture phase on the document: the global "Unfocus message box"
   *  shortcut (a bubbling document listener that calls preventDefault on every Escape in the chat
   *  view, so `defaultPrevented` says nothing) and the fab dial's panel close would otherwise
   *  take the press first. The press is claimed only from the page, the message box or the
   *  sheet's own surface, and never while something that closes on Escape itself is up. */
  private readonly onKey = (e: KeyboardEvent): void => {
    // An Escape that cancels an IME composition in the draft box is the IME's, not the sheet's.
    if (e.key !== "Escape" || e.isComposing || !this.opened || this.escapeIsElsewhere(e)) return;
    e.stopPropagation();
    e.preventDefault();
    // The sub pane gives way first (the plan list, when the step line lands, before that).
    if (this.split) this.setSplit(false);
    else this.close();
  };

  private escapeIsElsewhere(e: KeyboardEvent): boolean {
    if (isSettingsPopupOpen() || isAnyModalOpen() || this.deps.yieldEscape?.()) return true;
    const t = e.target as Element | null;
    const mine = t === document.body || t === null || (t instanceof Element && (this.deps.pane.contains(t) && (t.matches(".composer-textarea, .cs-ib") || this.dock.contains(t))));
    if (!mine) return true;
    // A card answers Escape itself (a question card minimizes, a permission card denies).
    if (document.querySelector("#prompt-card-host .prompt-card, #prompt-card-host .prompt-collapsed")) return true;
    // The "/" popup, a statusbar popover, the picture viewer: each closes itself on this press.
    return !!document.querySelector(".caret-popup:not([hidden]), .sb-popover, .lightbox-overlay");
  }

  /** Keeps the chat at its newest message; used on open and by a send while open. */
  pin(): void {
    const m = this.deps.messages;
    m.scrollTop = m.scrollHeight;
  }

  /** Lines the dock up with the message row: same left and right edge, and its bottom
   *  edge on the row's top edge, wherever the row has grown to. Run on a resize, and after
   *  every dashboard draw (the composer may have mounted since). */
  relayout(): void {
    if (this.disposed) return;
    const { host, pane } = this.deps;
    const row = pane.querySelector<HTMLElement>(".composer-shell .composer-row");
    if (row !== this.watched) {
      if (this.watched) this.sizes?.unobserve(this.watched);
      this.watched = row;
      if (row) this.sizes?.observe(row);
    }
    if (!row) return;
    const h = host.getBoundingClientRect();
    const r = row.getBoundingClientRect();
    if (!h.width || !r.width) return;
    const px = (n: number): string => `${Math.round(n * 100) / 100}px`;
    const s = this.dock.style;
    // Literal names: scripts/check-css-vars.mjs finds a JS-set variable by its setProperty call.
    // The split moves the row (the box narrows to the chat's half) and the dock's own split edges are
    // fixed in css, so while it is split or settling the row's sides are not read: the unsplit ones stay.
    if (!this.split && Date.now() >= this.settlingUntil) {
      if (s.getPropertyValue("--cs-left") !== px(r.left - h.left)) s.setProperty("--cs-left", px(r.left - h.left));
      if (s.getPropertyValue("--cs-right") !== px(h.right - r.right)) s.setProperty("--cs-right", px(h.right - r.right));
    }
    if (s.getPropertyValue("--cs-join") !== px(h.bottom - r.top)) s.setProperty("--cs-join", px(h.bottom - r.top));
    // The sub pane's frame runs down to the row's foot.
    if (s.getPropertyValue("--cs-row-h") !== px(r.height)) s.setProperty("--cs-row-h", px(r.height));
    // The status icon's badge sits on the row's top edge, which moves as the box grows.
    const shell = row.closest<HTMLElement>(".composer-shell");
    if (shell) {
      const top = px(shell.getBoundingClientRect().bottom - r.top);
      if (shell.style.getPropertyValue("--cs-row-top") !== top) shell.style.setProperty("--cs-row-top", top);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unregisterBack?.();
    this.unregisterBack = null;
    if (this.settleTimer) clearTimeout(this.settleTimer);
    this.deps.pane.removeAttribute(SHEET_SPLIT_ATTR);
    cancelAnimationFrame(this.frame);
    this.sizes?.disconnect();
    this.sizes = null;
    window.removeEventListener(ACTIVE_QUESTION_EVENT, this.onQuestion);
    document.removeEventListener("keydown", this.onKey, true);
    this.scrim.removeEventListener("click", this.onScrim);
    this.deps.pane.removeAttribute(SHEET_OPEN_ATTR);
    // Only a transcript still in the panel goes home: a pane rebuild has already moved it on.
    if (this.panel.contains(this.deps.messages) && this.deps.host.isConnected) this.deps.host.after(this.deps.messages);
    this.scrim.remove();
    this.dock.remove();
  }
}
