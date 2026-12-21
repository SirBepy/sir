// Stale-while-revalidate cache for what a screen reads when it opens.
//
// What it preserves: a screen that is mounted again in the same app run (the desktop's
// router tears a view down on every leave) draws from the last read at once and updates
// when the fresh read lands, instead of showing its loading skeleton on every visit.
// Memory only: a reload starts cold on purpose (the phone's boot snapshot in
// settings-snapshot.ts covers the cold start), so nothing here is written to disk.
//
// `load` answers with whatever is held and a `settled` promise for the revalidation:
//  - fresh (younger than `freshMs`): the held value, no read at all;
//  - stale: the held value now, one read in flight, `settled` carries the result;
//  - empty: no value, one read in flight, `settled` carries it.
// A failed read keeps the held value (an error never empties a screen that has data) and
// is reported through `settled` as `ok: false`. Concurrent loads of one key share one read.

export interface Settled<T> {
  ok: boolean;
  /** The value now held: the fresh one on success, the stale one (or undefined) on a failed read. */
  value: T | undefined;
  /** True when this read produced the value, false when it was served from a fresh entry or the read failed. */
  fetched: boolean;
  error?: unknown;
}

export interface Loaded<T> {
  /** What the cache held when asked, to paint at once; undefined with nothing held. */
  value: T | undefined;
  state: "fresh" | "stale" | "empty";
  /** Resolves when the revalidation is done (at once for a fresh entry). Never rejects. */
  settled: Promise<Settled<T>>;
}

interface Entry<T> {
  value: T;
  at: number;
}

const entries = new Map<string, Entry<unknown>>();
const inflight = new Map<string, Promise<Settled<unknown>>>();
let clock: () => number = () => Date.now();

/** What is held for `key` right now, with no read. */
export function peekView<T>(key: string): T | undefined {
  return entries.get(key)?.value as T | undefined;
}

/** Puts a value in by hand (a screen that just wrote what it would otherwise re-read). */
export function putView<T>(key: string, value: T): void {
  entries.set(key, { value, at: clock() });
}

/** Drops one key, or every key when none is named. */
export function dropView(key?: string): void {
  if (key === undefined) entries.clear();
  else entries.delete(key);
}

/** `keep` decides whether a read's value is worth holding: a read that swallows its own error and answers empty
 *  (the api layer's list reads) must not be cached as if it were data, or the screen stays empty until a remount. A
 *  value that is not kept still reaches `settled`, and drops what was held so the next load reads again. */
export function loadView<T>(key: string, read: () => Promise<T>, opts: { freshMs?: number; keep?: (value: T) => boolean } = {}): Loaded<T> {
  const held = entries.get(key) as Entry<T> | undefined;
  const freshMs = opts.freshMs ?? 0;
  if (held && clock() - held.at < freshMs) {
    return { value: held.value, state: "fresh", settled: Promise.resolve({ ok: true, value: held.value, fetched: false }) };
  }
  let run = inflight.get(key) as Promise<Settled<T>> | undefined;
  if (!run) {
    run = (async (): Promise<Settled<T>> => {
      try {
        const value = await read();
        if (opts.keep && !opts.keep(value)) entries.delete(key);
        else entries.set(key, { value, at: clock() });
        return { ok: true, value, fetched: true };
      } catch (error) {
        return { ok: false, value: (entries.get(key) as Entry<T> | undefined)?.value, fetched: false, error };
      } finally {
        inflight.delete(key);
      }
    })();
    inflight.set(key, run);
  }
  return { value: held?.value, state: held ? "stale" : "empty", settled: run };
}

/** Test seam: a fake clock, or null for the real one. Also empties the cache. */
export function setViewCacheClock(next: (() => number) | null): void {
  clock = next ?? (() => Date.now());
  entries.clear();
  inflight.clear();
}
