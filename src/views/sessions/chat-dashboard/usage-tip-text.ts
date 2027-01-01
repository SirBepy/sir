// What each part of the Usage card's tooltip says (usage-tips.ts draws it). Pure, so the wording is unit-tested without a
// browser. Every line is built from the same figures the card shows, read at the moment the tip opens, so a countdown in a tip
// is never staler than the pointer's arrival.

export type LimitWindow = "5h" | "7d";

export interface MetricFacts {
  win: LimitWindow;
  /** Percent of the limit used, null when no figure is in force (no read yet, or the window just reset). */
  pct: number | null;
  /** Percent of the window already elapsed: where usage sits if it is spread evenly. */
  safe: number | null;
  resetIso: string | null;
}

export interface TipText {
  title: string;
  lines: string[];
}

const WINDOW_NAME: Record<LimitWindow, string> = { "5h": "5-hour limit", "7d": "7-day limit" };
const DAY_MS = 86_400_000;

const PROVIDER_LINES: Record<string, string[]> = {
  claude: ["A Claude subscription.", "Each account has a 5-hour limit and a 7-day limit, read from claude.ai."],
  gemini: ["A Google account on Gemini.", "Its Gemini models have a 5-hour and a weekly limit, read by the daemon's own usage poll."],
  chatgpt: ["A ChatGPT account on Codex.", "It has a 5-hour and a weekly limit, read by the daemon's own usage poll."],
};

export function windowName(win: LimitWindow): string {
  return WINDOW_NAME[win];
}

/** The reset as a clock a person reads: "14:30" today, "tomorrow 14:30", "Tue 14:30" within a week, else with the date. */
export function clockLabel(iso: string, now: number): string | null {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return null;
  const d = new Date(t);
  const time = d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false });
  const midnight = (x: Date): number => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((midnight(d) - midnight(new Date(now))) / DAY_MS);
  if (days <= 0) return time;
  if (days === 1) return `tomorrow ${time}`;
  const weekday = d.toLocaleDateString("en-US", { weekday: "short" });
  if (days < 7) return `${weekday} ${time}`;
  return `${weekday} ${d.getDate()} ${d.toLocaleDateString("en-US", { month: "short" })} ${time}`;
}

/** The clock under a ring's countdown, short enough for a ring's width: "14:30" today or tomorrow, "Tue 04:10" later. */
export function shortClock(iso: string | null, now: number): string | null {
  const t = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(t) || t <= now) return null;
  const d = new Date(t);
  const time = d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false });
  const midnight = (x: Date): number => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((midnight(d) - midnight(new Date(now))) / DAY_MS);
  return days <= 1 ? time : `${d.toLocaleDateString("en-US", { weekday: "short" })} ${time}`;
}

/** The card's own reset column: "12m", "2h 11m", "4d 4h". Null when there is no future reset to count to. */
export function shortCountdown(iso: string | null, now: number): string | null {
  const t = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(t) || t <= now) return null;
  const mins = Math.max(1, Math.floor((t - now) / 60_000));
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 48) return `${hours}h ${mins % 60}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

function resetPhrase(iso: string | null, now: number): string | null {
  const clock = iso ? clockLabel(iso, now) : null;
  if (!clock) return null;
  return Date.parse(iso as string) <= now ? "is resetting now" : `resets ${clock}`;
}

/** "5-hour limit: 62% used, resets 14:30": the one sentence for a limit, also the row's accessible name. */
export function metricSentence(m: MetricFacts, now: number): string {
  const name = WINDOW_NAME[m.win];
  const used = m.pct === null ? "no figure yet" : `${m.pct}% used`;
  const reset = resetPhrase(m.resetIso, now);
  return `${name}: ${used}${reset ? `, ${reset}` : ""}`;
}

function paceLine(m: MetricFacts): string | null {
  if (m.pct === null || m.safe === null) return null;
  const gap = m.pct - m.safe;
  if (gap === 0) return `Right on the safe pace of ${m.safe}%.`;
  return `${Math.abs(gap)} points ${gap < 0 ? "under" : "over"} the safe pace of ${m.safe}%.`;
}

export type MetricPart = "met" | "key" | "ring" | "reset";

export function metricTip(part: MetricPart, m: MetricFacts, now: number): TipText {
  const name = WINDOW_NAME[m.win];
  const pace = paceLine(m);
  if (part === "key") {
    return {
      title: name,
      lines: [m.win === "5h" ? "How much of the 5-hour allowance is used." : "How much of the weekly allowance is used.", "It starts again when the window resets."],
    };
  }
  if (part === "ring") {
    return {
      title: m.pct === null ? `${name}: no figure yet` : `${m.pct}% of the ${name} used`,
      lines: m.safe === null
        ? ["The ring fills as the limit is used."]
        : [
          `The small figure is the safe pace, ${m.safe}%: where usage sits if it is spread evenly over the window.`,
          "A faded arc past the fill is room left under that pace; a bright arc past a darker one is use over it.",
        ],
    };
  }
  if (part === "reset") {
    const clock = m.resetIso ? clockLabel(m.resetIso, now) : null;
    const left = shortCountdown(m.resetIso, now);
    if (!clock) return { title: `${name}: no reset time yet`, lines: ["The window has no reset to count down to until the next reading."] };
    return {
      title: `${name} ${resetPhrase(m.resetIso, now)}`,
      lines: [...(left ? [`In ${left}.`] : []), "Usage in this window starts again from zero then."],
    };
  }
  return { title: metricSentence(m, now), lines: pace ? [pace] : [] };
}

export function nameTip(label: string, provider: string): TipText {
  return { title: label, lines: [`A ${provider} account.`, "Click its name to read its usage again."] };
}

export function providerTip(key: string, label: string): TipText {
  return { title: label, lines: PROVIDER_LINES[key] ?? [`${label} accounts.`] };
}
