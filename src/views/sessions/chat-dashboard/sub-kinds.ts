// What the daemon stored on each sub's brief that the Plan card draws: its kind (the icon), its
// feature (which line it belongs to), its task (the line under a queued chat's header) and the first message it is
// sent (a queued chat's Chat tab). Read once per sub through `get_sub_brief`; until a read lands the card draws the kind the
// sub's name suggests (chat-kinds.ts `guessKind`), so a row never waits on it. The feature is different:
// it decides which line a chat is on, so the Plan and Done lines leave a sub out until its read settled
// (`waiting`) instead of drawing it on a line of its own that a moment later merges.

import { invoke } from "../../../shared/ipc";
import { normalizeKind, type ChatKind } from "../../../shared/chat/chat-kinds";
import { rememberSubKind } from "../chat-kind-glyph";

interface BriefReply {
  brief: { task?: string; kind?: string; feature?: string | null; first_message?: string | null } | null;
}

/** How long the Plan card waits for a brief that has not answered before it groups by names. */
const READ_GIVE_UP_MS = 2500;

export class SubKinds {
  /** Sub id to its stored kind; a sub whose brief names none (a chat the user started) has no entry. */
  readonly kinds = new Map<string, ChatKind>();
  /** Sub id to the feature its brief named; a sub whose brief names none has no entry. */
  readonly features = new Map<string, string>();
  /** Sub id to the first line of its brief's task, "" when it has none. */
  readonly tasks = new Map<string, string>();
  /** Sub id to the first message the sub is sent, as its brief composes it. Only a sub whose read landed has an entry: a
   *  paired machine's read is refused (`{brief:null}`), and the card then says the message is on the PC. */
  readonly messages = new Map<string, string>();
  private readonly asked = new Set<string>();
  /** Subs whose one second read was already spent. */
  private readonly retried = new Set<string>();
  /** Subs whose read ended (landed, failed or timed out): their feature is as known as it will get. */
  private readonly settled = new Set<string>();
  /** The subs of the first non-empty `ensure`: the first draw waits for all of them, so no line is drawn from a
   *  half-read set and later re-keyed into a merged one. Null before the first call. */
  private initial: Set<string> | null = null;
  /** Subs whose row names their line: nothing about them is ever waited for. */
  private readonly lined = new Set<string>();
  private disposed = false;
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();

  constructor(private readonly onRead: () => void, private readonly giveUpMs = READ_GIVE_UP_MS) {}

  /** Reads every sub not asked about yet. A read that failed or came back with no brief is asked once more by a
   *  later call (the brief may not have been stored yet when the first read ran); after that the guess stands.
   *  `lined` are the subs whose row already carries its Plan card line (`plan_line`): their line and kind come
   *  from the data, so they are never waited for and never grouped by their brief. Only their task is read,
   *  once, and a refused read (a paired machine gets `{brief:null}`) is no reason to ask again. */
  ensure(ids: readonly string[], lined: ReadonlySet<string> = new Set()): void {
    // An empty call (the session list not loaded, a chat with no subs yet) is no batch: the first real one is.
    const unlined = ids.filter((id) => !lined.has(id));
    if (this.initial === null && ids.length > 0) this.initial = new Set(unlined);
    for (const id of ids) if (lined.has(id)) this.lined.add(id);
    const fresh = ids.filter((id) => !this.asked.has(id));
    for (const id of fresh) {
      this.asked.add(id);
      const isLined = lined.has(id);
      const retry = (): void => {
        if (isLined || this.retried.has(id)) return;
        this.retried.add(id);
        this.asked.delete(id);
      };
      void invoke<BriefReply>("get_sub_brief", { sessionId: id }, { background: true })
        .then((r) => {
          if (this.disposed) return;
          if (!r?.brief) retry();
          if (!isLined) {
            const kind = normalizeKind(r?.brief?.kind);
            if (kind) {
              this.kinds.set(id, kind);
              // The glyphs elsewhere draw from the same brief: one read, not one per surface.
              rememberSubKind(id, kind);
            }
            const feature = (r?.brief?.feature ?? "").trim();
            if (feature) this.features.set(id, feature);
          }
          const first = r?.brief?.first_message;
          if (typeof first === "string" && first !== "") this.messages.set(id, first);
          this.tasks.set(id, (r?.brief?.task ?? "").split(/\r?\n/).map((l) => l.trim()).find((l) => l !== "") ?? "");
          // The second read of a sub already settled adds no settle, but its brief may redraw the row.
          if (this.settled.has(id)) this.onRead();
          else this.settle([id]);
        })
        // A throw is a hiccup, not a refusal: even a lined sub is asked once more, or its Chat tab would read forever.
        .catch(() => { if (isLined && !this.retried.has(id)) { this.retried.add(id); this.asked.delete(id); } else retry(); this.settle([id]); }); // no brief: the name's kind stands
    }
    if (fresh.length === 0) return;
    // A read that never answers must not hide the card for good.
    const waited = fresh.filter((id) => !lined.has(id));
    if (waited.length === 0) return;
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      this.settle(waited);
    }, this.giveUpMs);
    this.timers.add(timer);
  }

  private settle(ids: readonly string[]): void {
    if (this.disposed) return;
    const before = this.settled.size;
    for (const id of ids) this.settled.add(id);
    if (this.settled.size !== before) this.onRead();
  }

  /** The subs the Plan card must not group yet: while the first batch is still being read,
   *  every sub (the first draw groups them all at once); after it, only a sub whose own read is out. */
  waiting(ids: readonly string[]): ReadonlySet<string> {
    const firstDone = this.initial === null || [...this.initial].every((id) => this.settled.has(id));
    const open = ids.filter((id) => !this.lined.has(id));
    return new Set(firstDone ? open.filter((id) => !this.settled.has(id)) : open);
  }

  dispose(): void {
    this.disposed = true;
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
  }
}
