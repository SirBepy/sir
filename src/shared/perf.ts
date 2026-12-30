// Long-task attribution for the chat render path. Windows marks the app
// "frozen" once the JS main thread blocks ~5s, and the stack that caused it is
// long gone by the time anyone looks - so phases register themselves here and a
// longtask observer names whichever ones were open when the block happened.
// Also the one door from the webview to the app log (reportWebviewDiag), used
// by the chat-pane chrome watchdog for its `[chrome]` lines.

import { invoke } from "./ipc";
import { isRemote } from "./transport";
import { note } from "./link-journal";
import { beginPhase, phasesBetween } from "./perf-phases";

/** Phase slower than this logs on its own, even without a longtask entry. */
const SLOW_PHASE_MS = 250;
/** Browser longtask entries below this are normal render churn, not freezes. */
const LONG_TASK_MS = 200;

/** A block names at most this many phases; the rest collapse to "+N more". */
const MAX_NAMED = 6;

let observerArmed = false;

/** Console AND the app log file: release builds have no devtools, so a slow
 *  open on the installed app is only diagnosable from the log afterwards. The
 *  phone's HTTP transport has no such command, so it stays console-only. */
function report(line: string): void {
  console.warn(line);
  if (isRemote()) {
    // The phone has no app log: the link journal is what reaches daemon.log, so a
    // slow open there names its phase in `[phone-link]` lines.
    // link-journal promises no full session ids, and phase details carry one.
    note("perf", line.replace(/^\[perf\]\s*/, "").replace(/\bsession=([0-9a-f]{8})[0-9a-f-]*/gi, "session=$1"));
    return;
  }
  try {
    void invoke<void>("log_webview_perf", { line }).catch(() => {});
  } catch {
    /* no transport (unit tests) - the console line is enough */
  }
}

/** A non-perf diagnostic line that must still reach the app log (see report). */
export function reportWebviewDiag(line: string): void {
  report(line);
}

function armObserver(): void {
  if (observerArmed) return;
  observerArmed = true;
  try {
    const obs = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (entry.duration < LONG_TASK_MS) continue;
        // The entry arrives after the block ended, so name every phase that ran inside
        // [startTime, end], not only the ones still open now.
        const names = phasesBetween(entry.startTime, entry.startTime + entry.duration);
        const shown = names.slice(0, MAX_NAMED).join(" > ");
        const more = names.length > MAX_NAMED ? ` (+${names.length - MAX_NAMED} more)` : "";
        const during = names.length ? shown + more : "(no phase open)";
        report(`[perf] blocked main thread ${Math.round(entry.duration)}ms during ${during}`);
      }
    });
    obs.observe({ type: "longtask", buffered: true });
  } catch {
    /* longtask unsupported (jsdom, older webviews) - phase timing still logs */
  }
}

/** Open a named phase. Returns a done() that closes it and logs if it was slow.
 *  `detail` is appended to the log line (event counts, session id, ...). */
export function perfPhase(label: string, detail?: () => string): () => void {
  armObserver();
  const end = beginPhase(label);
  let closed = false;
  return () => {
    if (closed) return;
    closed = true;
    const ms = end();
    if (ms >= SLOW_PHASE_MS) {
      const extra = detail ? ` ${detail()}` : "";
      report(`[perf] ${label} took ${Math.round(ms)}ms${extra}`);
    }
  };
}

/** Runs `fn` inside a phase, closing it even when `fn` throws. For the sync stretches of an
 *  event handler, where an await inside a phase would name work that never blocked. */
export function perfSync<T>(label: string, fn: () => T): T {
  const done = perfPhase(label);
  try {
    return fn();
  } finally {
    done();
  }
}
