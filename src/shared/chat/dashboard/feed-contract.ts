// The Feed contract (pc-2006, docs/architecture/chat-dashboard.md "Feed contract"): the fourteen kinds of thing that can
// reach the Feed, which of them need Joe (locked to the Feed), and where each one is placed. Pure and free of values from
// other dashboard files, so the derive, the topic model and later the Settings page all read one table.
//
// Principle: the Feed is what needs Joe's eyes or hands now, plus the quiet kinds he leaves on Feed. A needs-Joe kind
// can never be placed below Feed, whatever is stored for it.

import type { FeedCandidate, FeedTone } from "./feed-model";

export type FeedKind =
  | "question" | "answer" | "do_this" | "draft" | "reminder" | "problem" | "release_failed" | "app_problem"
  | "sub_clean" | "release_shipped" | "update" | "page" | "self_fixed" | "voice_filed";

export type FeedPlacement = "feed" | "history" | "hidden";

/** Every kind, locked ones first. */
export const FEED_KINDS: readonly FeedKind[] = [
  "question", "answer", "do_this", "draft", "reminder", "problem", "release_failed", "app_problem",
  "sub_clean", "release_shipped", "update", "page", "self_fixed", "voice_filed",
];

/** The kinds that need Joe's eyes or hands: always in the Feed, no setting moves them. */
export const LOCKED: ReadonlySet<FeedKind> = new Set<FeedKind>([
  "question", "answer", "do_this", "draft", "reminder", "problem", "release_failed", "app_problem",
]);

/** Where a quiet kind sits when Joe has chosen nothing. */
export const DEFAULT_PLACEMENT: Readonly<Record<FeedKind, FeedPlacement>> = {
  question: "feed", answer: "feed", do_this: "feed", draft: "feed", reminder: "feed", problem: "feed", release_failed: "feed", app_problem: "feed",
  sub_clean: "history", release_shipped: "feed", update: "feed", page: "feed", self_fixed: "history", voice_filed: "history",
};

/** What Joe may choose for a kind: a locked kind has no choice, and a clean sub finish is never a Feed card (Joe, 2026-12-16). */
export function choicesOf(kind: FeedKind): readonly FeedPlacement[] {
  if (LOCKED.has(kind)) return ["feed"];
  return kind === "sub_clean" ? ["history", "hidden"] : ["feed", "history", "hidden"];
}

/** The stored map (`Settings.feed_kinds`): kind to placement. Any key or value may be missing or wrong. */
export type FeedKindSettings = Readonly<Record<string, unknown>> | null | undefined;

/** Where a kind is placed: Feed for a locked kind (a stored value for it is ignored), else Joe's choice when it is one he
 *  may make, else the default. A pure function of the stored map, so the Feed draws from cached data with no flash. */
export function placement(kind: FeedKind, feedKinds?: FeedKindSettings): FeedPlacement {
  if (LOCKED.has(kind)) return "feed";
  const stored = feedKinds && Object.prototype.hasOwnProperty.call(feedKinds, kind) ? feedKinds[kind] : undefined;
  return (choicesOf(kind) as readonly unknown[]).includes(stored) ? (stored as FeedPlacement) : DEFAULT_PLACEMENT[kind];
}

/** The stored map out of a settings object (`feed_kinds`), or null when it holds none. */
export function feedKindsOf(settings: Readonly<Record<string, unknown>> | null | undefined): FeedKindSettings {
  const v = settings?.feed_kinds;
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Readonly<Record<string, unknown>>) : null;
}

/** What the Settings page lists, in order: the kind's plain-words name for Joe. No setting key ever shows. */
export const FEED_KIND_LABELS: Readonly<Record<FeedKind, string>> = {
  question: "Questions waiting for you",
  answer: "Answers to what you asked",
  do_this: "Things only you can do",
  draft: "Drafts to send",
  reminder: "Reminders",
  problem: "Problems and blockers",
  release_failed: "A release that failed",
  app_problem: "A problem in the app",
  sub_clean: "A chat that finished cleanly",
  release_shipped: "A release that shipped",
  update: "Updates from a chat",
  page: "Pages a chat shows you",
  self_fixed: "Problems that fixed themselves",
  voice_filed: "Voice notes filed",
};

/** The reason a clean finish's row sits in History. */
export const FINISH_CLEAN = "Finished";

/** The reason a row sits in History because Joe's Feed settings put its kind there. */
export const PLACED_HISTORY = "Set to History";

/** What a kind is told from. A candidate, a row or a card all fit. */
export interface FeedClassSource {
  /** The message kind of feed-model.ts (answer, blocker, do_this, draft, preview, report, other). */
  kind: "answer" | "blocker" | "do_this" | "draft" | "preview" | "report" | "other";
  tone: FeedTone;
  asks?: boolean;
  needsJoe?: boolean;
  topicKind?: string;
  cleared?: string | null;
  /** A source that knows its contract kind says it (a failed release, an app problem, a filed voice note). Wins over everything. */
  feedKind?: FeedKind;
}

/** The contract kind of a row. A blocker that waits on a sub or a ticket (tone "border") is a chat update, not a problem; a
 *  finish or report that names work left undone, a refused merge or a red run (`needsJoe`) is a problem. */
export function classify(s: FeedClassSource): FeedKind {
  if (s.feedKind) return s.feedKind;
  if (s.topicKind === "reminder") return "reminder";
  if (s.topicKind === "yes_no" || s.asks === true) return "question";
  switch (s.kind) {
    case "answer": return "answer";
    case "do_this": return "do_this";
    case "draft": return "draft";
    case "preview": return "page";
    case "blocker": return s.tone === "border" ? "update" : "problem";
    default:
      if (s.needsJoe === true) return "problem";
      return s.cleared === FINISH_CLEAN ? "sub_clean" : "update";
  }
}

/** The Feed's candidates with Joe's per-kind placement applied: a row whose kind he set to Hidden is dropped (no Feed, no
 *  History), one set to History is cleared with `PLACED_HISTORY`. A locked kind is never touched (`placement`), and a row a rule
 *  already cleared keeps its own reason. Pure, so the Feed draws from cached data with no flash. */
export function applyPlacement<C extends FeedCandidate & { asks?: boolean }>(cands: readonly C[], feedKinds?: FeedKindSettings): C[] {
  return cands.flatMap((c) => {
    const where = placement(classify(c), feedKinds);
    if (where === "hidden") return [];
    return where === "history" && c.cleared === null ? [{ ...c, cleared: PLACED_HISTORY }] : [c];
  });
}

/** Locked kinds that wait for an act of Joe's: a row of one brings a closed topic back and its card never fades. An answer and a
 *  reminder are locked to the Feed too (no setting hides them) but only inform him: once he has read one it fades and clears
 *  (Joe, 2026-12-16: a card he cleared stays cleared unless the update needs him). */
const WAITS_ON_JOE: ReadonlySet<FeedKind> = new Set<FeedKind>(["question", "do_this", "draft", "problem", "release_failed", "app_problem"]);
export const needsJoeKind = (kind: FeedKind): boolean => WAITS_ON_JOE.has(kind);

/** Kinds whose NEWER row reopens a topic Joe closed: what waits on him, and an answer. A chat's answers share one topic
 *  (`own:answer`, topic-keys.ts), so closing one answer must never hide every answer after it: the next one replies to a
 *  new thing Joe asked, and a locked kind always reaches the Feed (Joe, 2026-12-17: the answer to his "are we 100% sure?"
 *  went to History because he had closed an earlier answer the day before). A report or a note stays plain news. */
export const reopensClosedCard = (kind: FeedKind): boolean => kind === "answer" || WAITS_ON_JOE.has(kind);
