// What the Feed's draft cards read besides the chat's own transcript: this chat's drafts store, the other
// projects' stores that the Jarvis Feed names, and rodge's waiting Gmail drafts. It owns the reads, their
// retry pauses and the store's change subscription; the dashboard asks it for the data and for a redraw
// through `schedule` (split out of chat-dashboard.ts, pc-1986).

import type { MessageDraft, RodgeDraftPointer } from "../../../types/ipc.generated";
import type { DashboardRows } from "../../../shared/chat/dashboard/history-prefix";
import { draftIdsOf, type DraftStoreSide } from "../../../shared/chat/dashboard/drafts-model";
import { invoke } from "../../../shared/ipc";
import { getTransport } from "../../../shared/transport";
import { readRodgeDrafts } from "./rodge-list";

export interface DraftsDeps {
  sessionId(): string | null | undefined;
  schedule(): void;
  /** The rows of the chat, the history prefix included: a draft deleted from the store is told apart by its id being asked for. */
  messages(): DashboardRows["messages"];
  /** The rodge cards open right now: words typed in one are not taken away by a failed refresh. */
  openRodgeIds(): readonly string[];
  /** A store changed outside a card edit: the Jarvis Feed's project rows read their own draft stores again too. */
  storeChanged?(): void;
}

export class DraftsSource {
  /** How long after a failed drafts store read the next one may run. A static so a test can shorten it. */
  static retryMs = 5000;

  /** The drafts store as last read, for the Feed's draft rows (drafts-model.ts). */
  store: DraftStoreSide | undefined;
  /** rodge's waiting Gmail drafts as pointer rows, for the Feed's rodge cards (rodge-drafts-model.ts). */
  rodge: RodgeDraftPointer[] = [];

  /** The draft ids the chat's rows named at the last read: a new one reads again.
   *  Null until the first read, which runs even with no draft row in view, since
   *  the chat's drafts can sit on an older history page. */
  private sig: string | null = null;
  /** After a failed read, when to try again (a read is cheap, a loop is not). */
  private retryAt = 0;
  /** Reads failed in a row. A chat the daemon does not know (a paired
   *  machine's mirrored one) fails every time, so retries stop after a few. */
  private fails = 0;
  /** Numbers each store read, so an older read that answers late never
   *  replaces a newer one. */
  private req = 0;
  private unlisten: (() => void) | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;
  /** The Jarvis Feed's draft cards of other projects: the drafts store is per project, so each writing chat's store is read for them. */
  foreign: MessageDraft[] = [];
  private foreignChats: string[] = [];
  private foreignSig = "";
  private foreignReq = 0;
  private foreignRetryAt = 0;
  /** The window got its focus back: rodge's list is read again, since a draft may have been sent or written in Gmail meanwhile. */
  private readonly onWindowFocus = (): void => void this.loadRodge(false);

  constructor(private readonly deps: DraftsDeps) {}

  /** Starts listening for store changes and reads rodge's list. */
  start(): void {
    void this.subscribe();
    window.addEventListener("focus", this.onWindowFocus);
    void this.loadRodge(false);
  }

  dispose(): void {
    this.disposed = true;
    window.removeEventListener("focus", this.onWindowFocus);
    this.unlisten?.();
    this.unlisten = null;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  /** Reads the drafts store whenever the chat names a draft the last read did
   *  not know, so a new draft shows the store's own version label at once. */
  ensure(messages: DashboardRows["messages"]): void {
    if (!this.deps.sessionId()) return;
    // Every row the Feed's draft rows read, those above the loaded page too: a draft
    // deleted from the store is told apart by its id being asked for.
    const ids = draftIdsOf(messages);
    const sig = ids.join(",");
    if (sig === this.sig || Date.now() < this.retryAt) return;
    this.sig = sig;
    void this.load(ids);
  }

  /** The drafts the Feed's cards look up: this chat's store, then the other projects' drafts the Jarvis Feed shows (its own copy of an id wins). */
  cards(): readonly MessageDraft[] {
    const own = this.store?.drafts ?? [];
    if (this.foreign.length === 0) return own;
    const have = new Set(own.map((d) => d.id));
    return [...own, ...this.foreign.filter((d) => !have.has(d.id))];
  }

  /** A card edit landed: this chat's store and, on the Jarvis Feed, the writing chats' stores are read again. */
  refresh(): void {
    void this.load(draftIdsOf(this.deps.messages()));
    void this.loadForeign();
  }

  /** The Jarvis chat's queue names drafts of other projects: their stores are read when that set changes. */
  ensureForeign(asks: readonly { kind: string; chatId: string; storeChat?: string; sourceId: string }[] | null | undefined): void {
    const own = this.deps.sessionId();
    // A draft this chat's own sub wrote in another project sits in that project's store, read through `storeChat`.
    const storeOf = (a: { chatId: string; storeChat?: string }): string => a.storeChat ?? a.chatId;
    const drafts = (asks ?? []).filter((a) => a.kind === "draft" && a.sourceId && a.chatId && storeOf(a) && storeOf(a) !== own);
    const sig = drafts.map((a) => `${storeOf(a)}:${a.sourceId}`).sort().join(",");
    if (sig === this.foreignSig || (sig !== "" && Date.now() < this.foreignRetryAt)) return;
    this.foreignSig = sig;
    this.foreignChats = [...new Set(drafts.map(storeOf))];
    if (this.foreignChats.length === 0) this.foreign = [];
    else void this.loadForeign();
  }

  /** Reads rodge's waiting drafts (rodge-list.ts shares the call between chat windows). The Feed draws again only when the rows changed. */
  async loadRodge(force: boolean): Promise<void> {
    let list = await readRodgeDrafts(force);
    if (this.disposed) return;
    // An unreadable rodge leaves no cards, except the ones open right now: words typed in one are not taken away
    // by a failed refresh, and its own Save or Send says what rodge answered.
    if (list === null) {
      const open = new Set(this.deps.openRodgeIds());
      list = this.rodge.filter((p) => open.has(p.id));
    }
    if (JSON.stringify(list) === JSON.stringify(this.rodge)) return;
    this.rodge = list;
    this.deps.schedule();
  }

  private async load(ids: readonly string[]): Promise<void> {
    const sid = this.deps.sessionId();
    if (!sid) return;
    const req = ++this.req;
    try {
      const view = await invoke<{ drafts: MessageDraft[] }>("list_message_drafts", { sessionId: sid }, { background: true });
      if (this.disposed || req !== this.req) return;
      this.fails = 0;
      this.store = { drafts: Array.isArray(view?.drafts) ? view.drafts : [], ids: [...ids], sessionId: sid };
      this.deps.schedule();
    } catch (err) {
      console.warn("[chat-dashboard] list_message_drafts failed", err);
      if (req !== this.req || ++this.fails >= 3) return;
      const delay = DraftsSource.retryMs * 2 ** (this.fails - 1);
      this.sig = null;
      this.retryAt = Date.now() + delay;
      setTimeout(() => this.deps.schedule(), delay + 50);
    }
  }

  private async loadForeign(): Promise<void> {
    const chats = this.foreignChats;
    if (chats.length === 0) return;
    const req = ++this.foreignReq;
    const reads = await Promise.all(chats.map((sessionId) =>
      invoke<{ drafts: MessageDraft[] }>("list_message_drafts", { sessionId }, { background: true }).then((v) => (Array.isArray(v?.drafts) ? v.drafts : []), () => null)));
    if (this.disposed || req !== this.foreignReq) return;
    // A chat whose store could not be read keeps its earlier drafts; the next derive after the pause reads again.
    if (reads.some((r) => r === null)) {
      this.foreignSig = "";
      this.foreignRetryAt = Date.now() + DraftsSource.retryMs;
    }
    const fresh = reads.flatMap((r) => r ?? []);
    const older = reads.some((r) => r === null) ? this.foreign.filter((d) => !fresh.some((f) => f.id === d.id)) : [];
    this.foreign = [...fresh, ...older];
    this.deps.schedule();
  }

  /** A copy, a card edit or a later revise changes the store: read it again.
   *  Kebab, not the snake_case name the daemon publishes (see chat-draft-card.ts). */
  private async subscribe(): Promise<void> {
    try {
      const un = await getTransport().listen("message-drafts-changed", () => {
        if (this.timer !== null) return;
        this.timer = setTimeout(() => {
          this.timer = null;
          this.refresh();
          this.deps.storeChanged?.();
        }, 150);
      });
      if (this.disposed) un();
      else this.unlisten = un;
    } catch (err) {
      console.warn("[chat-dashboard] listen(message-drafts-changed) failed", err);
    }
  }
}
