// Machine-wide lock so only one Playwright run uses the PC at a time. Round G of the test-speed work found
// 24 headless shells (3.8 GB) under 8 parents: every chat and sub started its own run beside the others.
// The lock is one file in the OS temp dir holding the holder's pid (and, once started, its Playwright
// child's pid); a second run waits for it, and a file whose pids are all gone (a run killed before it
// could clean up) is taken over.
//
// Used by scripts/playwright-run.mjs (pnpm run test:view) and scripts/visual-review.mjs.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// On Windows os.tmpdir() follows TEMP, which a shell or a spawning app can point elsewhere (Git Bash, a
// tool's own scratch TEMP), and two runs with different TEMPs would take different locks. The user's
// own temp folder under LOCALAPPDATA is the same for every launcher.
const TEMP_DIR = process.platform === "win32" && process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, "Temp") : os.tmpdir();
export const DEFAULT_LOCK_PATH = path.join(TEMP_DIR, "claude-conductor-playwright.lock");

// A waiting run says again who it waits on this often, so a long wait does not read as a hang.
const REANNOUNCE_MS = 60_000;

// Set by a holder on its Playwright child, so anything that child starts which asks for the lock again
// passes through instead of waiting forever on its own parent.
export const LOCK_HELD_ENV = "CC_PLAYWRIGHT_LOCK_HELD";

// A holder writes its pid right after creating the file, so an empty or unparsable file this young is a
// holder mid-write, not a dead one.
export const UNREADABLE_GRACE_MS = 5000;

// Windows reuses pids quickly, so a dead run's pid can come back as an unrelated long-lived process and
// look alive forever. No view-harness run takes this long; a lock this old is taken over.
export const MAX_HOLD_MS = 2 * 60 * 60 * 1000;

// Windows answers these instead of EEXIST or ENOENT while a file has a pending delete or another open
// handle (a releasing holder, a virus scan): retry on the next poll instead of failing the run.
const TRANSIENT = new Set(["EPERM", "EACCES", "EBUSY"]);

export function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // EPERM: the process exists but belongs to someone else.
    return e.code === "EPERM";
  }
}

function tryCreate(file, info) {
  let fd;
  try {
    fd = fs.openSync(file, "wx");
  } catch (e) {
    if (e.code === "EEXIST" || TRANSIENT.has(e.code)) return false;
    throw e;
  }
  try {
    fs.writeSync(fd, JSON.stringify(info));
  } finally {
    fs.closeSync(fd);
  }
  return true;
}

// { gone } when there is no file, else { stale, holder } (holder null while unreadable).
export function inspectLock(file) {
  let text;
  let mtimeMs;
  try {
    mtimeMs = fs.statSync(file).mtimeMs;
    text = fs.readFileSync(file, "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return { gone: true };
    if (TRANSIENT.has(e.code)) return { stale: false, holder: null };
    throw e;
  }
  let holder = null;
  try {
    holder = JSON.parse(text);
  } catch {}
  const age = Date.now() - mtimeMs;
  if (!Number.isInteger(holder?.pid)) return { stale: age > UNREADABLE_GRACE_MS, holder: null };
  const alive = pidAlive(holder.pid) || pidAlive(holder.childPid);
  return { stale: !alive || age > MAX_HOLD_MS, holder };
}

// Takeover runs under a second, tiny mutex (a directory: mkdir is atomic) and looks at the lock again
// inside it, so two waiters that both saw the same dead holder cannot end with one deleting the fresh
// lock another run took in between. Only a dead holder's file is ever deleted, and a dead holder never
// deletes or rewrites it, so the file cannot change between that second look and the unlink.
function removeStale(file) {
  const mutex = `${file}.takeover`;
  try {
    fs.mkdirSync(mutex);
  } catch (e) {
    if (e.code !== "EEXIST" && !TRANSIENT.has(e.code)) throw e;
    // The mutex is held for microseconds; one this old belongs to a waiter that died inside it.
    try {
      if (Date.now() - fs.statSync(mutex).mtimeMs > UNREADABLE_GRACE_MS) fs.rmdirSync(mutex);
    } catch {}
    return false;
  }
  try {
    const seen = inspectLock(file);
    if (seen.gone) return true;
    if (!seen.stale) return false;
    fs.unlinkSync(file);
    return true;
  } catch {
    return false;
  } finally {
    try {
      fs.rmdirSync(mutex);
    } catch {}
  }
}

function describeHolder(holder) {
  if (!holder) return "a run that is still writing the lock";
  return `pid ${holder.pid}${holder.label ? ` (${holder.label})` : ""}${holder.cwd ? ` in ${holder.cwd}` : ""}, started ${holder.started ?? "?"}`;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Resolves with a release function once this process holds the lock. Waits as long as a live holder
// keeps it unless timeoutMs is set. release() deletes the file only while it is still ours, and also runs
// on process exit so a crash in the caller does not leave a lock behind for a pid that may be reused.
// release.setChild(pid) records the Playwright child, so a lock whose runner was killed outright while
// its child still runs keeps the next run waiting.
export async function acquirePlaywrightLock({
  file = DEFAULT_LOCK_PATH,
  label = "",
  pollMs = 1000,
  timeoutMs = Infinity,
  onWait = (holder) => console.error(`[playwright-lock] another Playwright run holds ${file}: ${describeHolder(holder)}. Waiting for it to finish.`),
} = {}) {
  const heldBy = Number(process.env[LOCK_HELD_ENV]);
  if (heldBy && heldBy !== process.pid && pidAlive(heldBy) && inspectLock(file).holder?.pid === heldBy) {
    const passThrough = () => {};
    passThrough.setChild = () => {};
    return passThrough;
  }
  const info = { pid: process.pid, started: new Date().toISOString(), cwd: process.cwd(), label };
  const deadline = Date.now() + timeoutMs;
  let announcedAt = 0;
  for (;;) {
    if (tryCreate(file, info)) return makeRelease(file, info);
    const seen = inspectLock(file);
    if (seen.stale && removeStale(file)) continue;
    if (!seen.gone && !seen.stale && Date.now() - announcedAt >= REANNOUNCE_MS) {
      announcedAt = Date.now();
      onWait(seen.holder);
    }
    if (Date.now() >= deadline) throw new Error(`timed out waiting for the Playwright lock ${file}: ${describeHolder(seen.holder)}`);
    // A file that vanished between our create and our look is retried soon; a held one at poll pace.
    await sleep(seen.gone ? Math.min(pollMs, 50) : pollMs);
  }
}

function makeRelease(file, info) {
  let done = false;
  const ours = () => {
    const seen = inspectLock(file);
    return seen.holder?.pid === info.pid && seen.holder?.started === info.started;
  };
  const release = () => {
    if (done) return;
    done = true;
    process.off("exit", release);
    if (ours()) {
      try {
        fs.unlinkSync(file);
      } catch {}
    }
  };
  release.setChild = (pid) => {
    if (done || !ours()) return;
    try {
      fs.writeFileSync(file, JSON.stringify({ ...info, childPid: pid }));
    } catch {}
  };
  process.on("exit", release);
  return release;
}

// Keeps this process up until the Playwright child closes, so the lock is released after the child is
// gone, never while it still runs. A Ctrl+C typed in a terminal already reaches the child (same console
// group on Windows, same foreground group on POSIX) and a second one would make Playwright skip its
// teardown, so with a terminal attached SIGINT is only held; without one (a chat's tool call) a SIGINT
// was sent to this process alone and is passed on, like any other stop.
// On Windows an outside kill of this process is a hard terminate that no handler sees; the child's pid in
// the lock (setChild) is what keeps the next run waiting then.
export function forwardStops(child) {
  const stops = process.stdin.isTTY ? ["SIGTERM", "SIGHUP"] : ["SIGINT", "SIGTERM", "SIGHUP"];
  if (process.stdin.isTTY) process.on("SIGINT", () => {});
  for (const sig of stops) {
    process.on(sig, () => {
      try {
        child.kill(sig);
      } catch {}
    });
  }
}
