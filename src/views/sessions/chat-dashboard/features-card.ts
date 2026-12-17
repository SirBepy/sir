// The merged Plan card on a main chat: one ordered list (Running, Queued, Done by day), one line per
// feature with a trail of one kind icon per chat, and the chat card joined under them (chat-card.ts).
// Owns the DOM inside the Plan card's `.pf-host` (the dashboard carries it across a redraw of the card), so a
// plan redraw never shuts the open line or loses a half-written reply.

import type { AnchoredPopoverHandle } from "../../../shared/chat/anchored-popover";
import { tierLabel } from "../../../shared/model-name";
import { activeChatOf, trailSlots, type FeatureChat, type FeatureRow, type FeaturesState } from "../../../shared/chat/dashboard/features-model";
import type { SubHoverResolver } from "./sub-hover";
import { ChatCard, type ChatCardDeps } from "./chat-card";
import { reducedMotion } from "./chat-card-track";
import { DONE_SHOWN, fillShortAgo, listHtml } from "./features-html";
import { closeLineMenu, lineContextMenu } from "./features-menu";
import { chatRowsHtml, openRowsPopup } from "./features-popup";
import { WaitLights } from "./features-waits";
import "./features-card.css";

/** Longer than the card's collapse (features-card.css), for a collapse whose end is never reported. */
const COLLAPSE_MS = 400;

const CARD = `<div class="pf-list"></div><div class="pf-card"><div class="pf-card-clip"><div class="pf-card-in"><div class="pf-hd"></div><div class="pf-box"><div class="pf-in"></div></div><div class="pf-foot" hidden></div></div></div></div>`;

export interface FeaturesDeps extends ChatCardDeps {
  /** "Full history": every day's finished lines, searchable. */
  openHistory(): void;
}

export class FeaturesCard {
  private host: HTMLElement | null = null;
  private state: FeaturesState = { rows: [] };
  /** The open line's key. In memory only: one click to get back after a reload. */
  private open: string | null = null;
  /** The chat Joe picked on each line; without a pick the line shows the one that needs him or works. */
  private readonly pick = new Map<string, string>();
  /** The section line whose count a tap shows (a phone has no hover). In memory only. */
  private tapSec: string | null = null;
  private html = { list: "" };
  private readonly card: ChatCard;
  private readonly lights = new WaitLights(() => this.listed());
  /** Icon slots a many-chat trail has at the list's width (`trailSlots`). */
  private slots = trailSlots(0);
  private ro: ResizeObserver | null = null;
  /** The open line's chat list, redrawn against the new button after a redraw under it. */
  private popup: { handle: AnchoredPopoverHandle; sig: string } | null = null;
  /** Ends a collapse under way: the card keeps its content until it has shut. */
  private closing: (() => void) | null = null;
  private disposed = false;

  constructor(private readonly deps: FeaturesDeps) {
    this.card = new ChatCard(deps);
  }

  /** Draws into the Plan card `section`. */
  update(section: HTMLElement, state: FeaturesState): void {
    const host = section.querySelector<HTMLElement>(".pf-host");
    if (!host) return;
    if (this.host !== host) {
      // The Plan card was rebuilt around new hosts: the old DOM went with them.
      this.html = { list: "" };
      this.card.clear();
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
      // A card resized across a width bucket re-fits every trail.
      this.ro?.disconnect();
      const list = host.querySelector<HTMLElement>(".pf-list")!;
      this.lights.attach(list);
      // The fade and the sticky lines' hairlines follow the scroll; the offset is read from the node itself.
      list.addEventListener("scroll", () => this.sync(list), { passive: true });
      this.ro = typeof ResizeObserver === "function" ? new ResizeObserver(() => { if (trailSlots(list.clientWidth) !== this.slots) this.draw(); else this.sync(list); }) : null;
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
    this.card.clear();
    this.host = null;
    this.state = { rows: [] };
    this.html = { list: "" };
    // The open line is kept: a card hidden while a new sub's brief is read comes back as Joe left it.
  }

  dispose(): void {
    this.disposed = true;
    this.detach();
    this.card.dispose();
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

  private openRow(): FeatureRow | null {
    return this.open === null ? null : this.listed().find((r) => r.key === this.open) ?? null;
  }

  private selOf = (row: FeatureRow): FeatureChat => {
    const id = this.pick.get(row.key);
    const picked = row.chats.find((c) => c.id === id);
    if (picked) return picked;
    // The chat Joe is writing to stays shown when another chat of the line starts asking: switching
    // would drop the message box and its text under his hands. An untouched box or a finished chat
    // never holds the card, so a chat that needs him still takes over.
    const writing = this.open === row.key ? this.card.writingTo() : null;
    return row.chats.find((c) => c.id === writing && c.state !== "queued" && c.state !== "done") ?? activeChatOf(row);
  };

  // ---- Drawing ------------------------------------------------------------------------------

  private draw(measured = false): void {
    const { host } = this;
    if (!host || this.disposed) return;
    const list = host.querySelector<HTMLElement>(".pf-list")!;
    if (this.open !== null && !this.openRow()) this.open = null;

    this.slots = trailSlots(list.clientWidth);
    // Drawn shut: which line is open is marked on the nodes afterwards (`mark`), so opening one
    // transitions instead of replacing the line under the pointer.
    const listNow = listHtml(this.state, { open: null, selOf: this.selOf, slots: this.slots });
    if (listNow !== this.html.list) {
      const scroll = list.scrollTop;
      const held = this.focusMark(list);
      list.innerHTML = listNow;
      this.html.list = listNow;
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
    this.drawCard(host);
    this.reopenChats();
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

  /** Writes the open line and the shown chat's icon (or the +N that holds it) onto the drawn lines. */
  private mark(list: HTMLElement): void {
    for (const sec of list.querySelectorAll<HTMLElement>(".pf-sec")) sec.classList.toggle("is-tap", sec.dataset.sec === this.tapSec);
    const open = this.openRow();
    const sel = open ? this.selOf(open).id : null;
    for (const feat of list.querySelectorAll<HTMLElement>(".pf-feat")) {
      const on = open !== null && feat.dataset.feat === open.key;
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

  /** Opens the joined chat card on the open line's chat, or shuts it. */
  private drawCard(host: HTMLElement): void {
    const card = host.querySelector<HTMLElement>(".pf-card")!;
    const inner = card.querySelector<HTMLElement>(".pf-card-in")!;
    const row = this.openRow();
    if (row) {
      this.endCollapse();
      card.classList.add("is-open");
      card.removeAttribute("inert");
      this.card.show(inner, this.selOf(row));
      return;
    }
    if (!card.classList.contains("is-open")) return;
    this.card.letGo();
    card.classList.remove("is-open");
    card.setAttribute("inert", "");
    this.endCollapse();
    if (reducedMotion()) {
      this.card.clear();
      return;
    }
    const shut = (e?: TransitionEvent): void => {
      if (e && (e.target !== card || e.propertyName !== "grid-template-rows")) return;
      this.endCollapse();
      this.card.clear();
    };
    const timer = setTimeout(() => shut(), COLLAPSE_MS);
    card.addEventListener("transitionend", shut);
    this.closing = () => {
      clearTimeout(timer);
      card.removeEventListener("transitionend", shut);
    };
  }

  private endCollapse(): void {
    this.closing?.();
    this.closing = null;
  }

  // ---- Clicks -------------------------------------------------------------------------------

  /** Handles a click on one of the card's `data-act`s; true when it was one of them. */
  act(name: string, t: HTMLElement): boolean {
    switch (name) {
      case "pf-feat": {
        const key = t.dataset.feat ?? "";
        this.open = this.open === key ? null : key;
        this.draw();
        return true;
      }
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
      case "pf-chat":
        this.pick.set(t.dataset.feat ?? "", t.dataset.chat ?? "");
        this.open = t.dataset.feat ?? null;
        this.draw();
        return true;
      case "pf-fold":
        this.popup?.handle.close();
        this.open = t.dataset.feat ?? null;
        this.draw();
        this.openChats(true);
        return true;
      case "pf-dd-chat":
        if (this.popup) this.popup.handle.close();
        else this.openChats(true);
        return true;
      case "pf-history":
        this.deps.openHistory();
        return true;
      default:
        return this.card.act(name, t);
    }
  }

  private openChats(focus: boolean | string, scroll = -1): void {
    const row = this.openRow();
    const anchor = this.host?.querySelector<HTMLElement>(".pf-dd-chat");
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
        this.host?.querySelector<HTMLElement>(".pf-dd-chat")?.focus({ preventScroll: true });
      },
      onClose: () => {
        if (this.popup?.handle === handle) this.popup = null;
        anchor.setAttribute("aria-expanded", "false");
        if (anchor.isConnected && (!document.activeElement || document.activeElement === document.body)) anchor.focus({ preventScroll: true });
      },
    });
    this.popup = { handle, sig: rows };
  }

  /** A chat that changed its name, step or place while the list was open says so in it. */
  private reopenChats(): void {
    const p = this.popup;
    if (!p) return;
    const row = this.openRow();
    if (row && chatRowsHtml(row.chats, this.selOf(row).id) === p.sig) return;
    const held = document.activeElement?.closest<HTMLElement>(".pf-pop-row")?.dataset.key ?? false;
    const scroll = document.querySelector<HTMLElement>(".pf-pop:not(.is-out)")?.scrollTop ?? 0;
    p.handle.close();
    this.openChats(held, scroll);
  }
}
