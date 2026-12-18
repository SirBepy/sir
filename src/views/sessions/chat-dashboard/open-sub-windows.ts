// E: a Plan card line opens its sub in a movable window (a desktop) or in the one bottom sheet (a phone), both
// from the float-window component. One line is one window, whichever of its chats it shows; the box in it is a
// header-less ChatCard (the window's tabs are the card's five views) and has one height in every state. The pictures
// are docs/design/open-sub-under-row/E-*.png.

import { createFloatWindows, type FloatContent, type FloatWindows } from "../../../shared/float-window/float-window";
import type { Point } from "../../../shared/float-window/float-logic";
import { CHAT_KIND_INFO } from "../../../shared/chat/chat-kinds";
import type { FeatureChat, FeatureRow } from "../../../shared/chat/dashboard/features-model";
import { ChatCard, type ChatCardDeps } from "./chat-card";
import { VIEWS, VIEW_INFO, type CardView } from "./chat-card-html";

export interface OpenSubHost {
  deps: ChatCardDeps;
  /** Draws a box's previews (the sheet lives outside the dashboard, so the dashboard's own mount cannot reach it). */
  mount?(root: HTMLElement): void;
  /** The dashboard's overlay the windows live in; null draws the phone's one sheet instead. */
  stage: HTMLElement | null;
  rowOf(key: string): FeatureRow | null;
  selOf(row: FeatureRow): FeatureChat;
  /** Where a window sits under the line `key`, from the stage's padding box; null when the line is out of sight. */
  anchorOf(key: string): Point | null;
  onChange(keys: string[], front: string | null): void;
  focusBack(key: string): void;
}

interface Entry {
  holder: HTMLElement;
  card: ChatCard;
  /** What the bar and tabs were drawn from: a change redraws them (the box patches itself). */
  sig: string;
}

/** The box a window or the sheet holds: the card's body and its foot, which flex to the frame's one height. */
const HOLDER = `<div class="pf-win"><div class="pf-box"><div class="pf-in"></div></div><div class="pf-foot" hidden></div></div>`;

/** Longer than the window's fade out (float-window.css `fw-out`), so a closing window keeps its content to the end. */
const KEEP_MS = 260;

export class OpenSubWindows {
  private readonly fw: FloatWindows;
  private readonly entries = new Map<string, Entry>();
  /** Set while `describe` or `update` draws a card: its `onDrawn` must not redraw the frame that is drawing it. */
  private busy = false;
  private readonly timers = new Set<number>();

  constructor(private readonly host: OpenSubHost) {
    this.fw = createFloatWindows({
      mode: host.stage ? "windows" : "sheet",
      stage: host.stage ?? undefined,
      describe: (key, tab) => this.describe(key, tab),
      anchorOf: (key) => host.anchorOf(key),
      onChange: (keys, front) => {
        this.sweep(keys);
        host.onChange(keys, front);
      },
      focusBack: (key) => host.focusBack(key),
    });
  }

  /** A click on a line: its window opens, or closes when it is open (the same line again). */
  toggle(key: string): void {
    this.fw.open(key);
  }

  /** The line's window opens when it is not open; an open one stays (a click on one of its chat icons). */
  show(key: string): void {
    if (!this.fw.isOpen(key)) this.fw.open(key);
  }

  /** A link from inside a window ("Starts after X"): the line's own window opens at the next free spot, or comes to
   *  the front when it is open, and the window it was clicked in stays where it is. */
  jump(key: string): void {
    this.fw.open(key, { jump: true });
  }

  close(key: string): void {
    this.fw.close(key);
  }

  closeAll(): void {
    this.fw.closeAll();
  }

  isOpen(key: string): boolean {
    return this.fw.isOpen(key);
  }

  keys(): string[] {
    return this.fw.keys();
  }

  /** Puts the windows still under their line back under it (a scroll or a resize moved the lines). */
  reposition(): void {
    this.fw.reposition();
  }

  /** The chat whose message box holds text or the cursor in the line's window. */
  writingTo(key: string): string | null {
    return this.entries.get(key)?.card.writingTo() ?? null;
  }

  elementOf(key: string): HTMLElement | null {
    return this.fw.elementOf(key);
  }

  /** The plan changed: every open window shows its line's chat as it is now, and one whose line is gone closes. */
  update(): void {
    for (const key of this.fw.keys()) {
      const row = this.host.rowOf(key);
      if (!row) {
        this.fw.close(key);
        continue;
      }
      const e = this.entries.get(key);
      if (!e) continue;
      const chat = this.host.selOf(row);
      if (this.sigOf(chat, e.card) !== e.sig) this.fw.refresh(key);
      else this.drawn(() => e.card.show(e.holder, chat));
    }
  }

  destroy(): void {
    this.fw.destroy();
    for (const id of this.timers) clearTimeout(id);
    this.timers.clear();
    for (const e of this.entries.values()) e.card.dispose();
    this.entries.clear();
  }

  // ---- What a window shows ------------------------------------------------------------------

  private describe(key: string, tab: string | null): FloatContent {
    const e = this.entry(key);
    const row = this.host.rowOf(key);
    if (!row) return { title: key, icon: "chat-text", body: e.holder };
    const chat = this.host.selOf(row);
    this.drawn(() => {
      e.card.show(e.holder, chat);
      if (tab && tab !== e.card.currentView && (VIEWS as readonly string[]).includes(tab)) e.card.pickView(tab as CardView);
    });
    e.sig = this.sigOf(chat, e.card);
    return {
      title: chat.name,
      icon: CHAT_KIND_INFO[chat.kind].icon,
      state: chat.state,
      tabs: VIEWS.map((v) => ({ id: v, label: VIEW_INFO[v].name, icon: VIEW_INFO[v].icon.replace(/^ph-/, ""), dim: e.card.viewCount(v) === 0 })),
      tab: e.card.currentView,
      body: e.holder,
    };
  }

  private drawn(fn: () => void): void {
    const was = this.busy;
    this.busy = true;
    try {
      fn();
    } finally {
      this.busy = was;
    }
  }

  /** The words and marks on the frame: the title, its colour and which tabs are quiet. */
  private sigOf(chat: FeatureChat, card: ChatCard): string {
    return [chat.id, chat.name, chat.state, chat.kind, card.currentView, ...VIEWS.map((v) => (card.viewCount(v) === 0 ? 0 : 1))].join("|");
  }

  private entry(key: string): Entry {
    const have = this.entries.get(key);
    if (have) return have;
    const holder = document.createElement("div");
    holder.className = "pf-win-host";
    holder.innerHTML = HOLDER;
    const mount = this.host.mount;
    const deps: ChatCardDeps = mount ? { ...this.host.deps, drawn: () => mount(holder) } : this.host.deps;
    const e: Entry = {
      holder,
      sig: "",
      card: new ChatCard(deps, {
        header: false,
        onDrawn: () => {
          if (this.busy || !this.fw.isOpen(key)) return;
          const row = this.host.rowOf(key);
          if (row && this.sigOf(this.host.selOf(row), e.card) !== e.sig) this.fw.refresh(key);
        },
      }),
    };
    // The sheet lives outside the dashboard, so its clicks cannot ride the dashboard's own delegation.
    holder.addEventListener("click", (ev) => {
      const t = (ev.target as Element).closest<HTMLElement>("[data-act]");
      if (t && holder.contains(t)) e.card.act(t.dataset.act ?? "", t);
    });
    this.entries.set(key, e);
    return e;
  }

  /** A window that closed keeps its box for the length of its fade, then lets it go. */
  private sweep(open: string[]): void {
    for (const key of [...this.entries.keys()]) {
      if (open.includes(key)) continue;
      const id = window.setTimeout(() => {
        this.timers.delete(id);
        const e = this.entries.get(key);
        if (!e || this.fw.isOpen(key)) return;
        e.card.dispose();
        this.entries.delete(key);
      }, KEEP_MS);
      this.timers.add(id);
    }
  }
}
