// What Joe does to a Feed card that takes it away or brings it back: dismiss, Clear all, an answer, a tick, a mute, a pin,
// and Ctrl+Z over all of them. Each action animates the row out through the card (`host.leave`) and then writes its mark
// through feed-card-marks.ts; a refused write puts the card back with a word.

import { showToast } from "../../../shared/toast";
import { breaksMute } from "../../../shared/chat/dashboard/topic-model";
import type { FeedRow } from "../../../shared/chat/dashboard/feed-model";
import { isLongTitle } from "../../../shared/chat/dashboard/tiny-model";
import { markKeysOf } from "../../../shared/chat/dashboard/topic-feed";
import { CLEAR_WORDS, completesWith, type ClearWhy } from "../../../shared/chat/dashboard/topic-clearing";
import { feedApi } from "./feed-api";
import { LAST_TICK_MS } from "./feed-checklist";
import { batchOf, clearableCards, showClearedToast, type ClearBatch } from "./feed-clear-all";
import type { FeedMarks } from "./feed-card-marks";
import type { FeedDeps } from "./feed-card-deps";
import { staggerMs } from "./feed-motion";
import type { FeedGone } from "./feed-api";

/** Ctrl+Z reaches back this many dismisses. */
const UNDO_MAX = 20;

/** One Ctrl+Z step. `keys` are message keys (what `dismissed` is stored under). */
interface UndoStep {
  keys: string[];
  /** A Clear all: the batch the daemon keeps with the topics it took. */
  batch?: ClearBatch;
  /** A mute that took its card out of the Feed: the topic to unmute. */
  unmute?: string;
  /** An answer, an opened opener or a last tick: the topics whose `gone` mark the undo lifts. */
  lift?: string[];
  /** The last tick of a checklist: the step the undo unticks, so the card stands again with it open. */
  untick?: string[];
  /** A tiny yes/no's answer, still held: takes it back and says whether it could. False once it was sent, and the card stays answered. */
  cancel?: () => boolean;
}

/** What the actions need from the card that draws the rows. */
export interface ClearingHost {
  readonly deps: Pick<FeedDeps, "sessionId" | "tiny" | "reminders">;
  readonly rows: Map<string, FeedRow>;
  readonly returning: Set<string>;
  item(key: string): HTMLElement | null;
  leave(el: HTMLElement | null, how: "swipe" | "swipe-left" | "fade", delay: number): void;
  /** Rows to draw: the live ones. */
  shown(): FeedRow[];
}

export class FeedClearing {
  /** Each step: the messages dismissed, the Clear all batch they went in, or the topic a mute took away. */
  private readonly undo: UndoStep[] = [];
  /** Closes the toast of the last Clear all (an undo by key closes it too). */
  private closeClearedToast: (() => void) | null = null;
  /** Prompt id to the key of the ask card its option was pressed on (see `pickKey`). */
  private readonly pickKeys = new Map<string, string>();

  constructor(private readonly host: ClearingHost, private readonly m: FeedMarks) {}

  /** The dashboard now shows another chat: the undo stack and the Clear all toast are the last chat's. */
  reset(): void {
    this.closeClearedToast?.();
    this.closeClearedToast = null;
    this.undo.length = 0;
    this.pickKeys.clear();
  }

  /** Dismisses rows: they animate out at once, the daemon keeps the mark, and Ctrl+Z can bring them back. */
  dismiss(keys: string[], how: "swipe" | "swipe-left" = "swipe"): void {
    const sid = this.host.deps.sessionId();
    // A card's marks are its messages' keys: dismissing the card dismisses each of them.
    const cards = keys.flatMap((k) => { const r = this.host.rows.get(k); return r && !r.live && !r.reason ? [r] : []; });
    const live = cards.flatMap((r) => [...markKeysOf(r)]);
    if (!sid || live.length === 0) return;
    cards.forEach((r, i) => this.host.leave(this.host.item(r.key), how, staggerMs(i)));
    // The topic's own `gone` mark is what keeps a closed card closed: the `dismissed` marks name the messages it held, so
    // a newer update (a message of its own key) would draw it again. Only an update that needs Joe lifts a `gone` mark
    // (topic-model.ts). A stored legacy card has no topic of its own to hold.
    const topics = cards.filter((r) => !r.sources).map((r) => r.key);
    const step = this.remember({ keys: live, ...(topics.length > 0 ? { lift: topics } : {}) });
    const goneBefore = this.m.gone;
    const at = Date.now();
    this.m.gone = { ...goneBefore, ...Object.fromEntries(topics.map((t) => [t, { reason: "dismissed", at, batch: null }])) };
    const putBack = this.m.applyLocal(live, "dismissed");
    const writes = [this.m.sync(sid, () => feedApi().mark(sid, live, "dismissed"))];
    if (topics.length > 0) writes.push(this.m.sync(sid, () => feedApi().gone(sid, topics, "dismissed")));
    void Promise.all(writes).then((done) => {
      if (done.every(Boolean) || this.m.disposed || this.host.deps.sessionId() !== sid) return;
      // The dismiss never happened, so Ctrl+Z has nothing to undo for it: a write that landed alone is taken back too, or
      // the daemon would hide the card again on the next load while the toast says it is back.
      this.m.gone = goneBefore;
      if (topics.length > 0) void this.m.sync(sid, () => feedApi().unclear(sid, topics, null));
      if (done[0]) void this.m.sync(sid, () => feedApi().mark(sid, live, "restored"));
      putBack();
      this.forget(step);
      showToast("Could not save that. The row is back.");
    });
  }

  private remember<S extends UndoStep>(step: S): S {
    this.undo.push(step);
    if (this.undo.length > UNDO_MAX) this.undo.shift();
    return step;
  }

  private forget(step: UndoStep): void {
    const at = this.undo.indexOf(step);
    if (at >= 0) this.undo.splice(at, 1);
  }

  /** Brings cards back: each card's messages are restored. */
  restore(keys: string[]): void {
    const marks = keys.flatMap((k) => { const r = this.host.rows.get(k); return r ? [...markKeysOf(r)] : [k]; });
    this.m.restoreMarks(marks);
    // A card that was ticked off is filtered from the Feed while every step stays ticked: bringing it back clears its ticks too.
    const ticks = Object.keys(this.m.ticked).filter((s) => marks.some((mk) => s.startsWith(`${mk}#`)));
    if (ticks.length > 0) this.m.setTicked(ticks, false);
    // A card that left by a Clear all or a mute is still held by that mark: bringing it back lifts it too.
    const gone = keys.filter((k) => k in this.m.gone);
    if (gone.length > 0) this.m.liftGone(gone);
    const muted = keys.filter((k) => k in this.m.muted);
    if (muted.length > 0) this.m.setMuted(muted, false);
  }

  undoLast(): boolean {
    const step = this.undo.pop();
    if (!step) return false;
    this.undoStep(step);
    return true;
  }

  private undoStep(step: UndoStep): void {
    if (step.cancel && !step.cancel()) {
      showToast("Too late to undo: Claude already has that answer.");
      return;
    }
    if (step.batch) this.unclear(step.batch);
    else if (step.unmute) this.m.setMuted([step.unmute], false);
    else if (step.lift) this.unclearAs(step);
    else this.m.restoreMarks(step.keys);
  }

  // ---- Pin, mute, Clear all ------------------------------------------------------------

  togglePin(key: string): void {
    const row = this.host.rows.get(key);
    if (!row || row.reason || row.sources) return;
    this.m.setPinned([key], !row.pinned);
  }

  /** A muted topic still shows a question or a blocker; a card with only news on it leaves the Feed, and Ctrl+Z (or the toast) un-mutes it. */
  toggleMute(key: string): void {
    const row = this.host.rows.get(key);
    if (!row || row.reason || row.sources) return;
    if (row.muted) {
      this.m.setMuted([key], false);
      return;
    }
    const leaves = !row.live && !(row.members ?? []).some((mem) => breaksMute(mem) || mem.live);
    let failed: (() => void) | undefined;
    if (leaves) {
      this.host.leave(this.host.item(key), "swipe", 0);
      const step = this.remember({ keys: [], unmute: key });
      const close = showToast("Muted this topic. Click to undo.", {
        onClick: () => { if (this.undo.includes(step)) { this.forget(step); this.undoStep(step); } close(); },
      });
      // A refused write has nothing to undo: the step and its toast go with it.
      failed = () => { this.forget(step); close(); };
    }
    this.m.setMuted([key], true, failed);
  }

  /** A card leaves for a reason of Joe's own: his answer, the thing an opener opened, the last tick of a checklist. It goes at once,
   *  as a dismissal does (the `dismissed` marks beside it are what the chat heads' counts read), and the `gone` mark keeps the reason
   *  for History. Ctrl+Z brings it back. */
  clearAs(keys: string[], why: ClearWhy, opts: { how?: "swipe" | "fade"; delay?: number; untick?: string[]; cancel?: () => boolean; words?: string } = {}): boolean {
    const sid = this.host.deps.sessionId();
    const cards = keys.flatMap((k) => { const r = this.host.rows.get(k); return r && !r.live && !r.reason && !r.sources ? [r] : []; });
    const messages = cards.flatMap((r) => [...markKeysOf(r)]);
    if (!sid || messages.length === 0) return false;
    const topics = cards.map((r) => r.key);
    cards.forEach((r, i) => this.host.leave(this.host.item(r.key), opts.how ?? "swipe", (opts.delay ?? 0) + staggerMs(i)));
    const step = this.remember({ keys: messages, lift: topics, ...(opts.untick ? { untick: opts.untick } : {}), ...(opts.cancel ? { cancel: opts.cancel } : {}) });
    // A finger has no Ctrl+Z: the toast is the undo, for a few seconds, as a dismissal's History line is after that.
    const closeToast = showToast(`${opts.words ?? CLEAR_WORDS[why]}. Click to undo.`, {
      onClick: () => { if (this.undo.includes(step)) { this.forget(step); this.undoStep(step); } closeToast(); },
    });
    const goneBefore = this.m.gone;
    const at = Date.now();
    this.m.gone = { ...goneBefore, ...Object.fromEntries(topics.map((t) => [t, { reason: why, at, batch: null }])) };
    this.m.applyLocal(messages, "dismissed");
    const writes = [this.m.sync(sid, () => feedApi().mark(sid, messages, "dismissed")), this.m.sync(sid, () => feedApi().gone(sid, topics, why))];
    void Promise.all(writes).then((done) => {
      if (done.every(Boolean) || this.m.disposed || this.host.deps.sessionId() !== sid) return;
      // One of the two writes may have landed (the dismissal without its reason): the card comes back for the daemon too,
      // and the undo has nothing to undo.
      this.m.gone = goneBefore;
      // The reason may have landed without the dismissal: lift it for the daemon too, or a reload hides the card again.
      void this.m.sync(sid, () => feedApi().unclear(sid, topics, null));
      this.m.restoreMarks(messages);
      this.forget(step);
      closeToast();
      // The card is back, so the held answer must not go.
      opts.cancel?.();
      if (opts.untick) this.m.setTicked(opts.untick, false);
      showToast("Could not save that. The card is back.");
    });
    return true;
  }

  /** A tiny yes/no was answered (a button, or a typed reply): the card leaves as any answered card does, and the answer is sent
   *  once its undo window has passed. Ctrl+Z or the toast inside that window takes the answer back. */
  answerTiny(key: string, text: string): void {
    const row = this.host.rows.get(key);
    const tiny = row?.tiny;
    if (!row || !tiny || row.reason || tiny.answer !== undefined || !this.host.deps.tiny) return;
    const question = isLongTitle(row.verdict) ? (row.text ?? "").trim() : row.verdict;
    const held = this.host.deps.tiny.answer(tiny, question, text);
    if (!this.clearAs([key], "answered", { cancel: held.undo })) held.undo();
  }

  /** An option pressed on another chat's question card (the Jarvis Feed): the card leaves as any answered card does and the answer is
   *  sent after the same undo window as a yes/no's. A label the card does not carry is no answer. */
  answerPick(key: string, text: string): void {
    const row = this.host.rows.get(key);
    const pick = row?.ask?.pick;
    if (!row || !pick || pick.kind === "secret" || row.reason || !pick.labels.includes(text) || !this.host.deps.tiny?.answerPick) return;
    const held = this.host.deps.tiny.answerPick(pick, text);
    this.pickKeys.set(pick.id, key);
    if (!this.clearAs([key], "answered", { cancel: held.undo })) held.undo();
  }

  /** Save (a typed `value`) or Cancel (`null`) on a secret card. Nothing is held and nothing can be undone: the daemon writes the value
   *  at once, so the card is not cleared as an answered one (no undo toast for a value that cannot come back). It leaves with the
   *  queue's ask once `TinySource` hides it. Resolves whether the daemon took it. */
  async answerSecret(key: string, value: string | null): Promise<boolean> {
    const row = this.host.rows.get(key);
    const pick = row?.ask?.pick;
    if (!row || pick?.kind !== "secret" || row.reason || !this.host.deps.tiny?.answerSecret) {
      // The card was redrawn or answered elsewhere while Joe typed: the field is already empty, so say the value was not kept.
      showToast("Not saved: the card changed. Paste the secret again.");
      return false;
    }
    return this.host.deps.tiny.answerSecret(pick, value);
  }

  /** The card key an option of prompt `id` was pressed on: that row is not drawn while the answer is held, so its key comes from here. */
  pickKey(id: string): string | undefined {
    return this.pickKeys.get(id);
  }

  /** Done or Snooze on a reminder card: the card leaves at once, as any cleared card does, and the daemon is told in the same breath.
   *  Ctrl+Z or the toast sends the daemon's one step back. A Done reads "Done" in History (the `ticked` reason's word); a snoozed card
   *  is no card until it is due again, so its toast says "Snoozed" and the History line goes with the card. */
  actReminder(key: string, kind: "done" | "snooze"): void {
    const row = this.host.rows.get(key);
    const ref = row?.reminder;
    if (!row || !ref || row.reason || ref.done || !this.host.deps.reminders) return;
    const held = this.host.deps.reminders.act(kind, ref.id, row.key, ref.chatId);
    const words = kind === "done" ? CLEAR_WORDS.ticked : "Snoozed for an hour";
    if (!this.clearAs([key], kind === "done" ? "ticked" : "opened", { cancel: held.undo, words })) held.undo();
  }

  /** Takes an answered, opened or ticked-off card back: its messages return, its `gone` mark lifts and the step it was cleared by is unticked. */
  private unclearAs(step: UndoStep): void {
    this.m.restoreMarks(step.keys);
    if (step.lift?.length) this.m.liftGone(step.lift);
    if (step.untick?.length) this.m.setTicked(step.untick, false);
  }

  /** A step was tapped. It flips at once on the node Joe touched (a re-draw keeps that node). The tick that completes the checklist
   *  clears the card, a beat later so the check is seen to land, and Ctrl+Z unticks it and brings the card back. */
  tick(key: string, stepKey: string, el: HTMLElement): void {
    const row = this.host.rows.get(key);
    if (!row || row.reason || row.live || !row.checklist) return;
    // Read the ticks Joe has made, not the drawn row: a quick second tap lands before the re-draw brings the first one in.
    const steps = row.checklist.map((s) => ({ ...s, ticked: Object.prototype.hasOwnProperty.call(this.m.ticked, s.key) }));
    const step = steps.find((s) => s.key === stepKey);
    if (!step) return;
    const on = !step.ticked;
    el.classList.toggle("is-ticked", on);
    el.setAttribute("aria-checked", String(on));
    if (on && completesWith(steps, stepKey)) {
      this.m.setTicked([stepKey], true);
      this.clearAs([key], "ticked", { how: "fade", delay: LAST_TICK_MS, untick: [stepKey] });
      return;
    }
    this.m.setTicked([stepKey], on);
  }

  /** Clear all: every card that is not pinned and not being checked goes at once, as one batch. The `gone` mark keeps a card away
   *  until something on it needs Joe again; the `dismissed` marks beside it are what the chat heads' counts read. */
  clearAll(): void {
    this.clearCards(clearableCards(this.host.shown()));
  }

  /** A day header's Clear: the same batch and undo as Clear all, for the cards drawn under that header (`keys`, read from the
   *  list as it stands, so a header drawn before midnight still clears the cards it sits over). */
  clearDay(keys: readonly string[]): void {
    const under = new Set(keys);
    this.clearCards(clearableCards(this.host.shown()).filter((r) => under.has(r.key)));
  }

  private clearCards(cards: FeedRow[]): void {
    const sid = this.host.deps.sessionId();
    if (!sid || cards.length === 0) return;
    const batch = batchOf(cards);
    cards.forEach((r, i) => this.host.leave(this.host.item(r.key), "swipe", staggerMs(i)));
    const step = this.remember({ keys: batch.messages, batch });
    const goneBefore = this.m.gone;
    const at = Date.now();
    this.m.gone = { ...goneBefore, ...Object.fromEntries(batch.topics.map((t) => [t, { reason: "cleared_all", at, batch: batch.id }])) };
    const putBack = this.m.applyLocal(batch.messages, "dismissed");
    this.closeClearedToast?.();
    const close = showClearedToast(cards.length, () => {
      if (!this.undo.includes(step)) {
        close();
        return;
      }
      this.forget(step);
      this.undoStep(step);
    });
    this.closeClearedToast = close;
    const writes: Promise<boolean>[] = [this.m.sync(sid, () => feedApi().mark(sid, batch.messages, "dismissed"))];
    if (batch.topics.length > 0) writes.push(this.m.sync(sid, () => feedApi().clear(sid, batch.topics, batch.id)));
    void Promise.all(writes).then((done) => {
      if (done.every(Boolean) || this.m.disposed || this.host.deps.sessionId() !== sid) return;
      // Nothing was cleared as far as the daemon knows: the cards come back and the undo has nothing to undo.
      this.m.gone = goneBefore;
      putBack();
      this.forget(step);
      close();
      showToast("Could not save that. The cards are back.");
    });
  }

  /** Takes a Clear all back: exactly the cards of its batch return, from the side they left. */
  private unclear(b: ClearBatch): void {
    const sid = this.host.deps.sessionId();
    this.closeClearedToast?.();
    this.closeClearedToast = null;
    if (!sid) return;
    const before = this.m.gone;
    const next: Record<string, FeedGone> = {};
    for (const [k, g] of Object.entries(before)) if (g.batch !== b.id) next[k] = g;
    this.m.gone = next;
    b.cards.forEach((k) => this.host.returning.add(k));
    const putBack = this.m.applyLocal(b.messages, "restored");
    const writes: Promise<boolean>[] = [this.m.sync(sid, () => feedApi().mark(sid, b.messages, "restored"))];
    if (b.topics.length > 0) writes.push(this.m.sync(sid, () => feedApi().unclear(sid, [], b.id)));
    void Promise.all(writes).then((done) => {
      if (done.every(Boolean) || this.m.disposed || this.host.deps.sessionId() !== sid) return;
      this.m.gone = before;
      putBack();
      showToast("Could not save that. The cards are still cleared.");
    });
  }
}
