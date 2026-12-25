// The two thin usage meters at the right of a Settings > Accounts row: the 5h
// and weekly window of a Claude plan, Google or ChatGPT account, or the share of
// the monthly grant used by an API-credit account. Pure markup, so the rows and
// the in-place repaints of their slots draw them the same way.
//
// An unknown figure is never drawn as 0%: a meter with no read is an empty track
// titled "Not read yet", and a row with nothing read at all draws no meters.

import type { ApiCreditStatus, ProviderUsage } from "../../../../types/ipc.generated";
import type { UsageRecord } from "../../../../shared/usage-history";
import { escapeHtml } from "../../../../shared/escape-html";
import { pctInForce } from "../../../../shared/formatters";
import { accountGroup } from "../../../../shared/google-usage";
import { grantRemainingFraction } from "../../../../shared/api-credit-format";

export interface Meter {
  label: string;
  /** Percent used, 0 to 100, or null when nothing was read. */
  pct: number | null;
}

/** The slot's contents: one labelled track per meter, or nothing when none was read. */
export function metersHtml(meters: readonly Meter[]): string {
  if (meters.every((m) => m.pct === null)) return "";
  return meters.map((m) => {
    if (m.pct === null) return `<span><small>${escapeHtml(m.label)}</small><b class="is-unknown" title="Not read yet"></b></span>`;
    const pct = Math.max(0, Math.min(100, Math.round(m.pct)));
    return `<span><small>${escapeHtml(m.label)}</small><b class="${pct >= 100 ? "is-full" : ""}" style="--w:${pct}%" title="${escapeHtml(m.label)}: ${pct}% used"></b></span>`;
  }).join("");
}

/** A Claude plan's windows. A plan with no 5h limit has only the weekly one. */
export function planMeters(rec: UsageRecord | undefined, now: number = Date.now()): Meter[] {
  const week: Meter = { label: "week", pct: rec ? pctInForce(rec.weekly_pct, rec.weekly_resets_at, now) : null };
  if (rec?.session_limited === false) return [week];
  return [{ label: "5h", pct: rec ? pctInForce(rec.session_pct, rec.session_resets_at, now) : null }, week];
}

/** A Google or ChatGPT account's windows (Gemini's group for Google). */
export function harnessMeters(provider: "google" | "codex", usage: ProviderUsage | undefined, now: number = Date.now()): Meter[] {
  const g = accountGroup(provider, usage, now);
  return [{ label: "5h", pct: g?.five.pct ?? null }, { label: "week", pct: g?.week.pct ?? null }];
}

/** An API-credit account's share of this month's grant already used. */
export function creditMeters(status: ApiCreditStatus | undefined): Meter[] {
  const left = grantRemainingFraction(status);
  return [{ label: "used", pct: left === null ? null : (1 - left) * 100 }];
}
