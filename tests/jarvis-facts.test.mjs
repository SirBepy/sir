// The Projects card's figure reads (src/views/sessions/chat-dashboard/jarvis-facts.ts): one project's dashboard snapshot
// at a time, a fresh figure never read again, and a read that never answers cannot hold the rest in the shimmer.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const calls = [];
let answer = () => Promise.resolve(null);
vi.mock("../src/shared/ipc.ts", () => ({
  invoke: (cmd, args) => {
    calls.push({ cmd, id: args?.target?.id });
    return answer(args?.target?.id);
  },
}));

const { ProjectFactsCache, FACTS_TTL_MS, READ_TIMEOUT_MS } = await import("../src/views/sessions/chat-dashboard/jarvis-facts.ts");

const snap = (ahead, open) => ({ ship: [{ cwd: "x", branch: "main", ahead, behind: 0, has_upstream: true }], todo_stats: { open_now: open, claimed_now: 0 } });

beforeEach(() => {
  calls.length = 0;
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

describe("ProjectFactsCache", () => {
  it("reads each folder once, one at a time, and again only once its figure is old", async () => {
    answer = (id) => Promise.resolve(snap(id === "a" ? 1 : 2, 3));
    const changed = vi.fn();
    const cache = new ProjectFactsCache(changed);
    cache.want(["a", "b", "a"], 0);
    await vi.runAllTimersAsync();
    expect(calls.map((c) => c.id)).toEqual(["a", "b"]);
    expect(cache.facts().a.git.ahead).toBe(1);
    expect(changed).toHaveBeenCalledTimes(2);
    const at = Date.now();
    cache.want(["a", "b"], at + FACTS_TTL_MS - 1);
    await vi.runAllTimersAsync();
    expect(calls).toHaveLength(2);
    cache.want(["a"], at + FACTS_TTL_MS + 1);
    await vi.runAllTimersAsync();
    expect(calls.map((c) => c.id)).toEqual(["a", "b", "a"]);
  });

  it("does not queue a folder again while its read is still running", async () => {
    let land;
    answer = () => new Promise((res) => { land = res; });
    const cache = new ProjectFactsCache(() => {});
    cache.want(["a"], 0);
    await vi.advanceTimersByTimeAsync(10);
    cache.want(["a"], 10);
    land(snap(1, 1));
    await vi.runAllTimersAsync();
    expect(calls.map((c) => c.id)).toEqual(["a"]);
  });

  it("gives up on a read that never answers, so the next folder is still read", async () => {
    answer = (id) => (id === "stuck" ? new Promise(() => {}) : Promise.resolve(snap(4, 1)));
    const cache = new ProjectFactsCache(() => {});
    cache.want(["stuck", "next"], 0);
    await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS + 10);
    expect(cache.facts()).toEqual({ stuck: null, next: { git: { branch: "main", ahead: 4, behind: 0, upstream: true }, todos: { open: 1, claimed: 0 } } });
  });

  it("keeps the figure it had when a later read fails", async () => {
    answer = () => Promise.resolve(snap(5, 2));
    const cache = new ProjectFactsCache(() => {});
    cache.want(["a"], 0);
    await vi.runAllTimersAsync();
    answer = () => Promise.reject(new Error("down"));
    cache.want(["a"], Date.now() + FACTS_TTL_MS + 1);
    await vi.runAllTimersAsync();
    expect(cache.facts().a.git.ahead).toBe(5);
  });
});
