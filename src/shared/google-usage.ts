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

/** Every figure unknown, never a 0%. Callers copy it (`{ ...UNKNOWN_METRIC }`). */
export const UNKNOWN_METRIC: GoogleMetric = { pct: null, safePct: null, resetIso: null };

function metric(w: UsageWindow | undefined, windowMs: number, now: number): GoogleMetric {
  if (!w || w.used_pct === null || w.used_pct === undefined) return { ...UNKNOWN_METRIC };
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

/** A ChatGPT (Codex) account's one pair of windows (`account/rateLimits/read` primary and
 * secondary: a 5h and a weekly one), named "ChatGPT". Codex reports no model groups, so unlike
 * `googleGroups` the windows need no `group`; they are found by label ("5h ...", "Weekly ...").
 * Null with no read, a failed one, or no such window: an unknown figure is never drawn as 0%.
 * The labels are the ones `daemon/provider_usage/codex.rs` writes (round C2c); the real reply is UNVERIFIED until C4. */
export function codexGroup(usage: ProviderUsage | undefined, now: number = Date.now()): GoogleGroup | null {
  if (!usage || usage.error) return null;
  const five = usage.windows.find((w) => w.label.startsWith("5h"));
  const week = usage.windows.find((w) => w.label.startsWith("Weekly"));
  if (!five && !week) return null;
  return { name: "ChatGPT", five: metric(five, SESSION_WINDOW_MS, now), week: metric(week, WEEKLY_WINDOW_MS, now) };
}

/** The group a harness account's dials and card read: Gemini's for a Google account, the one
 * pair for a ChatGPT one. Null while nothing is read. */
export function accountGroup(provider: "google" | "codex", usage: ProviderUsage | undefined, now: number = Date.now()): GoogleGroup | null {
  return provider === "codex" ? codexGroup(usage, now) : geminiGroup(googleGroups(usage, now));
}

/** The quiet line under the Google or ChatGPT account on Settings > Accounts: the 5h and
 * weekly figures. "Usage unknown" while nothing is read. */
export function googleLine(usage: ProviderUsage | undefined, now: number = Date.now(), provider: "google" | "codex" = "google"): { text: string; error: string | null } {
  const g = accountGroup(provider, usage, now);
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
