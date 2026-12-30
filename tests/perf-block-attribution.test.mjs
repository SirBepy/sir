// asserts: src/shared/perf.ts
// asserts: src/shared/perf-phases.ts
// asserts: src/shared/transport.ts
// A long main-thread block is named after the fact: the longtask entry arrives once the block is over,
// so the phases that ran inside it (open or already closed) are what the log line lists.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("../src/shared/ipc.ts", () => ({ invoke: (...a) => invoke(...a) }));
vi.mock("../src/shared/transport.ts", () => ({ isRemote: () => false }));
vi.mock("../src/shared/link-journal.ts", () => ({ note: vi.fn() }));

let observerCb = null;
class FakeObserver {
  constructor(cb) { observerCb = cb; }
  observe() {}
}

// perf.ts arms its observer once per module, so the stub is in place before the first phase opens
// and the captured callback serves every test.
vi.stubGlobal("PerformanceObserver", FakeObserver);
let now = 1000;
const { perfPhase, perfSync } = await import("../src/shared/perf.ts");
const { resetPhasesForTests, trackSync } = await import("../src/shared/perf-phases.ts");

/** Delivers a longtask entry the way the browser does: after the block ended. */
function block(startTime, duration) {
  observerCb({ getEntries: () => [{ startTime, duration }] });
}
const line = () => invoke.mock.calls.map((c) => c[1].line).at(-1);

beforeEach(() => {
  now = 1000;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  vi.spyOn(console, "warn").mockImplementation(() => {});
  invoke.mockReset().mockResolvedValue(undefined);
  resetPhasesForTests();
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("long-task attribution", () => {
  it("names a phase that already closed when the block was reported", () => {
    perfPhase("arm")();
    perfSync("instances-sync dashboard", () => { now += 300; });
    now += 5;

    block(1000, 300);

    expect(line()).toBe("[perf] blocked main thread 300ms during arm > instances-sync dashboard");
  });

  it("leaves out phases that ended before the block started", () => {
    perfPhase("arm")();
    perfSync("early", () => { now += 10; });
    now += 500;
    perfSync("inside", () => { now += 250; });

    block(1510, 250);

    expect(line()).toContain("during inside");
    expect(line()).not.toContain("early");
  });

  it("names a phase that is still open", () => {
    const done = perfPhase("chat-open total");
    now += 300;

    block(1000, 300);

    expect(line()).toBe("[perf] blocked main thread 300ms during chat-open total");
    done();
  });

  it("names an event handler tracked by the transport", () => {
    perfPhase("arm")();
    trackSync("event instances-changed", () => { now += 250; });

    block(1000, 250);

    expect(line()).toContain("event instances-changed");
  });

  it("only says no phase when nothing ran inside the block", () => {
    perfPhase("arm")();
    now += 900;

    block(1400, 300);

    expect(line()).toBe("[perf] blocked main thread 300ms during (no phase open)");
  });

  it("caps the named phases and counts the rest", () => {
    perfPhase("arm")();
    for (let i = 0; i < 9; i++) trackSync(`p${i}`, () => { now += 30; });

    block(1000, 270);

    expect(line()).toMatch(/during arm > p0 > p1 > p2 > p3 > p4 \(\+4 more\)$/);
  });

  it("closes the phase when the handler throws", () => {
    perfPhase("arm")();
    expect(() => perfSync("boom", () => { now += 260; throw new Error("x"); })).toThrow("x");

    block(1000, 260);

    expect(line()).toContain("boom");
  });
});
