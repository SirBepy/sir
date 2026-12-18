// Which topic a Feed row belongs to (PLAN-topic-cards.md, round 2). One topic is one card, and the
// topic key is the card's identity for good: new info on a topic rewrites the card in place under
// the same key, so the page patches its node instead of rebuilding it. Pure, types only from
// feed-model.ts.
//
//   a job: a sub whose name carries a ticket or todo id, and the chat's report naming that id
//                                                    `ticket:<id>`
//   a job named before a colon ("Feed cards: x")     `job:<slug>`
//   any other sub's hand-offs, blockers, answers     `sub:<sub id>`
//   a draft                                          `draft:<draft id>`
//   the chat's own messages, by kind (Joe, 2026-12-11: all answers are one card, all reports one)
//                                                    `own:<kind>`
//   a tiny yes/no                                    `tiny:<prompt id>`
//   a reminder                                       its own key (`reminder:<id>:<when it showed>`)
//   a stored legacy card (a row with `sources`)      its own key
//
// A row key (what `dismissed` and `restored` are stored under, and still are) maps to its topic
// through `topic-model.ts`'s `byRowKey`, so an old dismissed key keeps hiding what it hid.

import type { FeedCandidate } from "./feed-model";

/** A candidate plus what only some sources know. Both fields are optional so every candidate
 *  `deriveFeed` builds today is already a valid one. */
export interface TopicCandidate extends FeedCandidate {
  /** The ticket the row is about (a ticket's opened or closed card), when its source knows one. */
  ticketId?: string | null;
  /** Only a stored legacy card's row (feed-model.ts `legacyRow`): its key is its own topic. */
  sources?: readonly unknown[];
  /** The row is a question waiting for Joe's answer (the bigger question card, round 4). It breaks a mute
   *  and brings a gone topic back. */
  asks?: boolean;
}

const clean = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** A ticket or todo id as the work's names carry it: Shortcut `sc-57021`, a todo `pc-1969`. The prefixes are named on
 *  purpose: a word and a number ("look-1969" in a sub's feature name, "UTF-8") is no ticket. */
const JOB_ID_RE = /(?<![A-Za-z0-9])((?:sc|pc|mac|linux)[0-9]*-[0-9]{3,6})(?![0-9A-Za-z])/gi;

/** The one ticket or todo id a text names, lowercased, or null when it names none or several (a report that lists
 *  three tickets is about none of them). */
export function ticketIdIn(text: string): string | null {
  const ids = new Set([...text.matchAll(JOB_ID_RE)].map((m) => m[1]!.toLowerCase()));
  return ids.size === 1 ? [...ids][0]! : null;
}

/** The job a sub's name stands for: its ticket or todo id (`ticket:`), else the words before a colon in its name
 *  (`job:`: "Feed cards: sub icon" and "Feed cards: History" are one job), else nothing. */
function subJobKey(name: string): string | null {
  const id = ticketIdIn(name);
  if (id) return `ticket:${id}`;
  const colon = name.indexOf(":");
  const head = colon >= 3 ? name.slice(0, colon).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") : "";
  return head.length >= 3 ? `job:${head}` : null;
}

/** The topic a row belongs to. Never throws and never returns "": a row with nothing to key on
 *  (no writer, no key) still gets a key of its own, so it can neither crash the model nor fold
 *  into a stranger's topic.
 *
 *  `byJob` false gives the key an older build stored Joe's marks under (a sub's own id, the chat's own kind), which
 *  `legacyTopicKeyOf` reads to honour a `gone`, pin or mute written before cards folded by job. */
export function topicKeyOf(c: Partial<TopicCandidate>, byJob = true): string {
  const key = clean(c.key);
  if (c.sources && key) return key;
  const draft = clean(c.draftId);
  if (c.kind === "draft") return draft ? `draft:${draft}` : key || `loose:${c.order ?? 0}`;
  // A note sent in the same turn as a draft is part of that draft's card, not a card of its own (one card per job).
  const joins = clean(c.joinsDraft);
  if (joins) return `draft:${joins}`;
  // A tiny yes/no is its own card: two open ones must never fold into one topic.
  const tiny = clean(c.tiny?.id);
  if (tiny) return `tiny:${tiny}`;
  // A reminder is its own card, under the key its source gave it (`reminder:<id>:<when it showed>`): a snoozed one that shows
  // again is a new card, so the marks the snooze wrote never hide it.
  if (clean(c.reminder?.id) && key) return key;
  const ticket = clean(c.ticketId);
  if (ticket) return `ticket:${ticket}`;
  const writer = c.writer;
  const sub = clean(writer?.id);
  // `own` is the page's own flag, not "has no id": a plain chat's own row carries a null id.
  if (writer && !writer.own && sub) return (byJob ? subJobKey(clean(writer.name)) : null) ?? `sub:${sub}`;
  // The chat's report of a job is the same card as the sub's finish: both name the ticket.
  if (byJob && c.kind === "report" && writer?.own !== false) {
    const id = ticketIdIn(`${clean(c.verdict)}\n${clean(c.text).slice(0, 300)}`);
    if (id) return `ticket:${id}`;
  }
  if (writer?.own !== false && c.kind) return `own:${c.kind}`;
  return key || `loose:${c.order ?? 0}`;
}

/** The key Joe's marks were stored under before cards folded by job: what the row's topic was called then. */
export function legacyTopicKeyOf(c: Partial<TopicCandidate>): string {
  return topicKeyOf(c, false);
}

/** The topic of a row key that is not among today's rows, read from its shape alone (null when the
 *  shape says nothing: such a key maps only through the rows that still exist). A draft row's key
 *  is `draft:<draft id>|<recipient>`. */
export function legacyTopicKeyOfRowKey(rowKey: string): string | null {
  const k = clean(rowKey);
  if (k.startsWith("draft:")) {
    const id = k.slice("draft:".length).split("|")[0]!;
    return id ? `draft:${id}` : null;
  }
  return null;
}
