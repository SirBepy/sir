// The Feed list's nodes: building a row, patching new markup into the same node, and the exit an item plays where it
// stands before it leaves the DOM (how it moves is feed-motion.ts). FeedCard decides which items exist; this only touches nodes.

import { syncSteps } from "./feed-checklist";
import { keepFaces, syncSideFace } from "./feed-face";
import { exitItem, reviveItem } from "./feed-motion";

/** What the nodes need from the card that owns the list. */
export interface NodesHost {
  list(): HTMLElement | null;
  /** An item started to leave: its cached markup and its detail ref go. */
  released(key: string): void;
}

export function buildNode(html: string): HTMLElement {
  const t = document.createElement("template");
  t.innerHTML = html;
  return t.content.firstElementChild as HTMLElement;
}

/** The first draw after the wait: a CSS entrance, staggered. */
export function introduce(el: HTMLElement, i: number): void {
  el.classList.add("is-new");
  el.style.setProperty("--fd-i", String(i));
  const done = (e: Event): void => {
    if (e.target !== el) return;
    el.classList.remove("is-new");
    el.removeEventListener("animationend", done);
  };
  // The class goes once it ran: left on, the entrance would play again whenever the node moved.
  el.addEventListener("animationend", done);
}

export class FeedNodes {
  /** The pending removal of each leaving item (a revived one cancels it), and when its exit starts. */
  private readonly exits = new WeakMap<HTMLElement, { timer: number; delay: number }>();

  constructor(private readonly host: NodesHost) {}

  /** New markup into the same nodes: a row keeps its identity, its focus and its running transitions. */
  patch(el: HTMLElement, html: string): void {
    const row = el.querySelector<HTMLElement>(":scope > .fd-row");
    const fresh = buildNode(html);
    const next = fresh.querySelector<HTMLElement>(":scope > .fd-row");
    if (!row || !next) return;
    // A project's face keeps its node (and its loaded icon) while it stands for the same project.
    const faces = Array.from(row.querySelectorAll<HTMLElement>(":scope > .fd-top > .fd-face[data-face]"));
    syncSideFace(el, fresh);
    // The swipe tray behind the row follows the card (a card still being checked has no Dismiss).
    const tray = el.querySelector<HTMLElement>(":scope > .fd-tray");
    const nextTray = fresh.querySelector<HTMLElement>(":scope > .fd-tray");
    if (tray && nextTray && tray.innerHTML !== nextTray.innerHTML) tray.innerHTML = nextTray.innerHTML;
    const ringed = row.classList.contains("is-ringed");
    for (const a of Array.from(row.attributes)) if (!next.hasAttribute(a.name)) row.removeAttribute(a.name);
    for (const a of Array.from(next.attributes)) row.setAttribute(a.name, a.value);
    row.classList.toggle("is-ringed", ringed);
    // An opened draft's editor (or rodge draft's, with its send in a hold) stays the same node (its caret and typed text are in it): what is around it is replaced.
    // A tiny yes/no's reply box is kept the same way, so a re-draw does not eat what Joe is typing.
    const editor = row.querySelector<HTMLElement>(":scope > .fd-dr-ed, :scope > .fd-dr-rodge, :scope > .fd-yn");
    const nextEditor = next.querySelector<HTMLElement>(":scope > .fd-dr-ed, :scope > .fd-dr-rodge, :scope > .fd-yn");
    const steps = row.querySelector<HTMLElement>(":scope > .fd-steps");
    const nextSteps = next.querySelector<HTMLElement>(":scope > .fd-steps");
    if (editor && nextEditor) {
      const around = Array.from(next.childNodes);
      const at = around.indexOf(nextEditor);
      for (const c of Array.from(row.childNodes)) if (c !== editor) c.remove();
      row.prepend(...around.slice(0, at));
      row.append(...around.slice(at + 1));
    } else if (steps && nextSteps) {
      // The drawn checklist keeps its nodes, so a tick runs its transition; only what is around it is replaced.
      syncSteps(steps, nextSteps);
      const around = Array.from(next.childNodes);
      const at = around.indexOf(nextSteps);
      for (const c of Array.from(row.childNodes)) if (c !== steps) c.remove();
      row.prepend(...around.slice(0, at));
      row.append(...around.slice(at + 1));
    } else row.replaceChildren(...Array.from(next.childNodes));
    keepFaces(row, faces);
  }

  /** The drawn item for a key, not one already on its way out. A key is an id, so it is compared, never put in a selector. */
  item(key: string): HTMLElement | null {
    const kids = Array.from(this.host.list()?.children ?? []) as HTMLElement[];
    return kids.find((el) => el.dataset.fdItem === key && !el.classList.contains("is-leaving")) ?? null;
  }

  leavingItem(key: string): HTMLElement | null {
    const kids = Array.from(this.host.list()?.children ?? []) as HTMLElement[];
    return kids.find((el) => el.dataset.fdItem === key && el.classList.contains("is-leaving")) ?? null;
  }

  /** The exit: the item plays it where it stands, then leaves the DOM. */
  leave(el: HTMLElement | null, how: "swipe" | "swipe-left" | "fade", delay: number): void {
    if (!el || el.classList.contains("is-leaving")) return;
    el.classList.add("is-leaving");
    const key = el.dataset.fdItem;
    if (key) this.host.released(key);
    const ms = exitItem(el, how, delay);
    this.exits.set(el, { delay, timer: window.setTimeout(() => el.remove(), ms + 30) });
  }

  revive(el: HTMLElement): void {
    const exit = this.exits.get(el);
    if (exit) window.clearTimeout(exit.timer);
    this.exits.delete(el);
    reviveItem(el);
  }

  /** The items from a day header to the next one (null: the whole list). */
  rowsUnder(header: Element | null): HTMLElement[] {
    const out: HTMLElement[] = [];
    let el = (header ? header.nextElementSibling : this.host.list()?.firstElementChild) as HTMLElement | null;
    while (el && !(header && el.dataset.fdItem?.startsWith("day:"))) {
      out.push(el);
      el = el.nextElementSibling as HTMLElement | null;
    }
    return out;
  }

  /** When the last of the leaving rows under a day header starts to go. */
  delayUnder(header: Element | null): number {
    return Math.max(0, ...this.rowsUnder(header).map((el) => (el.classList.contains("is-leaving") ? this.exits.get(el)?.delay ?? 0 : 0)));
  }
}
