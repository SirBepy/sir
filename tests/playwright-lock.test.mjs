// asserts: scripts/playwright-lock.mjs, playwright.config.ts
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { LOCK_HELD_ENV, MAX_HOLD_MS, acquirePlaywrightLock } from "../scripts/playwright-lock.mjs";

const LOCK_URL = pathToFileURL(join(import.meta.dirname, "../scripts/playwright-lock.mjs")).href;

let dir;
let lock;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pw-lock-"));
  lock = join(dir, "pw.lock");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const closed = (child) => new Promise((resolve) => child.on("close", resolve));
const quiet = { onWait: () => {} };

// A separate node process that takes the lock, holds it for holdMs and logs when it entered and left.
function holder(log, holdMs) {
  const code = `
    import { appendFileSync } from "node:fs";
    const { acquirePlaywrightLock } = await import(${JSON.stringify(LOCK_URL)});
    const release = await acquirePlaywrightLock({ file: ${JSON.stringify(lock)}, pollMs: 25, onWait: () => {} });
    const enter = Date.now();
    await new Promise((r) => setTimeout(r, ${holdMs}));
    const leave = Date.now();
    release();
    appendFileSync(${JSON.stringify(log)}, JSON.stringify({ pid: process.pid, enter, leave }) + "\\n");
  `;
  return spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: "ignore" });
}

async function deadPid() {
  const child = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
  await closed(child);
  return child.pid;
}

describe("playwright lock", () => {
  const intervals = (log) => readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l)).sort((x, y) => x.enter - y.enter);
  const noOverlap = (runs) => {
    for (let i = 1; i < runs.length; i++) expect(runs[i].enter).toBeGreaterThanOrEqual(runs[i - 1].leave);
  };

  it("serializes two runs in separate processes", async () => {
    const log = join(dir, "log.jsonl");
    const a = holder(log, 400);
    const b = holder(log, 400);
    await Promise.all([closed(a), closed(b)]);
    const runs = intervals(log);
    expect(runs).toHaveLength(2);
    noOverlap(runs);
    expect(existsSync(lock)).toBe(false);
  }, 20_000);

  it("serializes three runs that all find the same dead holder's lock", async () => {
    writeFileSync(lock, JSON.stringify({ pid: await deadPid(), started: "x" }));
    const log = join(dir, "log.jsonl");
    const runs = [holder(log, 250), holder(log, 250), holder(log, 250)];
    await Promise.all(runs.map(closed));
    const got = intervals(log);
    expect(got).toHaveLength(3);
    noOverlap(got);
  }, 20_000);

  it("waits for a live holder and takes the lock once that holder is gone", async () => {
    const live = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: "ignore" });
    try {
      writeFileSync(lock, JSON.stringify({ pid: live.pid, started: "x", label: "other run" }));
      const waited = [];
      await expect(acquirePlaywrightLock({ file: lock, pollMs: 25, timeoutMs: 300, onWait: (h) => waited.push(h) })).rejects.toThrow(/timed out/);
      expect(waited).toEqual([expect.objectContaining({ pid: live.pid, label: "other run" })]);
      expect(JSON.parse(readFileSync(lock, "utf8")).pid).toBe(live.pid);
    } finally {
      live.kill();
      await closed(live);
    }
    const release = await acquirePlaywrightLock({ file: lock, pollMs: 25, timeoutMs: 3000, ...quiet });
    expect(JSON.parse(readFileSync(lock, "utf8")).pid).toBe(process.pid);
    release();
    expect(existsSync(lock)).toBe(false);
  }, 20_000);

  it("takes over a lock left by a pid that no longer runs", async () => {
    writeFileSync(lock, JSON.stringify({ pid: await deadPid(), started: "x" }));
    const release = await acquirePlaywrightLock({ file: lock, pollMs: 25, timeoutMs: 1000, ...quiet });
    expect(JSON.parse(readFileSync(lock, "utf8")).pid).toBe(process.pid);
    release();
  }, 20_000);

  it("treats a fresh unreadable lock as a holder mid-write and an old one as dead", async () => {
    writeFileSync(lock, "");
    await expect(acquirePlaywrightLock({ file: lock, pollMs: 25, timeoutMs: 200, ...quiet })).rejects.toThrow(/timed out/);
    const old = new Date(Date.now() - 60_000);
    utimesSync(lock, old, old);
    const release = await acquirePlaywrightLock({ file: lock, pollMs: 25, timeoutMs: 1000, ...quiet });
    expect(JSON.parse(readFileSync(lock, "utf8")).pid).toBe(process.pid);
    release();
  });

  it("stays held while the recorded Playwright child runs after its runner died", async () => {
    const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: "ignore" });
    try {
      writeFileSync(lock, JSON.stringify({ pid: await deadPid(), childPid: child.pid, started: "x" }));
      await expect(acquirePlaywrightLock({ file: lock, pollMs: 25, timeoutMs: 300, ...quiet })).rejects.toThrow(/timed out/);
    } finally {
      child.kill();
      await closed(child);
    }
    const release = await acquirePlaywrightLock({ file: lock, pollMs: 25, timeoutMs: 1000, ...quiet });
    release();
  }, 20_000);

  it("clears a takeover mutex left by a waiter that died inside it", async () => {
    writeFileSync(lock, JSON.stringify({ pid: await deadPid(), started: "x" }));
    const mutex = `${lock}.takeover`;
    mkdirSync(mutex);
    const old = new Date(Date.now() - 60_000);
    utimesSync(mutex, old, old);
    const release = await acquirePlaywrightLock({ file: lock, pollMs: 25, timeoutMs: 1000, ...quiet });
    expect(JSON.parse(readFileSync(lock, "utf8")).pid).toBe(process.pid);
    expect(existsSync(mutex)).toBe(false);
    release();
  });

  it("does not take over while a fresh takeover mutex is held", async () => {
    writeFileSync(lock, JSON.stringify({ pid: await deadPid(), started: "x" }));
    mkdirSync(`${lock}.takeover`);
    await expect(acquirePlaywrightLock({ file: lock, pollMs: 25, timeoutMs: 200, ...quiet })).rejects.toThrow(/timed out/);
  });

  it("setChild records the child pid in its own lock", async () => {
    const release = await acquirePlaywrightLock({ file: lock, ...quiet });
    release.setChild(4242);
    expect(JSON.parse(readFileSync(lock, "utf8"))).toMatchObject({ pid: process.pid, childPid: 4242 });
    release();
    expect(existsSync(lock)).toBe(false);
  });

  it("takes over a lock older than the longest run even when its pid looks alive", async () => {
    writeFileSync(lock, JSON.stringify({ pid: process.pid, started: "reused pid" }));
    const old = new Date(Date.now() - MAX_HOLD_MS - 60_000);
    utimesSync(lock, old, old);
    const release = await acquirePlaywrightLock({ file: lock, pollMs: 25, timeoutMs: 1000, ...quiet });
    expect(JSON.parse(readFileSync(lock, "utf8")).started).not.toBe("reused pid");
    release();
  });

  it("passes a run started under the holder's own Playwright child straight through", async () => {
    const parent = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: "ignore" });
    const saved = process.env[LOCK_HELD_ENV];
    try {
      const held = JSON.stringify({ pid: parent.pid, started: "x" });
      writeFileSync(lock, held);
      process.env[LOCK_HELD_ENV] = String(parent.pid);
      const release = await acquirePlaywrightLock({ file: lock, timeoutMs: 300, ...quiet });
      release();
      expect(readFileSync(lock, "utf8")).toBe(held);
      // Without the parent's mark the same lock is a holder to wait for.
      delete process.env[LOCK_HELD_ENV];
      await expect(acquirePlaywrightLock({ file: lock, pollMs: 25, timeoutMs: 200, ...quiet })).rejects.toThrow(/timed out/);
    } finally {
      if (saved === undefined) delete process.env[LOCK_HELD_ENV];
      else process.env[LOCK_HELD_ENV] = saved;
      parent.kill();
      await closed(parent);
    }
  }, 20_000);

  it("release leaves a lock that is no longer its own", async () => {
    const release = await acquirePlaywrightLock({ file: lock, ...quiet });
    writeFileSync(lock, JSON.stringify({ pid: process.pid, started: "someone else" }));
    release();
    expect(existsSync(lock)).toBe(true);
  });
});

describe("view harness workers", () => {
  const saved = { CI: process.env.CI, W: process.env.VIEW_HARNESS_WORKERS };
  afterEach(() => {
    for (const [k, v] of [["CI", saved.CI], ["VIEW_HARNESS_WORKERS", saved.W]]) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    vi.resetModules();
  });
  const workers = async () => (await import("../playwright.config.ts")).default.workers;

  it("runs 2 workers locally, settable by VIEW_HARNESS_WORKERS, and 2 on CI", async () => {
    delete process.env.CI;
    delete process.env.VIEW_HARNESS_WORKERS;
    expect(await workers()).toBe(2);
    vi.resetModules();
    process.env.VIEW_HARNESS_WORKERS = "3";
    expect(await workers()).toBe(3);
    vi.resetModules();
    process.env.CI = "1";
    expect(await workers()).toBe(2);
  });
});
