// How long the shell's start-up wait usually lasts, from the starts this phone has timed. The loading
// screen (app.js) shows it while the PC wakes and the tunnel comes up. Pure and DOM-free so
// tests/android-connect-eta.test.mjs can run it; the history lives in the shell's localStorage.
(() => {
  const HISTORY_LEN = 10;
  // A start that took under half a second is a cached tunnel, over ten minutes is a PC that was off for the
  // night: neither says how long the next wait will be, so neither is kept.
  const MIN_MS = 500;
  const MAX_MS = 10 * 60 * 1000;
  // What the screen assumes before this phone has timed a start (Joe, 2026-12-31: "by default we just put ten seconds").
  const DEFAULT_MS = 10 * 1000;

  function clean(list) {
    return Array.isArray(list) ? list.filter((n) => Number.isFinite(n) && n >= MIN_MS && n <= MAX_MS) : [];
  }

  // The newest HISTORY_LEN waits, oldest first.
  function record(list, ms) {
    const kept = clean(list);
    if (!Number.isFinite(ms) || ms < MIN_MS || ms > MAX_MS) return kept.slice(-HISTORY_LEN);
    return [...kept, Math.round(ms)].slice(-HISTORY_LEN);
  }

  // The median, so one slow morning does not drag the usual wait up. Null when nothing is timed yet.
  function estimate(list) {
    const sorted = clean(list).sort((a, b) => a - b);
    if (!sorted.length) return null;
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
  }

  function say(ms) {
    const s = Math.max(1, Math.round(ms / 1000));
    if (s < 90) return `${s} second${s === 1 ? "" : "s"}`;
    const m = Math.round(s / 60);
    return `${m} minute${m === 1 ? "" : "s"}`;
  }

  // What the screen shows `elapsedMs` into a wait: a line, and how far along the bar is (null: no bar, because the
  // wait has outlasted the estimate). With no timed start the estimate is the default, and the line says it is a guess.
  function describe(list, elapsedMs) {
    const timed = estimate(list);
    const est = timed ?? DEFAULT_MS;
    if (elapsedMs < est) {
      const text = timed === null ? `Should be ready in about ${say(est)}` : `Usually ready in about ${say(est)}`;
      return { text, fraction: Math.min(0.95, Math.max(0.02, elapsedMs / est)) };
    }
    return { text: timed === null ? "Taking longer than expected" : `Taking longer than the usual ${say(est)}`, fraction: null };
  }

  globalThis.ConnectEta = { HISTORY_LEN, DEFAULT_MS, record, estimate, describe, say };
})();
