// The Feed contract (pc-2006, docs/architecture/chat-dashboard.md "Feed contract"): the sixteen kinds of thing that can
// reach the Feed, which of them need Joe (locked to the Feed), and where each one is placed. Pure and free of values from
// other dashboard files, so the derive, the topic model and later the Settings page all read one table.
//
// Principle: the Feed is what needs Joe's eyes or hands now, plus the quiet kinds he leaves on Feed. A needs-Joe kind
// can never be placed below Feed, whatever is stored for it.

import type { FeedCandidate, FeedTone } from "./feed-model";

export type FeedKind =
  | "question" | "answer" | "do_this" | "draft" | "reminder" | "problem" | "release_failed" | "app_problem"
  | "sub_clean" | "finish_notes" | "release_shipped" | "report" | "update" | "page" | "self_fixed" | "voice_filed";

export type FeedPlacement = "feed" | "history" | "hidden";

/** Every kind, locked ones first. */
export const FEED_KINDS: readonly FeedKind[] = [
  "question", "answer", "do_this", "draft", "reminder", "problem", "release_failed", "app_problem",
  "sub_clean", "finish_notes", "release_shipped", "report", "update", "page", "self_fixed", "voice_filed",
];

/** The kinds that need Joe's eyes or hands: always in the Feed, no setting moves them. */
export const LOCKED: ReadonlySet<FeedKind> = new Set<FeedKind>([
  "question", "answer", "do_this", "draft", "reminder", "problem", "release_failed", "app_problem",
]);

/** Where a quiet kind sits when Joe has chosen nothing. A chat's finish that only lists what it did not do, and a chat's own
 *  notes, are History's: Joe never needs to see "built, committed, not pushed" (Joe, 2026-12-16 and 2026-12-21). */
export const DEFAULT_PLACEMENT: Readonly<Record<FeedKind, FeedPlacement>> = {
  question: "feed", answer: "feed", do_this: "feed", draft: "feed", reminder: "feed", problem: "feed", release_failed: "feed", app_problem: "feed",
  sub_clean: "history", finish_notes: "history", release_shipped: "feed", report: "feed", update: "history", page: "feed",
  self_fixed: "history", voice_filed: "history",
};

/** What Joe may choose for a kind: a locked kind has no choice, and a clean sub finish is never a Feed card (Joe, 2026-12-16). */
export function choicesOf(kind: FeedKind): readonly FeedPlacement[] {
  if (LOCKED.has(kind)) return ["feed"];
  return kind === "sub_clean" ? ["history", "hidden"] : ["feed", "history", "hidden"];
}

/** The stored map (`Settings.feed_kinds`, or one project's own `feed_kinds`): kind to placement. Any key or value may be missing or wrong. */
export type FeedKindSettings = Readonly<Record<string, unknown>> | null | undefined;

/** The place stored for `kind` in one map, when it is one Joe may choose for it. */
function storedPlace(kind: FeedKind, map: FeedKindSettings): FeedPlacement | null {
  const stored = map && Object.prototype.hasOwnProperty.call(map, kind) ? map[kind] : undefined;
  return (choicesOf(kind) as readonly unknown[]).includes(stored) ? (stored as FeedPlacement) : null;
}

/** Where a kind is placed: Feed for a locked kind (a stored value for it is ignored), else the project's own choice when it
 *  has one Joe may make for the kind, else his all-projects choice, else the default. A pure function of the stored maps, so
 *  the Feed draws from cached data with no flash. */
export function placement(kind: FeedKind, feedKinds?: FeedKindSettings, projectKinds?: FeedKindSettings): FeedPlacement {
  if (LOCKED.has(kind)) return "feed";
  return storedPlace(kind, projectKinds) ?? storedPlace(kind, feedKinds) ?? DEFAULT_PLACEMENT[kind];
}

/** The stored map out of a settings object or a project (`feed_kinds`), or null when it holds none. */
export function feedKindsOf(settings: Readonly<Record<string, unknown>> | null | undefined): FeedKindSettings {
  const v = settings?.feed_kinds;
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Readonly<Record<string, unknown>>) : null;
}

/** One project's own map (`ProjectConfig.feed_kinds`) out of the settings, or null when the project has none or is unknown. */
export function projectFeedKindsOf(
  settings: { projects?: readonly { id: string; feed_kinds?: unknown }[] } | null | undefined, projectId: string | null | undefined,
): FeedKindSettings {
  if (!projectId) return null;
  return feedKindsOf(settings?.projects?.find((p) => p.id === projectId) as Readonly<Record<string, unknown>> | undefined);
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
  finish_notes: "A chat finished with notes",
  release_shipped: "A release that shipped",
  report: "Finished work a chat reports",
  update: "Notes from a chat",
  page: "Previews a chat opened",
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

/** The contract kind of a row. A blocker that waits on a sub or a ticket (tone "border") is a chat note, not a problem; a
 *  finish or report that names work left undone, a refused merge or a red run (`needsJoe`) is a problem. A report that says
 *  what was done is `report`; any other message with no better kind (a find, a call, a correction) is `update`. */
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
      if (s.cleared === FINISH_CLEAN) return "sub_clean";
      return s.kind === "report" ? "report" : "update";
  }
}

/** The Feed's candidates with Joe's per-kind placement applied: a row whose kind he set to Hidden is dropped (no Feed, no
 *  History), one set to History is cleared with `PLACED_HISTORY`. A locked kind is never touched (`placement`), and a row a rule
 *  already cleared keeps its own reason. `projectKinds` is the chat's own project's map, which beats `feedKinds`. Pure, so the
 *  Feed draws from cached data with no flash. */
export function applyPlacement<C extends FeedCandidate & { asks?: boolean }>(
  cands: readonly C[], feedKinds?: FeedKindSettings, projectKinds?: FeedKindSettings,
): C[] {
  return cands.flatMap((c) => {
    const kind = classify(c);
    // A blocker waiting on a sub or ticket is an `update` by kind but still a blocker: with no placement Joe chose for
    // updates it stays in the Feed, where History's default for plain notes would hide what a chat is held on.
    const waitingBlocker = c.kind === "blocker" && kind === "update" && !storedPlace(kind, projectKinds) && !storedPlace(kind, feedKinds);
    const where = waitingBlocker ? "feed" : placement(kind, feedKinds, projectKinds);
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
