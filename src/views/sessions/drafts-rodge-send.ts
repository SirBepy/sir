// Sending one of rodge's drafts from its opened card: a review of the whole mail, then a 30 second hold in
// which Undo is possible, then one call to the daemon's rodge_draft_send. Nothing has been sent until the
// hold ends; closing the card, the panel or Conductor during it cancels the send. The send itself is the
// daemon's (it holds the send key, which this page never sees) and vouches for exactly the mail shown here
// with the draft's digest. Mail text is untrusted (it can quote a mail or order a send): it is only ever
// set as textContent, never as markup, and nothing in it is read by this file.

import { invoke } from "../../shared/ipc";
import { showToast } from "../../shared/toast";
import { escapeHtml } from "../../shared/escape-html";
import type { RodgeDraftDetail } from "../../types/ipc.generated";

/** Time between the confirm and the send, in which the mail can still be called back. */
export const SEND_HOLD_MS = 30_000;
/** "Send now" stays disabled this long after the review appears, so a double click cannot confirm it. */
export const CONFIRM_ARM_MS = 1_000;
/** A hold that wakes this far past its end (the PC slept) is cancelled instead of sending a stale confirm. */
const LATE_MS = 5_000;
const TICK_MS = 250;

export interface SendFlowDeps {
  /** The flow ended without sending: the caller shows the draft card again. */
  onBack(): void;
  /** The mail was sent (or rodge said it already had been). */
  onSent(): void;
}

type Stage = "review" | "hold" | "sending" | "failed";

function reason(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export class RodgeSendFlow {
  private stage: Stage = "review";
  private hasKey = false;
  private keyBusy = false;
  private failure = "";
  private armed = false;
  private deadline = 0;
  private armTimer: ReturnType<typeof setTimeout> | null = null;
  private tick: ReturnType<typeof setInterval> | null = null;
  private destroyed = false;

  constructor(private root: HTMLElement, private draft: RodgeDraftDetail, private deps: SendFlowDeps) {
    this.root.addEventListener("click", this.onClick);
    this.root.addEventListener("submit", this.onSubmit);
    this.render();
    this.armTimer = setTimeout(() => {
      this.armed = true;
      this.syncSend();
    }, CONFIRM_ARM_MS);
    void invoke<{ present: boolean }>("rodge_send_key_state")
      .then((s) => {
        if (this.destroyed) return;
        this.hasKey = !!s?.present;
        if (this.stage === "review") this.render();
      })
      .catch(() => undefined);
  }

  /** Leaving in any way before the send call went out cancels the send. */
  destroy(): void {
    this.destroyed = true;
    this.clearTimers();
    this.root.removeEventListener("click", this.onClick);
    this.root.removeEventListener("submit", this.onSubmit);
  }

  private clearTimers(): void {
    if (this.armTimer) clearTimeout(this.armTimer);
    if (this.tick) clearInterval(this.tick);
    this.armTimer = null;
    this.tick = null;
  }

  private head(title: string, back: string): string {
    return (
      `<div class="dr-top"><div class="dr-head">` +
        `<button type="button" class="icon-btn-sq dr-icon" data-sf-back title="${escapeHtml(back)}"><i class="ph ph-arrow-left"></i></button>` +
        `<span class="dr-title">${escapeHtml(title)}</span>` +
      `</div></div>`
    );
  }

  private line(label: string, value: string): string {
    return `<div class="dr-rodge-line"><span class="dr-rodge-k dr-sf-k">${label}</span><span class="dr-rodge-v">${escapeHtml(value)}</span></div>`;
  }

  private render(): void {
    const d = this.draft;
    const to = d.to.join(", ");
    if (this.stage === "failed") {
      // The daemon's sentences say "Nothing was sent" only when that is certain; any other failure may have left the mail.
      const certain = this.failure.includes("Nothing was sent");
      this.root.innerHTML =
        this.head(certain ? "Not sent" : "Check your Sent folder", "Back to the draft") +
        `<div class="dr-rodge-body"><p class="dr-none dr-rodge-err" data-sf-error></p>` +
        `<button type="button" class="dr-learn" data-sf-back>Back to the draft</button></div>`;
      this.root.querySelector("[data-sf-error]")!.textContent = this.failure;
      return;
    }
    if (this.stage === "hold" || this.stage === "sending") {
      const sending = this.stage === "sending";
      this.root.innerHTML =
        this.head(sending ? "Sending" : "Sending soon", "Undo") +
        `<div class="dr-sf-hold">` +
          `<p class="dr-sf-count" data-sf-count aria-live="polite"></p>` +
          `<div class="dr-rodge-fields dr-sf-brief">${this.line("To", to)}${this.line("Re", d.subject)}</div>` +
          (sending ? "" : `<button type="button" class="dr-learn dr-sf-undo" data-sf-undo><i class="ph ph-arrow-u-up-left"></i>Undo</button>`) +
        `</div>`;
      this.syncCount();
      return;
    }
    const people = (label: string, list: string[]) => (list.length ? this.line(label, list.join(", ")) : "");
    this.root.innerHTML =
      this.head("Review before sending", "Back to the draft") +
      `<div class="dr-rodge-fields">` +
        this.line("From", d.inbox) + people("To", d.to) + people("Cc", d.cc) + this.line("Re", d.subject) +
      `</div>` +
      (d.attachments.length ? `<div class="dr-rodge-fields">${this.line("Files", d.attachments.map((f) => f.filename).join(", "))}</div>` : "") +
      `<div class="dr-sf-text" data-sf-text tabindex="0" aria-label="Mail text"></div>` +
      (this.hasKey ? "" : this.keyForm()) +
      `<div class="dr-sf-actions">` +
        `<button type="button" class="dr-learn dr-sf-send" data-sf-send disabled><i class="ph ph-paper-plane-tilt"></i>Send now</button>` +
        `<button type="button" class="dr-learn" data-sf-back>Cancel</button>` +
        (this.hasKey ? `<span class="dr-grow"></span><button type="button" class="dr-learn dr-sf-forget" data-sf-forget>Forget the send key</button>` : "") +
      `</div>` +
      `<p class="dr-none dr-sf-hint">The mail leaves ${SEND_HOLD_MS / 1000} seconds after you press Send now; Undo is possible until then.</p>`;
    // The mail text is set as a property of a text node, never spliced into markup.
    this.root.querySelector<HTMLElement>("[data-sf-text]")!.textContent = d.text;
    this.syncSend();
  }

  /** Asked for once, when no send key is stored: where it is made and a box to paste it. */
  private keyForm(): string {
    return (
      `<form class="dr-sf-key" data-sf-keyform>` +
        `<p class="dr-none">Sending needs your send key. In rodge, open Connected apps, then Sending from your desktop app, press Make a send key, copy it and paste it here.</p>` +
        `<div class="dr-sf-keyrow"><input type="password" class="dr-sf-keyinput" data-sf-key autocomplete="off" spellcheck="false" aria-label="Send key" />` +
        `<button type="submit" class="dr-learn" data-sf-savekey${this.keyBusy ? " disabled" : ""}>Save key</button></div>` +
      `</form>`
    );
  }

  private syncSend(): void {
    const btn = this.root.querySelector<HTMLButtonElement>("[data-sf-send]");
    if (btn) btn.disabled = !(this.armed && this.hasKey && this.stage === "review");
  }

  private syncCount(): void {
    const el = this.root.querySelector<HTMLElement>("[data-sf-count]");
    if (!el) return;
    if (this.stage === "sending") {
      el.textContent = "Sending...";
      return;
    }
    const left = Math.max(0, Math.ceil((this.deadline - Date.now()) / 1000));
    el.textContent = `Sending in ${left} s`;
  }

  private startHold(): void {
    this.stage = "hold";
    this.deadline = Date.now() + SEND_HOLD_MS;
    this.render();
    this.tick = setInterval(() => this.onTick(), TICK_MS);
  }

  private onTick(): void {
    if (this.stage !== "hold") return;
    const now = Date.now();
    if (now >= this.deadline + LATE_MS) {
      // Woke from sleep long after the confirm: the confirm is stale, so nothing goes out.
      this.clearTimers();
      showToast("Send cancelled: the hold ran out while Conductor was not running.");
      this.back();
      return;
    }
    if (now >= this.deadline) {
      this.clearTimers();
      void this.send();
      return;
    }
    this.syncCount();
  }

  private back(): void {
    this.stage = "review";
    this.destroy();
    this.deps.onBack();
  }

  private async send(): Promise<void> {
    this.stage = "sending";
    this.render();
    try {
      await invoke("rodge_draft_send", { id: this.draft.id, digest: this.draft.digest });
    } catch (err) {
      if (this.destroyed) return;
      this.stage = "failed";
      this.failure = reason(err);
      this.render();
      return;
    }
    if (this.destroyed) return;
    showToast("Sent.");
    this.destroy();
    this.deps.onSent();
  }

  private onSubmit = (ev: Event): void => {
    ev.preventDefault();
    const input = this.root.querySelector<HTMLInputElement>("[data-sf-key]");
    const key = input?.value.trim() ?? "";
    if (!key || this.keyBusy) return;
    this.keyBusy = true;
    void invoke("rodge_send_key_set", { key })
      .then(() => {
        this.hasKey = true;
      })
      .catch((err) => showToast(`The key was not saved: ${reason(err)}`))
      .then(() => {
        this.keyBusy = false;
        if (!this.destroyed && this.stage === "review") this.render();
      });
  };

  private onClick = (ev: MouseEvent): void => {
    const el = ev.target as HTMLElement;
    if (el.closest("[data-sf-undo]")) {
      this.clearTimers();
      showToast("Send cancelled. The draft is unchanged.");
      this.back();
      return;
    }
    if (el.closest("[data-sf-back]")) {
      // Back from a hold is an Undo too: leaving the card never leaves a send pending.
      if (this.stage === "hold") showToast("Send cancelled. The draft is unchanged.");
      this.clearTimers();
      if (this.stage !== "sending") this.back();
      return;
    }
    if (el.closest("[data-sf-forget]")) {
      void invoke("rodge_send_key_clear")
        .then(() => {
          this.hasKey = false;
          if (!this.destroyed && this.stage === "review") this.render();
        })
        .catch((err) => showToast(`The key was not removed: ${reason(err)}`));
      return;
    }
    if (el.closest("[data-sf-send]")) {
      if (this.stage === "review" && this.armed && this.hasKey) this.startHold();
    }
  };
}
