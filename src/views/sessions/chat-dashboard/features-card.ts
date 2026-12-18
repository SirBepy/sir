// The merged Plan card on a main chat: one ordered list (Running, Queued, Done by day), one line per
// feature with a trail of one kind icon per chat. A click on a line opens its sub one of two ways (Settings >
// Chat defaults > Open a sub as, docs/design/open-sub-under-row.html): in a window Joe can move, or in one box
// directly under the line (chat-card.ts draws the box in both). Owns the DOM inside the Plan card's `.pf-host`
// (the dashboard carries it across a redraw of the card), so a plan redraw never shuts the open line or loses a
// half-written reply.

import type { AnchoredPopoverHandle } from "../../../shared/chat/anchored-popover";
import { tierLabel } from "../../../shared/model-name";
import { WINDOW_W, type Point } from "../../../shared/float-window/float-logic";
import { activeChatOf, trailSlots, type FeatureChat, type FeatureRow, type FeaturesState } from "../../../shared/chat/dashboard/features-model";
import type { SubHoverResolver } from "./sub-hover";
import { ChatCard, type ChatCardDeps } from "./chat-card";
import { reducedMotion } from "./chat-card-track";
import type { OpenSubAs } from "./chat-view-pref";
import { DONE_SHOWN, fillShortAgo, listHtml } from "./features-html";
import { closeLineMenu, lineContextMenu } from "./features-menu";
import { chatRowsHtml, openRowsPopup } from "./features-popup";
import { WaitLights } from "./features-waits";
import { OpenSubWindows } from "./open-sub-windows";
import "./features-card.css";

/** Longer than the box's collapse (features-card.css), for a collapse whose end is never reported. */
const COLLAPSE_MS = 400;
/** After the box has opened, a line near the list's foot is scrolled until the whole box shows. */
const REVEAL_MS = 330;
/** The box under a line: one height in every state (features-card.css `--pf-box`), and the list's height with it open. */
const BOX_H = 322;
const LIST_BOX_H = 324 + BOX_H;
/** The gap between a line and the window that sits under it (the window's notch points into it). */
const WINDOW_GAP = 8;

const CARD = `<div class="pf-list"></div>`;
const BOX = `<div class="pf-card"><div class="pf-card-clip"><div class="pf-card-in"><div class="pf-hd"></div><div class="pf-box"><div class="pf-in"></div></div><div class="pf-foot" hidden></div></div></div></div>`;

export interface FeaturesDeps extends ChatCardDeps {
  /** "Full history": every day's finished lines, searchable. */
  openHistory(): void;
  /** How a line opens its sub. Absent: under its line (the unit tests' default; the dashboard always says). */
  openAs?(): OpenSubAs;
  /** The dashboard's overlay the windows live in; null or absent draws the phone's one sheet. */
  stage?(): HTMLElement | null;
  /** A phone, which always gets the one bottom sheet for a window. */
  sheet?(): boolean;
  /** Draws the preview frames inside `root` (the sheet lives outside the dashboard). */
  mount?(root: HTMLElement): void;
}

type Mode = "window" | "line";

export class FeaturesCard {
  private host: HTMLElement | null = null;
  private state: FeaturesState = { rows: [] };
  /** The line open under it (F). In memory only: one click to get back after a reload. */
  private open: string | null = null;
  /** The chat Joe picked on each line; without a pick the line shows the one that needs him or works. */
  private readonly pick = new Map<string, string>();
  /** The section line whose count a tap shows (a phone has no hover). In memory only. */
  private tapSec: string | null = null;
  private html = { list: "" };
  private readonly card: ChatCard;
  /** The card's deps plus what only this card answers: which chats are on it and where "Starts after" goes. */
  private readonly cardDeps: ChatCardDeps;
  /** F's one box: moved into the open line, so it never leaves the list's own scroll. */
  private boxEl: HTMLElement | null = null;
  private readonly lights = new WaitLights(() => this.listed(), () => this.shownWaits());
  /** Icon slots a many-chat trail has at the list's width (`trailSlots`). */
  private slots = trailSlots(0);
  private ro: ResizeObserver | null = null;
  /** The open line's chat list, redrawn against the new button after a redraw under it. */
  private popup: { handle: AnchoredPopoverHandle; sig: string; key: string } | null = null;
  /** Ends a collapse under way: the box keeps its content until it has shut. */
  private closing: (() => void) | null = null;
  private revealTimer = 0;
  private mode: Mode = "line";
  /** E: the windows (or the one sheet), built when the mode first needs them. */
  private wins: OpenSubWindows | null = null;
  private winKind = "";
  private disposed = false;

  constructor(private readonly deps: FeaturesDeps) {
    this.cardDeps = {
      ...deps,
      waitTarget: (id) => {
        const c = this.chatOf(id);
        return c && c.state !== "done" ? c.name : null;
      },
      startsAfter: (id) => this.goTo(id),
    };
    this.card = new ChatCard(this.cardDeps);
  }

  /** "Starts after X": a window opens for X's line at the next free spot (the queued window stays), the one sheet or the
   *  box under a line switches to X. X's line shows X, whichever chat of it was shown. */
  private goTo(id: string): void {
    const row = this.listed().find((r) => r.chats.some((c) => c.id === id));
    if (!row) return;
    this.pick.set(row.key, id);
    if (this.mode === "window") this.wins?.jump(row.key);
    else this.open = row.key;
    this.draw();
  }

  /** The lines a shown queued chat starts after, which stay lit while it is shown (`WaitLights`). */
  private shownWaits(): string[] {
    const lines = this.listed();
    const out = new Set<string>();
    for (const key of this.openKeys()) {
      const row = this.rowByKey(key);
      const chat = row ? this.selOf(row) : null;
      if (!row || !chat || chat.state !== "queued") continue;
      for (const id of chat.item.waitsOn ?? []) {
        const line = lines.find((r) => r.key !== row.key && r.chats.some((c) => c.id === id && c.state !== "done"));
        if (line) out.add(line.key);
      }
    }
    return [...out];
  }

  /** Draws into the Plan card `section`. */
  update(section: HTMLElement, state: FeaturesState): void {
    const host = section.querySelector<HTMLElement>(".pf-host");
    if (!host) return;
    if (this.host !== host) {
      // The Plan card was rebuilt around new hosts: the old DOM went with them.
      this.html = { list: "" };
      this.card.clear();
      this.boxEl = null;
      this.endCollapse();
      this.host = host;
      host.innerHTML = CARD;
      // The fade is a class that leaves at animationend: the Plan card's redraw carries this host out of the
      // document and back, which would replay an animation tied to the element itself.
      host.classList.add("is-enter");
      const done = (e: AnimationEvent): void => {
        if (e.target !== host) return;
        host.classList.remove("is-enter");
        host.removeEventListener("animationend", done);
      };
      host.addEventListener("animationend", done);
      host.addEventListener("contextmenu", (e) => lineContextMenu(e, () => this.listed(), { previews: () => this.deps.previews(), instance: (id) => this.deps.instance(id) }));
      // Esc shuts the box under a line, with focus on the line or inside the box (a window handles its own).
      host.addEventListener("keydown", (e) => {
        if (e.key !== "Escape" || e.defaultPrevented || this.mode !== "line" || this.open === null) return;
        const key = this.open;
        e.preventDefault();
        this.open = null;
        this.draw();
        this.rowOf(key)?.focus({ preventScroll: true });
      });
      // A card resized across a width bucket re-fits every trail.
      this.ro?.disconnect();
      const list = host.querySelector<HTMLElement>(".pf-list")!;
      this.lights.attach(list);
      // The fade and the sticky lines' hairlines follow the scroll; the offset is read from the node itself.
      list.addEventListener("scroll", () => { this.sync(list); this.wins?.reposition(); }, { passive: true });
      this.ro = typeof ResizeObserver === "function" ? new ResizeObserver(() => { if (trailSlots(list.clientWidth) !== this.slots) this.draw(); else this.sync(list); this.wins?.reposition(); }) : null;
      this.ro?.observe(list);
    }
    this.state = state;
    this.draw();
  }

  /** The card has no lines to own any more (it is no main chat, or its briefs are being read). */
  detach(): void {
    this.popup?.handle.close();
    closeLineMenu();
    this.ro?.disconnect();
    this.ro = null;
    this.lights.release();
    this.endCollapse();
    clearTimeout(this.revealTimer);
    // A window has no line to sit under any more: they close, and Joe opens one again when the lines are back.
    this.wins?.closeAll();
    this.card.clear();
    this.boxEl?.remove();
    this.boxEl?.classList.remove("is-open");
    this.host = null;
    this.state = { rows: [] };
    this.html = { list: "" };
    // The open line is kept: a card hidden while a new sub's brief is read comes back as Joe left it.
  }

  dispose(): void {
    this.disposed = true;
    this.detach();
    this.wins?.destroy();
    this.wins = null;
    this.card.dispose();
  }

  /** The lines moved (the dashboard scrolled or resized): a window still under its line follows it. */
  reposition(): void {
    this.wins?.reposition();
  }

  /** The hover card's lines for a trail icon: the sub's own state and step. */
  readonly hoverOf: SubHoverResolver = (id) => {
    const c = this.chatOf(id);
    if (!c?.item.hover) return null;
    return { name: c.name, tier: tierLabel(c.item.model, c.item.effort), model: c.item.model, effort: c.item.effort, jobKind: c.kind, kind: c.item.kind, hover: c.item.hover, startedAt: c.item.startedAt };
  };

  private chatOf(id: string): FeatureChat | null {
    for (const r of [...this.state.rows, ...(this.state.done ?? [])]) {
      const c = r.chats.find((x) => x.id === id);
      if (c) return c;
    }
    return null;
  }

  private listed(): readonly FeatureRow[] {
    return [...this.state.rows, ...(this.state.done ?? []).slice(0, DONE_SHOWN)];
  }

  private rowByKey = (key: string): FeatureRow | null => this.listed().find((r) => r.key === key) ?? null;

  private openRow(): FeatureRow | null {
    return this.open === null ? null : this.rowByKey(this.open);
  }

  /** The lines that have a box or a window open now. */
  private openKeys(): string[] {
    if (this.mode === "window") return this.wins?.keys() ?? [];
    return this.open === null ? [] : [this.open];
  }

  private selOf = (row: FeatureRow): FeatureChat => {
    const id = this.pick.get(row.key);
    const picked = row.chats.find((c) => c.id === id);
    if (picked) return picked;
    // The chat Joe is writing to stays shown when another chat of the line starts asking: switching
    // would drop the message box and its text under his hands. An untouched box or a finished chat
    // never holds the card, so a chat that needs him still takes over.
    const writing = this.mode === "window" ? this.wins?.writingTo(row.key) ?? null : this.open === row.key ? this.card.writingTo() : null;
    return row.chats.find((c) => c.id === writing && c.state !== "queued" && c.state !== "done") ?? activeChatOf(row);
  };

  private rowOf(key: string): HTMLElement | null {
    return this.host?.querySelector<HTMLElement>(`.pf-feat[data-feat="${CSS.escape(key)}"] > .pf-row`) ?? null;
  }

  // ---- Modes --------------------------------------------------------------------------------

  /** Which way a line opens now: the setting, unless the window it asks for has nowhere to be drawn. */
  private modeNow(): { mode: Mode; kind: string; stage: HTMLElement | null } {
    const stage = this.deps.stage?.() ?? null;
    const sheet = this.deps.sheet?.() ?? false;
    if (this.deps.openAs?.() === "window" && (sheet || stage)) return { mode: "window", kind: sheet ? "sheet" : "windows", stage: sheet ? null : stage };
    return { mode: "line", kind: "", stage: null };
  }

  /** Follows the setting: the way that was left shuts, the new one starts empty. */
  private syncMode(): void {
    const want = this.modeNow();
    if (want.mode === this.mode && want.kind === this.winKind) return;
    this.popup?.handle.close();
    if (this.mode === "window") {
      this.wins?.destroy();
      this.wins = null;
    } else {
      this.open = null;
      if (this.host) this.closeBox(this.host);
    }
    this.mode = want.mode;
    this.winKind = want.kind;
    this.open = null;
    if (want.mode === "window") {
      this.wins = new OpenSubWindows({
        deps: this.cardDeps,
        mount: this.deps.mount,
        stage: want.stage,
        rowOf: this.rowByKey,
        selOf: this.selOf,
        anchorOf: (key) => this.anchorOf(key, want.stage),
        onChange: () => { if (this.host) this.mark(this.host.querySelector<HTMLElement>(".pf-list")!); },
        focusBack: (key) => this.rowOf(key)?.focus({ preventScroll: true }),
      });
    }
  }

  /** Where the window of line `key` sits: its left edge on the Plan card's, a notch under the line. */
  private anchorOf(key: string, stage: HTMLElement | null): Point | null {
    const host = this.host;
    const row = this.rowOf(key);
    const list = host?.querySelector<HTMLElement>(".pf-list");
    if (!host || !stage || !row || !list) return null;
    const r = row.getBoundingClientRect();
    const l = list.getBoundingClientRect();
    // A line scrolled out of the list leaves its window where it was.
    if (r.bottom <= l.top + 4 || r.top >= l.bottom) return null;
    const s = stage.getBoundingClientRect();
    const h = host.getBoundingClientRect();
    const x = Math.max(0, Math.min(h.left - s.left - stage.clientLeft, stage.clientWidth - WINDOW_W));
    return { x, y: r.bottom - s.top - stage.clientTop + WINDOW_GAP };
  }

  /** One click on a line: its box or window opens, or shuts when it is the open one. */
  private toggleLine(key: string): void {
    if (this.mode === "window") {
      this.wins?.toggle(key);
      return;
    }
    this.open = this.open === key ? null : key;
    this.draw();
  }

  /** A click on one of a line's chat icons: the line opens (it never shuts) on that chat. */
  private openLine(key: string): void {
    if (this.mode === "window") {
      if (this.wins?.isOpen(key)) this.draw();
      else this.wins?.show(key);
      return;
    }
    this.open = key;
    this.draw();
  }

  // ---- Drawing ------------------------------------------------------------------------------

  private draw(measured = false): void {
    const { host } = this;
    if (!host || this.disposed) return;
    const list = host.querySelector<HTMLElement>(".pf-list")!;
    this.syncMode();
    if (this.mode === "line" && this.open !== null && !this.openRow()) this.open = null;

    this.slots = trailSlots(list.clientWidth);
    // Drawn shut: which line is open is marked on the nodes afterwards (`mark`), so opening one
    // transitions instead of replacing the line under the pointer.
    const listNow = listHtml(this.state, { open: null, selOf: this.selOf, slots: this.slots });
    if (listNow !== this.html.list) {
      const scroll = list.scrollTop;
      const held = this.focusMark(list);
      // The box lives inside a line: it is lifted out for the rewrite and put into the same line again, still open.
      const box = this.boxEl?.parentElement ? this.boxEl : null;
      const inBox = box && box.contains(document.activeElement) ? (document.activeElement as HTMLElement) : null;
      box?.remove();
      list.innerHTML = listNow;
      this.html.list = listNow;
      this.putBack(list, box);
      inBox?.focus({ preventScroll: true });
      // Marked before anything reads the layout: new nodes must not play the open transition again.
      this.mark(list);
      // A list with no width yet (the host was just built) is measured once it has lines.
      if (!measured && trailSlots(list.clientWidth) !== this.slots) {
        this.html.list = "";
        this.draw(true);
        return;
      }
      list.scrollTop = scroll;
      fillShortAgo(list);
      held?.();
    } else this.mark(list);
    this.sync(list);
    if (this.mode === "window") this.wins?.update();
    else this.drawBox(host, list);
    this.reopenChats();
  }

  /** The box goes back into the line it was lifted out of; a line that is gone takes its box with it. */
  private putBack(list: HTMLElement, box: HTMLElement | null): void {
    if (!box) return;
    const feat = this.open === null ? null : list.querySelector<HTMLElement>(`.pf-feat[data-feat="${CSS.escape(this.open)}"]`);
    if (feat) feat.append(box);
    else {
      this.endCollapse();
      this.card.clear();
      box.classList.remove("is-open");
    }
  }

  /** What the list's scroll position says: a fade while more is below, a section line that rows slid under
   *  (its hairline and the soft fade under it show only then), and Done titles at full strength once nothing
   *  runs or waits. */
  private sync(list: HTMLElement): void {
    list.classList.toggle("is-over", list.scrollHeight > list.clientHeight + 1 && list.scrollTop + list.clientHeight < list.scrollHeight - 2);
    list.classList.toggle("is-calm", this.state.rows.length === 0);
    for (const line of list.querySelectorAll<HTMLElement>(".pf-sec")) {
      const next = line.nextElementSibling;
      line.classList.toggle("is-stuck", !!next && next.getBoundingClientRect().top < line.getBoundingClientRect().bottom - 1);
    }
  }

  /** Writes the open lines and each shown chat's icon (or the +N that holds it) onto the drawn lines. */
  private mark(list: HTMLElement): void {
    for (const sec of list.querySelectorAll<HTMLElement>(".pf-sec")) sec.classList.toggle("is-tap", sec.dataset.sec === this.tapSec);
    const open = new Set(this.openKeys());
    for (const feat of list.querySelectorAll<HTMLElement>(".pf-feat")) {
      const key = feat.dataset.feat ?? "";
      const on = open.has(key);
      const row = on ? this.rowByKey(key) : null;
      const sel = row ? this.selOf(row).id : null;
      feat.classList.toggle("is-open", on);
      feat.querySelector(".pf-row")?.setAttribute("aria-expanded", String(on));
      let shown = false;
      for (const b of feat.querySelectorAll<HTMLElement>(".pf-ti")) {
        const is = on && b.dataset.chat === sel;
        shown ||= is;
        b.classList.toggle("is-sel", is);
        b.setAttribute("aria-pressed", String(is));
      }
      feat.querySelector(".pf-fold")?.classList.toggle("is-sel", on && !shown);
    }
    this.lights.paint();
  }

  private focusMark(list: HTMLElement): (() => void) | null {
    const el = document.activeElement as HTMLElement | null;
    if (!el || !list.contains(el) || !el.dataset.act) return null;
    const pick = `[data-act="${el.dataset.act}"]` + (["feat", "chat"] as const).map((k) => (el.dataset[k] ? `[data-${k}="${CSS.escape(el.dataset[k]!)}"]` : "")).join("");
    return () => list.querySelector<HTMLElement>(pick)?.focus({ preventScroll: true });
  }

  // ---- The box under a line (F) -------------------------------------------------------------

  private makeBox(): HTMLElement {
    const t = document.createElement("template");
    t.innerHTML = BOX;
    return t.content.firstElementChild as HTMLElement;
  }

  /** Opens the box under the open line, moves it to another line, or shuts it. */
  private drawBox(host: HTMLElement, list: HTMLElement): void {
    const row = this.openRow();
    if (!row) {
      this.closeBox(host);
      return;
    }
    const feat = list.querySelector<HTMLElement>(`.pf-feat[data-feat="${CSS.escape(row.key)}"]`);
    if (!feat) return;
    this.endCollapse();
    const el = (this.boxEl ??= this.makeBox());
    const inner = el.querySelector<HTMLElement>(".pf-card-in")!;
    host.classList.add("is-boxed");
    if (el.parentElement === feat) {
      el.classList.add("is-open");
      el.removeAttribute("inert");
      this.card.show(inner, this.selOf(row));
      return;
    }
    // Another line: the old box folds shut where it was (a copy of it, so its content stays) while this one opens.
    const from = el.parentElement;
    if (from && el.classList.contains("is-open") && !reducedMotion()) this.ghost(el, from);
    el.classList.remove("is-open");
    feat.append(el);
    el.removeAttribute("inert");
    this.card.show(inner, this.selOf(row));
    // The box starts shut in its new line; the reflow makes the class below a change, so it opens instead of appearing.
    void el.offsetHeight;
    el.classList.add("is-open");
    this.reveal(list, feat);
  }

  private ghost(el: HTMLElement, from: HTMLElement): void {
    const g = el.cloneNode(true) as HTMLElement;
    g.setAttribute("inert", "");
    g.setAttribute("aria-hidden", "true");
    g.classList.add("is-ghost");
    from.insertBefore(g, el);
    void g.offsetHeight;
    g.classList.remove("is-open");
    const gone = (): void => g.remove();
    g.addEventListener("transitionend", (e) => { if (e.target === g && e.propertyName === "grid-template-rows") gone(); });
    window.setTimeout(gone, COLLAPSE_MS);
  }

  private closeBox(host: HTMLElement): void {
    host.classList.remove("is-boxed");
    const el = this.boxEl;
    if (!el || !el.classList.contains("is-open")) return;
    this.card.letGo();
    el.classList.remove("is-open");
    el.setAttribute("inert", "");
    this.endCollapse();
    const finish = (): void => {
      this.endCollapse();
      this.card.clear();
      el.remove();
    };
    if (reducedMotion()) {
      finish();
      return;
    }
    const shut = (e: TransitionEvent): void => {
      if (e.target === el && e.propertyName === "grid-template-rows") finish();
    };
    const timer = window.setTimeout(finish, COLLAPSE_MS);
    el.addEventListener("transitionend", shut);
    this.closing = () => {
      clearTimeout(timer);
      el.removeEventListener("transitionend", shut);
    };
  }

  /** A line near the list's foot is scrolled up until its whole box shows, once the box has opened. */
  private reveal(list: HTMLElement, feat: HTMLElement): void {
    clearTimeout(this.revealTimer);
    this.revealTimer = window.setTimeout(() => {
      if (!feat.isConnected || !list.clientHeight) return;
      const need = feat.offsetTop + (this.rowOf(feat.dataset.feat ?? "")?.offsetHeight ?? 32) + BOX_H - LIST_BOX_H + 6;
      if (need > list.scrollTop) list.scrollTo?.({ top: need, behavior: reducedMotion() ? "auto" : "smooth" });
    }, REVEAL_MS);
  }

  private endCollapse(): void {
    this.closing?.();
    this.closing = null;
  }

  // ---- Clicks -------------------------------------------------------------------------------

  /** Handles a click on one of the card's `data-act`s; true when it was one of them. */
  act(name: string, t: HTMLElement): boolean {
    switch (name) {
      case "pf-feat":
        this.toggleLine(t.dataset.feat ?? "");
        return true;
      case "pf-sec": {
        // A finger has no hover: a tap on a section line shows its count sentence, a second tap hides it.
        const id = t.dataset.sec ?? null;
        this.tapSec = this.tapSec === id ? null : id;
        const list = this.host?.querySelector<HTMLElement>(".pf-list");
        if (list) this.mark(list);
        return true;
      }
      case "pf-wait":
        this.lights.tap(t.dataset.wait ?? null);
        return true;
      case "pf-chat": {
        const key = t.dataset.feat ?? "";
        this.pick.set(key, t.dataset.chat ?? "");
        this.openLine(key);
        return true;
      }
      case "pf-fold": {
        const key = t.dataset.feat ?? "";
        // The +N is its own list's toggle: a second click on it shuts the list.
        if (this.popup?.key === key) {
          this.popup.handle.close();
          return true;
        }
        this.popup?.handle.close();
        this.openLine(key);
        this.openChats(key, true);
        return true;
      }
      case "pf-history":
        this.deps.openHistory();
        return true;
      default:
        // A window's own buttons are handled by the window (its box can be in the sheet, outside the dashboard).
        if (t.closest(".pf-win-host")) return false;
        return this.card.act(name, t);
    }
  }

  /** The line's chat list, hung under its +N (the line's own row when the trail shows every chat). */
  private openChats(key: string, focus: boolean | string, scroll = -1): void {
    const row = this.rowByKey(key);
    const anchor = this.host?.querySelector<HTMLElement>(`.pf-fold[data-feat="${CSS.escape(key)}"]`) ?? this.rowOf(key);
    if (!row || !anchor) return;
    anchor.setAttribute("aria-expanded", "true");
    const rows = chatRowsHtml(row.chats, this.selOf(row).id);
    const handle = openRowsPopup({
      anchor,
      title: `${row.chats.length} ${row.chats.length === 1 ? "chat" : "chats"}`,
      heading: true,
      rows,
      focus,
      // A list redrawn under an open one is the same list: no enter animation, same scroll.
      still: scroll >= 0,
      scroll,
      pick: (id) => {
        this.pick.set(row.key, id);
        this.draw();
        (this.host?.querySelector<HTMLElement>(`.pf-fold[data-feat="${CSS.escape(key)}"]`) ?? this.rowOf(key))?.focus({ preventScroll: true });
      },
      onClose: () => {
        if (this.popup?.handle === handle) this.popup = null;
        anchor.setAttribute("aria-expanded", "false");
        if (anchor.isConnected && (!document.activeElement || document.activeElement === document.body)) anchor.focus({ preventScroll: true });
      },
    });
    this.popup = { handle, sig: rows, key };
  }

  /** A chat that changed its name, step or place while the list was open says so in it. */
  private reopenChats(): void {
    const p = this.popup;
    if (!p) return;
    const row = this.rowByKey(p.key);
    if (row && chatRowsHtml(row.chats, this.selOf(row).id) === p.sig) return;
    const held = document.activeElement?.closest<HTMLElement>(".pf-pop-row")?.dataset.key ?? false;
    const scroll = document.querySelector<HTMLElement>(".pf-pop:not(.is-out)")?.scrollTop ?? 0;
    p.handle.close();
    this.openChats(p.key, held, scroll);
  }
}
