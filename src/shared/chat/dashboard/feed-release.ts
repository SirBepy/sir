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
  // A release finish often names the version it rebased onto beside the one it published: the newest is the release.
  // A version right after a release word ("published 0.2.176") outranks one in passing ("Rust 1.85.0"); a text with no such
  // pair falls back to every version it names.
  const best = newest(said.matchAll(AFTER_RELEASE_WORD_RE)) ?? newest(said.matchAll(VERSION_RE_ALL));
  return best;
}

function newest(matches: Iterable<RegExpMatchArray>): string | null {
  let best: string | null = null;
  for (const m of matches) {
    const v = m[1];
    if (v !== undefined && (best === null || cmpVersion(v, best) > 0)) best = v;
  }
  return best;
}

const VERSION_RE_ALL = new RegExp(VERSION_RE.source, "g");
const AFTER_RELEASE_WORD_RE = /\b(?:releas(?:e|ed|es)|publish(?:ed)?|shipp?(?:ed)?|version)\b[^\d\n]{0,25}\bv?(\d+\.\d+\.\d+)\b/gi;

function cmpVersion(a: string, b: string): number {
  const [x, y] = [a.split(".").map(Number), b.split(".").map(Number)];
  for (let i = 0; i < 3; i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** Midnight of the local day `ms` falls on. */
export function startOfDay(ms: number): number {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}
