// The wiring between a "Started sub" row, the sheet's split and the sub pane (docs/architecture/
// chat-dashboard.md "Chat sheet"): a click on a row opens that sub beside the chat, another row
// switches it, the row of the open sub (or the X, or Escape) closes it, "Full sub" opens the sub the
// old way. A dashboard too narrow for the split opens the sub the old way at once.

import type { Instance } from "../../../types/ipc.generated";
import type { SubCardItem } from "../../../shared/chat/dashboard/subs-model";
import type { ChatSheet } from "./chat-sheet";
import { SubPane } from "./sub-pane";
import { SUB_ROW_OPEN, type SubRowOpenDetail, type SubRows } from "./sub-rows";

export interface SubSplitDeps {
  /** The dashboard root: a row's open event bubbles up to it. */
  host: HTMLElement;
  sheet: ChatSheet;
  rows: () => SubRows | null;
  mainId: () => string | null;
  instance: (id: string) => Instance | undefined;
  cwd: () => string | null;
  kindIcon: (sub: SubCardItem) => string;
  answer: (subId: string, cardId: string) => void;
  /** The old way: the whole window swaps to the sub (`subchatNavFor(pane).open`). */
  openSub: (subId: string) => void;
}

export class SubSplit {
  private readonly pane: SubPane;
  private subs: readonly SubCardItem[] = [];
  private disposed = false;

  private readonly onOpen = (e: Event): void => {
    const d = (e as CustomEvent<SubRowOpenDetail>).detail;
    const { sheet } = this.deps;
    if (this.disposed || !d || d.mainId !== this.deps.mainId() || !sheet.isOpen) return;
    const sub = this.subs.find((s) => s.id === d.subId);
    if (!sub) return;
    if (!sheet.canSplit()) {
      this.deps.rows()?.setSelected(null);
      sheet.close();
      this.deps.openSub(sub.id);
      return;
    }
    // The row of the sub that is open is its twin: a second click shuts the pane.
    if (sheet.isSplit && this.pane.subId === sub.id) {
      sheet.setSplit(false);
      return;
    }
    sheet.setSplit(true);
    this.pane.show(sub);
    this.deps.rows()?.setSelected(sub.id);
  };

  constructor(private readonly deps: SubSplitDeps) {
    this.pane = new SubPane({
      host: deps.sheet.subHost,
      instance: deps.instance,
      cwd: deps.cwd,
      kindIcon: deps.kindIcon,
      answer: deps.answer,
      close: () => deps.sheet.setSplit(false),
      // The sheet shuts first, then the window swaps to the sub with its back arrow.
      openFull: (subId) => {
        deps.sheet.close();
        deps.openSub(subId);
      },
    });
    deps.host.addEventListener(SUB_ROW_OPEN, this.onOpen);
  }

  get panel(): SubPane {
    return this.pane;
  }

  /** The sheet's split changed (opened by a row, shut by the X, Escape, the sheet closing or the dashboard). */
  onSplit(open: boolean): void {
    if (this.disposed || open) return;
    this.pane.hide();
    this.deps.rows()?.setSelected(null);
  }

  /** The sub list moved: the pane's header and status line follow it. */
  sync(subs: readonly SubCardItem[]): void {
    this.subs = subs;
    // A sub that left the list (merged, dropped) has no row to close it from: the pane goes with it.
    const open = this.pane.subId;
    if (open && this.deps.sheet.isSplit && !subs.some((s) => s.id === open)) {
      this.deps.sheet.setSplit(false);
      return;
    }
    this.pane.sync(subs);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.deps.host.removeEventListener(SUB_ROW_OPEN, this.onOpen);
    this.pane.dispose();
  }
}
