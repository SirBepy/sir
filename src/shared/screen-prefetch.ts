// Phone only: warm the sibling screens (the bar's other roots) before they are opened, so a switch
// finds its code parsed and its data in the view cache instead of a skeleton. A pass runs once the
// app is idle after boot, again whenever the recorder is opened, and again when the page returns
// to view. Chunks load first (no RPC at all), then each screen's reads go through the view cache
// flagged `background`, so a slow link never raises the "Waiting for your PC" strip.
//
// A pass is one step at a time with a pause between steps and stops the moment the page is hidden,
// the link reports offline, the user asked the browser to save data, or the battery is low and
// not charging. What a pass finished is remembered (chunks) or held by the cache (data), so
// repeated triggers never fetch the same thing twice.
// The "gaming mode" switch is desktop-pipe only (api.ts) and never reaches the phone, so the
// phone's own power signals are the ones listened to here.

import { isRemote } from "./transport";
import { loadView } from "./view-cache";
import { DASH_DATA_KEY, keepDashReads, readDashboard } from "../views/dashboard/dashboard-reads";

/** Pause between two steps so the link is never saturated by this alone. */
export const STEP_GAP_MS = 300;
/** A data read younger than this is not read again by a later pass. */
export const DATA_FRESH_MS = 30_000;
/** Battery fraction under which a discharging phone is left alone. */
export const LOW_BATTERY = 0.2;

export interface PrefetchStep {
  id: string;
  run: () => Promise<unknown>;
}

interface Env {
  online: () => boolean;
  visible: () => boolean;
  saveData: () => boolean;
  lowPower: () => boolean;
  pause: (ms: number) => Promise<void>;
  idle: (fn: () => void) => void;
}

const real: Env = {
  online: () => typeof navigator === "undefined" || navigator.onLine !== false,
  visible: () => typeof document === "undefined" || document.visibilityState !== "hidden",
  saveData: () => (navigator as unknown as { connection?: { saveData?: boolean } }).connection?.saveData === true,
  lowPower: () => lowBattery,
  pause: (ms) => new Promise((r) => setTimeout(r, ms)),
  idle: (fn) => {
    const ric = (globalThis as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => void }).requestIdleCallback;
    if (ric) ric(fn, { timeout: 5_000 });
    else setTimeout(fn, 1_500);
  },
};
let env: Env = real;

let lowBattery = false;
function watchBattery(): void {
  const nav = navigator as unknown as { getBattery?: () => Promise<{ level: number; charging: boolean; addEventListener: (t: string, f: () => void) => void }> };
  void nav.getBattery?.().then((b) => {
    const read = (): void => { lowBattery = !b.charging && b.level < LOW_BATTERY; };
    read();
    b.addEventListener("levelchange", read);
    b.addEventListener("chargingchange", read);
  }).catch(() => {});
}

let steps: PrefetchStep[] = [];
let running = false;
const doneChunks = new Set<string>();

/** Whether a pass may start or go on. */
export function prefetchAllowed(): boolean {
  return isRemote() && env.online() && env.visible() && !env.saveData() && !env.lowPower();
}

/** One pass over every step. Safe to call from any trigger: one pass at a time. */
export async function warmSiblingScreens(): Promise<void> {
  if (running || !prefetchAllowed()) return;
  running = true;
  try {
    for (const step of steps) {
      if (!prefetchAllowed()) return;
      if (doneChunks.has(step.id)) continue;
      try {
        await step.run();
        // Data steps are kept by the view cache and may be refreshed by a later pass; only a chunk is once-only.
        if (step.id.startsWith("chunk:")) doneChunks.add(step.id);
      } catch {
        // A dropped link or a chunk that failed to load: the real visit does it again.
      }
      await env.pause(STEP_GAP_MS);
    }
  } finally {
    running = false;
  }
}

/** The data steps: each screen's reads, held by the view cache. */
export function dataSteps(): PrefetchStep[] {
  return [
    {
      id: "data:dashboard",
      run: async () => { await loadView(DASH_DATA_KEY, () => readDashboard(true), { freshMs: DATA_FRESH_MS, keep: keepDashReads }).settled; },
    },
  ];
}

/** Install the passes for the phone: `chunks` are the sibling screens' lazy imports. Returns an undo for tests. */
export function installScreenPrefetch(chunks: ReadonlyArray<{ id: string; load: () => Promise<unknown> }>): () => void {
  if (!isRemote()) return () => {};
  steps = [
    ...chunks.map((c) => ({ id: `chunk:${c.id}`, run: c.load })),
    ...dataSteps(),
  ];
  watchBattery();
  const onVisible = (): void => { if (env.visible()) void warmSiblingScreens(); };
  document.addEventListener("visibilitychange", onVisible);
  window.addEventListener("online", onVisible);
  env.idle(() => { void warmSiblingScreens(); });
  return () => {
    document.removeEventListener("visibilitychange", onVisible);
    window.removeEventListener("online", onVisible);
    steps = [];
  };
}

/** The recorder opened: the user is about to leave it for a screen, so warm them now. */
export function noteRecorderOpened(): void {
  void warmSiblingScreens();
}

/** Test seam: swap the environment and forget what was done. Pass null for the real one. */
export function setPrefetchEnvForTest(next: Partial<Env> | null): void {
  env = next ? { ...real, ...next } : real;
  doneChunks.clear();
  running = false;
  steps = [];
  lowBattery = false;
}

/** Test seam: set the steps directly. */
export function setPrefetchStepsForTest(next: PrefetchStep[]): void {
  steps = next;
}
