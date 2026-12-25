// One of rodge's drafts, opened in its Feed card (feed-rodge-draft.ts mounts this): its recipients, subject and text are fetched live
// from Gmail Drafts through rodge when the row is opened and live only in this
// card's DOM while it is open; nothing is stored. The text is untrusted (it can
// quote a mail), so it is only ever set as textContent or a textarea value, never
// as HTML in this page. The card opens on the mail as it will look (mail-text-preview.ts, built
// from DOM nodes; or, when rodge hands over Gmail's HTML body, mail-html-preview.ts's sanitized sandboxed iframe)
// and Edit swaps in the textarea. An edit is written back through rodge's update_draft on Save, Ctrl+S or
// Back. Send opens the review step in drafts-rodge-send.ts (whole mail, then a
// hold with Undo); the daemon makes the call, this card never holds the send key.

import { invoke } from "../../shared/ipc";
import { showToast } from "../../shared/toast";
import { escapeHtml } from "../../shared/escape-html";
import { fillMailPreview } from "../../shared/chat/mail-text-preview";
import { fillMailHtmlPreview } from "../../shared/chat/mail-html-preview";
import { RodgeSendFlow } from "./drafts-rodge-send";
import type { RodgeDraftDetail, RodgeDraftPointer } from "../../types/ipc.generated";

export interface RodgeEditorDeps {
  onBack(): void;
  onChanged(): void;
}

function reason(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export class RodgeDraftEditor {
  private draft: RodgeDraftDetail | null = null;
  private error: string | null = null;
  private saving: Promise<boolean> | null = null;
  private destroyed = false;
  private base = "";
  /** The review and hold of a Send; while it runs it owns the card's DOM. */
  private flow: RodgeSendFlow | null = null;
  /** A Back whose save failed keeps the card; the next Back, with nothing typed in between, leaves it. */
  private discardNext = false;
  /** The words were given up with a second Back: save() writes nothing from here on. */
  private discarded = false;
  /** The text box is showing; false is the preview, where a draft opens. Kept across a re-render after a save. */
  private editing = false;
  /** To and Cc fold into one quiet line until it is pressed, as a mail client does. */
  private recipsOpen = false;

  constructor(private root: HTMLElement, private pointer: RodgeDraftPointer, private deps: RodgeEditorDeps) {
    this.root.addEventListener("click", this.onClick);
    this.root.addEventListener("input", this.onInput);
    this.root.addEventListener("keydown", this.onKeydown);
    this.root.addEventListener("focusout", this.onFocusOut);
    this.render();
    void this.load();
  }

  destroy(): void {
    this.destroyed = true;
    // A card closed during the hold cancels the send.
    this.flow?.destroy();
    this.flow = null;
    this.root.removeEventListener("click", this.onClick);
    this.root.removeEventListener("input", this.onInput);
    this.root.removeEventListener("keydown", this.onKeydown);
    this.root.removeEventListener("focusout", this.onFocusOut);
  }

  private async load(): Promise<void> {
    try {
      const d = await invoke<RodgeDraftDetail>("rodge_draft_read", { id: this.pointer.id });
      if (this.destroyed) return;
      this.draft = d;
      this.error = null;
    } catch (err) {
      if (this.destroyed) return;
      this.error = reason(err);
    }
    this.render();
  }

  private textEl(): HTMLTextAreaElement | null {
    return this.root.querySelector<HTMLTextAreaElement>(".dr-rodge-text");
  }

  /** Words typed that rodge does not hold yet: the card hosting this editor must not close on them. */
  isDirty(): boolean {
    return this.dirty();
  }

  private dirty(): boolean {
    const t = this.textEl();
    return !!t && !!this.draft && t.value !== this.base;
  }

  private render(): void {
    if (this.flow) return;
    const d = this.draft;
    const title = d?.subject || this.pointer.subject || (this.pointer.kind === "new" ? "New mail" : "Reply");
    const head =
      `<div class="dr-top"><div class="dr-head">` +
        `<button type="button" class="icon-btn-sq dr-icon" data-back title="Close" aria-label="Close"><i class="ph ph-arrow-left"></i></button>` +
        `<span class="dr-title">${escapeHtml(title)}</span>` +
      `</div></div>`;
    if (!d) {
      const body = this.error
        ? `<p class="dr-none dr-rodge-err">${escapeHtml(this.error)}</p><button type="button" class="dr-learn" data-retry>Try again</button>`
        : `<p class="dr-none">Reading from Gmail...</p>`;
      this.root.innerHTML = head + `<div class="dr-rodge-body">${body}</div>`;
      return;
    }
    // A read-only draft has nothing to edit, so it is only ever previewed.
    const editing = this.editing && !d.lossy;
    // From is always known (the inbox the mail leaves from), so the line is always there.
    const recips = `<button type="button" class="dr-rodge-recips" data-dr-recips aria-expanded="${this.recipsOpen}">${this.recipsInner(d)}</button>`;
    this.root.innerHTML =
      head +
      `<div class="dr-meta">` +
        `<span class="dr-ver-only">${d.kind === "reply" ? "Reply" : "New mail"}</span>` +
      `</div>` +
      recips +
      (d.lossy
        ? `<p class="dr-none dr-rodge-note">This draft has formatting only Gmail can keep, so it is read-only here.</p>`
        : "") +
      // Pressing the mail edits it; a read-only draft is only ever looked at, so it is no button.
      `<div class="dr-rodge-preview${d.lossy ? "" : " is-editable"}" data-preview${d.lossy ? ` aria-label="The mail as it will look"` : ` role="button" tabindex="0" aria-label="The mail as it will look. Press to edit."`}${editing ? " hidden" : ""}></div>` +
      `<textarea class="dr-rodge-text" spellcheck="true" aria-label="Draft text"${d.lossy ? " readonly" : ""}${editing ? "" : " hidden"}></textarea>` +
      // The foot, where a mail's Send sits: the files ride along on the left (whichever mode shows; only their names,
      // as text), the buttons stay bottom right, and the chips wrap before they could push a button off the row.
      `<div class="dr-rodge-foot">` +
        (d.attachments.length
          ? `<div class="dr-rodge-files" aria-label="Attachments">${d.attachments
            .map((f) => `<span class="dr-rodge-file"><i class="ph ph-paperclip" aria-hidden="true"></i><span>${escapeHtml(f.filename)}</span></span>`)
            .join("")}</div>`
          : "") +
        `<span class="dr-rodge-acts">` +
          `<button type="button" class="fd-dr-btn" data-save disabled${editing ? "" : " hidden"}><i class="ph ph-floppy-disk"></i>Save</button>` +
          `<button type="button" class="fd-dr-btn" data-send${d.lossy ? ' disabled title="This draft has formatting only rodge can send"' : ""}><i class="ph ph-paper-plane-tilt"></i>Send</button>` +
        `</span>` +
      `</div>`;
    // The value is set as a property, never spliced into markup: the text is untrusted.
    const box = this.textEl()!;
    box.value = d.text;
    // The box's own reading of the text (it folds CRLF to LF) is the baseline, so an untouched draft is never dirty.
    this.base = box.value;
    this.drawPreview();
  }

  /** The one header line: closed it is the sender and the first recipient with a count, open it is the whole From,
   *  To and Cc lines in its place, so no address is ever drawn twice. */
  private recipsInner(d: RodgeDraftDetail): string {
    const caret = `<i class="ph ph-caret-${this.recipsOpen ? "up" : "down"}" aria-hidden="true"></i>`;
    if (this.recipsOpen) {
      const line = (label: string, list: string[]) =>
        list.length ? `<span class="dr-rodge-line"><span class="dr-rodge-k">${label}</span><span class="dr-rodge-v">${escapeHtml(list.join(", "))}</span></span>` : "";
      return `<span class="dr-rodge-recips-lines dr-rodge-quiet">${line("From", [d.inbox])}${line("To", d.to)}${line("Cc", d.cc)}</span>${caret}`;
    }
    const first = d.to[0] ?? d.cc[0] ?? "";
    // No count: the arrow says there is more to open.
    const who = first ? ` <span class="dr-rodge-k">${d.to.length ? "To" : "Cc"}</span> ${escapeHtml(first)}` : "";
    return `<span class="dr-rodge-recips-v"><span class="dr-rodge-k">From</span> ${escapeHtml(d.inbox)}${who}</span>${caret}`;
  }

  /** The preview shows the box's words, typed or not, so leaving Edit never shows an older mail than the one Back would save.
   *  Gmail's own formatted body is shown only while those words are untouched: a typed edit is plain text, and so is the mail it saves. */
  private drawPreview(): void {
    const box = this.textEl();
    const view = this.root.querySelector<HTMLElement>("[data-preview]");
    if (!box || !view) return;
    // Only a lossy draft (read-only, never saved or sent from here) shows Gmail's HTML: an editable one sends its text,
    // so its preview must be that text.
    const html = this.draft?.lossy ? this.draft.body_html : undefined;
    if (html && box.value === this.base) fillMailHtmlPreview(view, html, box.value);
    else fillMailPreview(view, box.value);
  }

  private setEditing(on: boolean): void {
    const d = this.draft;
    if (!d || d.lossy || this.editing === on) return;
    this.editing = on;
    const box = this.textEl();
    const view = this.root.querySelector<HTMLElement>("[data-preview]");
    if (!box || !view) return;
    // Focus leaving the box now is this method's doing, not a click outside the card.
    const hadFocus = document.activeElement === box;
    if (!on) this.drawPreview();
    box.hidden = !on;
    view.hidden = on;
    this.syncSave();
    if (on) box.focus();
    // Keyboard users land back on the mail they just left, so the next Enter edits again.
    else if (hadFocus) view.focus({ preventScroll: true });
  }

  private syncSave(): void {
    const btn = this.root.querySelector<HTMLButtonElement>("[data-save]");
    if (!btn) return;
    btn.disabled = !this.dirty() || this.saving !== null;
    // Unsaved words stay saveable from the preview; with nothing unsaved the button is only in the way there.
    btn.hidden = !this.editing && !this.dirty();
  }

  /** Writes the edit through rodge's update_draft, then reads the draft again so what is shown is what
   *  Gmail now holds. Resolves false when nothing was written because of an error. */
  save(): Promise<boolean> {
    const el = this.textEl();
    const d = this.draft;
    // A running save is awaited before anything else: while it is in flight the box still equals the old
    // baseline, so the dirty check below would call it nothing to do and let Back close the card early.
    if (this.saving) return this.saving;
    if (this.discarded || !el || !d || !this.dirty() || d.lossy) return Promise.resolve(true);
    const text = el.value;
    if (!text.trim()) {
      showToast("A draft cannot be saved empty.");
      return Promise.resolve(false);
    }
    this.syncSave();
    const run = (async () => {
      try {
        try {
          await invoke("rodge_draft_update", { id: d.id, text });
        } catch (err) {
          console.error("[drafts-rodge] update failed", err);
          showToast(`Not saved: ${reason(err)}`);
          return false;
        }
        if (!this.destroyed) {
          // What was typed while the write was in flight stays in the box; only what Gmail now holds is
          // taken as the saved baseline.
          let fresh: RodgeDraftDetail;
          try {
            fresh = await invoke<RodgeDraftDetail>("rodge_draft_read", { id: d.id });
            showToast("Saved to your Gmail Drafts.");
          } catch (err) {
            // The write landed; only the read-back failed.
            // The old HTML body is not this text any more.
            const { body_html: _stale, ...rest } = d;
            fresh = { ...rest, text };
            showToast(`Saved, but it could not be read back: ${reason(err)}`);
          }
          if (!this.destroyed) {
            // Taken after the read-back, so typing during the whole round trip is kept.
            const box = this.textEl();
            const typed = box?.value ?? text;
            const keep = box && { focus: document.activeElement === box, a: box.selectionStart, b: box.selectionEnd, top: box.scrollTop };
            this.draft = fresh;
            this.render();
            const el = this.textEl();
            // Only words typed after the write went out replace what Gmail now holds.
            if (el && typed !== text) el.value = typed;
            if (el && keep?.focus) {
              el.focus();
              el.setSelectionRange(keep.a, keep.b);
              el.scrollTop = keep.top;
            }
          }
        }
        this.deps.onChanged();
        return true;
      } finally {
        this.saving = null;
        if (!this.destroyed) this.syncSave();
      }
    })();
    this.saving = run;
    return run;
  }

  /** Saves what was typed first, so the review shows what Gmail holds, then hands the card to the review step. */
  private async startSend(): Promise<void> {
    const d = this.draft;
    if (!d || d.lossy || this.flow) return;
    if (!(await this.save())) return;
    // Typing during the save is a draft the review would not show: save it too before anything is confirmed.
    if (this.destroyed || this.flow || !this.draft || this.dirty()) {
      if (!this.destroyed && this.dirty()) showToast("Save your last words first, then press Send.");
      return;
    }
    if (!this.textEl()?.value.trim()) {
      showToast("A draft cannot be sent empty.");
      return;
    }
    this.flow = new RodgeSendFlow(this.root, this.draft, {
      onBack: () => {
        this.flow = null;
        this.render();
      },
      onSent: () => {
        this.flow = null;
        this.deps.onChanged();
        this.deps.onBack();
      },
    });
  }

  private onInput = (): void => {
    this.discardNext = false;
    this.discarded = false;
    this.syncSave();
  };

  private onKeydown = (ev: KeyboardEvent): void => {
    if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "s") {
      ev.preventDefault();
      void this.save();
      return;
    }
    const el = ev.target as HTMLElement;
    // Escape leaves the text box for the preview; the unsaved words stay (Back and Send still save them). The card's
    // own Escape (close) only gets the key when nothing is being edited.
    if (ev.key === "Escape" && this.editing && !ev.isComposing) {
      ev.preventDefault();
      ev.stopPropagation();
      this.setEditing(false);
      return;
    }
    if ((ev.key === "Enter" || ev.key === " ") && el.matches("[data-preview].is-editable") && !ev.ctrlKey && !ev.metaKey) {
      ev.preventDefault();
      this.setEditing(true);
    }
  };

  /** Focus going to something outside the card ends the edit; going to Save, Send or nowhere (the window lost focus) does not. */
  private onFocusOut = (ev: FocusEvent): void => {
    const to = ev.relatedTarget as Node | null;
    if (!this.editing || !to || this.root.contains(to) || !(ev.target as HTMLElement).matches(".dr-rodge-text")) return;
    this.setEditing(false);
  };

  private onClick = (ev: MouseEvent): void => {
    const el = ev.target as HTMLElement;
    if (el.closest("[data-back]")) {
      // A failed save keeps the card open, so the words are never lost on the way out; pressing Back again
      // (nothing typed since) is the way to give them up, for a draft Gmail no longer has or one emptied on purpose.
      if (this.discardNext) {
        // Giving the words up: the Feed's save-on-removal must not write them to Gmail after all.
        this.discarded = true;
        this.deps.onBack();
        return;
      }
      void (async () => {
        let ok = await this.save();
        // Words typed while a save was running need their own save.
        if (ok && !this.destroyed && this.dirty()) ok = await this.save();
        if (this.destroyed) return;
        if (ok) this.deps.onBack();
        else {
          this.discardNext = true;
          showToast("Not saved. Press Back again to leave without saving.");
        }
      })();
      return;
    }
    // The attributes are `data-dr-*`: a bare `data-mode` sits on ancestors in the page, and closest() would find those.
    if (el.closest("[data-dr-recips]")) {
      this.recipsOpen = !this.recipsOpen;
      const btn = this.root.querySelector<HTMLElement>("[data-dr-recips]");
      if (btn && this.draft) {
        btn.setAttribute("aria-expanded", String(this.recipsOpen));
        btn.innerHTML = this.recipsInner(this.draft);
      }
      return;
    }
    // A link in the mail opens as a link, and a drag across words selects them: neither is a wish to edit.
    if (el.closest("[data-preview].is-editable") && !el.closest("a") && !window.getSelection()?.toString()) {
      this.setEditing(true);
      return;
    }
    if (el.closest("[data-save]")) {
      // Saved words are the end of the edit: the card goes back to the mail as it now stands.
      void this.save().then((ok) => {
        if (ok && !this.destroyed && !this.dirty()) this.setEditing(false);
      });
      return;
    }
    if (el.closest("[data-send]")) {
      void this.startSend();
      return;
    }
    if (el.closest("[data-retry]")) {
      this.error = null;
      this.render();
      void this.load();
    }
  };
}
