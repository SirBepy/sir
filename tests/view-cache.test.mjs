import { describe, it, expect, beforeEach } from "vitest";
import { loadView, peekView, putView, dropView, setViewCacheClock } from "../src/shared/view-cache.ts";

let now = 0;
beforeEach(() => {
  now = 1_000;
  setViewCacheClock(() => now);
});

describe("view cache (stale-while-revalidate)", () => {
  it("an empty key has no value and fills from the read", async () => {
    const got = loadView("k", async () => "a");
    expect(got.state).toBe("empty");
    expect(got.value).toBeUndefined();
    const s = await got.settled;
    expect(s).toMatchObject({ ok: true, value: "a", fetched: true });
    expect(peekView("k")).toBe("a");
  });

  it("a fresh entry is served with no read at all", async () => {
    putView("k", "held");
    let reads = 0;
    const got = loadView("k", async () => { reads++; return "new"; }, { freshMs: 5_000 });
    expect(got.state).toBe("fresh");
    expect(got.value).toBe("held");
    expect(await got.settled).toMatchObject({ ok: true, value: "held", fetched: false });
    expect(reads).toBe(0);
  });

  it("a stale entry is served at once and revalidated, and the new value replaces it", async () => {
    putView("k", "old");
    now += 10_000;
    const got = loadView("k", async () => "new", { freshMs: 5_000 });
    expect(got.state).toBe("stale");
    expect(got.value).toBe("old");
    // Held until the read lands.
    expect(peekView("k")).toBe("old");
    expect(await got.settled).toMatchObject({ ok: true, value: "new", fetched: true });
    expect(peekView("k")).toBe("new");
  });

  it("a failed read keeps the stale value and says so", async () => {
    putView("k", "old");
    now += 10_000;
    const boom = new Error("tunnel down");
    const got = loadView("k", async () => { throw boom; }, { freshMs: 5_000 });
    const s = await got.settled;
    expect(s.ok).toBe(false);
    expect(s.error).toBe(boom);
    expect(s.value).toBe("old");
    expect(peekView("k")).toBe("old");
  });

  it("a failed read with nothing held leaves the key empty", async () => {
    const s = await loadView("k", async () => { throw new Error("x"); }).settled;
    expect(s).toMatchObject({ ok: false, value: undefined });
    expect(peekView("k")).toBeUndefined();
  });

  it("loads of one key at once share one read", async () => {
    let reads = 0;
    const read = async () => { reads++; return reads; };
    const a = loadView("k", read);
    const b = loadView("k", read);
    await Promise.all([a.settled, b.settled]);
    expect(reads).toBe(1);
  });

  it("a read the caller does not trust is handed back but never held, and drops what was held", async () => {
    const empty = await loadView("k", async () => [], { keep: (v) => v.length > 0 }).settled;
    expect(empty).toMatchObject({ ok: true, value: [], fetched: true });
    expect(peekView("k")).toBeUndefined();
    // The next load reads again instead of serving the empty answer as fresh.
    let reads = 0;
    const next = loadView("k", async () => { reads++; return [1]; }, { freshMs: 5_000, keep: (v) => v.length > 0 });
    expect(next.state).toBe("empty");
    await next.settled;
    expect(reads).toBe(1);
    expect(peekView("k")).toEqual([1]);
    // An untrusted answer after good data does not leave the old good data standing as if still true.
    await loadView("k", async () => [], { keep: (v) => v.length > 0 }).settled;
    expect(peekView("k")).toBeUndefined();
  });

  it("dropping a key empties it", () => {
    putView("a", 1);
    putView("b", 2);
    dropView("a");
    expect(peekView("a")).toBeUndefined();
    expect(peekView("b")).toBe(2);
    dropView();
    expect(peekView("b")).toBeUndefined();
  });
});
