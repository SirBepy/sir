// The Backlog's two quiet notices: the archive toast (with its Undo) and the
// error line. Timers live here; what Undo hands back stays with the panel.

import { escapeHtml } from "../../../shared/escape-html";

/** How long the archive toast keeps its Undo. */
const UNDO_MS = 6000;
const ERROR_MS = 7000;

export class BacklogNotices {
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  private errorTimer: ReturnType<typeof setTimeout> | null = null;

  /** `onToastHidden` runs when the toast goes with its Undo forgotten. */
  constructor(
    private readonly toastEl: HTMLElement,
    private readonly errorEl: HTMLElement,
    private readonly onToastForgotten: () => void,
  ) {}

  showToast(id: string): void {
    this.hideToast(false);
    this.toastEl.innerHTML = `<i class="ph ph-check-circle"></i><span>Archived ${escapeHtml(id)}</span><button type="button" class="bl-toast-undo" data-bl-act="undo">Undo</button><button type="button" class="bl-toast-close" data-bl-act="toast-close" aria-label="Dismiss"><i class="ph ph-x" aria-hidden="true"></i></button>`;
    this.toastEl.hidden = false;
    this.toastTimer = setTimeout(() => this.hideToast(), UNDO_MS);
  }

  hideToast(forgetUndo = true): void {
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = null;
    this.toastEl.hidden = true;
    if (forgetUndo) this.onToastForgotten();
  }

  showError(msg: string): void {
    if (this.errorTimer) clearTimeout(this.errorTimer);
    this.errorEl.textContent = msg;
    this.errorEl.hidden = false;
    this.errorTimer = setTimeout(() => this.hideError(), ERROR_MS);
  }

  hideError(): void {
    if (this.errorTimer) clearTimeout(this.errorTimer);
    this.errorTimer = null;
    this.errorEl.hidden = true;
  }

  /** Stops both timers (the panel is going away). */
  dispose(): void {
    if (this.toastTimer) clearTimeout(this.toastTimer);
    if (this.errorTimer) clearTimeout(this.errorTimer);
  }
}
