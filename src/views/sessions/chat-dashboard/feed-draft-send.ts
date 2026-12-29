// The draft card's Send (pc-2008 round 3): the press starts a hold in which the button reads Undo, and when the hold
// ends the daemon's `send_message_draft` posts the shown wording as a comment on the ticket through the API broker.
// Nothing has gone out until then; the card closing under the hold, an edit, the chat changing or Conductor sleeping
// through the hold's end cancels it. The page never sees a token or the ticket service's answer: the daemon replies
// with a fixed sentence on a refusal, and that sentence is all a failure shows (quietly, as a toast).
//
// The hold state lives here and not in the row's markup: a patch of the row redraws the button as plain Send, and
// `sync` puts the hold's look back, so a redraw never drops the Undo.

import { invoke } from "../../../shared/ipc";
import { showToast } from "../../../shared/toast";
import type { DraftCard } from "../../../shared/chat/dashboard/draft-card-model";
import { SEND_HOLD_MS } from "../drafts-rodge-send";

/** A hold that wakes this far past its end (the PC slept) is cancelled instead of sending a stale press. */
const LATE_MS = 5_000;
const TICK_MS = 250;

/** What the Send button needs of the Feed that owns it. */
export interface SendHost {
  sessionId(itemKey: string): string | null;
  card(itemKey: string): DraftCard | null;
  /** The store changed (the draft was marked sent): the dashboard reads it again. */
  changed(): void;
}

interface Hold {
  sid: string;
  draftId: string;
  recipient: string;
  /** The version Joe saw when he pressed: a different current version is a different wording and cancels the hold. */
  version: number;
  /** The ticket key the card showed: the daemon refuses to post if the draft's target is another one by then. */
  ticket: string;
  /** The wording Joe saw, so an edit that keeps the version number (an in-place change) still cancels the hold. Null
   *  until a draw shows the pressed version: a press from the open card names the version before the store read has caught up. */
  body: string | null;
  /** One per press, so a repeated call for the same press posts once (the daemon dedupes on it). */
  msgId: string;
  deadline: number;
  phase: "hold" | "sending";
  timer: ReturnType<typeof setInterval> | null;
}

const reason = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** 1 to 64 characters of `[A-Za-z0-9_-]`, which is what the daemon accepts. */
function newMsgId(): string {
  const id = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `send-${id}`.slice(0, 64);
}

export class DraftSends {
  private readonly holds = new Map<string, Hold>();
  private list: HTMLElement | null = null;
  /** The Send button's own look and title, kept when a hold paints over it so a cancel can give it back. */
  private readonly plain = new WeakMap<HTMLElement, { html: string; title: string }>();

  constructor(private readonly host: SendHost) {}

  /** The press on Send: starts the hold, or takes it back when one is running. */
  press(itemKey: string, version?: number): void {
    const have = this.holds.get(itemKey);
    if (have) {
      if (have.phase === "hold") this.cancel(itemKey, "Send cancelled. The draft is unchanged.");
      return;
    }
    const card = this.host.card(itemKey);
    const sid = this.host.sessionId(itemKey);
    if (!card?.canSend || !sid) return;
    const hold: Hold = {
      sid, draftId: card.draft.id, recipient: card.variant.recipient, version: version ?? card.version, ticket: card.ticket,
      body: version === undefined || card.version === version ? card.body : null, msgId: newMsgId(), deadline: Date.now() + SEND_HOLD_MS, phase: "hold", timer: null,
    };
    hold.timer = setInterval(() => this.onTick(itemKey), TICK_MS);
    this.holds.set(itemKey, hold);
    this.paint(itemKey, hold);
  }

  /** After a draw: a hold whose card changed under it is cancelled, and the others get their look back. */
  sync(list: HTMLElement | null): void {
    this.list = list;
    for (const [key, hold] of this.holds) {
      if (hold.phase === "sending") {
        this.paint(key, hold);
        continue;
      }
      const card = this.host.card(key);
      const item = this.itemOf(key);
      if (card && hold.body === null && card.version === hold.version) hold.body = card.body;
      if (!card || (hold.body !== null && card.body !== hold.body) || card.sent || card.version !== hold.version || card.ticket !== hold.ticket) this.cancel(key, "Send cancelled: the draft changed.");
      // A hold with no Undo on screen (the card left the list under it) must not fire unseen.
      else if (list && !item) this.cancel(key, "Send cancelled: the card is no longer on screen.");
      else if (item?.querySelector(".fd-dr-ed")) this.cancel(key, "Send cancelled: the draft is open for editing.");
      else this.paint(key, hold);
    }
  }

  /** Drops every hold. The object stays usable: the Feed disposes it on each detach or chat switch and reuses it. */
  dispose(): void {
    for (const hold of this.holds.values()) if (hold.timer) clearInterval(hold.timer);
    this.holds.clear();
    this.list = null;
  }

  private itemOf(key: string): HTMLElement | null {
    for (const el of Array.from(this.list?.querySelectorAll<HTMLElement>(".fd-item") ?? [])) if (el.dataset.fdItem === key) return el;
    return null;
  }

  private button(key: string): HTMLElement | null {
    return this.itemOf(key)?.querySelector<HTMLElement>("[data-act='fd-dr-send']") ?? null;
  }

  private left(hold: Hold): number {
    return Math.max(0, Math.ceil((hold.deadline - Date.now()) / 1000));
  }

  /** Draws the hold on the card's Send button: "Undo" with the seconds left, or "Sending...". */
  private paint(key: string, hold: Hold): void {
    const btn = this.button(key);
    if (!btn) return;
    if (!this.plain.has(btn)) this.plain.set(btn, { html: btn.innerHTML, title: btn.getAttribute("title") ?? "" });
    if (hold.phase === "sending") {
      if (btn.dataset.hold !== "sending") {
        btn.dataset.hold = "sending";
        btn.setAttribute("aria-disabled", "true");
        btn.removeAttribute("title");
        btn.innerHTML = `<i class="ph ph-paper-plane-tilt"></i><span>Sending...</span>`;
      }
      return;
    }
    const text = `Sending in ${this.left(hold)} s`;
    if (btn.dataset.hold !== "hold") {
      btn.dataset.hold = "hold";
      btn.setAttribute("title", "Not sent yet: press to take it back");
      btn.innerHTML = `<i class="ph ph-arrow-u-turn-left"></i><span>Undo</span><span class="fd-dr-count" data-hold-count></span>`;
    }
    const count = btn.querySelector<HTMLElement>("[data-hold-count]");
    if (count && count.textContent !== text) count.textContent = text;
  }

  /** Gives the button its plain Send look back. */
  private unpaint(key: string): void {
    const btn = this.button(key);
    const was = btn ? this.plain.get(btn) : undefined;
    if (!btn || !was) return;
    delete btn.dataset.hold;
    btn.removeAttribute("aria-disabled");
    btn.innerHTML = was.html;
    if (was.title) btn.setAttribute("title", was.title);
  }

  private end(key: string): void {
    const hold = this.holds.get(key);
    if (hold?.timer) clearInterval(hold.timer);
    this.holds.delete(key);
    this.unpaint(key);
  }

  private cancel(key: string, message: string): void {
    this.end(key);
    showToast(message);
  }

  private onTick(key: string): void {
    const hold = this.holds.get(key);
    if (!hold || hold.phase !== "hold") return;
    const now = Date.now();
    if (now >= hold.deadline + LATE_MS) {
      this.cancel(key, "Send cancelled: the hold ran out while Conductor was not running.");
      return;
    }
    if (now >= hold.deadline) {
      void this.fire(key, hold);
      return;
    }
    this.paint(key, hold);
  }

  private async fire(key: string, hold: Hold): Promise<void> {
    hold.phase = "sending";
    if (hold.timer) clearInterval(hold.timer);
    hold.timer = null;
    this.paint(key, hold);
    let answer: { marked?: boolean } | null = null;
    try {
      answer = await invoke<{ marked?: boolean } | null>("send_message_draft", { sessionId: hold.sid, id: hold.draftId, recipient: hold.recipient, version: hold.version, ticket: hold.ticket, clientMsgId: hold.msgId });
    } catch (err) {
      // The daemon's sentence says whether anything went out; the draft stays unsent either way until the store says otherwise.
      console.error("[feed-draft-send] send_message_draft failed", err);
      // The outcome is always said, even when the Feed detached under the post: "may have been posted, check the
      // ticket" is the sentence Joe most needs. A dropped hold only skips the bookkeeping.
      if (this.holds.get(key) === hold) this.end(key);
      showToast(reason(err));
      return;
    }
    // The Feed detaches (and so disposes this) on every chat switch and is then reused: a hold that was dropped
    // meanwhile is left alone, the object itself lives on.
    const live = this.holds.get(key) === hold;
    if (live) this.holds.delete(key);
    // The comment is on the ticket but the store would not take the sent mark: the daemon refuses a second post of it.
    showToast(answer?.marked === false ? "Sent, but the draft could not be marked sent. Do not send it again." : "Sent.");
    if (live) this.host.changed();
  }
}
