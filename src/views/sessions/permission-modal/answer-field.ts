// The AUQ card's answer box: the shared message box (composer-field.ts) wired for a card whose
// markup is rebuilt on every render. One "/" and "@" provider for the card's lifetime; one wiring
// per mounted box, which must be destroyed explicitly - DOM removal alone leaves the popup's
// document-level listener behind.

import { SlashProvider } from "../../../shared/chat/caret-popup/providers/slash";
import { FileProvider } from "../../../shared/chat/caret-popup/providers/file";
import {
  wireComposerField, type ComposerFieldWiring, type WireComposerFieldOpts,
} from "../../../shared/chat/composer-field";

export interface AuqAnswerFields {
  /** Wire the box this render just built. Call destroyAll() before rebuilding it. */
  attach(row: HTMLElement, opts: Omit<WireComposerFieldOpts, "slash" | "file">): ComposerFieldWiring | null;
  /** Tear down every box wired since the last destroyAll(). */
  destroyAll(): void;
  /** True while a box is recording dictation or settling a send. */
  busy(): boolean;
  /** Runs `run` now, or once the busy boxes have settled: dictation stopped and its last words
   *  in the box, a pressed Send finished. A rebuild would otherwise destroy the voice and the
   *  box the words are going to. Calls with the same `key` while waiting run once, and a
   *  "render" run absorbs a waiting "bar" one, which it repeats. Dropped when the card stops. */
  whenSettled(key: "render" | "bar" | "submit", run: () => void): void;
  /** Stop the underlying providers - call once, on card teardown. */
  stop(): void;
}

export function createAuqAnswerFields(cwd?: string | null): AuqAnswerFields {
  const slash = new SlashProvider();
  void slash.start(cwd ?? null);
  const file = cwd ? new FileProvider() : undefined;
  file?.start(cwd!);
  let fields: ComposerFieldWiring[] = [];
  let stopped = false;
  const waiting = new Map<string, () => void>();
  let waitingOn: Promise<void> | null = null;
  const busy = (): boolean => fields.some((f) => f.busy());
  // A box whose voice fails to stop must not park the card for good, so a rejection counts as settled.
  // Resolves false when one of them failed: its busy() may stay true for good, so the caller stops waiting.
  const waitAll = (): Promise<boolean> =>
    Promise.all(fields.map((f) => f.settled().then(() => true, () => false))).then((oks) => oks.every(Boolean));
  function flush(failed = false): void {
    waitingOn = null;
    if (stopped) return;
    // Something may have started meanwhile (a new press on Send): wait for that too, on a timer so a box
    // that still reports busy after settling cannot spin the microtask queue.
    if (!failed && busy()) {
      waitingOn = waitAll().then((ok) => new Promise<boolean>((r) => setTimeout(() => r(ok), 50))).then((ok) => flush(!ok));
      return;
    }
    const runs = [...waiting];
    waiting.clear();
    const hasRender = runs.some(([k]) => k === "render");
    for (const [k, run] of runs) {
      // An earlier run (a submit) can close the card, which must end the rest.
      if (stopped) return;
      if (hasRender && k === "bar") continue;
      try { run(); } catch (err) { console.error("[auq] held card action failed:", err); }
    }
  }
  return {
    attach(row, opts) {
      const field = wireComposerField(row, { ...opts, slash, file });
      if (field) fields.push(field);
      return field;
    },
    destroyAll() {
      fields.forEach((f) => f.destroy());
      fields = [];
    },
    busy,
    whenSettled(key, run) {
      if (!busy() && !waiting.size) { run(); return; }
      waiting.set(key, run);
      waitingOn ??= waitAll().then((ok) => flush(!ok));
    },
    stop: () => {
      stopped = true;
      waiting.clear();
      slash.stop();
      file?.stop();
    },
  };
}
