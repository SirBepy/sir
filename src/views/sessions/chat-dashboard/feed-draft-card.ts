// The opened draft card's editor (PLAN-topic-cards.md round 9): the wording of a draft edited in place inside
// its Feed card, over the drafts store (set_draft_body, set_draft_version, set_draft_state), so a version is
// never lost and an edit lands as the user's own version. It is the only editor of the store: the Drafts side
// panel, which used to be a second one, is gone (round 10).
//
// feed-card.ts patches a row's markup but leaves the `.fd-dr-ed` node standing, so a patch never drops the caret
// or the text being typed. This file fills that node, keeps it in step with the store while nobody types in it,
// and writes what was typed back (an autosave, and at once when focus leaves the text, a version is picked or the
// card closes).

import { invoke } from "../../../shared/ipc";
import { showToast } from "../../../shared/toast";
import { renderMarkdown } from "../../../shared/chat/chat-transforms";
import { htmlToMarkdown } from "../../../shared/chat/draft-markdown";
import { pasteIntoDraft } from "../../../shared/chat/draft-paste";
import { copyDualPayload } from "../../../shared/message-draft-utils";
import type { DraftCard } from "../../../shared/chat/dashboard/draft-card-model";
import { draftAskHtml, draftBarHtml, draftFootHtml, draftFormatHtml } from "./feed-draft-html";
import { DraftSends } from "./feed-draft-send";
import { morphElement } from "./feed-draft-morph";
import "./feed-draft-card.css";

/** Long enough that a pause between words does not round-trip to the daemon; the store coalesces anyway. */
export const AUTOSAVE_MS = 1800;
const HOLD_MS = 2500;

/** What the editors need of the Feed that owns them. */
export interface DraftsHost {
  /** The chat whose drafts store holds the card's draft: the Feed's own chat, or on the Jarvis Feed the chat of the project that wrote it. */
  sessionId(itemKey: string): string | null;
  /** The draft behind the card with this key, from the store as last read; null while it is not there. */
  card(itemKey: string): DraftCard | null;
  /** A write landed: the dashboard reads the store again. */
  changed(): void;
  /** Asking the chat that wrote the draft to look into it again. Absent where the host cannot send one: the bar then has no button. */
  ask?: {
    /** What the note box says quietly under its field (the writer is gone, or busy), "" for nothing. */
    hint(card: DraftCard): string;
    /** Sends the ask with the wording as it stands on screen; false when it did not go out. A busy chat holds it. */
    send(card: DraftCard, note: string, body: string): Promise<boolean>;
    /** The Check button: the chat checks the wording and answers with `write_draft` `checked`. `thenSend`: the daemon was armed to post it on an ok answer. */
    check(card: DraftCard, body: string, thenSend: boolean): Promise<boolean>;
  };
  /** Folds the card (a Send pressed in the open card hands its hold to the closed card). */
  close(itemKey: string): void;
}

/** One opened card's box. */
class DraftEditor {
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  /** What the body held at the last write that landed (or when it was drawn), so a save that changes nothing never adds a version. */
  private saved = "";
  /** The write on its way. */
  private saving: { body: string; done: Promise<boolean> } | null = null;
  private versionsOpen = false;
  private askOpen = false;
  private sendMenuOpen = false;
  /** The current version the last landed write left, or null before any: a hold started right after an edit names it, since the card's own read of the store is a moment behind. */
  private writtenVersion: number | null = null;
  private failures = 0;
  private destroyed = false;
  private card: DraftCard;
  /** The chat the card was opened in: a write after the Feed moved to another chat still goes to this one, never the new chat's id. */
  private readonly sid: string | null;
  /** Until when a store read is not trusted to hold the wording: one that was already in flight when a write landed carries the older text. */
  private holdUntil = 0;

  constructor(readonly el: HTMLElement, card: DraftCard, private readonly host: DraftsHost, readonly itemKey: string) {
    this.card = card;
    this.sid = host.sessionId(itemKey);
    this.draw();
    el.addEventListener("click", this.onClick);
    el.addEventListener("input", this.onInput);
    el.addEventListener("keydown", this.onKeyDown);
    el.addEventListener("focusout", this.onFocusOut);
    el.addEventListener("pointerdown", this.onPointerDown);
    el.addEventListener("paste", this.onPaste);
  }

  private body(): HTMLElement | null {
    return this.el.querySelector<HTMLElement>(".fd-dr-body");
  }

  private draw(): void {
    this.el.innerHTML = `<div class="fd-dr-box">${draftBarHtml(this.card, this.versionsOpen, this.askArg())}${this.host.ask ? draftAskHtml(this.card) : ""}`
      // `breaks`: a single newline is a line break in a message, as in Slack.
      + `<div class="fd-dr-body" contenteditable="true" spellcheck="true" role="textbox" aria-multiline="true" aria-label="The message to send">${renderMarkdown(this.card.body, true)}</div>`
      + `${draftFormatHtml()}${draftFootHtml(this.card, this.sendMenuOpen)}</div>`;
    // What the untouched body serializes to, not the stored text: Claude's markdown spelled another way is not the user's edit.
    this.saved = htmlToMarkdown(this.body()!);
    this.saving = null;
  }

  /** The store changed: the bar follows it at once, the wording only while the user is not in it. */
  update(card: DraftCard): void {
    this.card = card;
    const body = this.body();
    this.drawBar();
    this.drawFoot();
    if (this.askOpen) this.showHint();
    if (!body || document.activeElement === body || this.saving || Date.now() < this.holdUntil) return;
    const stored = card.body;
    if (stored === this.saved || stored === htmlToMarkdown(body)) return;
    // Another version was picked, or the draft was changed elsewhere: the wording is the store's again.
    body.innerHTML = renderMarkdown(stored, true);
    this.saved = htmlToMarkdown(body);
  }

  /** The text in the box as markdown. */
  markdown(): string {
    const body = this.body();
    return body ? htmlToMarkdown(body) : this.card.body;
  }

  /** The text as the clipboard's rich half. */
  html(): string {
    return this.body()?.innerHTML ?? "";
  }

  /** Writes any pending edit now. Resolves false when the write failed. */
  flush(): Promise<boolean> {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    const body = this.body();
    const sid = this.sid;
    if (!body || !sid) return Promise.resolve(true);
    const markdown = htmlToMarkdown(body);
    if (markdown === (this.saving?.body ?? this.saved)) return this.saving?.done ?? Promise.resolve(true);
    const write = { body: markdown, done: Promise.resolve(false) };
    this.saving = write;
    // `saved` advances only once the write lands: a failed one is retried by the next flush instead of counting as stored.
    write.done = Promise.resolve(invoke("set_draft_body", { sessionId: sid, id: this.card.draft.id, recipient: this.card.variant.recipient, body: markdown }))
      .then((res) => {
        const draft = (res as { draft?: { variants?: { recipient: string; current: number }[] } } | null)?.draft;
        this.writtenVersion = draft?.variants?.find((v) => v.recipient === this.card.variant.recipient)?.current ?? this.writtenVersion;
        if (this.saving === write) {
          this.saving = null;
          this.saved = markdown;
          this.holdUntil = Date.now() + HOLD_MS;
        }
        this.failures = 0;
        this.host.changed();
        return true;
      })
      .catch((err) => {
        if (this.saving === write) this.saving = null;
        console.error("[feed-draft-card] set_draft_body failed", err);
        if (++this.failures === 3) showToast("Draft isn't saving - check your connection.");
        return false;
      });
    return write.done;
  }

  /** The editor goes (the card closed, left or was sent): the typed text is written once more. */
  destroy(): void {
    if (this.destroyed) return;
    void this.flush();
    this.destroyed = true;
    this.el.removeEventListener("click", this.onClick);
    this.el.removeEventListener("input", this.onInput);
    this.el.removeEventListener("keydown", this.onKeyDown);
    this.el.removeEventListener("focusout", this.onFocusOut);
    this.el.removeEventListener("pointerdown", this.onPointerDown);
    this.el.removeEventListener("paste", this.onPaste);
    document.removeEventListener("pointerdown", this.onOutside, true);
    document.removeEventListener("pointerdown", this.onOutsideSend, true);
  }

  /** Redraws the bar (version chip, Ask again, the icons). Morphed, never replaced: see feed-draft-morph.ts. */
  private drawBar(): void {
    const bar = this.el.querySelector(".fd-dr-bar");
    if (bar) morphElement(bar, draftBarHtml(this.card, this.versionsOpen, this.askArg()));
  }

  /** Redraws the bottom row from the card as the store last said it: an edit that landed turns Send into a split and brings Check.
   *  Morphed: a press already under the finger must not lose its button to the redraw. */
  private drawFoot(): void {
    const foot = this.el.querySelector(".fd-dr-foot");
    if (foot) morphElement(foot, draftFootHtml(this.card, this.sendMenuOpen));
  }

  private setSendMenuOpen(open: boolean): void {
    this.sendMenuOpen = open;
    this.drawFoot();
    if (open) document.addEventListener("pointerdown", this.onOutsideSend, true);
    else document.removeEventListener("pointerdown", this.onOutsideSend, true);
  }

  private readonly onOutsideSend = (e: PointerEvent): void => {
    if (!(e.target as HTMLElement).closest(".fd-dr-sendlist, [data-dr-sendmenu]")) this.setSendMenuOpen(false);
  };

  /** What a press on Send or Check names: the wording as it stands after the pending edit landed. */
  async settledVersion(): Promise<number | null> {
    if (!(await this.flush())) return null;
    return this.writtenVersion ?? this.card.version;
  }

  /** Check, or Send after Claude checks (`thenSend`): the wording is written first, then the chat is asked. Sending is armed in the
   *  daemon before the ask goes out; an ask that did not go out takes the arming back. */
  private async runCheck(thenSend: boolean): Promise<void> {
    const ask = this.host.ask;
    const sid = this.sid;
    if (!ask || !sid) return;
    const version = await this.settledVersion();
    if (version === null) {
      showToast("Draft isn't saving, so it was not checked.");
      return;
    }
    const at = { sessionId: sid, id: this.card.draft.id, recipient: this.card.variant.recipient };
    // A plain Check also forgets an older "send after the check", so a later ok answer cannot post what Joe no longer waits on.
    const arm = invoke("arm_draft_send", thenSend ? { ...at, version, ticket: this.card.ticket } : { ...at, disarm: true });
    try {
      await arm;
    } catch (err) {
      if (thenSend) {
        showToast(err instanceof Error ? err.message : String(err));
        return;
      }
    }
    if (this.destroyed) {
      if (thenSend) void invoke("arm_draft_send", { ...at, disarm: true }).catch(() => {});
      return;
    }
    let sent = false;
    try {
      sent = await ask.check({ ...this.card, version }, this.markdown(), thenSend);
    } catch (err) {
      console.error("[feed-draft-card] check send failed", err);
    }
    if (sent) {
      showToast(thenSend ? "Claude will check it, then send it." : "Asked Claude to check it.");
      return;
    }
    if (thenSend) void invoke("arm_draft_send", { ...at, disarm: true }).catch(() => {});
    showToast("Could not send that to Claude.");
  }

  private askArg(): { open: boolean } | null {
    return this.host.ask ? { open: this.askOpen } : null;
  }

  private askBox(): HTMLElement | null {
    return this.el.querySelector<HTMLElement>(".fd-dr-ask");
  }

  private showHint(): void {
    const hint = this.el.querySelector<HTMLElement>("[data-dr-ask-hint]");
    if (hint) hint.textContent = this.host.ask?.hint(this.card) ?? "";
  }

  /** Opens or closes the note box (a CSS transition on `.open`; `inert` keeps a closed box out of the tab order). */
  setAskOpen(open: boolean): void {
    const box = this.askBox();
    if (!box || !this.host.ask) return;
    this.askOpen = open;
    const btn = this.el.querySelector(".fd-dr-askbtn");
    btn?.classList.toggle("open", open);
    btn?.setAttribute("aria-expanded", String(open));
    box.toggleAttribute("inert", !open);
    // The first paint of a box built this frame must be the closed one, or the opening has nothing to run from.
    void box.offsetHeight;
    box.classList.toggle("open", open);
    if (open) {
      this.showHint();
      box.querySelector<HTMLInputElement>("[data-dr-ask-field]")?.focus({ preventScroll: true });
    }
  }

  private async sendAsk(): Promise<void> {
    const ask = this.host.ask;
    const field = this.el.querySelector<HTMLInputElement>("[data-dr-ask-field]");
    if (!ask || !field) return;
    const go = this.el.querySelector<HTMLButtonElement>("[data-dr-ask-send]");
    if (go?.disabled) return;
    if (go) go.disabled = true;
    // The ask carries the wording as it is on screen; the store gets it too, so the new version builds on it.
    void this.flush();
    let sent = false;
    try {
      sent = await ask.send(this.card, field.value, this.markdown());
    } catch (err) {
      console.error("[feed-draft-card] ask send failed", err);
      showToast("Could not send that to Claude.");
    } finally {
      if (!this.destroyed && go) go.disabled = false;
    }
    if (this.destroyed) return;
    // A failed send keeps the note in the field: the host has already said why.
    if (!sent) return;
    field.value = "";
    // Closing the box makes it inert: focus must not fall to the page with it.
    const had = this.askBox()?.contains(document.activeElement) ?? false;
    this.setAskOpen(false);
    if (had) this.el.querySelector<HTMLElement>(".fd-dr-askbtn")?.focus({ preventScroll: true });
    // The ask's reply lands in the writing chat, not here: the button's icon is the one sign it went out.
    const icon = this.el.querySelector(".fd-dr-askbtn i");
    if (icon) {
      icon.classList.replace("ph-arrows-clockwise", "ph-check");
      setTimeout(() => icon.classList.replace("ph-check", "ph-arrows-clockwise"), 1500);
    }
  }

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    if (!(e.target as HTMLElement).closest("[data-dr-ask-field]")) return;
    if (e.key === "Enter" && !e.isComposing) {
      e.preventDefault();
      e.stopPropagation();
      void this.sendAsk();
    } else if (e.key === "Escape") {
      // The chat view prevents every bubbling Escape and a side panel closes on one: this one only shuts the box.
      e.preventDefault();
      e.stopPropagation();
      this.setAskOpen(false);
      this.el.querySelector<HTMLElement>(".fd-dr-askbtn")?.focus({ preventScroll: true });
    }
  };

  private setVersionsOpen(open: boolean): void {
    this.versionsOpen = open;
    this.drawBar();
    if (open) document.addEventListener("pointerdown", this.onOutside, true);
    else document.removeEventListener("pointerdown", this.onOutside, true);
  }

  private readonly onOutside = (e: PointerEvent): void => {
    const t = e.target as HTMLElement;
    if (t.closest(".fd-dr-vlist, [data-dr-versions]")) return;
    this.setVersionsOpen(false);
  };

  private pickVersion(n: number): void {
    this.setVersionsOpen(false);
    // The switch redraws the wording from the store, so an edit that did not land stays on screen, unswitched.
    void this.flush().then((stored) => {
      if (this.destroyed) return;
      if (!stored) {
        showToast("Draft isn't saving, so the version was not switched.");
        return;
      }
      const sid = this.sid;
      if (!sid) return;
      // The version picked is the wording the store should now show, whatever a read before it said.
      this.holdUntil = 0;
      return invoke("set_draft_version", { sessionId: sid, id: this.card.draft.id, recipient: this.card.variant.recipient, n })
        .then(() => this.host.changed())
        .catch((err) => console.error("[feed-draft-card] set_draft_version failed", err));
    });
  }

  private readonly onInput = (): void => {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => void this.flush(), AUTOSAVE_MS);
  };

  /** Focus leaving the text is the moment an edit is worth keeping: the card may close or the page reload next. */
  private readonly onFocusOut = (e: FocusEvent): void => {
    if ((e.target as HTMLElement).closest(".fd-dr-body")) void this.flush();
  };

  /** The format buttons must not take the focus from the text before their click lands. */
  private readonly onPointerDown = (e: PointerEvent): void => {
    if ((e.target as HTMLElement).closest(".fd-dr-fmt")) e.preventDefault();
  };

  private readonly onPaste = (e: ClipboardEvent): void => {
    const body = this.body();
    if (body?.contains(e.target as Node)) pasteIntoDraft(e, body);
  };

  private readonly onClick = (e: MouseEvent): void => {
    const el = e.target as HTMLElement;
    if (el.closest("[data-dr-ask]")) {
      this.setAskOpen(!this.askOpen);
      return;
    }
    if (el.closest("[data-dr-sendmenu]")) {
      this.setSendMenuOpen(!this.sendMenuOpen);
      return;
    }
    if (el.closest("[data-dr-send-checked]")) {
      this.setSendMenuOpen(false);
      void this.runCheck(true);
      return;
    }
    if (el.closest("[data-dr-check]")) {
      void this.runCheck(false);
      return;
    }
    if (el.closest("[data-act='fd-dr-send-open']")) this.setSendMenuOpen(false);
    if (el.closest("[data-dr-ask-send]")) {
      void this.sendAsk();
      return;
    }
    if (el.closest("[data-dr-versions]")) {
      this.setVersionsOpen(!this.versionsOpen);
      return;
    }
    const pick = el.closest<HTMLElement>("[data-dr-version]");
    if (pick) {
      this.pickVersion(Number(pick.dataset.drVersion));
      return;
    }
    if (el.closest("[data-dr-code]")) {
      e.preventDefault();
      this.wrapCode();
      return;
    }
    const mark = el.closest<HTMLElement>("[data-dr-cmd]");
    if (mark) {
      e.preventDefault();
      this.body()?.focus();
      // execCommand is deprecated but the one editing API WebView2 implements end to end.
      document.execCommand(mark.dataset.drCmd!, false, mark.dataset.arg);
    }
  };

  /** No execCommand for inline code: the selection is wrapped by hand. */
  private wrapCode(): void {
    const body = this.body();
    const sel = window.getSelection();
    if (!body || !sel || sel.rangeCount === 0 || sel.isCollapsed) return;
    const range = sel.getRangeAt(0);
    if (!body.contains(range.commonAncestorContainer)) return;
    const code = document.createElement("code");
    code.textContent = range.toString();
    range.deleteContents();
    range.insertNode(code);
    sel.removeAllRanges();
    this.onInput();
  }
}

/** Every opened draft card of the Feed: one editor per `.fd-dr-ed` node, and the card-level actions. */
export class FeedDrafts {
  private readonly editors = new Map<HTMLElement, DraftEditor>();
  private armed = false;
  /** Cards whose note box was asked for before their editor was mounted (the menu's Ask again opens the card first). */
  private readonly askWanted = new Set<string>();

  /** The closed card's Send: its hold and the post (feed-draft-send.ts). */
  private readonly sends: DraftSends;

  constructor(private readonly host: DraftsHost) {
    this.sends = new DraftSends(host);
  }

  /** The press on a card's Send button (or on its Undo, while the hold runs). */
  send(itemKey: string): void {
    this.sends.press(itemKey);
  }

  /** Send pressed in the open card: the edit is written, the card folds, and the closed card's hold (with its Undo) takes over. */
  async sendFromOpen(itemKey: string): Promise<void> {
    const ed = this.editorOf(itemKey);
    const version = ed ? await ed.settledVersion() : this.host.card(itemKey)?.version ?? null;
    if (version === null) {
      showToast("Draft isn't saving, so it was not sent.");
      return;
    }
    this.host.close(itemKey);
    this.sends.press(itemKey, version);
  }

  /** Opens the card's note box now, or as soon as its editor stands. */
  askAgain(itemKey: string): void {
    const ed = this.editorOf(itemKey);
    if (ed) ed.setAskOpen(true);
    // A row the store has no card for never mounts an editor: its key would wait and open the box at some later open.
    else if (this.host.card(itemKey)) this.askWanted.add(itemKey);
  }

  /** A reload or a hidden window must not rely on the focus-out of a caret still in the text. */
  private readonly onGoing = (): void => {
    if (document.visibilityState === "hidden") this.flushAll();
  };
  private readonly onPageHide = (): void => this.flushAll();

  /** After a draw, an open or a close: mounts the editor of each `.fd-dr-ed` that has none, brings the others up to the store, and
   *  lets go of the ones whose node left (their pending text is written first). */
  sync(list: HTMLElement | null): void {
    if (!this.armed) {
      this.armed = true;
      window.addEventListener("pagehide", this.onPageHide);
      document.addEventListener("visibilitychange", this.onGoing);
    }
    for (const [el, ed] of this.editors) {
      if (!el.isConnected || !list?.contains(el)) {
        ed.destroy();
        this.editors.delete(el);
      }
    }
    for (const el of Array.from(list?.querySelectorAll<HTMLElement>(".fd-dr-ed") ?? [])) {
      const key = el.closest<HTMLElement>(".fd-item")?.dataset.fdItem ?? "";
      const card = this.host.card(key);
      if (!card) continue;
      const have = this.editors.get(el);
      if (have) have.update(card);
      else {
        const ed = new DraftEditor(el, card, this.host, key);
        this.editors.set(el, ed);
        if (this.askWanted.delete(key)) ed.setAskOpen(true);
      }
    }
    this.sends.sync(list);
  }

  private editorOf(itemKey: string): DraftEditor | null {
    for (const ed of this.editors.values()) if (ed.itemKey === itemKey) return ed;
    return null;
  }

  /** Writes what is typed in every open card (the page is going, or the chat changed). */
  flushAll(): void {
    for (const ed of this.editors.values()) void ed.flush();
  }

  dispose(): void {
    for (const ed of this.editors.values()) ed.destroy();
    this.editors.clear();
    this.askWanted.clear();
    this.sends.dispose();
    if (this.armed) {
      this.armed = false;
      window.removeEventListener("pagehide", this.onPageHide);
      document.removeEventListener("visibilitychange", this.onGoing);
    }
  }

  /** Puts the draft into the state the sent look and History read ("copied") or back ("needs-you"), once a pending edit is stored. */
  async setState(itemKey: string, next: "copied" | "needs-you" | "archived"): Promise<boolean> {
    const card = this.host.card(itemKey);
    const sid = this.host.sessionId(itemKey);
    if (!card || !sid) return false;
    // A save landing after the state would put a sent draft back to "needs you".
    if (!(await (this.editorOf(itemKey)?.flush() ?? Promise.resolve(true)))) {
      showToast("Draft isn't saving, so it was not changed.");
      return false;
    }
    try {
      await invoke("set_draft_state", { sessionId: sid, id: card.draft.id, next });
      this.host.changed();
      return true;
    } catch (err) {
      console.error("[feed-draft-card] set_draft_state failed", err);
      showToast("Could not change the draft.");
      return false;
    }
  }

  /** Copy: the wording goes to the clipboard in both halves, and the draft is marked sent (as the panel's Copy did before the Feed took over). */
  copy(itemKey: string, btn: HTMLElement): void {
    const card = this.host.card(itemKey);
    if (!card) return;
    const ed = this.editorOf(itemKey);
    // No await before the write: the clipboard needs the press's user activation, which a slow save would outlast. The box on screen is
    // what gets copied; `setState` below writes any pending edit before it marks the draft sent.
    const plain = ed ? ed.markdown() : card.body;
    const html = ed ? ed.html() : renderMarkdown(card.body, true);
    copyDualPayload(html, plain, btn, () => void this.setState(itemKey, "copied"));
  }
}
