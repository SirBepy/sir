// Each listed project's git state and open todos for the Projects card's chips, read from the daemon's dashboard
// snapshot of that project (the same read its dashboard makes, so no new daemon method). A snapshot walks the
// project's todo files and asks git, so the reads go one at a time, only when the card draws, and a project is read
// again only once its last read is a couple of minutes old; there is no timer of its own. A stale figure stays on the
// chip while the next read runs, so a refresh never flashes the shimmer back.

import { invoke } from "../../../shared/ipc";
import { factsOf, type FactsWire, type JarvisFacts } from "../../../shared/chat/dashboard/jarvis-model";

/** A project is read again at most this often. */
export const FACTS_TTL_MS = 120_000;
/** A read that has not answered by then counts as failed. */
export const READ_TIMEOUT_MS = 15_000;

export class ProjectFactsCache {
  private got = new Map<string, { at: number; facts: JarvisFacts | null }>();
  private queue: string[] = [];
  private reading = false;
  /** The folder being read right now: a draw while it runs must not queue it again. */
  private inflight: string | null = null;
  private disposed = false;

  constructor(private readonly onChange: () => void) {}

  /** Queues a read of every folder with no figure yet or an old one. */
  want(cwds: readonly string[], now: number = Date.now()): void {
    if (this.disposed) return;
    for (const cwd of cwds) {
      if (!cwd || this.queue.includes(cwd) || cwd === this.inflight) continue;
      const had = this.got.get(cwd);
      if (had && now - had.at < FACTS_TTL_MS) continue;
      this.queue.push(cwd);
    }
    void this.pump();
  }

  /** What the rows draw: a missing folder has not landed yet, null failed. */
  facts(): Record<string, JarvisFacts | null> {
    const out: Record<string, JarvisFacts | null> = {};
    for (const [cwd, v] of this.got) out[cwd] = v.facts;
    return out;
  }

  private async pump(): Promise<void> {
    if (this.reading) return;
    this.reading = true;
    try {
      while (!this.disposed && this.queue.length > 0) {
        const cwd = this.queue.shift()!;
        this.inflight = cwd;
        let facts: JarvisFacts | null;
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          // One read that never answers must not hold every later project's chips in the shimmer.
          const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("dashboard_snapshot timed out")), READ_TIMEOUT_MS); });
          const snap = await Promise.race([invoke<FactsWire | null>("dashboard_snapshot", { target: { kind: "project", id: cwd } }, { background: true }), late]);
          facts = snap ? factsOf(snap, cwd) : null;
        } catch {
          // A failed read keeps the figure it had, else draws no chip; the next read after the gap tries again.
          facts = this.got.get(cwd)?.facts ?? null;
        } finally {
          clearTimeout(timer);
          this.inflight = null;
        }
        if (this.disposed) return;
        const before = JSON.stringify(this.got.get(cwd)?.facts);
        this.got.set(cwd, { at: Date.now(), facts });
        if (before !== JSON.stringify(facts)) this.onChange();
      }
    } finally {
      this.reading = false;
    }
  }

  dispose(): void {
    this.disposed = true;
    this.queue = [];
  }
}
