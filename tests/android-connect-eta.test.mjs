// asserts: android/src/connect-eta.js
// The loading screen's estimate: the median of the waits this phone timed on its last starts, an honest
// "no estimate yet" with nothing timed, and "taking longer" once the wait outlasts the usual one. android/src has
// no bundler, so the script is evaluated the way the page loads it.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import vm from "node:vm";

function loadConnectEta() {
  const sandbox = {};
  sandbox.globalThis = sandbox;
  vm.runInNewContext(readFileSync(new URL("../android/src/connect-eta.js", import.meta.url), "utf8"), sandbox);
  return sandbox.ConnectEta;
}

const { record, estimate, describe: say, HISTORY_LEN } = loadConnectEta();

describe("connect estimate", () => {
  it("has no timed estimate until a start was timed, and shows a ten second guess that says it is one", () => {
    expect(estimate([])).toBeNull();
    expect(estimate(undefined)).toBeNull();
    expect(say([], 0)).toEqual({ text: "Should be ready in about 10 seconds", fraction: 0.02 });
    expect(say([], 5000)).toEqual({ text: "Should be ready in about 10 seconds", fraction: 0.5 });
    expect(say([], 11_000)).toEqual({ text: "Taking longer than expected", fraction: null });
  });

  it("is the median, so one slow morning does not drag the usual wait up", () => {
    expect(estimate([10_000, 12_000, 300_000])).toBe(12_000);
    expect(estimate([10_000, 20_000])).toBe(15_000);
  });

  it("keeps the newest ten waits and drops what no estimate can use", () => {
    let list = [];
    for (let i = 1; i <= 12; i++) list = record(list, i * 1000);
    expect(list).toHaveLength(HISTORY_LEN);
    expect(list[0]).toBe(3000);
    expect(record([5000], 100)).toEqual([5000]);
    expect(record([5000], 11 * 60 * 1000)).toEqual([5000]);
    expect(record([5000], Number.NaN)).toEqual([5000]);
    expect(estimate([100, 5000, "x", null])).toBe(5000);
  });

  it("says the usual wait with a bar that fills, never quite to the end", () => {
    const history = [30_000];
    expect(say(history, 0)).toEqual({ text: "Usually ready in about 30 seconds", fraction: 0.02 });
    expect(say(history, 15_000).fraction).toBe(0.5);
    expect(say(history, 29_900).fraction).toBe(0.95);
  });

  it("says the wait is taking longer, with no bar, once it outlasts the usual one", () => {
    expect(say([30_000], 31_000)).toEqual({ text: "Taking longer than the usual 30 seconds", fraction: null });
  });

  it("speaks in minutes from a minute and a half on", () => {
    expect(say([89_000], 0).text).toBe("Usually ready in about 89 seconds");
    expect(say([120_000], 0).text).toBe("Usually ready in about 2 minutes");
    expect(say([1_000], 0).text).toBe("Usually ready in about 1 second");
  });
});

describe("the shell wires the estimate", () => {
  const app = readFileSync(new URL("../android/src/app.js", import.meta.url), "utf8");

  it("times only the boot loop and keeps the wait when the PC answers", () => {
    expect(app).toContain("waitStartedAt = Date.now();");
    expect(app).toMatch(/async function handoff\(url\) \{\s*navigating = true;\s*recordConnectWait\(\);/);
  });

  it("says the PC is connected and the app is loading before it leaves for it", () => {
    expect(app).toMatch(/showLoadingApp\(\);\s*go\(\);/);
    expect(app).toContain("Connected. Loading the app from your PC");
  });
});
