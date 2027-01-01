// The stored brief of the sub whose dashboard is open, for its Brief card (pc-2054). One `get_sub_brief` read per sub id:
// a brief never changes once the sub starts, so a redraw never asks again. A paired machine's read is refused
// (`{brief: null}`), which leaves the card out rather than drawing an empty one.

import { invoke } from "../../../shared/ipc";
import type { SubBrief } from "../../../shared/chat/dashboard/sub-view-model";

interface BriefReply {
  brief: { task?: string; goal?: string; done_when?: string } | null;
}

const MAX_FAILED_READS = 3;

export class SubBriefSource {
  private id: string | null = null;
  private brief: SubBrief | null = null;
  private readonly nullRetried = new Set<string>();
  private readonly failures = new Map<string, number>();
  private disposed = false;

  constructor(private readonly onRead: () => void) {}

  /** The brief of `sessionId`, null until the read lands. Asks once per id. */
  side(sessionId: string): SubBrief | null {
    if (this.id !== sessionId) {
      this.id = sessionId;
      this.brief = null;
      void invoke<BriefReply>("get_sub_brief", { sessionId }, { background: true })
        .then((r) => {
          if (this.disposed || this.id !== sessionId) return;
          if (!r?.brief) {
            // The brief may not be stored yet when the first read runs, so a null reply is asked once more; after that
            // the card stays absent (a paired machine's refusal is also null) and the chat sheet still holds the first message.
            // onRead redraws, and that draw asks again: an idle chat has no other redraw to do it.
            if (!this.nullRetried.has(sessionId)) { this.nullRetried.add(sessionId); this.id = null; this.onRead(); }
            return;
          }
          this.brief = { task: (r.brief.task ?? "").trim(), goal: (r.brief.goal ?? "").trim(), doneWhen: (r.brief.done_when ?? "").trim() };
          this.onRead();
        }, () => {
          // A failed read (the daemon still booting) clears the id so the next draw asks again, a few times only:
          // a streaming chat redraws often, and a read that keeps failing must not become one call per redraw.
          const fails = (this.failures.get(sessionId) ?? 0) + 1;
          this.failures.set(sessionId, fails);
          if (this.id === sessionId && fails < MAX_FAILED_READS) this.id = null;
        });
    }
    return this.brief;
  }

  dispose(): void {
    this.disposed = true;
  }
}
