// The usage figures behind every dial row the sessions view draws: the phone's header row (usage-dials.ts) and the
// desktop Jarvis screen's Usage card (chat-dashboard/usage-card.ts). One source, so the two never read, cache or poll
// on their own: the first view to subscribe paints the last-known copy (cc_usage_dials_v1) and starts the poll, the
// last to leave stops it. A failed read keeps what is painted, so a tunnel blip never blanks a dial.

import { api, type UsageRecord } from "../../shared/api";
import type { Account, ProviderUsage } from "../../types/ipc.generated";
import { isHarnessAccount } from "../../shared/account-chip";
import { visibleInterval } from "../../shared/visible-interval";

/** What the views draw from. `live` is false while it is still the cached copy from an earlier run. */
export interface UsageSnapshot {
  accounts: Account[];
  usageMap: Record<string, UsageRecord>;
  /** Google and ChatGPT accounts' figures, read from the daemon's own `agy usage` / Codex poll. */
  providerUsage: Partial<Record<string, ProviderUsage>>;
  live: boolean;
}

/** null: nothing to draw yet (no cache, first read not back). */
export type UsageListener = (snap: UsageSnapshot | null) => void;

export interface UsageSourceDeps {
  listAccounts(): Promise<Account[]>;
  getUsageMap(): Promise<Record<string, UsageRecord>>;
  getProviderUsage(): Promise<Partial<Record<string, ProviderUsage>>>;
  /** Only a Google or ChatGPT account makes the daemon read its provider's figures. */
  needsProvider(accounts: readonly Account[]): boolean;
  storage: Pick<Storage, "getItem" | "setItem"> | null;
  /** Starts the poll; returns its stop. */
  every(fn: () => void, ms: number): () => void;
  /** Calls `fn` each time the page becomes visible again; returns its stop. */
  onVisible(fn: () => void): () => void;
}

export interface UsageSource {
  /** Calls `fn` at once with what there is, then on every change. Returns the unsubscribe. */
  subscribe(fn: UsageListener): () => void;
  snapshot(): UsageSnapshot | null;
  /** Reads the figures again now (a dial click, a poll tick). */
  refresh(): Promise<void>;
  /** The first read since the first subscribe has come back, whatever it said. */
  settled(): boolean;
}

/** The last dials a window showed, so a reopened app paints them before the daemon answers. Account labels, colours
 *  and usage numbers only. */
export const DIALS_CACHE_KEY = "cc_usage_dials_v1";
export const USAGE_POLL_MS = 60_000;

interface CachedDials {
  accounts: Account[];
  usageMap: Record<string, UsageRecord>;
  /** Absent in a cache written before Google's figures were drawn. */
  providerUsage?: Partial<Record<string, ProviderUsage>>;
}

function readCache(storage: UsageSourceDeps["storage"]): UsageSnapshot | null {
  try {
    const raw = storage?.getItem(DIALS_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedDials>;
    if (!Array.isArray(parsed.accounts) || !parsed.accounts.length || !parsed.usageMap) return null;
    return { accounts: parsed.accounts, usageMap: parsed.usageMap, providerUsage: parsed.providerUsage ?? {}, live: false };
  } catch {
    return null;
  }
}

function writeCache(storage: UsageSourceDeps["storage"], s: UsageSnapshot): void {
  try {
    const cached: CachedDials = { accounts: s.accounts, usageMap: s.usageMap, providerUsage: s.providerUsage };
    storage?.setItem(DIALS_CACHE_KEY, JSON.stringify(cached));
  } catch {
    // Quota or private mode: the next start just waits for the daemon.
  }
}

export function createUsageSource(deps: UsageSourceDeps): UsageSource {
  const listeners = new Set<UsageListener>();
  let snap: UsageSnapshot | null = null;
  let done = false;
  let stops: (() => void)[] = [];
  // One per run of the poll: a read that comes back after the last view left sees a newer number and paints nothing.
  let generation = 0;
  // Reads overlap (a poll tick, a dial click, the page coming back): an answer older than the last one painted is
  // dropped, so a slow older answer never puts staler figures over a fresh refresh, while a newer read that hangs
  // (a stalled tunnel) still lets an older answer paint.
  let lastRead = 0;
  let paintedRead = 0;

  const emit = (): void => {
    for (const fn of [...listeners]) fn(snap);
  };

  const read = async (): Promise<void> => {
    const gen = generation;
    const seq = ++lastRead;
    const stale = (): boolean => gen !== generation || seq < paintedRead;
    let accounts: Account[];
    let usageMap: Record<string, UsageRecord>;
    try {
      [accounts, usageMap] = await Promise.all([deps.listAccounts(), deps.getUsageMap()]);
    } catch {
      if (stale()) return;
      done = true;
      emit();
      return;
    }
    if (stale()) return;
    let providerUsage = snap?.providerUsage ?? {};
    if (deps.needsProvider(accounts)) {
      try {
        providerUsage = await deps.getProviderUsage();
      } catch {
        // Keep the figures drawn now: an overlapping read may have painted newer ones during the await.
        providerUsage = snap?.providerUsage ?? providerUsage;
      }
      if (stale()) return;
    }
    done = true;
    paintedRead = seq;
    snap = { accounts, usageMap, providerUsage, live: true };
    if (accounts.length) writeCache(deps.storage, snap);
    emit();
  };

  const start = (): void => {
    snap = readCache(deps.storage);
    done = false;
    stops = [deps.every(() => void read(), USAGE_POLL_MS), deps.onVisible(() => void read())];
    void read();
  };

  const stop = (): void => {
    generation++;
    for (const s of stops) s();
    stops = [];
    // The next start reads the cache again: memory is never a second, staler cache.
    snap = null;
    done = false;
  };

  return {
    subscribe(fn) {
      listeners.add(fn);
      if (listeners.size === 1) start();
      fn(snap);
      return () => {
        if (!listeners.delete(fn)) return;
        if (listeners.size === 0) stop();
      };
    },
    snapshot: () => snap,
    refresh: () => (listeners.size ? read() : Promise.resolve()),
    settled: () => done,
  };
}

let shared: UsageSource | null = null;

/** The one source this window's dial views share. */
export function usageSource(): UsageSource {
  shared ??= createUsageSource({
    // The strict reads throw on a failed call, so read() keeps the painted dials; the plain ones return [] / {}, which
    // would paint "No accounts yet" over them.
    listAccounts: () => api.listAccountsStrict(),
    getUsageMap: () => api.getUsageMapStrict(),
    getProviderUsage: async () => (await api.getProviderUsage()).usage,
    needsProvider: (accounts) => accounts.some(isHarnessAccount),
    storage: typeof localStorage === "undefined" ? null : localStorage,
    // PAUSE-WHEN-HIDDEN: a hidden window has no dial to show.
    every: (fn, ms) => visibleInterval(fn, ms),
    // visibleInterval flushes only after a full hidden period; coming back always reads once, as the header row did.
    onVisible: (fn) => {
      const on = (): void => {
        if (document.visibilityState === "visible") fn();
      };
      document.addEventListener("visibilitychange", on);
      return () => document.removeEventListener("visibilitychange", on);
    },
  });
  return shared;
}
