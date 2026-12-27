// The one usage source behind the phone's header dial row and the desktop Jarvis Usage card
// (src/views/sessions/usage-source.ts): cache first, a failed read keeps what is painted, one poll for every view.

import { describe, it, expect, vi } from "vitest";
import { createUsageSource, DIALS_CACHE_KEY, USAGE_POLL_MS } from "../src/views/sessions/usage-source.ts";

const claude = { id: "acc-1", label: "personal", icon: "user", colour: "#9d7dfc", kind: "subscription" };
const google = { id: "acc-g", label: "Google", icon: "user", colour: "#4285f4", kind: "harness", harness: { provider: "google" } };
const usage = { "acc-1": { five_hour: { utilization: 40 } } };

function memoryStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v), data };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

function deps(over = {}) {
  const polls = [];
  const d = {
    listAccounts: vi.fn(async () => [claude]),
    getUsageMap: vi.fn(async () => usage),
    getProviderUsage: vi.fn(async () => ({ "acc-g": { account_id: "acc-g", windows: [] } })),
    needsProvider: (accounts) => accounts.some((a) => a.kind === "harness"),
    storage: memoryStorage(),
    every: vi.fn((fn, ms) => {
      polls.push({ fn, ms, stopped: false });
      const p = polls[polls.length - 1];
      return () => { p.stopped = true; };
    }),
    onVisible: vi.fn(() => () => {}),
    ...over,
  };
  return { d, polls };
}

describe("usage source", () => {
  it("paints the cached dials at once, marked not live, then the live ones, and caches them", async () => {
    const storage = memoryStorage({ [DIALS_CACHE_KEY]: JSON.stringify({ accounts: [{ ...claude, label: "old" }], usageMap: {} }) });
    const { d } = deps({ storage });
    const src = createUsageSource(d);
    const seen = [];
    src.subscribe((s) => seen.push(s && { label: s.accounts[0].label, live: s.live }));
    expect(seen).toEqual([{ label: "old", live: false }]);
    expect(src.settled()).toBe(false);
    await flush();
    expect(seen.at(-1)).toEqual({ label: "personal", live: true });
    expect(src.settled()).toBe(true);
    expect(JSON.parse(storage.data.get(DIALS_CACHE_KEY)).accounts[0].label).toBe("personal");
  });

  it("with no cache it hands null until the first read lands", async () => {
    const { d } = deps();
    const src = createUsageSource(d);
    const seen = [];
    src.subscribe((s) => seen.push(s));
    expect(seen).toEqual([null]);
    await flush();
    expect(seen.at(-1)?.accounts).toEqual([claude]);
  });

  it("a failed read keeps the cached dials and counts as settled", async () => {
    const storage = memoryStorage({ [DIALS_CACHE_KEY]: JSON.stringify({ accounts: [claude], usageMap: usage }) });
    const { d } = deps({ storage, listAccounts: vi.fn(async () => { throw new Error("tunnel down"); }) });
    const src = createUsageSource(d);
    let last;
    src.subscribe((s) => { last = s; });
    await flush();
    expect(src.settled()).toBe(true);
    expect(last?.accounts).toEqual([claude]);
    expect(last?.live).toBe(false);
  });

  it("never caches an empty account list", async () => {
    const storage = memoryStorage({ [DIALS_CACHE_KEY]: JSON.stringify({ accounts: [claude], usageMap: {} }) });
    const { d } = deps({ storage, listAccounts: vi.fn(async () => []) });
    const src = createUsageSource(d);
    let last;
    src.subscribe((s) => { last = s; });
    await flush();
    expect(last?.accounts).toEqual([]);
    expect(JSON.parse(storage.data.get(DIALS_CACHE_KEY)).accounts).toEqual([claude]);
  });

  it("asks for provider figures only when a Google or ChatGPT account exists, and keeps the last ones if that read fails", async () => {
    const claudeOnly = deps();
    createUsageSource(claudeOnly.d).subscribe(() => {});
    await flush();
    expect(claudeOnly.d.getProviderUsage).not.toHaveBeenCalled();

    const withGoogle = deps({ listAccounts: vi.fn(async () => [claude, google]) });
    const src = createUsageSource(withGoogle.d);
    let last;
    src.subscribe((s) => { last = s; });
    await flush();
    expect(last?.providerUsage).toHaveProperty("acc-g");
    withGoogle.d.getProviderUsage.mockRejectedValueOnce(new Error("agy down"));
    await src.refresh();
    expect(last?.providerUsage).toHaveProperty("acc-g");
  });

  it("two views share one poll; the last to leave stops it, and a late read paints nobody", async () => {
    let release;
    const { d, polls } = deps();
    const src = createUsageSource(d);
    const a = vi.fn();
    const b = vi.fn();
    const offA = src.subscribe(a);
    const offB = src.subscribe(b);
    expect(polls).toHaveLength(1);
    expect(polls[0].ms).toBe(USAGE_POLL_MS);
    expect(d.listAccounts).toHaveBeenCalledTimes(1);
    await flush();
    d.listAccounts.mockImplementationOnce(() => new Promise((r) => { release = r; }));
    polls[0].fn();
    offA();
    expect(polls[0].stopped).toBe(false);
    offB();
    expect(polls[0].stopped).toBe(true);
    const calls = b.mock.calls.length;
    release([claude]);
    await flush();
    expect(b.mock.calls.length).toBe(calls);
    expect(src.snapshot()).toBeNull();
  });

  it("a slow older read that lands after a newer one never paints over it", async () => {
    const { d } = deps();
    const src = createUsageSource(d);
    let last;
    src.subscribe((s) => { last = s; });
    await flush();
    let releaseOld;
    d.listAccounts.mockImplementationOnce(() => new Promise((r) => { releaseOld = r; }));
    const older = src.refresh();
    d.listAccounts.mockImplementationOnce(async () => [{ ...claude, label: "newest" }]);
    await src.refresh();
    expect(last?.accounts[0].label).toBe("newest");
    releaseOld([{ ...claude, label: "stale" }]);
    await older;
    expect(last?.accounts[0].label).toBe("newest");
  });

  it("a newer read that hangs still lets an older answer paint", async () => {
    const { d } = deps();
    const src = createUsageSource(d);
    let releaseOld;
    d.listAccounts.mockImplementationOnce(() => new Promise((r) => { releaseOld = r; }));
    let last;
    src.subscribe((s) => { last = s; });
    d.listAccounts.mockImplementationOnce(() => new Promise(() => {}));
    void src.refresh();
    releaseOld([claude]);
    await flush();
    expect(last?.accounts).toEqual([claude]);
    expect(src.settled()).toBe(true);
  });

  it("a read whose provider figures fail keeps the ones an overlapping read painted meanwhile", async () => {
    const { d } = deps({ listAccounts: vi.fn(async () => [claude, google]) });
    const src = createUsageSource(d);
    let releaseFirst;
    let failSecond;
    d.getProviderUsage
      .mockImplementationOnce(() => new Promise((r) => { releaseFirst = r; }))
      .mockImplementationOnce(() => new Promise((_, rej) => { failSecond = rej; }));
    let last;
    src.subscribe((s) => { last = s; });
    await flush();
    const second = src.refresh();
    await flush();
    releaseFirst({ "acc-g": { account_id: "acc-g", windows: [], fresh: true } });
    await flush();
    expect(last?.providerUsage["acc-g"].fresh).toBe(true);
    failSecond(new Error("agy down"));
    await second;
    expect(last?.providerUsage["acc-g"].fresh).toBe(true);
  });

  it("an older read that fails after a newer one painted changes nothing", async () => {
    const { d } = deps();
    const src = createUsageSource(d);
    let failOld;
    d.listAccounts.mockImplementationOnce(() => new Promise((_, rej) => { failOld = rej; }));
    const seen = vi.fn();
    src.subscribe(seen);
    await src.refresh();
    const calls = seen.mock.calls.length;
    failOld(new Error("tunnel down"));
    await flush();
    expect(seen.mock.calls.length).toBe(calls);
    expect(src.snapshot()?.accounts).toEqual([claude]);
  });

  it("a view that comes back after the last left starts from the cache again, not a copy in memory", async () => {
    const storage = memoryStorage();
    const { d } = deps({ storage });
    const src = createUsageSource(d);
    const off = src.subscribe(() => {});
    await flush();
    off();
    storage.data.set(DIALS_CACHE_KEY, JSON.stringify({ accounts: [{ ...claude, label: "from cache" }], usageMap: {} }));
    let first;
    src.subscribe((s) => { first ??= s; });
    expect(first?.accounts[0].label).toBe("from cache");
    expect(src.settled()).toBe(false);
  });
});
