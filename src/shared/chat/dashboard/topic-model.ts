// The topic model of the living Feed cards (PLAN-topic-cards.md, round 2). Pure, no UI and no
// daemon: it takes the `FeedCandidate`s `deriveFeed` builds and Joe's marks, and returns one
// `TopicCard` per topic key (topic-keys.ts).
//
// It sits on top of `splitFeed` (feed-model.ts) and keeps every rule below it: the liveness of a
// blocker, a sub's answers that only Joe clears, a reply-slide row born dismissed, a restored row,
// the fold of one turn's sends. An old `dismissed` key hides the row it always hid, and the topic
// follows from its rows: a topic with no row left standing is in History.
//
// What this layer adds, per topic:
//   merge      new info is one more member of the same card; the key never changes.
//   gone       Joe cleared the card (`gone` mark). It stays gone until a LATER change needs him:
//              a question, a blocker, a draft ready, an only-you-can-do, or a new answer (a reply to
//              something he asked). Plain news does not bring it back. A hand-off still being checked cannot be gone.
//   mute       the Feed hides a muted topic's plain news; questions and blockers still come
//              through. Muting never touches sounds or push (Joe, 2026-12-11).
//   pin        pinned cards sort first, in both lists.
//   seen       Joe opened or tapped the card; it fades unless it still needs him.
//   day        a seen card with no needs-Joe member moves to History at the next local day change (Joe, 2026-12-16).
//   age        a card older than two days with nothing of a locked kind on it moves to History, seen or not (Joe, 2026-12-26).

import type { FeedCandidate, FeedKind, FeedMarks, FeedRow, FeedTone, FeedWriter } from "./feed-model";
import { isUnseenCleared, NO_MARKS, splitFeed } from "./feed-model";
import { classify, LOCKED, needsJoeKind, reopensClosedCard, type FeedClassSource } from "./feed-contract";
import { allTicked, CLEAR_WORDS, cardSteps, type CardStep } from "./topic-clearing";
import { topicKindOf, type TopicKind } from "./topic-kind";
import { legacyTopicKeyOf, legacyTopicKeyOfRowKey, topicKeyOf, type TopicCandidate } from "./topic-keys";

export { topicKeyOf, legacyTopicKeyOf, legacyTopicKeyOfRowKey } from "./topic-keys";
export type { TopicCandidate } from "./topic-keys";
export { topicKindOf, TOPIC_KINDS, type TopicKind } from "./topic-kind";

/** Why a topic left the Feed, as the daemon stores it (ask/answer_marks.rs `GoneReason`). */
export type TopicGoneReason = "answered" | "opened" | "ticked" | "dismissed" | "cleared_all";

export interface TopicGone {
  reason?: TopicGoneReason | string;
  at?: number;
  batch?: string | null;
}

/** Joe's marks: the row-level ones every Feed reader uses, plus the topic-level ones of round 1.
 *  The maps are the daemon's own shape (key to time, ms); every field may be missing. */
export interface TopicMarks extends FeedMarks {
  pinned?: Readonly<Record<string, number>>;
  muted?: Readonly<Record<string, number>>;
  seen?: Readonly<Record<string, number>>;
  gone?: Readonly<Record<string, TopicGone>>;
  /** Checklist step key to when Joe ticked it (ms): a card whose every step is ticked is done (topic-clearing.ts). */
  ticked?: Readonly<Record<string, number>>;
  /** When the current local day began (ms). A card Joe saw before it and that needs nothing of him has aged out: it is History's
   *  (`seenDayAgo`). Absent means no day rule, so a reader that has no clock draws the cards as they stand. */
  dayStart?: number;
  /** Cards whose newest change is before this (ms) and that hold nothing of a locked kind are History's (`olderThanCutoff`,
   *  `FEED_MAX_AGE_MS`). Absent means no age rule. */
  oldBefore?: number;
  /** Cards that need Joe sort above the news, pinned ones still first (the Jarvis chat's Feed, where every project's asks
   *  land: jarvis-feed.ts). Absent means newest first. */
  asksFirst?: boolean;
}

export interface TopicCard {
  /** The topic key: the card's identity, stable for good. Its DOM node is keyed on it. */
  key: string;
  /** The row the card shows: the newest member that asks for Joe, else the newest member. */
  head: FeedRow;
  /** What the message was (the daemon-facing alias, kept until round 15). */
  kind: FeedKind;
  /** Which of the ten kinds the card draws as (topic-kind.ts): what the view reads. */
  topicKind: TopicKind;
  tone: FeedTone;
  verdict: string;
  text: string;
  /** When the card last changed (its head's time, ms). */
  at: number;
  writer: FeedWriter;
  /** Members standing in the Feed, newest first (`head` is one of them). Empty in History. */
  members: FeedRow[];
  /** Every row of the topic, standing or not, newest first. */
  rows: FeedRow[];
  /** Standing members other than the head: "and N earlier". */
  earlier: number;
  /** A hand-off still being checked: the card draws a spinner and cannot be cleared. */
  live: boolean;
  /** Something on the card waits for Joe (a question, a blocker, a draft, an only-you-can-do): it never fades and never mutes. */
  needsJoe: boolean;
  pinned: boolean;
  muted: boolean;
  /** Joe opened or tapped the card after its latest change (ms, 0 when not). */
  seenAt: number;
  /** Draws faded: seen, and nothing on it needs him. */
  fade: boolean;
  /** The checklist of the card's head, each step marked from Joe's ticks. Null when the head has fewer than two steps, and in History. */
  steps: CardStep[] | null;
  /** History only: why the card is there ("Dismissed", "Read", "answered", "Muted"). Null in the Feed. */
  reason: string | null;
  /** History only: the `gone` mark that put it there, null when a row rule or an old dismissal did. */
  gone: TopicGone | null;
}

export interface TopicState {
  /** Cards standing in the Feed: pinned first, then newest first. */
  feed: TopicCard[];
  /** Cards in History, pinned first, then newest first. Uncapped: the History tab caps what it draws. */
  history: TopicCard[];
  /** Every row key (also the sends folded into a row) to its topic key: how an old `dismissed` or `restored` key finds its card. */
  byRowKey: ReadonlyMap<string, string>;
}

export const NO_TOPIC_MARKS: TopicMarks = NO_MARKS;

/** A row that waits for Joe: it brings a gone topic back and fades never. That is a row of a locked contract kind
 *  (feed-contract.ts): a blocker that waits on a sub or a ticket (tone "border") is a chat update, not one. */
export function asksJoe(c: FeedClassSource): boolean {
  return needsJoeKind(classify(c));
}

/** A row a muted topic still shows: a question or a problem (Joe, 2026-12-11), and so a failed release or an app problem,
 *  which are problems of their own kind: a mute must never hide what the contract says needs him. An only-you-can-do and a
 *  draft are news the mute hides. */
export function breaksMute(c: FeedClassSource): boolean {
  const k = classify(c);
  return k === "question" || k === "problem" || k === "release_failed" || k === "app_problem";
}

const newest = (a: FeedCandidate, b: FeedCandidate): number => (b.at - a.at) || (b.order - a.order);
const has = (map: Readonly<Record<string, number>> | undefined, key: string): boolean =>
  !!map && Object.prototype.hasOwnProperty.call(map, key);
const timeOf = (map: Readonly<Record<string, number>> | undefined, key: string): number =>
  has(map, key) ? Number(map![key]) || 1 : 0;

/** A gone topic, a key a topic of the same name never had: reads `at` as 0 when the mark has none. */
function goneOf(marks: TopicMarks, key: string): TopicGone | null {
  const g = marks.gone && Object.prototype.hasOwnProperty.call(marks.gone, key) ? marks.gone[key] : undefined;
  return g && typeof g === "object" ? g : null;
}

/** The keys a topic's marks may also be stored under: what its rows were called before cards folded by job (a sub's own
 *  id). A chat's own kind (`own:report`) is shared by every report, so it is read for `gone` only, per row (`aliasGone`). */
function aliasKeys(key: string, rows: readonly FeedRow[]): string[] {
  const out = new Set<string>();
  for (const r of rows) {
    const k = legacyTopicKeyOf(r);
    if (k !== key && k.startsWith("sub:")) out.add(k);
  }
  return [...out];
}

/** The `gone` mark an older build wrote for this row under its old topic key, null when it has none or the key is the same. */
function aliasGone(marks: TopicMarks, key: string, row: FeedRow): TopicGone | null {
  const k = legacyTopicKeyOf(row);
  return k === key ? null : goneOf(marks, k);
}

function cardOf(
  key: string,
  members: FeedRow[],
  rows: FeedRow[],
  marks: TopicMarks,
  reason: string | null,
  gone: TopicGone | null,
): TopicCard {
  // The head is the newest member that asks for Joe, so a plain note never buries a stuck blocker. A note joined to a draft
  // never leads while its draft stands, even one that asks for Joe: the draft's card draws it under the Note tab.
  const asking = members.filter((m) => asksJoe(m));
  const head = members.length > 0 ? asking.find((m) => !m.joinsDraft) ?? asking[0] ?? members[0]! : rows[0]!;
  const needsJoe = members.some((m) => asksJoe(m));
  const at = head.at;
  const keys = [key, ...aliasKeys(key, rows)];
  const seenAt = Math.max(...keys.map((k) => timeOf(marks.seen, k)));
  // A card Joe saw and that then changed is new again, so seen means "after its latest change".
  const seen = seenAt > 0 && seenAt >= at;
  return {
    key, head, kind: head.kind, topicKind: topicKindOf(head), tone: head.tone, verdict: head.verdict, text: head.text, at, writer: head.writer,
    members, rows, earlier: Math.max(0, members.length - 1) + members.reduce((n, m) => n + m.earlier, 0),
    live: members.some((m) => m.live),
    needsJoe,
    pinned: keys.some((k) => has(marks.pinned, k)),
    muted: keys.some((k) => has(marks.muted, k)),
    seenAt: seen ? seenAt : 0,
    fade: seen && !needsJoe && reason === null,
    steps: reason === null && head.live !== true ? cardSteps(head.key, head.steps, marks.ticked) : null,
    reason, gone,
  };
}

/** Why a card that aged out of the Feed sits in History. */
export const SEEN_DAY_AGO = "Seen";

/** A quiet card Joe saw (after its latest change) before today began: it leaves the Feed at the day change. A card with any
 *  member that waits on him never ages out, and neither does a pinned card (Joe kept it), a live hand-off or an unseen card. */
function seenDayAgo(key: string, members: readonly FeedRow[], rows: readonly FeedRow[], marks: TopicMarks): boolean {
  if (marks.dayStart === undefined || members.length === 0) return false;
  if (members.some((m) => asksJoe(m) || m.live)) return false;
  const keys = [key, ...aliasKeys(key, rows)];
  if (keys.some((k) => has(marks.pinned, k))) return false;
  const seenAt = Math.max(...keys.map((k) => timeOf(marks.seen, k)));
  // Seen means after the card's latest change, the same test `cardOf` draws the fade by.
  return seenAt > 0 && seenAt >= members[0]!.at && seenAt < marks.dayStart;
}

/** How long a quiet card stands in the Feed unseen: once its newest change is older, it is History's (Joe, 2026-12-26: "lets
 *  automatically clear feed from 2 days ago, and that way if i still want to see it we can get it from the history"). */
export const FEED_MAX_AGE_MS = 2 * 86_400_000;

/** Why a card older than `FEED_MAX_AGE_MS` sits in History. */
export const OLDER_THAN_CUTOFF = "Older than 2 days";

/** A row of a locked kind, or one that holds one. A blocker still standing counts whatever it waits on (a sub or a ticket too:
 *  phone-counts.ts counts it as waiting, and `applyPlacement` keeps it in the Feed); only a resolved one (`isUnseenCleared`) is
 *  finished. The sends folded under a row of one turn count too, so a question is never hidden behind a newer note. A stored
 *  legacy recap card is a `report` row by kind, so it holds one when it was written urgent or any message it replaced is of a
 *  locked kind (a blocker, a do_this): phone-counts.ts counts an urgent one as waiting on Joe. */
function holdsLocked(m: FeedRow): boolean {
  if (LOCKED.has(classify(m))) return true;
  if (m.kind === "blocker" && !isUnseenCleared(m)) return true;
  if (m.folded?.some((f) => LOCKED.has(classify(f)) || f.kind === "blocker")) return true;
  return !!m.sources && (m.tone === "danger" || m.sources.some((s) => LOCKED.has(classify(s))));
}

/** A card whose newest change is before `marks.oldBefore` leaves the Feed. Only finished and informational cards do: a member of
 *  a locked kind (feed-contract.ts `LOCKED`: a question, a problem, a draft, an only-you-can-do, an answer, a reminder) keeps the
 *  card, since what needs Joe is never History-only and an unread answer is cleared only by him (a read one leaves by the day
 *  rule). A pinned card, a restored one, a live hand-off and a card with no dated member stay too: an undated row says nothing
 *  about its age. */
function olderThanCutoff(key: string, members: readonly FeedRow[], rows: readonly FeedRow[], marks: TopicMarks): boolean {
  if (marks.oldBefore === undefined || members.length === 0) return false;
  if (members.some((m) => m.live || holdsLocked(m))) return false;
  if ([key, ...aliasKeys(key, rows)].some((k) => has(marks.pinned, k))) return false;
  // Joe brought it back from History himself: the age rule must not send it straight back.
  if (members.some((m) => marks.restored.has(m.key))) return false;
  const dated = members.map((m) => m.at).filter((at) => Number.isFinite(at) && at > 0);
  return dated.length > 0 && Math.max(...dated) < marks.oldBefore;
}

function historyReason(rows: readonly FeedRow[], gone: TopicGone | null, muted: boolean, ticked: boolean, aged = false, old = false): string {
  if (gone) {
    const r = typeof gone.reason === "string" ? gone.reason : "dismissed";
    return r === "answered" || r === "opened" || r === "ticked" ? CLEAR_WORDS[r] : "Dismissed";
  }
  // Every step of its checklist is ticked: the card is done, whatever else Joe did to the topic.
  if (ticked) return CLEAR_WORDS.ticked;
  if (muted) return "Muted";
  if (aged) return SEEN_DAY_AGO;
  if (old) return OLDER_THAN_CUTOFF;
  return rows.find((r) => r.reason)?.reason ?? "Dismissed";
}

const byPinThenNewest = (a: TopicCard, b: TopicCard): number =>
  (Number(b.pinned) - Number(a.pinned)) || newest(a.head, b.head);

const byPinThenAsksThenNewest = (a: TopicCard, b: TopicCard): number =>
  (Number(b.pinned) - Number(a.pinned)) || (Number(b.needsJoe) - Number(a.needsJoe)) || newest(a.head, b.head);

/** The topic cards of a chat: its candidates, grouped by topic and judged against Joe's marks. */
export function buildTopics(cands: readonly TopicCandidate[], marks: TopicMarks = NO_TOPIC_MARKS): TopicState {
  const topicOfCand = new Map<string, string>(cands.map((c) => [c.key, topicKeyOf(c)]));
  const { live, hidden } = splitFeed(cands, marks);
  const byRowKey = new Map<string, string>();
  const topicOf = (r: FeedRow): string => {
    // A legacy card's row is not a candidate: its key is its topic. A row built by splitFeed keeps its candidate's key.
    const k = topicOfCand.get(r.key) ?? topicKeyOf(r);
    byRowKey.set(r.key, k);
    for (const f of r.folded ?? []) byRowKey.set(f.key, k);
    return k;
  };

  const standing = new Map<string, FeedRow[]>();
  const all = new Map<string, FeedRow[]>();
  const push = (m: Map<string, FeedRow[]>, k: string, r: FeedRow): void => {
    const list = m.get(k);
    if (list) list.push(r);
    else m.set(k, [r]);
  };
  for (const r of live) {
    const k = topicOf(r);
    push(standing, k, r);
    push(all, k, r);
  }
  for (const r of hidden) push(all, topicOf(r), r);

  const feed: TopicCard[] = [];
  const history: TopicCard[] = [];
  for (const [key, rowsRaw] of all) {
    const rows = [...rowsRaw].sort(newest);
    // A mark an older build wrote under the row's old key (a sub's id, the chat's own kind) holds that row the same way.
    const own = goneOf(marks, key);
    const gone = own ?? rows.map((r) => aliasGone(marks, key, r)).find((g) => g !== null) ?? null;
    const muted = [key, ...aliasKeys(key, rows)].some((k) => has(marks.muted, k));
    let members = [...(standing.get(key) ?? [])].sort(newest);

    // A hand-off still being checked cannot be cleared, so a `gone` mark does not hold it.
    if (gone && !members.some((m) => m.live)) {
      // Only a later change that needs Joe, or a later answer, brings the card back; what came before it was dealt with.
      members = members.filter((m) => {
        const g = own ?? aliasGone(marks, key, m);
        return !g || ((m.at > (Number(g.at) || 0)) && reopensClosedCard(classify(m)));
      });
    }
    // A checklist with every step ticked is done: it leaves the Feed the way an answered card does. A hand-off still being checked has none.
    const beforeTicks = members.length;
    members = members.filter((m) => m.live || !allTicked(cardSteps(m.key, m.steps, marks.ticked)));
    const tickedAway = members.length < beforeTicks && members.length === 0;
    if (muted && members.length > 0) {
      const kept = members.filter((m) => breaksMute(m) || m.live);
      members = kept;
    }

    const aged = seenDayAgo(key, members, rows, marks);
    const old = !aged && olderThanCutoff(key, members, rows, marks);
    if (aged || old) members = [];
    if (members.length > 0) feed.push(cardOf(key, members, rows, marks, null, null));
    else history.push(cardOf(key, [], rows, marks, historyReason(rows, gone, muted && (standing.get(key)?.length ?? 0) > 0, tickedAway, aged, old), gone));
  }
  feed.sort(marks.asksFirst ? byPinThenAsksThenNewest : byPinThenNewest);
  history.sort(byPinThenNewest);
  return { feed, history, byRowKey };
}

/** The topic key an old row key (what `dismissed` and `restored` hold) stands for: the topic of the row it named while that
 *  row is still derived, else what the key's own shape says, else null. */
export function topicKeyOfRowKey(state: Pick<TopicState, "byRowKey">, rowKey: string): string | null {
  return state.byRowKey.get(rowKey) ?? legacyTopicKeyOfRowKey(rowKey);
}
