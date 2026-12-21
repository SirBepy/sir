// The ten kinds of a Feed card (PLAN-topic-cards.md round 4, frame q3-kinds-fade.png), told from the
// sources the Feed has today. `FeedKind` (feed-model.ts) stays the daemon-facing alias: it says what
// the message was, this says what the card asks of Joe. Pure, types only from feed-model.ts.
//
// There is no "progress with steps" kind: it was dropped, and a sub's progress lives in the Doing section.
//
//   yes_no     a tiny question answered in the Feed       fed by tiny-model.ts (`topicKind`)
//   question   a bigger question or a rating              fed by `asks` (the card log), none today
//   draft      a draft to send                            kind "draft"
//   only_you   something only Joe can do                  kind "do_this"
//   look       something to look at                       kind "preview"
//   stuck      a blocker that is Joe's to read            kind "blocker"
//   done       a finished piece of work                   kind "report"
//   answer     an answer to Joe's question                kind "answer"
//   waiting    waiting on someone else                    a blocker that waits on a sub or a ticket (tone "border")
//   reminder   a timed note to Joe                        fed by reminder-model.ts (`topicKind`)
//   note       any other message (a correction, a left-over list): the one non-drawn fallback

import type { FeedKind, FeedTone } from "./feed-model";

export type TopicKind =
  | "yes_no" | "question" | "draft" | "only_you" | "look" | "stuck" | "done" | "answer" | "waiting" | "reminder" | "note";

/** The ten drawn kinds, in the order the frame shows them (needs-you column, then the news column). */
export const TOPIC_KINDS: readonly TopicKind[] = [
  "yes_no", "question", "draft", "only_you", "look", "stuck", "done", "answer", "waiting", "reminder",
];

/** What a card's kind is told from. A candidate, a row or a card all fit. */
export interface KindSource {
  kind: FeedKind;
  tone: FeedTone;
  asks?: boolean;
  /** A report that lists a move of Joe's or work left undone: it waits on him, so it is no done card. */
  needsJoe?: boolean;
  /** Set by a source that has a tiny yes/no (tiny-model.ts) or a reminder (reminder-model.ts). */
  topicKind?: TopicKind;
}

/** The kind of a card. A blocker that is not Joe's to read (tone "border": it waits on a sub or a ticket) is a
 *  waiting card, never a stuck one; a live blocker (tone "danger") is never anything but stuck. */
export function topicKindOf(s: KindSource): TopicKind {
  if (s.topicKind) return s.topicKind;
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
