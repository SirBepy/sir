/**
 * Effort-level statusline chip + slider popover. Split out of
 * statusbar-popovers.ts (ai_todo 528) - pure move, no behavior change.
 */

import { escapeHtml } from "../../shared/escape-html";
import { EFFORTS } from "../../shared/effort-presets";
import { PopoverShell, wireCommitSlider } from "./statusbar-popover-shell";

export function effortSliderHtml(effort: string, efforts: readonly string[] = EFFORTS): string {
  const idx = Math.max(0, efforts.indexOf(effort));
  return `
    <input type="range" class="sb-effort-slider" aria-label="Effort" min="0" max="${efforts.length - 1}" step="1" value="${idx}">
    <div class="sb-effort-stops">
      ${efforts.map((e, i) => `<span class="sb-effort-stop${i === idx ? " active" : ""}">${escapeHtml(e)}</span>`).join("")}
    </div>
  `;
}

export interface EffortOpenCtx {
  effort: string;
  /** The ladder to offer: the account's own list for a Google chat, else the Claude one. */
  efforts?: readonly string[];
  sessionId: string | null;
  onEffortChange: ((effort: string) => void) | null;
  /** Persist + reflect the chosen effort, then close + re-render the chip. */
  onCommit: (effort: string) => void;
}

export class EffortPopover {
  private shell = new PopoverShell();

  get isOpen(): boolean { return this.shell.isOpen; }

  open(anchor: HTMLElement, ctx: EffortOpenCtx): void {
    this.shell.open(anchor, this.buildHtml(ctx.effort, ctx.efforts ?? EFFORTS), {
      className: "sb-effort-popover",
      wire: (el) => {
        wireCommitSlider(el, ".sb-effort-slider", ctx.efforts ?? EFFORTS, {
          onChange: ctx.onEffortChange,
          sessionId: ctx.sessionId,
          invokeCmd: "set_session_effort",
          paramName: "effort",
          onCommit: ctx.onCommit,
        });
      },
    });
  }

  close(): void { this.shell.close(); }

  reanchor(anchor: HTMLElement): void { this.shell.reanchor(anchor); }

  private buildHtml(effort: string, efforts: readonly string[]): string {
    return `
      <div class="sb-effort-popover-label">Effort</div>
      ${effortSliderHtml(effort, efforts)}
    `;
  }
}
