// The Feed zone's data (docs/chat-dashboard-feed-spec.md). Pure, and free of
// dashboard-model.ts values (types only), so that file can import it for its ZONES
// entry without a cycle. dashboard-model.ts's `deriveFeed` turns the chat's messages
// into `FeedCandidate`s with its own liveness rules (ownBlockerLive, subBlockerLive,
// the answers model); this file folds one turn's sends into one row, applies Joe's
// dismissals and says which rows are live and which sit in History.

import type { ChatDetail } from "../chat-details";
import type { Visual } from "../message-visuals";
import type { CardStep } from "./topic-clearing";
import type { TopicKind } from "./topic-kind";
import type { FeedKind as FeedContractKind } from "./feed-contract";

/** The kind's edge colour, as a theme token name (feed-card.css maps each to `--color-*`). */
export type FeedTone = "primary" | "danger" | "border" | "warning" | "success";

export type FeedKind = "answer" | "blocker" | "do_this" | "draft" | "preview" | "report" | "other";

/** The chat that wrote a row: the right-click menu and the Context fold's link go to it. */
export interface FeedWriter {
  /** Null on a plain chat's own row, where the dashboard's own session id stands in later. */
  id: string | null;
  name: string;
  /** Written by the chat this dashboard shows (not one of its subs). */
  own: boolean;
}

export interface FeedCandidate {
  /** `waitingKey`-shaped: the send_message tool_use id or the sub card's id. The dismiss mark is stored under it. */
  key: string;
  kind: FeedKind;
  tone: FeedTone;
  verdict: string;
  text: string;
  /** When it was written (ms), 0 when nothing says. */
  at: number;
  writer: FeedWriter;
  /** A hand-off still being checked: draws a spinner and cannot be dismissed. */
  live: boolean;
  /** The row's turn: sends of one writer, one tone and one turn fold into one row. Null never folds. */
  turn: string | null;
  /** Why a rule cleared the row ("Read", "You replied", "Resolved"), null while it stands; see `staysCleared`. */
  cleared: string | null;
  /** A rule clearing this row does not hide it: it stays in the list, dimmed and marked resolved, until Joe dismisses it. */
  staysCleared?: boolean;
  /** Only a draft row: its id in the drafts store, to find the wording. */
  draftId?: string | null;
  /** Only a note of this chat that went out in the same turn as the draft with this id (dashboard-feed.ts
   *  `joinSameTurnNotes`): `topicKeyOf` puts it in that draft's topic, so it is one card, the note under the card's Note tab. */
  joinsDraft?: string;
  /** Only a draft row: who it goes to and the wording itself, for a legacy card's button and messages. */
  draftRecipient?: string;
  draftBody?: string;
  /** Only one of rodge's drafts (rodge-drafts-model.ts): its id at rodge. Its text is never here; the opened card reads it live. */
  rodgeId?: string;
  /** Only a preview row: the slug of the page to show. */
  previewSlug?: string;
  /** A reply that rode a question card: the HTML it was shown with, drawn in the open row. */
  replyPreview?: string;
  /** The key `feed_context` finds the row's turn by (a send_message tool_use id); null when the row has none. */
  contextKey: string | null;
  /** Joe's message the row answers, as the answers model read it: stands in for the transcript's when no key can find it (a sub's answer with no hand-off call). */
  joeText?: string | null;
  /** A sub's row no message of Joe's reached: the task the sub started for, which the fold shows as "Started for: ...". */
  startedFor?: string | null;
  /** Position in the chat's rows: breaks a tie between two rows with the same time. */
  order: number;
  /** The message's `details`: what its `[label](#d:id)` links open. Only the row's own message defines them. */
  details?: ChatDetail[];
  /** The message's tables and charts: the card draws a small one in its right slot and the whole of them when that is tapped (feed-visual-slot.ts). */
  visuals?: Visual[];
  /** The steps the message asks Joe to do (two or more, topic-clearing.ts): the card draws them as a checklist and clears when every one is ticked. */
  steps?: string[];
  /** Only a tiny yes/no (tiny-model.ts): the prompt it answers. The card draws Yes, No and a reply box. */
  tiny?: TinyRef;
  /** A source that knows the card's kind says it (a tiny yes/no, a reminder); every other row is told from its `kind` and `tone`. */
  topicKind?: TopicKind;
  /** Only a reminder (reminder-model.ts): the daemon's id for it, which Done and Snooze take. The card draws those two buttons. */
  reminder?: ReminderRef;
  /** The row names work left undone, a refused merge, a red run or a move of Joe's, though its kind is not one that asks him (a
   *  finish, a report): it brings a topic Joe closed back, and its card never fades. Every other row is told from its kind. */
  needsJoe?: boolean;
  /** A source that knows the row's contract kind (feed-contract.ts) says it; every other row is told by `classify`. */
  feedKind?: FeedContractKind;
  /** Only a shipped release (feed-release.ts): the version it published. The opened card reads that version's What's new lines. */
  releaseVersion?: string;
  /** Only a card on the Jarvis Feed that waits in another project's chat (jarvis-feed.ts): where it waits and whose it is. */
  ask?: FeedAskRef;
  /** Only a card on the Jarvis Feed written by one of Jarvis's helper chats: the project that chat ran in, for the card's face. It is no ask: Reply
   *  keeps its own route (a card with an `ask` is replied to through the ask). */
  project?: FeedProjectRef;
  /** Only a row of the chat's own `send_message` that named the project it is about (the message's `project`): the Jarvis Feed turns
   *  it into `project` when it names one of the listed projects (jarvis-feed.ts `projectOfTag`). Jarvis's own answers carry it. */
  projectTag?: string;
  /** Only a put-aside new-chat draft's card on the Jarvis Feed (jarvis-feed.ts): its placeholder id. Opening the card reopens the
   *  draft, its x deletes it. */
  parkedDraft?: string;
}

/** A project as a Jarvis Feed card's face draws it: its folder, name and machine, and the chat the face opens. */
export type FeedProjectRef = Pick<FeedAskRef, "cwd" | "projectName" | "machineId" | "openId">;

/** An ask another project's chat holds, as its Jarvis Feed card knows it. */
export interface FeedAskRef {
  /** The chat whose window holds the ask: Reply writes to it, and a question, permission or secret card opens it. */
  chatId: string;
  /** The queue's kind of ask (`AttentionKind`, jarvis-model.ts `JarvisAskKind`). */
  kind: string;
  /** The project's face: its folder, name and machine, and the chat the face opens. */
  cwd: string;
  projectName: string;
  machineId: string | null;
  openId: string;
  /** The prompt a question, permission or secret ask stands for (the queue's `SourceRef.id`): the Jarvis window offers its
   *  card itself, and Reply brings that one up. Empty for an ask with no prompt. */
  promptId?: string;
  /** A draft ask the Jarvis chat itself holds (a Jarvis sub wrote it in another project): that project's main chat, whose drafts
   *  store holds the draft, so the card's edits, Send and Copy name it instead of `chatId`. Absent when `chatId` is the store's chat. */
  storeChat?: string;
  /** Only a question whose answer is one of a few buttons (tiny-model.ts `askPicksOf`): the card draws them and the answer goes to
   *  the asking chat from the Feed. Any other question stays with Reply, which brings its own card up. */
  pick?: AskPick;
}

/** An open question card of another chat that one tap can answer: a single question with a short list of plain options. */
export interface AskPick {
  /** The prompt's id: `respond_question` takes it. */
  id: string;
  /** The chat that asked (a sub's own id, not the main chat its card shows in): the answer goes to it. */
  asker: string;
  question: string;
  /** The options' labels, one button each; the answer is the label as written. A secret has none: its card draws a masked field. */
  labels: string[];
  /** Absent for a question. A permission answers Allow or Deny through `respond_permission`; a secret is typed into the card's
   *  masked field and goes through `respond_secret` (desktop pipe only: the phone's card says to enter it on the desktop). */
  kind?: "permission" | "secret";
  /** What the card shows above its buttons, so Joe sees exactly what he answers: a permission's tool and its whole input (a
   *  permission whose input is too long to show whole is no pick), a secret's file and key. Never a secret's value. */
  facts?: string;
  /** A permission's input, sent back unchanged as `updatedInput` when Joe allows it. */
  input?: unknown;
}

/** The daemon's reminder a card stands for (`remind_me`, daemon/reminders/). */
export interface ReminderRef {
  id: string;
  /** When it is due (ms); a snoozed one is not a card until it is due again. */
  due: number;
  /** Joe cleared it with Done: the card is History and carries no buttons. */
  done: boolean;
  /** The chat the reminder shows in, when that is not the chat whose Feed draws the card (another project's reminder on
   *  Jarvis's Feed): Done, Snooze and undo name it so the daemon (or the host of a mirrored chat) finds the reminder. */
  chatId?: string;
}

/** The daemon's open tiny yes/no a card stands for (`ask_user_question` with `kind: "yes_no"`). */
export interface TinyRef {
  /** The prompt's id: `respond_tiny_question` takes it. */
  id: string;
  /** The chat that asked: the answer goes to it. A sub's card shows in its main chat, so this is not always the dashboard's chat. */
  asker: string;
  /** The card's own buttons (the brain's keep-or-drop): drawn instead of Yes and No, with no reply box. */
  choices?: string[];
  /** What Joe answered, once he did: the card then carries no buttons. */
  answer?: string;
}

export interface FeedRow extends FeedCandidate {
  /** How many earlier sends of the same turn folded into this row. */
  earlier: number;
  /** Those sends, newest first: never drawn, but they leave with the row. */
  folded?: FeedCandidate[];
  /** Why the row sits in History ("Dismissed", "Read"); null on a live row. */
  reason: string | null;
  /** Only a legacy card: the messages it replaced, oldest first. */
  sources?: FeedSource[];
  /** Only a topic card (topic-feed.ts), where `key` is the topic key, the node's identity: the key of the newest message it shows. */
  headKey?: string;
  /** The message keys Joe's marks are stored under: dismissing or restoring the card writes every one. */
  memberKeys?: string[];
  /** The standing messages of the topic, newest first (the head is one of them); empty for a card in History. */
  members?: FeedRow[];
  /** Only a topic card: Joe pinned it. A pinned line in History draws its icon pink. */
  pinned?: boolean;
  /** Only a topic card on the Jarvis Feed that waits on Joe and so sorts above the news (`TopicMarks.asksFirst`): the list draws
   *  those under one "Needs you" header, not under day headers, because their days are not in time order. */
  inAsks?: boolean;
  /** Only a topic card: Joe muted the topic (the History filter's "Muted"). */
  muted?: boolean;
  /** Only a topic card: Joe opened or tapped it since its latest change, and nothing on it needs him. It draws faded. */
  faded?: boolean;
  /** Only a topic card whose newest message has steps: each one marked ticked or not from Joe's marks. */
  checklist?: CardStep[];
}

/** One message a legacy card replaced, as the card keeps it: what it needs to be read and acted on
 *  again when the transcript that held it is no longer loaded. */
export type FeedSource = Pick<FeedCandidate, "key" | "kind" | "tone" | "verdict" | "text" | "at" | "writer">
  & Partial<Pick<FeedCandidate, "details" | "draftId" | "draftRecipient" | "draftBody" | "previewSlug">>;

/** One merged card as the daemon still stores it (ask/answer_state.rs `RecapCard`). Nothing writes one any
 *  more: the removed "Recap & dismiss" did, and an old chat's file keeps them, so they stay readable. */
export interface FeedLegacyCard {
  key: string;
  at: number;
  title: string;
  line: string;
  urgent: boolean;
  /** Already dealt with when the card was written: filed with the dismissed rows. */
  settled: boolean;
  /** The row keys the card replaced. */
  covers: string[];
  sources: FeedSource[];
}

export function sourceOf(r: FeedCandidate): FeedSource {
  return {
    key: r.key, kind: r.kind, tone: r.tone, verdict: r.verdict, text: r.text, at: r.at, writer: r.writer,
    ...(r.details?.length ? { details: r.details } : {}),
    ...(r.draftId ? { draftId: r.draftId } : {}),
    ...(r.draftRecipient ? { draftRecipient: r.draftRecipient } : {}),
    ...(r.draftBody ? { draftBody: r.draftBody } : {}),
    ...(r.previewSlug ? { previewSlug: r.previewSlug } : {}),
  };
}

export interface FeedMarks {
  /** Row keys Joe dismissed (daemon-side per chat, plus a localStorage set not yet uploaded). */
  dismissed: ReadonlySet<string>;
  /** Row keys Joe restored: they stay live even when a rule would clear them. */
  restored: ReadonlySet<string>;
  /** The legacy cards of this chat, read-only. */
  legacy?: readonly FeedLegacyCard[];
}

export interface FeedState {
  /** Rows to draw, newest first. */
  live: FeedRow[];
  /** Rows in History (dismissed by hand or cleared by a rule), newest first. */
  hidden: FeedRow[];
  /** The same messages as topic cards, one row per topic (topic-feed.ts): what the Feed draws while the `topicCards` flag is on. */
  cards?: FeedState;
  /** The chat's history or Joe's marks are still on their way and no row stands yet: the card draws its skeleton
   *  rows, and "Nothing waiting for you." waits until the read says the Feed really is empty. */
  loading?: boolean;
}

/** The message-row list (the Feed without topic cards) never keeps more than this many cleared rows.
 *  The topic cards' History has its own cap, `HISTORY_MAX` (history-lines.ts). */
export const FEED_HIDDEN_MAX = 40;

export const NO_MARKS: FeedMarks = { dismissed: new Set(), restored: new Set() };

const byNewest = (a: FeedCandidate, b: FeedCandidate): number => (b.at - a.at) || (b.order - a.order);

/** One turn's sends from one writer in one tone are one row: the latest, with a count of the rest. */
function foldTurns(cands: readonly FeedCandidate[]): FeedRow[] {
  const groups = new Map<string, FeedCandidate[]>();
  const loose: FeedCandidate[] = [];
  for (const c of cands) {
    if (c.turn === null || c.live || c.kind === "draft" || c.kind === "preview") {
      loose.push(c);
      continue;
    }
    const g = `${c.writer.id ?? "own"}|${c.turn}|${c.tone}`;
    const list = groups.get(g);
    if (list) list.push(c);
    else groups.set(g, [c]);
  }
  const rows: FeedRow[] = loose.map((c) => ({ ...c, earlier: 0, reason: null }));
  for (const list of groups.values()) {
    const sorted = [...list].sort(byNewest);
    const top = sorted[0]!;
    // The row stands while its latest send stands; the earlier ones ride in its count.
    rows.push({ ...top, earlier: sorted.length - 1, ...(sorted.length > 1 ? { folded: sorted.slice(1) } : {}), reason: null });
  }
  return rows;
}

/** One writer when every message came from it, so Reply reaches that chat; else the dashboard's own. */
function commonWriter(sources: readonly FeedSource[]): FeedWriter {
  const first = sources[0]?.writer;
  if (first && sources.every((s) => s.writer.id === first.id && s.writer.name === first.name)) return first;
  return { id: null, name: "this chat", own: true };
}

/** A stored legacy card as a Feed row. A message still derived from the chat replaces the card's copy of
 *  it, so an edited draft or message reads as it stands now. */
function legacyRow(card: FeedLegacyCard, index: number, current: ReadonlyMap<string, FeedCandidate>): FeedRow {
  const sources = card.sources.map((s) => {
    const now = current.get(s.key);
    return now ? sourceOf(now) : s;
  });
  const first = sources[0]?.tone ?? "primary";
  return {
    key: card.key, kind: "report", topicKind: "note", tone: card.urgent ? "danger" : first === "border" || first === "danger" ? "primary" : first,
    verdict: card.title, text: card.line, at: card.at,
    // Cards written together share their time: the stored order (urgent first) breaks the tie.
    order: Number.MAX_SAFE_INTEGER - index,
    writer: commonWriter(sources), live: false, turn: null, cleared: null, contextKey: null, earlier: 0, reason: null, sources,
  };
}

/** Joe's marks and the rules' clears applied: live rows first, then the eye's. */
export function buildFeed(cands: readonly FeedCandidate[], marks: FeedMarks = NO_MARKS): FeedState {
  const state = splitFeed(cands, marks);
  return { live: state.live, hidden: state.hidden.slice(0, FEED_HIDDEN_MAX) };
}

/** `buildFeed` without the eye's cap: the topic model (topic-model.ts) groups every row, so the
 *  cap is applied to what it shows, not to what it reads. */
export function splitFeed(cands: readonly FeedCandidate[], marks: FeedMarks = NO_MARKS): FeedState {
  const live: FeedRow[] = [];
  const hidden: FeedRow[] = [];
  const cards = marks.legacy ?? [];
  // A row a card replaced is reached through that card, so the eye does not list it a second time.
  const covered = new Set(cards.flatMap((c) => c.covers));
  const current = new Map(cands.map((c) => [c.key, c]));
  for (const [i, card] of cards.entries()) {
    const row = legacyRow(card, i, current);
    if (!marks.dismissed.has(card.key)) live.push(row);
    else if (!covered.has(card.key)) hidden.push({ ...row, reason: card.settled ? "Dealt with" : "Dismissed" });
  }
  for (const row of foldTurns(cands)) {
    const restored = marks.restored.has(row.key);
    if (marks.dismissed.has(row.key) && covered.has(row.key) && !row.live) continue;
    if (marks.dismissed.has(row.key) && !row.live) hidden.push({ ...row, reason: "Dismissed" });
    else if (isUnseenCleared(row)) live.push({ ...row, tone: "border" });
    else if (row.cleared && !restored && !row.live) hidden.push({ ...row, reason: row.cleared });
    else live.push(row);
  }
  live.sort(byNewest);
  hidden.sort(byNewest);
  return { live, hidden };
}

/** A row of the list that a rule cleared and Joe has not dismissed: he sees it, but nothing waits on him. */
export function isUnseenCleared(row: FeedCandidate & { reason?: string | null }): boolean {
  return !!row.staysCleared && row.cleared !== null && !row.reason;
}

/** The local day a row falls on, for the dividers: "Today", "Yesterday", else "Nov 27". */
export function dayLabel(ms: number, now = Date.now()): string {
  if (!ms) return "";
  const d = new Date(ms);
  const n = new Date(now);
  const day = (x: Date): number => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(n) - day(d)) / 86_400_000);
  if (diff === 0) return "Today";
  if (diff === 1) return "Yesterday";
  const sameYear = d.getFullYear() === n.getFullYear();
  return d.toLocaleDateString(undefined, sameYear ? { month: "short", day: "numeric" } : { year: "numeric", month: "short", day: "numeric" });
}

/** The rows span more than one day, so the list draws a divider where the day changes. */
export function spansDays(rows: readonly FeedRow[], now = Date.now()): boolean {
  const days = new Set(rows.filter((r) => r.at > 0).map((r) => dayLabel(r.at, now)));
  return days.size > 1;
}
