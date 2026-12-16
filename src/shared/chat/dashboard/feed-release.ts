// The release_shipped Feed kind (pc-2006 round 5): the gate sub's published finish as a quiet card. Pure, no changelog import,
// so the derive stays light; the opened card reads the What's new lines in views/sessions/chat-dashboard/feed-release-lines.ts.

import type { SubCardEntry } from "../subchat-cards";

const VERSION_RE = /\bv?(\d+\.\d+\.\d+)\b/;
const RELEASE_WORDS_RE = /\b(releas(?:e|ed|es)|publish(?:ed)?|shipp?(?:ed)?)\b/i;

/** The version a finish published, or null when it is not a release finish. No finish field carries the version, so it is read
 *  from the words: a finish whose facts show it pushed, that talks of a release (its name or its verdict) and names one version.
 *  A plain gate that only mentions a version in passing has no release word, and an unpushed one published nothing. */
export function releaseVersionOf(card: SubCardEntry): string | null {
  if (card.kind !== "finish" || card.facts?.pushed !== true) return null;
  const said = `${card.verdict}\n${card.text}`;
  if (!RELEASE_WORDS_RE.test(`${card.sub_name ?? ""} ${card.verdict}`)) return null;
  return VERSION_RE.exec(said)?.[1] ?? null;
}

/** Midnight of the local day `ms` falls on. */
export function startOfDay(ms: number): number {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}
