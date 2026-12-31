// The tiny yes/no cards' source (PLAN-topic-cards.md round 12): reads the daemon's pending prompts for the shown chat,
// keeps the ones Joe answered, and sends an answer once its undo window has passed. The daemon publishes no frame for a
// tiny question (nothing may draw a floating card), so a read is the only way the Feed learns of one. On the phone the
// prompt feed already reads the pending set every few seconds for the floating cards, and this source takes those
// snapshots (pending-snapshot.ts) instead of reading on its own, which doubled the requests. The desktop has no such
// feed and reads over the local pipe: on every derive (spaced out), on a timer while the dashboard is open, and when the
// window gets its focus back.
//
// An answer is not sent at the tap. The card leaves at once and Ctrl+Z (or the toast) brings it back, which is only
// honest if nothing has reached Claude yet; the send follows `TINY_UNDO_MS` later, or sooner when the dashboard goes
// (another chat, a hidden window, a reload), so an answer is never lost to the wait.

import { invoke } from "../../../shared/ipc";
import { lastPendingSnapshot, onPendingSnapshot, pendingFeedActive, requestPendingSnapshot } from "../permission-modal/pending-snapshot";
import { showToast } from "../../../shared/toast";
import type { AskPick, TinyRef } from "../../../shared/chat/dashboard/feed-model";
import { askPicksOf, PERMISSION_ALLOW, tinyAnswerWords, tinyPromptsOf, type TinyAnswered, type TinyPrompt, type TinySide } from "../../../shared/chat/dashboard/tiny-model";
import { isPromptClosedError } from "../../../shared/prompt-closed-error";

/** How long an answer waits for an undo. */
export const TINY_UNDO_MS = 6000;
/** The timer's read, while the dashboard is open. */
const POLL_MS = 5000;
/** Derives can come in bursts (a streaming chat): reads are never closer than this. */
const MIN_GAP_MS = 2500;

export interface TinyDeps {
  sessionId(): string | null;
  /** The shown chat's Feed holds every chat's yes/no questions, not only its own window's (the Jarvis chat). */
  everyChat?(): boolean;
  /** The dashboard derives again. */
  schedule(): void;
  /** An answer never reached the daemon (the link failed): the card comes back as the question it was. */
  unsent(id: string): void;
}

interface Pending {
  /** The chat whose Feed showed the card: a failed send restores the card only while that chat is still shown. */
  chat: string | null;
  timer: ReturnType<typeof setTimeout>;
  ref: TinyRef;
  question: string;
  text: string;
  /** An ordinary question's button (not a tiny yes/no): sent through `respond_question`, like the question card's own answer. */
  pick?: AskPick;
}

/** What `respond_tiny_question` answers (daemon/methods/tiny_question.rs). */
interface TinyReply {
  ok?: boolean;
  error?: string;
  delivered?: boolean;
}

export class TinySource {
  private open: TinyPrompt[] = [];
  /** The ordinary questions a button can answer, on the Jarvis chat only (its Feed holds every chat's asks). */
  private picks: AskPick[] = [];
  /** Prompt ids answered by a button, hidden from the queue's asks until the daemon drops them (see `TinySide.hidden`). */
  private readonly hidden = new Set<string>();
  private readonly answered = new Map<string, TinyAnswered>();
  private readonly firstSeen = new Map<string, number>();
  private readonly pending = new Map<string, Pending>();
  private chat: string | null = null;
  private readAt = 0;
  private reading = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  /** The phone's subscription to the prompt feed's snapshots, in place of the timer. */
  private unsubscribe: (() => void) | null = null;
  private disposed = false;
  private readonly onFocus = (): void => void this.read(true);
  private readonly onHide = (): void => {
    if (document.visibilityState === "hidden") this.flush();
  };
  private readonly onPageHide = (): void => this.flush();

  constructor(private readonly deps: TinyDeps) {}

  /** What the derive reads. */
  side(): TinySide {
    return { open: this.open, answered: [...this.answered.values()], picks: this.picks, hidden: [...this.hidden] };
  }

  /** Called before each derive: follows the shown chat and reads again when the last read is old enough. */
  ensure(): void {
    if (this.disposed) return;
    const sid = this.deps.sessionId();
    // A rebuild can leave the id unset for a moment: that is not another chat, and it must not cut an undo window short.
    if (!sid) return;
    const changed = sid !== this.chat;
    if (changed) this.reset(sid);
    if (pendingFeedActive()) {
      if (this.unsubscribe === null) {
        this.unsubscribe = onPendingSnapshot((list) => this.apply(list));
        // A timer started before the feed registered would only wake to read nothing.
        if (this.timer !== null) clearInterval(this.timer);
        this.timer = null;
        this.listen();
      }
      // The feed's last snapshot is at most a few seconds old: a newly shown chat draws from it at once.
      const last = lastPendingSnapshot();
      if (changed && last !== undefined) this.apply(last);
      return;
    }
    if (this.timer === null && typeof window !== "undefined") {
      this.timer = setInterval(() => void this.read(false), POLL_MS);
      this.listen();
    }
    void this.read(false);
  }

  private listen(): void {
    if (typeof window === "undefined") return;
    window.addEventListener("focus", this.onFocus);
    window.addEventListener("pagehide", this.onPageHide);
    document.addEventListener("visibilitychange", this.onHide);
  }

  /** Another chat is shown: what waited to be sent goes first, and nothing of the last chat's cards carries over. */
  private reset(sid: string | null): void {
    this.flush();
    this.chat = sid;
    this.open = [];
    this.picks = [];
    // `hidden` survives a chat switch: switching back before the daemon drops an answered ask must not redraw its card with live buttons.
    this.answered.clear();
    this.firstSeen.clear();
    this.readAt = 0;
  }

  private async read(force: boolean): Promise<void> {
    const sid = this.chat;
    if (this.disposed || !sid) return;
    if (pendingFeedActive()) {
      // The feed reads for both; only an explicit need (focus, an answer sent) asks it to read now.
      if (force) requestPendingSnapshot();
      return;
    }
    if (this.reading) return;
    if (!force && (Date.now() - this.readAt < MIN_GAP_MS || (typeof document !== "undefined" && document.visibilityState === "hidden"))) return;
    this.reading = true;
    this.readAt = Date.now();
    try {
      const list = await invoke<unknown>("list_pending_prompts", undefined, { background: true });
      if (this.disposed || this.chat !== sid) return;
      this.apply(list);
    } catch (err) {
      console.warn("[feed] reading the tiny yes/no questions failed; the cards stay as they were", err);
    } finally {
      this.reading = false;
    }
  }

  /** One pending-set snapshot, from this source's own read or the phone's prompt feed. */
  private apply(list: unknown): void {
    const sid = this.chat;
    if (this.disposed || !sid) return;
    const every = this.deps.everyChat?.() ?? false;
    const next = tinyPromptsOf(list, sid, this.firstSeen, Date.now(), every);
    for (const p of next) this.firstSeen.set(p.id, p.at);
    const picks = every ? askPicksOf(list) : [];
    const sig = (l: readonly TinyPrompt[]): string => l.map((p) => `${p.id}@${p.at}`).join("|");
    const pickSig = (l: readonly AskPick[]): string => l.map((p) => `${p.id}:${p.kind ?? ""}:${p.labels.join(",")}:${p.facts ?? ""}`).join("|");
    if (sig(next) === sig(this.open) && pickSig(picks) === pickSig(this.picks)) return;
    this.open = next;
    this.picks = picks;
    this.deps.schedule();
  }

  /** Joe answered: the card is answered now, and the answer is sent after the undo window. Returns what undoes it. */
  answer(ref: TinyRef, question: string, text: string): { undo: () => boolean } {
    const words = tinyAnswerWords(text);
    const prompt = this.open.find((p) => p.id === ref.id) ?? this.answered.get(ref.id);
    this.answered.set(ref.id, { id: ref.id, asker: ref.asker, question, at: prompt?.at ?? Date.now(), answer: words });
    const timer = setTimeout(() => void this.send(ref.id), TINY_UNDO_MS);
    const mine: Pending = { chat: this.chat, timer, ref, question, text: words };
    this.pending.set(ref.id, mine);
    return {
      // False once the answer has gone: the card cannot come back to a question Claude was already told. Bound to this
      // answer, never looked up by id, so an old undo cannot cancel a later answer to the same question.
      undo: () => {
        if (this.pending.get(ref.id) !== mine) return false;
        clearTimeout(mine.timer);
        this.pending.delete(ref.id);
        this.answered.delete(ref.id);
        this.deps.schedule();
        return true;
      },
    };
  }

  /** Joe pressed an option on another chat's ordinary question card: held for the same undo window as a yes/no, then answered the
   *  way that chat's own question card answers (`respond_question`, then the answer message unless the model already has it). The
   *  card's own row leaves through the Feed's clearing, so nothing is added to `answered`. */
  answerPick(pick: AskPick, text: string): { undo: () => boolean } {
    const ref: TinyRef = { id: pick.id, asker: pick.asker };
    const timer = setTimeout(() => void this.send(pick.id), TINY_UNDO_MS);
    const mine: Pending = { chat: this.chat, timer, ref, question: pick.question, text, pick };
    this.pending.set(pick.id, mine);
    this.hidden.add(pick.id);
    this.deps.schedule();
    return {
      undo: () => {
        if (this.pending.get(pick.id) !== mine) return false;
        clearTimeout(mine.timer);
        this.pending.delete(pick.id);
        this.hidden.delete(pick.id);
        this.deps.schedule();
        return true;
      },
    };
  }

  /** Joe typed a secret into another chat's card (or cancelled it: `value` null). Sent at once and never held: an undo window would
   *  keep the value in memory, and a saved secret cannot be taken back. The value lives in this call's own variable only. Resolves
   *  whether the daemon took it; a refusal (a refused target, a failed write) shows its words and the card stays. */
  async answerSecret(pick: AskPick, value: string | null): Promise<boolean> {
    try {
      await invoke<boolean>("respond_secret", { requestId: pick.id, value, cancelled: value === null });
    } catch (err) {
      showToast(`Not saved: ${err instanceof Error ? err.message : "the daemon refused it"}`);
      return false;
    }
    // The queue still lists the card for a moment, and the card must not come back in between.
    this.hidden.add(pick.id);
    try {
      const { markPendingPromptAnswered } = await import("../permission-modal/gating");
      markPendingPromptAnswered(pick.asker, pick.id);
    } catch (err) {
      console.warn("[feed] could not mark the answered prompt", err);
    }
    this.deps.schedule();
    this.readAt = 0;
    void this.read(true);
    return true;
  }

  /** Sends every answer still waiting (the dashboard is going, or the window is hidden). */
  flush(): void {
    for (const id of [...this.pending.keys()]) void this.send(id);
  }

  private async send(id: string): Promise<void> {
    const p = this.pending.get(id);
    if (!p) return;
    clearTimeout(p.timer);
    this.pending.delete(id);
    if (p.pick) {
      await this.sendPick(id, p);
      return;
    }
    let reply: TinyReply;
    try {
      reply = await invoke<TinyReply>("respond_tiny_question", { id, sessionId: p.ref.asker, answer: p.text });
    } catch (err) {
      // The link failed: nothing reached the daemon, so the question is still open and the card comes back.
      console.warn("[feed] respond_tiny_question failed", err);
      if (this.disposed || p.chat !== this.chat) {
        showToast("Your answer could not be sent. The question is still waiting in its chat.");
        return;
      }
      showToast("Your answer could not be sent. The question is back in the Feed.");
      this.answered.delete(id);
      this.deps.unsent(id);
      return;
    }
    if (reply.ok !== true) {
      // The daemon holds no such question any more (answered in another window, or the chat ended): the card stays answered.
      showToast(`Not sent: ${reply.error ?? "the daemon refused it"}`);
      return;
    }
    // The answer reaches the model as the ordinary answer message, unless the daemon already put it in-band.
    if (reply.delivered !== true) await this.tell(p);
    this.readAt = 0;
    void this.read(true);
  }

  /** The ordinary question card's answer path (permission-modal/question-submit.ts `deliverAnswer`), for a card that is not the
   *  one on screen: `respond_question` settles it, and the answer travels as the usual message unless it went in-band. */
  private async sendPick(id: string, p: Pending): Promise<void> {
    try {
      let delivered = false;
      if (p.pick?.kind === "permission") {
        // The permission card's own answer (permission-modal/permission-card.ts): in-band, so no answer message follows. The input
        // goes back exactly as the card showed it.
        const allow = p.text === PERMISSION_ALLOW;
        await invoke("respond_permission", {
          id, sessionId: p.ref.asker, behavior: allow ? "allow" : "deny", updatedInput: allow ? (p.pick.input ?? {}) : null, message: allow ? null : "Denied by user.",
        });
        delivered = true;
      } else {
        delivered = (await invoke<boolean>("respond_question", {
          id, sessionId: p.ref.asker, answers: { [p.question]: p.text }, skipped: false, requireOpen: true,
        })) === true;
      }
      // The floating card of the Jarvis window, if it is up, must not come back from a snapshot read before this answer.
      // Its own try: a failed import must not turn an answer the daemon already took into a restored card with no message sent.
      try {
        const { markPendingPromptAnswered } = await import("../permission-modal/gating");
        markPendingPromptAnswered(p.ref.asker, id);
      } catch (err) {
        console.warn("[feed] could not mark the answered prompt", err);
      }
      if (!delivered) await this.tell(p);
    } catch (err) {
      if (isPromptClosedError(err)) {
        showToast("Nothing was sent: this question was already closed on your PC.");
        return;
      }
      console.warn("[feed] answering a question failed", err);
      // `hidden` outlives a chat switch, so the unanswered ask must leave it here too or the Feed never shows it again.
      this.hidden.delete(id);
      if (this.disposed || p.chat !== this.chat) {
        showToast("Your answer could not be sent. The question is still waiting in its chat.");
        return;
      }
      showToast("Your answer could not be sent. The question is back in the Feed.");
      this.deps.unsent(id);
      return;
    }
    this.readAt = 0;
    void this.read(true);
  }

  private async tell(p: Pending): Promise<void> {
    const { formatAnswersAsMessage } = await import("../permission-modal/question-state");
    const { auqAnswerSentinel } = await import("../../../shared/chat/chat-transforms");
    const { resolveCwdForSession } = await import("../permission-modal/gating");
    const { holdWhileBusy } = await import("../permission-modal/question-submit");
    const { isSessionBusyError } = await import("../../../shared/session-busy");
    const text = `${auqAnswerSentinel(p.ref.id)}${formatAnswersAsMessage([{ question: p.question }], { [p.question]: p.text })}`;
    const blocks = [{ type: "text" as const, text }];
    const sid = p.ref.asker;
    try {
      await invoke("send_message", { sessionId: sid, cwd: resolveCwdForSession(sid) ?? ".", blocks });
    } catch (err) {
      // A chat still mid-turn takes the answer on its held queue, as every question card's answer does.
      if (isSessionBusyError(err) && (await holdWhileBusy(sid, blocks))) return;
      console.warn("[feed] sending a yes/no answer failed", err);
      showToast(`Answer delivery failed: ${String(err)}`);
    }
  }

  dispose(): void {
    this.flush();
    this.disposed = true;
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    this.unsubscribe?.();
    this.unsubscribe = null;
    if (typeof window !== "undefined") {
      window.removeEventListener("focus", this.onFocus);
      window.removeEventListener("pagehide", this.onPageHide);
      document.removeEventListener("visibilitychange", this.onHide);
    }
  }
}
