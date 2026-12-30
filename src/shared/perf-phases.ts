// The phase registry behind perf.ts, split out because it imports nothing: the
// transport wraps every event handler in a phase, and perf.ts itself imports the
// transport, so the registry cannot live in perf.ts.

interface PhaseRec {
  label: string;
  start: number;
  /** null while the phase is open. */
  end: number | null;
}

/** A closed phase stays attributable this long: the longtask observer reports a
 *  block after it ended, so the phase that caused it has usually closed by then. */
const RECENT_MS = 30_000;
const RECENT_MAX = 200;

const open = new Set<PhaseRec>();
let recent: PhaseRec[] = [];

/** Opens a phase; the returned function closes it and gives its length in ms.
 *  Phases of the same label may overlap (two refreshes in flight). */
export function beginPhase(label: string): () => number {
  const rec: PhaseRec = { label, start: performance.now(), end: null };
  open.add(rec);
  return () => {
    if (rec.end !== null) return rec.end - rec.start;
    rec.end = performance.now();
    open.delete(rec);
    recent.push(rec);
    if (recent.length > RECENT_MAX) recent = recent.slice(-RECENT_MAX);
    return rec.end - rec.start;
  };
}

/** Runs `fn` as a phase that logs nothing itself: a block it falls inside is named by the
 *  longtask observer (perf.ts arms it). For hot paths where a per-call log line would be noise. */
export function trackSync<T>(label: string, fn: () => T): T {
  const end = beginPhase(label);
  try {
    return fn();
  } finally {
    end();
  }
}

/** Labels of the phases that ran at any point in [from, to], in start order, each
 *  once. Sync phases that finished inside a block are named as well as open ones,
 *  which is what makes a block seen after the fact attributable. */
export function phasesBetween(from: number, to: number): string[] {
  const cutoff = performance.now() - RECENT_MS;
  const hit: PhaseRec[] = [];
  for (const r of recent) {
    if ((r.end as number) < cutoff) continue;
    if (r.start <= to && (r.end as number) >= from) hit.push(r);
  }
  for (const r of open) if (r.start <= to) hit.push(r);
  hit.sort((a, b) => a.start - b.start);
  return [...new Set(hit.map((r) => r.label))];
}

/** Test-only: forget every phase. */
export function resetPhasesForTests(): void {
  open.clear();
  recent = [];
}
