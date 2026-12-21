// The kinds of a Feed card (PLAN-topic-cards.md round 4, frame q3-kinds-fade.png; docs/design/feed-kind-icons/decisions.md for the
// ones added on 2026-12-21), told from the sources the Feed has today. `FeedKind` (feed-model.ts) stays the daemon-facing alias: it says
// what the message was, this says what the card asks of Joe. Pure, types only from feed-model.ts.
//
// There is no "progress with steps" kind: it was dropped, and a sub's progress lives in the Doing section.
//
//   yes_no         a tiny question answered in the Feed       fed by tiny-model.ts (`topicKind`)
//   question       a bigger question or a rating              fed by `asks` (the card log), none today
//   draft          a draft to send                            kind "draft"
//   only_you       something only Joe can do                  kind "do_this"
//   look           something to look at                       kind "preview"
//   stuck          a blocker that is Joe's to read            kind "blocker"
//   loose          a finish whose work did not land           fed by dashboard-feed.ts (`topicKind`)
//   done           a finished piece of work                   kind "report"
//   finish_notes   a finish that only lists what it left      contract kind `finish_notes`
//   finished       a chat that finished cleanly               contract kind `sub_clean`
//   release        a release that shipped                     contract kind `release_shipped`
//   release_failed a release that failed                      contract kind `release_failed`
//   app_problem    a problem in the app                       contract kind `app_problem`
//   answer         an answer to Joe's question                kind "answer"
//   waiting        waiting on someone else                    a blocker that waits on a sub or a ticket (tone "border")
//   reminder       a timed note to Joe                        fed by reminder-model.ts (`topicKind`)
//   self_fixed     a problem that fixed itself                contract kind `self_fixed`
//   voice_filed    a voice note that was filed                contract kind `voice_filed`
//   note           any other message (a find, a call, a correction): what a chat said on its own

import type { FeedKind, FeedTone } from "./feed-model";
import type { FeedKind as FeedContractKind } from "./feed-contract";

export type TopicKind =
  | "yes_no" | "question" | "draft" | "only_you" | "look" | "stuck" | "loose" | "done" | "finish_notes" | "finished" | "release"
  | "release_failed" | "app_problem" | "answer" | "waiting" | "reminder" | "self_fixed" | "voice_filed" | "note";

/** Every drawn kind, in the order the History filter lists them (needs-you first, then the news). */
export const TOPIC_KINDS: readonly TopicKind[] = [
  "yes_no", "question", "draft", "only_you", "look", "stuck", "loose", "release_failed", "app_problem", "done", "finish_notes",
  "finished", "release", "answer", "waiting", "reminder", "note", "self_fixed", "voice_filed",
];

/** What a card's kind is told from. A candidate, a row or a card all fit. */
export interface KindSource {
  kind: FeedKind;
  tone: FeedTone;
  asks?: boolean;
  /** A report that lists a move of Joe's or work left undone: it waits on him, so it is no done card. */
  needsJoe?: boolean;
  /** Set by a source that has a tiny yes/no (tiny-model.ts), a reminder (reminder-model.ts) or a finish that left work loose. */
  topicKind?: TopicKind;
  /** A source that knows its contract kind says it; the mark follows it (a shipped release is a rocket, never a grey note). */
  feedKind?: FeedContractKind;
}

/** The mark each contract kind that is not told from the message kind draws. */
const MARK_OF_CONTRACT_KIND: Readonly<Partial<Record<FeedContractKind, TopicKind>>> = {
  finish_notes: "finish_notes", sub_clean: "finished", release_shipped: "release", release_failed: "release_failed",
  app_problem: "app_problem", self_fixed: "self_fixed", voice_filed: "voice_filed",
};

/** The kind of a card. A blocker that is not Joe's to read (tone "border": it waits on a sub or a ticket) is a
 *  waiting card, never a stuck one; a live blocker (tone "danger") is never anything but stuck. */
export function topicKindOf(s: KindSource): TopicKind {
  if (s.topicKind) return s.topicKind;
  const byContract = s.feedKind ? MARK_OF_CONTRACT_KIND[s.feedKind] : undefined;
  if (byContract) return byContract;
  if (s.asks === true) return "question";
  switch (s.kind) {
    case "blocker": return s.tone === "border" ? "waiting" : "stuck";
    case "do_this": return "only_you";
    case "draft": return "draft";
    case "preview": return "look";
    case "report": return s.needsJoe === true ? "only_you" : "done";
    case "answer": return "answer";
    default: return "note";
  }
}
