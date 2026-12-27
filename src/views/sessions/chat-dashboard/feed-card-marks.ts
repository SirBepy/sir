// The Feed's marks: what Joe dismissed, restored, saw, pinned, muted, cleared and ticked, kept in memory, read from the
// daemon (`feed_marks`) and written back one mark at a time. FeedCard owns the DOM and asks this class what is hidden;
// feed-card-clearing.ts holds the actions (dismiss, clear, mute) that animate a row and then write a mark here.

import { showToast } from "../../../shared/toast";
import type { FeedLegacyCard, FeedRow } from "../../../shared/chat/dashboard/feed-model";
import type { TopicMarks } from "../../../shared/chat/dashboard/topic-model";
import { cachedSide, rememberSide } from "./answers-api";
import { feedApi, knownMarks, rememberMarks, type FeedGone, type FeedMarkMaps } from "./feed-api";
import { needsSeenMark } from "./feed-seen";

/** After a failed read of the marks, how long before the next draw tries again. */
const RETRY_MS = 20_000;

/** What the marks need from the card that draws the rows. */
export interface MarksHost {
  sessionId(): string | null;
  /** The old Waiting removals of a chat that the daemon has not been told yet; `done` records the upload. */
  legacy(sessionId: string): { keys: string[]; done(): void };
  /** The dashboard derives again (a mark changed what is live). */
  schedule(): void;
  draw(): void;
  /** The dashboard now shows another chat: the card forgets the last chat's rows and open state, and resets these marks too. */
  resetForOtherChat(): void;
  /** The marks became known for the chat: the first rows drawn after this animate in. */
  becameReady(): void;
  /** The drawn cards by key, and which card each message key belongs to (both owned by the card, never replaced). */
  readonly rows: Map<string, FeedRow>;
  readonly cardOfMark: Map<string, string>;
  /** Cards just brought back: they slide in from the side they were swiped to. */
  readonly returning: Set<string>;
}

export class FeedMarks {
  dismissed = new Set<string>();
  restored = new Set<string>();
  /** Topic key to when Joe opened or tapped the card (ms): the daemon's `seen` marks, plus the ones just written. */
  seen: Record<string, number> = {};
  /** Topic key to when Joe pinned or muted the card, and to why it left (a Clear all): the daemon's marks, plus the ones just written. */
  pinned: Record<string, number> = {};
  muted: Record<string, number> = {};
  gone: Record<string, FeedGone> = {};
  /** Checklist step key to when Joe ticked it: the daemon's marks, plus the ones just written. */
  ticked: Record<string, number> = {};
  /** The legacy cards of this chat, kept by the daemon with the marks and never written from here. */
  legacy: FeedLegacyCard[] = [];
  marksObj: TopicMarks = { dismissed: this.dismissed, restored: this.restored };
  loadedFor: string | null = null;
  private loadingFor: string | null = null;
  /** Counts resets: a read that began before one belongs to a chat view that is gone, even when Joe came back to the same chat. */
  private epoch = 0;
  /** The one flag the draw waits on: the chat whose dismissed state is known (remembered from an earlier visit, read, or failed to read). No row of a chat is drawn before this names it, however slow the daemon is, so a dismissed row never flashes. */
  marksReadyFor: string | null = null;
  /** The chat whose rows are drawn. */
  private shownFor: string | null = null;
  /** Counts Joe's marks: a read that began before one must not overwrite it. */
  gen = 0;
  /** Marks sent so far, and how many of them are not answered yet. */
  private sent = 0;
  /** Writes reach the daemon one at a time: it serves concurrent calls in any order, and the newest reply (the only one read)
   *  holds only the writes it had already seen, so a restore's two writes sent together could drop the first from the screen. */
  private tail: Promise<unknown> = Promise.resolve();
  inflight = 0;
  /** After a failed read, not before this time (ms). */
  private retryAt = 0;
  disposed = false;

  constructor(private readonly host: MarksHost) {}

  dispose(): void {
    this.disposed = true;
  }

  /** The dashboard now shows another chat: nothing of the last one's marks may carry over. */
  reset(): void {
    this.setMarks({ dismissed: {}, restored: {} });
    this.loadedFor = null;
    this.marksReadyFor = null;
    this.retryAt = 0;
    this.loadingFor = null;
    this.epoch++;
    this.gen++;
  }

  /** Also called before each derive: a legacy card can be the only thing a chat's Feed holds, and the
   *  last chat's cards must not reach this one's derive. */
  ensureLoaded(): void {
    const sid = this.host.sessionId();
    if (!sid) return;
    // Before the retry pause: the reset ends the pause, which belongs to the chat whose read failed.
    if (this.shownFor !== null && this.shownFor !== sid) this.host.resetForOtherChat();
    this.shownFor = sid;
    if (this.loadedFor === sid || this.loadingFor === sid || Date.now() < this.retryAt) return;
    this.loadingFor = sid;
    const gen = this.gen;
    const epoch = this.epoch;
    // A chat seen before in this window draws from what it knew, and the read below only corrects it. A first visit
    // draws nothing until the read answers (or fails), however long that takes: a timer that drew the rows anyway
    // showed every cleared card for a moment and then took them away.
    const remembered = knownMarks(sid);
    if (remembered && this.marksReadyFor !== sid) {
      this.setMarks(remembered, sid, this.host.legacy(sid).keys);
      this.markReady(sid);
    }
    feedApi().load(sid, remembered ? { background: true } : undefined)
      .then((maps) => {
        if (this.disposed || this.host.sessionId() !== sid || epoch !== this.epoch) return;
        // Joe acted while the read was out: a reply to his mark carries the whole state, so this older one is dropped.
        if (gen === this.gen && this.inflight === 0) this.setMarks(maps, sid, this.host.legacy(sid).keys);
        this.loadedFor = sid;
        this.markReady(sid);
        void this.uploadLegacy(sid);
        this.host.schedule();
      })
      .catch((err) => {
        if (!this.disposed && this.host.sessionId() === sid && epoch === this.epoch) {
          this.retryAt = Date.now() + RETRY_MS;
          // A first visit shows its rows rather than never (the next successful read hides the dismissed ones again); a
          // chat drawn from remembered marks keeps them. The derive after the pause below carries the count along and
          // cannot read again before the pause ends.
          this.markReady(sid);
          this.host.draw();
          this.host.schedule();
        }
        console.warn("[feed] reading the dismissed rows failed; they show again until it works", err);
      })
      .finally(() => {
        if (this.loadingFor === sid && epoch === this.epoch) this.loadingFor = null;
      });
  }

  /** Another window may have dismissed or restored rows: the daemon pushes nothing, so focus reads again. */
  async reread(): Promise<void> {
    const sid = this.host.sessionId();
    if (this.disposed || !sid || this.loadedFor !== sid || this.inflight > 0) return;
    const gen = this.gen;
    try {
      const maps = await feedApi().load(sid, { background: true });
      if (this.disposed || this.host.sessionId() !== sid || gen !== this.gen || this.inflight > 0) return;
      const { dismissed: before, restored, legacy } = this;
      const topicsBefore = this.topicMarksSig();
      this.setMarks(maps, sid, this.host.legacy(sid).keys);
      const back = [...before].filter((k) => !this.dismissed.has(k));
      const sameCards = legacy.map((c) => c.key).join() === this.legacy.map((c) => c.key).join();
      if (back.length === 0 && this.dismissed.size === before.size && this.restored.size === restored.size && sameCards && topicsBefore === this.topicMarksSig()) return;
      // `returning` holds card keys, and a mark is stored under a message key.
      back.forEach((k) => this.host.returning.add(this.host.cardOfMark.get(k) ?? k));
      this.host.schedule();
    } catch (err) {
      console.warn("[feed] reading the dismissed rows again failed; they stay as they were", err);
    }
  }

  private markReady(sid: string): void {
    if (this.marksReadyFor === sid) return;
    this.marksReadyFor = sid;
    this.host.becameReady();
  }

  /** No chat to ask about counts as ready: there is nothing to wait for. */
  ready(): boolean {
    const sid = this.host.sessionId();
    return !sid || this.marksReadyFor === sid;
  }

  /** The old Waiting removals live in localStorage: they go up once per chat, through feed_mark. */
  private async uploadLegacy(sid: string): Promise<void> {
    const legacy = this.host.legacy(sid);
    if (legacy.keys.length === 0) return;
    // Kept locally on failure: the next load uploads it again, and the dashboard still hides it meanwhile.
    if (await this.sync(sid, () => feedApi().mark(sid, legacy.keys, "dismissed"))) legacy.done();
  }

  /** Sends one mark. Replies can land out of order, so only the reply to the newest mark is read: it holds the daemon's
   *  whole state after every earlier mark, while an older reply would drop a mark Joe made since. */
  async sync(sid: string, write: () => Promise<FeedMarkMaps>): Promise<boolean> {
    const seq = ++this.sent;
    // An idle line sends in the tick of the click that made the write; only a write behind another waits.
    const behind = this.inflight > 0;
    this.inflight++;
    try {
      const run = behind ? this.tail.then(write) : write();
      this.tail = run.catch(() => undefined);
      const maps = await run;
      if (this.disposed) return true;
      // The reply belongs to this chat even when Joe has moved on: the copy a return to it draws from must not predate his mark.
      if (seq === this.sent) rememberMarks(sid, maps);
      if (this.host.sessionId() !== sid) return true;
      if (seq === this.sent) {
        this.setMarks(maps, sid);
        this.host.schedule();
      }
      return true;
    } catch (err) {
      console.warn("[feed] saving a mark failed", err);
      return false;
    } finally {
      this.inflight--;
    }
  }

  /** `pending`: the old Waiting removals not uploaded yet. They count as dismissed from the first draw, or the rows they hid would show until the upload is answered. */
  private setMarks(maps: FeedMarkMaps, sid?: string, pending: readonly string[] = []): void {
    if (sid) rememberMarks(sid, maps);
    this.dismissed = new Set(Object.keys(maps.dismissed));
    for (const k of pending) if (!(k in maps.restored)) this.dismissed.add(k);
    this.restored = new Set(Object.keys(maps.restored));
    this.legacy = maps.recaps ?? [];
    this.seen = { ...maps.seen };
    this.pinned = { ...maps.pinned };
    this.muted = { ...maps.muted };
    this.gone = { ...maps.gone };
    this.ticked = { ...maps.ticked };
    this.marksObj = this.freshMarks();
    // The chat head's unread count reads the answers store's copy.
    const side = sid ? cachedSide(sid) : undefined;
    if (sid && side) {
      side.store.dismissed = { ...maps.dismissed };
      side.store.restored = { ...maps.restored };
      rememberSide(sid, side);
    }
  }

  freshMarks(): TopicMarks {
    return { dismissed: this.dismissed, restored: this.restored, legacy: this.legacy, seen: this.seen, pinned: this.pinned, muted: this.muted, gone: this.gone, ticked: this.ticked };
  }

  /** Joe opened or tapped a card: it is seen, so it fades once nothing on it needs him. Never by being on screen. */
  markSeen(key: string): void {
    const sid = this.host.sessionId();
    const row = this.host.rows.get(key);
    if (!sid || !row || !needsSeenMark(row, this.seen)) return;
    const before = this.seen[key];
    const stamp = Date.now();
    // The fade starts at once; a failed write puts this card back as it was and touches no other mark.
    this.seen = { ...this.seen, [key]: stamp };
    this.marksObj = this.freshMarks();
    this.gen++;
    this.host.schedule();
    void this.sync(sid, () => feedApi().mark(sid, [key], "seen")).then((ok) => {
      if (ok || this.disposed || this.host.sessionId() !== sid) return;
      if (this.seen[key] !== stamp) return;
      const next = { ...this.seen };
      if (before === undefined) delete next[key];
      else next[key] = before;
      this.seen = next;
      this.marksObj = this.freshMarks();
      this.host.schedule();
    });
  }

  /** Restores messages by the keys their marks are stored under (an undo step holds those, not the cards'). */
  restoreMarks(keys: string[]): void {
    const sid = this.host.sessionId();
    if (!sid || keys.length === 0) return;
    const revert = this.applyLocal(keys, "restored");
    void this.send(sid, keys, "restored", revert);
  }

  /** Moves the keys to `state` in memory and returns the call that puts each one back exactly where it was. A failed
   *  dismiss of a row that was in neither set must not leave it in `restored`, a mark the daemon never got. */
  applyLocal(keys: string[], state: "dismissed" | "restored"): () => void {
    const was = keys.map((k) => [k, this.dismissed.has(k), this.restored.has(k)] as const);
    const from = state === "dismissed" ? this.restored : this.dismissed;
    const to = state === "dismissed" ? this.dismissed : this.restored;
    for (const k of keys) {
      from.delete(k);
      to.add(k);
      // `returning` names cards: a restored card slides in from the side it was swiped to.
      const card = this.host.cardOfMark.get(k) ?? k;
      if (state === "restored") this.host.returning.add(card);
      else this.host.returning.delete(card);
    }
    this.marksObj = this.freshMarks();
    this.gen++;
    this.host.schedule();
    return () => {
      for (const [k, d, r] of was) {
        if (d) this.dismissed.add(k); else this.dismissed.delete(k);
        if (r) this.restored.add(k); else this.restored.delete(k);
      }
      this.marksObj = this.freshMarks();
      this.gen++;
      this.host.schedule();
    };
  }

  async send(sid: string, keys: string[], state: "dismissed" | "restored", revert: () => void): Promise<void> {
    if (await this.sync(sid, () => feedApi().mark(sid, keys, state)) || this.disposed || this.host.sessionId() !== sid) return;
    revert();
    showToast("Could not save that. The row is back.");
  }

  /** The pins, mutes and Clear all batches as one string: the focus re-read compares it to know a mark moved. */
  private topicMarksSig(): string {
    const gone = Object.entries(this.gone).map(([k, g]) => `${k}@${g.at}#${g.batch ?? ""}`).sort();
    return JSON.stringify([Object.keys(this.pinned).sort(), Object.keys(this.muted).sort(), gone, Object.keys(this.ticked).sort()]);
  }

  /** Writes one change of a topic mark and takes it back, with a word, if the daemon refuses it. */
  async writeTopicMark(sid: string, write: () => Promise<FeedMarkMaps>, revert: () => void, failure: string): Promise<void> {
    if (await this.sync(sid, write) || this.disposed || this.host.sessionId() !== sid) return;
    revert();
    showToast(failure);
  }

  markedLocally(): void {
    this.marksObj = this.freshMarks();
    this.gen++;
    this.host.schedule();
  }

  setPinned(keys: string[], on: boolean): void {
    const sid = this.host.sessionId();
    if (!sid || keys.length === 0) return;
    const before = this.pinned;
    const next = { ...before };
    for (const k of keys) {
      if (on) next[k] ??= Date.now();
      else delete next[k];
    }
    this.pinned = next;
    this.markedLocally();
    void this.writeTopicMark(sid, () => feedApi().mark(sid, keys, on ? "pinned" : "unpinned"), () => { this.pinned = before; this.markedLocally(); }, "Could not save that pin.");
  }

  setMuted(keys: string[], on: boolean, failed?: () => void): void {
    const sid = this.host.sessionId();
    if (!sid || keys.length === 0) return;
    const before = this.muted;
    const next = { ...before };
    for (const k of keys) {
      if (on) next[k] ??= Date.now();
      else delete next[k];
    }
    this.muted = next;
    this.markedLocally();
    void this.writeTopicMark(sid, () => feedApi().mark(sid, keys, on ? "muted" : "unmuted"), () => { this.muted = before; this.markedLocally(); failed?.(); }, "Could not save that mute.");
  }

  setTicked(keys: string[], on: boolean): void {
    const sid = this.host.sessionId();
    if (!sid || keys.length === 0) return;
    const before = this.ticked;
    const next = { ...before };
    for (const k of keys) {
      if (on) next[k] ??= Date.now();
      else delete next[k];
    }
    this.ticked = next;
    this.markedLocally();
    void this.writeTopicMark(sid, () => feedApi().mark(sid, keys, on ? "ticked" : "unticked"), () => { this.ticked = before; this.markedLocally(); }, "Could not save that tick.");
  }

  /** A topic Joe brings back from History stops being held by its `gone` mark. */
  liftGone(keys: string[]): void {
    const sid = this.host.sessionId();
    if (!sid) return;
    const before = this.gone;
    const next = { ...before };
    for (const k of keys) delete next[k];
    this.gone = next;
    this.markedLocally();
    void this.writeTopicMark(sid, () => feedApi().unclear(sid, keys, null), () => { this.gone = before; this.markedLocally(); }, "Could not save that. The card is gone again.");
  }
}
