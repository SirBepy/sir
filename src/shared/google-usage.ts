// What a Google (Antigravity) account's plan limits read as on every surface: the
// tray dial, the dashboard card, the phone header and the Settings line. A leaf
// module (no DOM) so they share one reading of `agy usage`: per group of models
// (Gemini; Claude and GPT) a 5h and a weekly window, each as a percent USED.
// Docs: docs/architecture/harness-adapter.md ("Round G7").
//
// An unknown figure is never drawn as 0%: no read, an error, or a window whose
// reset passed all read as "unknown". A window nobody started has no reset time
// and reads 0% with no safe-pace line (there is no window to pace against yet).

import type { ProviderUsage, UsageWindow } from "../types/ipc.generated";
import { computeSafePacePct, pctInForce, resetUrgency, SESSION_WINDOW_MS, WEEKLY_WINDOW_MS } from "./formatters";

export interface GoogleMetric {
  pct: number | null;
  safePct: number | null;
  resetIso: string | null;
}

export interface GoogleGroup {
  /** agy's own name for the group ("Gemini Models", "Claude and GPT models"). */
  name: string;
  five: GoogleMetric;
  week: GoogleMetric;
}

const UNKNOWN: GoogleMetric = { pct: null, safePct: null, resetIso: null };

function metric(w: UsageWindow | undefined, windowMs: number, now: number): GoogleMetric {
  if (!w || w.used_pct === null || w.used_pct === undefined) return UNKNOWN;
  const resetIso = w.resets_at ?? null;
  return {
    pct: pctInForce(Math.round(w.used_pct), resetIso, now),
    safePct: resetIso ? computeSafePacePct(resetIso, windowMs, now) : null,
    resetIso,
  };
}

/** The groups of one read, in agy's order. Empty with no read or a failed one. */
export function googleGroups(usage: ProviderUsage | undefined, now: number = Date.now()): GoogleGroup[] {
  if (!usage || usage.error) return [];
  const byName = new Map<string, UsageWindow[]>();
  for (const w of usage.windows) {
    if (!w.group) continue;
    byName.set(w.group, [...(byName.get(w.group) ?? []), w]);
  }
  return [...byName].map(([name, windows]) => ({
    name,
    five: metric(windows.find((w) => w.label.startsWith("5h")), SESSION_WINDOW_MS, now),
    week: metric(windows.find((w) => w.label.startsWith("Weekly")), WEEKLY_WINDOW_MS, now),
  }));
}

/** The group a Gemini chat runs against: the one dials and the routing rule read.
 * Never another group's figures stood in for it: with none, the dial is unknown. */
export function geminiGroup(groups: readonly GoogleGroup[]): GoogleGroup | null {
  return groups.find((g) => g.name.startsWith("Gemini")) ?? null;
}

/** The quiet line under the Google account on Settings > Accounts: the Gemini
 * models' 5h and weekly figures. "Usage unknown" while nothing is read. */
export function googleLine(usage: ProviderUsage | undefined, now: number = Date.now()): { text: string; error: string | null } {
  const g = geminiGroup(googleGroups(usage, now));
  const error = usage?.error ?? null;
  if (!g || (g.five.pct === null && g.week.pct === null)) return { text: "Usage unknown", error };
  const parts: string[] = [];
  if (g.five.pct !== null) {
    const reset = resetUrgency(g.five.resetIso);
    parts.push(`5h ${g.five.pct}%${reset ? ` · resets ${reset.text}` : ""}`);
  }
  if (g.week.pct !== null) parts.push(`week ${g.week.pct}%`);
  return { text: parts.join(" · "), error };
}
