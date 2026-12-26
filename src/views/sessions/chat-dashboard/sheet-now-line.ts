// The open sheet's status line (docs/architecture/chat-dashboard.md "Chat sheet"): the call's
// lit icon, the status text, the elapsed time and a red Stop square, at the foot of the sheet.
//
// It is the thinking bar's own `.session-thinking` node, kept by reference and moved here while
// the sheet is up: held messages, the quick-reply chips and Stop all find that node by selector
// inside the pane, so a copy would starve them. It goes back above the message box once the
// sheet has finished closing (the held list anchors to it while the sheet is shut).
// A resting chat shows its own "Idle since ..." line in the same row.

import { localTime } from "../../../shared/formatters";
import { onThinkingChange } from "../session-thinking-bar";
import { glyphOf, IDLE_ICON, setLight } from "./status-icon";

export interface SheetNowLineDeps {
  /** `.cs-now`, the sheet's foot. */
  host: HTMLElement;
  /** The thinking bar's node. */
  bar: HTMLElement;
  /** Puts the bar back above the message box. */
  sendHome: () => void;
  /** Runs `fn` once the sheet's exit has finished; returns a cancel. */
  whenShut: (fn: () => void) => () => void;
}

/** Text of the resting row. */
export function idleText(at: number | null): string {
  return at ? `Idle since ${localTime(new Date(at))}` : "Idle";
}

export class SheetNowLine {
  private readonly idle: HTMLElement;
  private readonly off: () => void;
  private idleAt: number | null = null;
  private cancelHome: (() => void) | null = null;
  private held = false;

  constructor(private readonly deps: SheetNowLineDeps) {
    this.idle = document.createElement("div");
    this.idle.className = "cs-idle";
    this.idle.innerHTML = `<i class="ph ${IDLE_ICON}"></i><span class="cs-idle-text"></span>`;
    deps.host.appendChild(this.idle);
    this.paintIdle();
    this.off = onThinkingChange(() => this.syncLight());
  }

  /** True while the bar sits in the sheet, so the dashboard's own placement leaves it alone. */
  get holding(): boolean {
    return this.held;
  }

  setIdleAt(at: number | null): void {
    if (at === this.idleAt) return;
    this.idleAt = at;
    this.paintIdle();
  }

  setOpen(open: boolean): void {
    this.cancelHome?.();
    this.cancelHome = null;
    if (open) {
      this.take();
    } else {
      this.cancelHome = this.deps.whenShut(() => {
        this.cancelHome = null;
        this.release();
      });
    }
  }

  private take(): void {
    const { bar, host } = this.deps;
    this.held = true;
    if (bar.parentElement !== host) host.appendChild(bar);
    // The sheet's Stop is the one named in the design; the shared markup says "Stop turn".
    bar.querySelector(".thinking-pause-btn")?.setAttribute("title", "Stop");
    this.syncLight();
  }

  /** Sends the bar home now (a close that has finished, a switch-off, a dispose). */
  release(): void {
    if (!this.held) return;
    this.held = false;
    this.deps.bar.querySelector(".thinking-pause-btn")?.setAttribute("title", "Stop turn");
    this.deps.sendHome();
  }

  /** The light is a second copy of the call's glyph, read from the font once the class is final. A miss (the
   *  font not applied yet) puts the light out rather than leave the last call's glyph over the new icon. */
  private syncLight(): void {
    const icon = this.deps.bar.querySelector<HTMLElement>(".thinking-icon");
    if (!icon || icon.hidden) return;
    setLight(icon, glyphOf(icon));
  }

  private paintIdle(): void {
    const t = this.idle.querySelector<HTMLElement>(".cs-idle-text")!;
    const text = idleText(this.idleAt);
    if (t.textContent !== text) t.textContent = text;
  }

  dispose(): void {
    this.off();
    this.cancelHome?.();
    this.cancelHome = null;
    this.release();
    this.idle.remove();
  }
}
