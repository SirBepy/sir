// The Feed's derive: which messages become rows and when each clears by itself (docs/chat-dashboard-feed-spec.md sections 2 and 3).
// dashboard-model.ts registers `deriveFeed` as the Feed zone; the topic model (topic-model.ts) groups these rows into cards.

import { cardReplyOf } from "../question-texts";
import type { RenderedMessage } from "../chat-classifiers";
import type { ChatDetail } from "../chat-details";
import type { Visual } from "../message-visuals";
import { openCounts, PREVIEW_SLUG_RE, type MessageKind } from "../chat-message-kinds";
import { ticketIdIn } from "./topic-keys";
import { isOwnMessage, messageKindOf } from "./plan-record";
import { AUQ_SKIPPED_TEXT, extractAuqAnswerText } from "../chat-event-to-message";
import { blocksToText } from "../content-blocks";
import { buildAnswerItems, isLivePending, type AnswerItem } from "./answers-model";
import type { FeedCandidate, FeedState, FeedWriter } from "./feed-model";
import { feedStateOf } from "./topic-feed";
import { FEED_MAX_AGE_MS } from "./topic-model";
import { CLEAR_WORDS, stepsOfMessage, targetsDone } from "./topic-clearing";
import { waitTarget, type SubCardItem } from "./subs-model";
import { rodgeCandidates } from "./rodge-drafts-model";
import { tinyCandidates } from "./tiny-model";
import { reminderCandidates } from "./reminder-model";
import { withJarvisAsks } from "./jarvis-feed";
import { scopeFeed } from "./project-scope";
import { buildDraftsState, type DraftsState } from "./drafts-model";
import type { SubCardEntry } from "../subchat-cards";
import { cardContextKey, joeStampOf } from "./sub-joe-stamp";
import { isGoodNews } from "./blocker-notice";
import { lastIndexWhere, opensTurn, poolRow, rowMs, turnEnded, turnStatusOf } from "./dashboard-rows";
import type { DashboardInput, DeriveCtx } from "./dashboard-input";
import { applyPlacement, FINISH_CLEAN } from "./feed-contract";
import { releaseVersionOf, startOfDay } from "./feed-release";
import { NO_MARKS } from "./feed-model";

/** Every answer to one of Joe's questions, oldest first (answers-model.ts isAnswerRow): a request's
 *  plan or report never lands here. The Feed turns them into its blue rows. */
function answerItems({ input }: DeriveCtx): AnswerItem[] {
  return buildAnswerItems([...poolAnswerRows(input), ...input.messages], input.answers, input.subs, input.now);
}

/** A sub's answer to Joe's question that no loaded row holds: the dashboard hides
 *  the transcript, so its older pages never load and the card lives only in the
 *  renderer's pool. Such a card is older than every loaded row, so it goes first. */
function poolAnswerRows(input: DashboardInput): RenderedMessage[] {
  const pool = input.subCards;
  if (!pool?.length) return [];
  const rowIds = new Set(input.messages.flatMap((m) => (m.kind === "message" && m.subCard ? [m.subCard.id] : [])));
  return pool
    .filter((e) => (e.kind === "answer" || e.kind === "rating" || (e.kind === "finish" && !!e.question?.trim())) && !e.retracted && !rowIds.has(e.id))
    .sort((a, b) => a.ts - b.ts)
    .flatMap((e) => poolRow(e) ?? []);
}

/** A `waiting_on` row that names Joe himself. */
const WAITS_ON_JOE_RE = /\b(joe|you|your|yours|user|human)\b/i;

/** What a blocker waits on when that is not Joe, or [] when it waits on him
 *  (the default: an unmarked blocker is for him to read). Only structured data
 *  counts, never the prose: a send_message blocker's `waiting_on` rows, a sub's
 *  blocker card `waiting_on` rows, or a sub that is queued behind something (its
 *  row's `waiting_for`, which is its progress words). */
function blockerTargets(m: RenderedMessage, subs: readonly SubCardItem[] | undefined): string[] {
  const rows = m.subCard ? m.subCard.waiting_on : m.card?.waitingOn;
  // A row that names Joe ("Joe's approval", "you to merge") is a wait on him, whatever else it lists: the card is his to read,
  // never the quiet waiting kind that no one is asked to look at.
  if (rows?.length) return rows.some((r) => WAITS_ON_JOE_RE.test(r)) ? [] : [...rows];
  const behind = m.subCard?.sub_id ? subs?.find((s) => s.id === m.subCard!.sub_id && (s.kind === "queued" || s.kind === "waiting")) : undefined;
  // Its progress words are "waiting for <sub>" or "waiting for the writer before it"; the
  // label already says "Waiting on", so keep only what it waits on.
  const what = behind ? waitTarget(behind.progress) : "";
  return what ? [what] : [];
}


/** The own message kinds that state where the chat stands now, so a blocker
 *  sent before one of them is history: the chat got past it or gave up on it
 *  (Joe, 2026-11-13, three stale blockers of one iOS build chat: "i hate how
 *  easy it is for outdated info to just stick"). A relayed message from another
 *  chat or a question card's answer is not Joe writing, so without this a chat
 *  driven that way kept every blocker. A newer blocker supersedes too, but only
 *  one that waits on the same thing (sameWait). */
const SUPERSEDES_BLOCKER: ReadonlySet<MessageKind | "legacy"> = new Set(["report", "answer", "plan"]);

/** Two blockers wait on the same thing: both on Joe, or on the same targets. A
 *  blocker on Joe and one on a gate can both stand at once. */
function sameWait(a: readonly string[], b: readonly string[]): boolean {
  return [...a].sort().join("\n") === [...b].sort().join("\n");
}

/** The key Joe's removal of a Waiting item is stored under, null when the row
 *  has no stable id (it cannot be removed then, only superseded). */
export function waitingKey(m: RenderedMessage): string | null {
  return m.id ?? m.subCard?.id ?? null;
}

/** Row index of the latest answer Joe gave to a question card (-1 when none). The answer is
 *  machine-written, so `isJoeMessage` skips it, yet it is Joe replying to the chat: whatever
 *  the chat said before it (a blocker, a to-do) was seen and acted on. The renderer folds an
 *  answer into its card and moves the card to the end (resolvePendingQuestionCard), so an
 *  answered card is the usual row; an answer that matched no card stays a user row. A
 *  dismissed card is not an answer, and a relayed message from another chat is not Joe. */
function lastJoeAnswer(msgs: readonly RenderedMessage[]): number {
  return lastIndexWhere(msgs, (m) =>
    (m.kind === "question" && m.text !== undefined && m.text !== AUQ_SKIPPED_TEXT && !m.failed)
    || (m.kind === "user" && !m.authorSessionId && extractAuqAnswerText(m.content ?? []) !== null));
}

/** The latest row at which Joe spoke to this chat, by typing or by answering a card: what
 *  the Feed's blocker and to-do rows measure "until Joe writes again" from. */
function lastJoeTouch(msgs: readonly RenderedMessage[], lastJoe: number): number {
  return Math.max(lastJoe, lastJoeAnswer(msgs));
}

/** An own blocker at `i` still stands: Joe has not written or answered a card since, the
 *  chat has sent no newer report, answer or plan, no newer blocker waiting on the same
 *  thing and no write_plan call in a later turn (it went on working, so the block is behind
 *  it), and Joe has not removed it. */
function ownBlockerLive(input: DashboardInput, i: number, lastJoe: number): boolean {
  const msgs = input.messages;
  if (i <= lastJoe) return false;
  // `lastAt` is the row count at a plan's latest write_plan call. A call after this row only
  // shows the chat went on once a turn ended in between (a status call after the blocker and
  // before the plan call): the same turn's own plan bookkeeping, like marking the step blocked,
  // leaves the blocker standing.
  const endedAt = msgs.findIndex((m, j) => j > i && turnStatusOf(m) !== null);
  if (endedAt > i && input.plans.some((p) => p.lastAt > endedAt)) return false;
  let waits: string[] | null = null;
  for (let j = i + 1; j < msgs.length; j++) {
    const n = msgs[j]!;
    if (!isOwnMessage(n)) continue;
    const k = messageKindOf(n);
    if (SUPERSEDES_BLOCKER.has(k)) return false;
    if (k === "blocker") {
      waits ??= blockerTargets(msgs[i]!, input.subs);
      if (sameWait(waits, blockerTargets(n, input.subs))) return false;
    }
  }
  return true;
}

/** A tool call this long after a blocker card means the sub went on working after it. The
 *  margin keeps the sub's own wrap-up calls of the turn that sent the card (the status call,
 *  a commit) from reading as progress, and covers clock skew with a sub on another machine. */
const SUB_MOVED_ON_MS = 120_000;

/** The sub is past the problem its blocker card named, by its own row in the sub list: it
 *  finished after the card, or ran a tool call well after it (a plan step advancing is a tool
 *  call, so that counts too). A sub the list does not hold says nothing: the list may not have
 *  loaded, or the sub may run on another machine. */
function subMovedOn(input: DashboardInput, card: SubCardEntry): boolean {
  const item = card.sub_id ? input.subs?.find((s) => s.id === card.sub_id) : undefined;
  if (!item) return false;
  // An undated finish says nothing: its date loads after the list, so reading it as "later" would flash a standing blocker away.
  if (item.kind === "finished") return item.finishedAt !== null && item.finishedAt >= card.ts;
  const at = item.hover?.action?.at;
  return at !== undefined && at > card.ts + SUB_MOVED_ON_MS;
}

/** A sub's blocker card still stands: that sub sent no later card, is not shown finished or
 *  working past it (subMovedOn). */
function subBlockerLive(input: DashboardInput, i: number): boolean {
  const msgs = input.messages;
  const m = msgs[i]!;
  if (m.kind !== "message" || m.subCard?.kind !== "blocker" || m.failed || m.retracted || isGoodNews(m.subCard)) return false;
  if (subMovedOn(input, m.subCard)) return false;
  const sub = m.subCard.sub_id;
  // A sub's own answer or rating does not unblock it: only a finish or a newer blocker speaks for its state.
  // A later card the daemon retracted speaks for nothing, so it does not clear the blocker before it.
  return !(sub && msgs.some((n, j) => j > i && n.subCard?.sub_id === sub && !n.retracted && !SUB_MESSAGE_KINDS.has(n.subCard.kind)));
}

/** The sub's own `send_message` cards: each says something, none speaks for the sub's state the way a finish or a blocker does. */
const SUB_MESSAGE_KINDS: ReadonlySet<string> = new Set(["answer", "rating", "do_this", "correction"]);

/** The "Your move" and "Not done" rows of a finish card, as the markdown a Feed row draws under its text. */
function finishRowsText(card: SubCardEntry): string {
  const list = (title: string, rows: readonly string[] | undefined): string => (rows?.length ? `**${title}**\n${rows.map((r) => `- ${r}`).join("\n")}` : "");
  return [card.text.trim(), list("Your move", card.your_move), list("Not done", card.not_done)].filter(Boolean).join("\n\n");
}

/** The daemon's word for a test run that went red (facts/judge.rs). */
const TEST_RED = "failed";

/** A finish whose facts show trouble: a merge that did not land, uncommitted files or a red test run. */
function finishFactsTrouble(card: SubCardEntry): boolean {
  const run = card.facts?.test;
  return card.facts?.merged === false || (card.facts?.uncommitted ?? 0) > 0 || (!!run && run.state === TEST_RED);
}

/** A finish that needs Joe: its facts show trouble, or it lists work it did not do AND names a move of his. A finish that
 *  only lists what it left ("built, committed, not pushed") is its own quiet kind, `finish_notes` (History by default): 300 of
 *  496 real finishes were such caveat lists, and none of them is a thing only Joe can do (Joe, 2026-12-21: "a whole lot of
 *  unnecessary updates like build committed, not pushed"). Any other finish is the sub saying it is done; the main chat tells
 *  Joe what matters. */
export function finishNeedsJoe(card: SubCardEntry): boolean {
  return finishFactsTrouble(card) || (!!card.not_done?.length && !!card.your_move?.length);
}

/** A finish that only lists what it did not do: no trouble in its facts and no move named for Joe. */
function finishOnlyNotes(card: SubCardEntry): boolean {
  return !!card.not_done?.length && !card.your_move?.length && !finishFactsTrouble(card);
}

/** A finish whose only trouble is in its facts (it listed nothing) is a row for this long after it was written. */
const FACTS_ONLY_WINDOW_MS = 3 * 24 * 3_600_000;

export { FINISH_CLEAN };

/** A sub's card the Feed has no row for yet, as that row: its `do_this` (something only Joe can do) and
 *  `correction` stand until Joe dismisses them. A finish that names a move of Joe's or work left undone is
 *  a Feed row when its facts show trouble or it lists work left undone AND names a move of his (`finishNeedsJoe`), and then also stands until he
 *  dismisses it (except a list that a newer finish of the same sub replaced); one that only names a move of his, with clean facts, is a row of History
 *  (`FINISH_CLEAN`), read from the start, so the cards an older build stored with no mark are not unread. One that only lists
 *  work left, with clean facts, is the quiet `finish_notes` kind (History by default).
 *  A finish that answers a question is the answer row instead (answers-model.ts). Null for any other card. */
function subNoteRow(m: RenderedMessage, i: number, msgs: readonly RenderedMessage[], now: number): Pick<FeedCandidate, "kind" | "tone" | "verdict" | "text" | "cleared" | "steps" | "needsJoe" | "feedKind" | "topicKind" | "releaseVersion"> | null {
  const card = m.subCard;
  if (!card || m.kind !== "message" || m.failed || m.retracted) return null;
  const verdict = card.verdict;
  if (card.kind === "do_this") return { kind: "do_this", tone: "warning", verdict, text: card.text, cleared: null, ...stepsField(card.text) };
  if (card.kind === "correction") return { kind: "other", tone: "border", verdict, text: card.text, cleared: null };
  if (card.kind !== "finish" || card.question?.trim()) return null;
  const move = !!card.your_move?.length;
  const clean = !finishNeedsJoe(card);
  // The gate sub that published a version is a quiet Feed card (default Feed, Joe's choice in Settings), whatever caveats it lists:
  // "Released 0.2.176" with a "macOS not run" line is still a release, never a grey note. A release that did not push (releaseVersionOf)
  // or whose facts show trouble stays the problem card it is.
  // A release that names a move for Joe is not quiet: the move would be dropped with the card's checklist.
  const shipped = finishFactsTrouble(card) || move ? null : releaseVersionOf(card);
  if (shipped) return { kind: "other", tone: "success", verdict, text: finishRowsText(card), cleared: null, feedKind: "release_shipped", releaseVersion: shipped };
  // A newer finish of the same sub speaks for its state, so the older one never stays a card beside it (a red finish that
  // a later clean one answered sat in the Feed for good). Its checklist of Joe's moves goes with it.
  const replaced = msgs.some((n, j) => j > i && n.kind === "message" && !n.retracted && n.subCard?.kind === "finish" && n.subCard.sub_id === card.sub_id);
  // A finish that only lists what it left undone (no trouble, no move for Joe) is `finish_notes`: History by default, the card
  // itself stays readable there and Joe may put the kind back in the Feed or hide it (Settings > Feed, or right-click a card).
  if (finishOnlyNotes(card)) return { kind: "other", tone: "border", verdict, text: finishRowsText(card), cleared: replaced ? "Replaced" : null, feedKind: "finish_notes" };
  // A finish with trouble in its facts is a row even when the sub listed nothing: a merge that did not land, a red run and
  // uncommitted files are Joe's whatever the sub's words say.
  // The window keeps every old card of a log (hundreds, each with facts) from coming up unread the day this rule lands.
  if (!move && (clean || (!card.not_done?.length && now - card.ts > FACTS_ONLY_WINDOW_MS))) return null;
  // A clean finish is History's: its own words stay readable there, but nothing waits on Joe.
  if (clean) return { kind: "other", tone: "border", verdict, text: finishRowsText(card), cleared: FINISH_CLEAN, feedKind: "sub_clean" };
  // Two or more things named for Joe to do are a checklist; one is the card's own business. A finish that names no move but left
  // its work loose (not merged, files uncommitted, a red run) draws the warning triangle, not a grey note.
  return {
    kind: move ? "do_this" : "other", tone: "warning", verdict, text: finishRowsText(card), cleared: replaced ? "Replaced" : null, needsJoe: true,
    ...(move ? stepsField("", card.your_move) : { topicKind: "loose" as const }),
  };
}

/** A stop settles this long before it is a card: a turn that ends and a next one that starts reads `stopped` for a moment. */
export const STOPPED_SETTLE_MS = 60_000;
/** A sub idle longer than this without a finish is old business, not news: the instance list keeps such rows for good. */
export const STOPPED_WINDOW_MS = 24 * 3_600_000;

/** A sub whose turn ended with no finish and no word (an API or network error kills a first turn that way, and the
 *  release gate sat like that unseen): nothing else puts it in the Feed, and it never reaches the Plan card's Done tab.
 *  It is a blocker on Joe until the sub runs again, finishes or he dismisses it. One that spoke after it stopped (its own
 *  blocker, answer, do_this or correction) already has a row, and one the list cannot date is left alone. */
function stoppedSubRows(input: DashboardInput): FeedCandidate[] {
  const now = input.now ?? Date.now();
  const cards = [...(input.subCards ?? []), ...input.messages.flatMap((m) => (m.subCard ? [m.subCard] : []))];
  const out: FeedCandidate[] = [];
  for (const s of input.subs ?? []) {
    const since = s.idleSince;
    if (s.kind !== "stopped" || s.closing || !since || now - since < STOPPED_SETTLE_MS || now - since > STOPPED_WINDOW_MS) continue;
    // An `answer` is a sub's last word however long it idled after: a sub that answered early and sat idle is done, not stuck.
    const spoke = cards.some((c) => c.sub_id === s.id && !c.retracted && c.kind !== "finish" && c.kind !== "all_finished" && (c.kind === "answer" || c.ts >= since - SUB_MOVED_ON_MS));
    if (spoke) continue;
    out.push({
      key: `stopped:${s.id}@${since}`, kind: "blocker", tone: "danger", verdict: "Stopped without finishing",
      text: `${s.name} ended its turn with no finish and no word. A network or API error does this. Open it and ask it to carry on, or close it.`,
      at: since, order: input.messages.length, turn: null, writer: { id: s.id, name: s.name, own: false }, live: false, contextKey: null,
      cleared: null,
    });
  }
  return out;
}

/** The checklist fields of a message that names steps for Joe (topic-clearing.ts), nothing when it names fewer than two. */
function stepsField(text: string, rows?: readonly string[]): { steps?: string[] } {
  const steps = stepsOfMessage(text, rows);
  return steps.length > 0 ? { steps } : {};
}

/** The own kinds that become a report-style Feed row once their turn closed. A `handoff` is not one: it only says
 *  work went to another chat (the sender's own transcript still shows it), and 58 of one chat's 107 messages in
 *  a week were such lines. What the work needs from Joe comes back as the sub's own blocker, answer or finish. */
const FEED_REPORT_KINDS: ReadonlySet<MessageKind | "legacy"> = new Set(["report", "call", "discovery", "correction", "artifact", "legacy"]);

/** A push, merge or deploy to the branch a client sees (develop, Testing, staging, production): it matters to Joe whatever
 *  the Plan card shows, so it is never read as the Plan's own news. */
const LANDING_RE = /\b(push(?:ed)?|land(?:ed)?|merged?|deploy(?:ed)?|releas(?:ed|e))\b[^.\n]{0,60}\b(develop|testing|staging|production)\b|\b(to|on|into) (develop|testing|staging|production)\b/i;

/** The chat's report of a job that only says what the Plan card already shows: it names the one ticket of a sub the chat
 *  has finished, asks nothing of Joe and lands nothing in a client's branch. Its words stay in History; the Plan's Done
 *  tab holds the state. A report with a move for Joe, work left, a chart or a copy payload is never this. */
function restatesPlan(m: RenderedMessage, input: DashboardInput): boolean {
  const card = m.card;
  if (!card || card.kind !== "report" || openCounts(card).total > 0 || card.visuals?.length || card.copy?.trim()) return false;
  const words = `${card.verdict ?? ""}\n${m.text ?? ""}`;
  if (LANDING_RE.test(words)) return false;
  const id = ticketIdIn(words.slice(0, 340));
  if (!id) return false;
  const named = (s: string | undefined): boolean => !!s && ticketIdIn(s) === id;
  const finished = input.subs?.filter((s) => named(s.name));
  return !!finished?.length && finished.every((s) => s.kind === "finished");
}

/** The page an artifact message wants Joe to see (send_message's `preview` slug), if it names one. */
export function previewSlugOf(m: RenderedMessage): string | null {
  const slug = (m.card as { preview?: unknown } | undefined)?.preview;
  return typeof slug === "string" && PREVIEW_SLUG_RE.test(slug.trim()) ? slug.trim() : null;
}

/** The turn each row belongs to: the row of the first status call at or after it (a "working" one too, see
 *  `turnEnded`), the row that started the next turn for a turn that made no status call, or "open" for the newest
 *  turn with none. Sends of one turn fold into one Feed row. */
function turnKeys(msgs: readonly RenderedMessage[]): string[] {
  const keys: string[] = new Array(msgs.length);
  // A chat that never reports its status keeps one key, as `turnEnded` counts its rows at once.
  const reports = msgs.some((m) => turnStatusOf(m) !== null);
  let next = "open";
  for (let i = msgs.length - 1; i >= 0; i--) {
    if (turnStatusOf(msgs[i]!) !== null) next = `t${i}`;
    keys[i] = next;
    if (reports && opensTurn(msgs[i]!)) next = `s${i}`;
  }
  return keys;
}

/** The drafts the chat's rows name (and the drafts store holds), by the key the Feed row uses. A sub's
 *  drafts count too: by `origin_main_session_id`, or for older drafts by the live subs and the card
 *  log's subs (a closed one still has drafts). */
export function draftRows(input: DashboardInput): DraftsState | null {
  const names = new Map<string, string>();
  for (const c of input.subCards ?? []) if (c.sub_id && c.sub_name) names.set(c.sub_id, c.sub_name);
  for (const s of input.subs ?? []) if (s.name) names.set(s.id, s.name);
  return buildDraftsState(input.messages, input.draftStore, names, input.now);
}

/** A message's drill-down bodies, as the one field a Feed candidate carries them in (nothing when it has none). */
function detailsOf(m: RenderedMessage): { details?: ChatDetail[] } {
  return m.details?.length ? { details: m.details } : {};
}

/** A message's tables and charts, as the one field a Feed candidate carries them in (nothing when it has none). */
function visualsOf(m: RenderedMessage): { visuals?: Visual[] } {
  return m.card?.visuals?.length ? { visuals: m.card.visuals } : {};
}

/** The folder a project's draft box tags its ask with (`jarvisTag` in project-main-chats.ts: "For project X (path):"). */
const ASK_TAG_RE = /^\s*For project [^\n]*?\(([^)\n]+)\):/;

/** For each row, the project folder named by the latest tagged ask of Joe's at or before it. A tag rides a turn until Joe
 *  speaks again, so a reply to an untagged follow-up never wears the earlier ask's project. */
function askTagsByRow(msgs: readonly RenderedMessage[]): (string | undefined)[] {
  const tags: (string | undefined)[] = new Array(msgs.length);
  let current: string | undefined;
  msgs.forEach((m, i) => {
    if (m.kind === "user" && !m.authorSessionId) {
      const text = m.text ?? blocksToText(m.content ?? []);
      current = ASK_TAG_RE.exec(text)?.[1]?.trim() || undefined;
    }
    tags[i] = current;
  });
  return tags;
}

/** The project a message of this chat says it is about, as the one field a Feed candidate carries it in (nothing when it names
 *  none): the `project` it passed to send_message, else the folder of the "For project X (path):" ask it answers, so Jarvis's
 *  answer to a project's own box wears that project's icon even when the model forgot to name it. */
function projectTagOf(m: RenderedMessage, asked?: string): { projectTag?: string } {
  const tag = m.card?.project || asked;
  return tag ? { projectTag: tag } : {};
}

/** The fold fields of a sub's blocker row: the stamped message, else the sub's task line, else nothing to read. */
function blockerContext(card: SubCardEntry): Pick<FeedCandidate, "contextKey" | "joeText" | "startedFor"> {
  const st = joeStampOf(card);
  return { contextKey: st?.joe ? cardContextKey(card.id) : null, joeText: st?.joe?.text ?? null, startedFor: st?.startedFor ?? null };
}

/** The Feed: what Claude said to Joe as colour-edged rows, one per turn (a sub's blocker waiting on
 *  Joe keeps its own row), replacing the Answers, Waiting, Result, Waiting-elsewhere, Notes and Drafts cards. Which kind makes which row and when
 *  it clears by itself is docs/chat-dashboard-feed-spec.md sections 2 and 3; Joe's dismissals
 *  (`input.feed`) sit on top. The liveness rules are the ones the old cards used, judged without
 *  Joe's removals so a dismissed row is still known and can be brought back with the eye. */
export function deriveFeed(ctx: DeriveCtx): FeedState | null {
  const cands = feedCandidates(ctx);
  // Nothing to draw yet is not "nothing for Joe": while the reads are out the card stands with its skeleton.
  // A project's page always draws its Feed: an empty one says so ("Nothing waiting for you.") rather than leaving a blank column.
  const none = ctx.input.feedLoading ? { live: [], hidden: [], loading: true } : ctx.input.projectScope ? { live: [], hidden: [] } : null;
  if (cands.length === 0 && !ctx.input.feed) return none;
  // The day's start rides the marks so a seen quiet card leaves for History at the day change (topic-model.ts `seenDayAgo`),
  // and the age line so a quiet card older than two days leaves too (`olderThanCutoff`). Only the view filters: nothing stored goes.
  const now = ctx.input.now ?? Date.now();
  // On the Jarvis chat every project's asks are cards here (jarvis-feed.ts), and they sort above the news.
  const marks = { ...(ctx.input.feed ?? NO_MARKS), dayStart: startOfDay(now), oldBefore: now - FEED_MAX_AGE_MS, asksFirst: !!ctx.input.jarvis };
  const state = feedStateOf(cands, marks);
  return state.live.length === 0 && state.hidden.length === 0 ? none : state;
}

/** The Feed's rows before Joe's marks: every message that can be a row, each with its liveness rule's verdict in `cleared`.
 *  `deriveFeed` folds them with the marks; the topic model (topic-model.ts) groups them into cards. */
export function feedCandidates(ctx: DeriveCtx): FeedCandidate[] {
  const { input, lastJoe: typed } = ctx;
  const msgs = input.messages;
  const touch = lastJoeTouch(msgs, typed);
  const own: FeedWriter = { id: input.sessionId ?? null, name: "this chat", own: true };
  const turns = turnKeys(msgs);
  const askTags = askTagsByRow(msgs);
  const rowAt = new Map<RenderedMessage, number>();
  msgs.forEach((m, i) => rowAt.set(m, i));
  const cands: FeedCandidate[] = [];
  const base = (m: RenderedMessage, i: number, key: string) => ({
    key, at: rowMs(m), order: i, turn: turns[i] ?? null, writer: own, live: false, contextKey: m.id ?? null, ...detailsOf(m), ...visualsOf(m), ...projectTagOf(m, askTags[i]),
  });

  for (const item of answerItems(ctx)) {
    if (item.asked) continue;
    const i = rowAt.get(item.message) ?? -1;
    const pending = isLivePending(item);
    // A sub's reply that Joe is reading on its question card: the daemon drops `in_card` if that card dies.
    const held = !!item.heldInCard;
    cands.push({
      key: item.key, kind: "answer", tone: "primary", verdict: item.verdict, text: item.text, at: item.at, order: i,
      turn: i >= 0 && !held ? turns[i]! : null,
      ...(item.replyPreview ? { replyPreview: item.replyPreview } : {}),
      writer: item.author ? { id: item.author.subId, name: item.author.name, own: false } : own,
      // A sub's answer is Joe's to dismiss: the main chat's `read_answers` is its guess about what he read,
      // and it must never put an answer he may not have seen behind the eye (silence is the worst failure).
      live: pending, cleared: held ? "Dismissed" : item.seenAt > 0 && !item.author ? "Read" : null,
      // A sub's answer is a message of the sub's chat, not a send of this one. The daemon stamped the card with the
      // message of Joe's it answers (`sub-joe-stamp.ts`), and the fold pages the sub's record around it. A card with
      // no stamp (stored before the record existed) reads from the call that handed the sub its question (Joe's
      // message is the one before it), when this transcript holds that call.
      contextKey: item.author ? (item.stamp?.joe ? cardContextKey(item.key) : item.askId) : item.key.startsWith("handoff:") || item.key.startsWith("ask:") ? null : item.key,
      // Where no call can be found, the context falls back to the message Joe typed that the model tied to the answer.
      joeText: item.author ? item.stamp?.joe?.text ?? (item.typed || null) : null,
      // No message of Joe's anywhere: the fold says what the sub was started for instead of staying empty.
      startedFor: item.author && !item.stamp?.joe && !item.askId && !item.typed ? item.stamp?.startedFor ?? null : null,
      ...detailsOf(item.message), ...visualsOf(item.message), ...(item.author ? {} : projectTagOf(item.message, askTags[i])),
    });
  }

  // A reply that rode this chat's question card: Joe reads it there, so its copy waits behind the eye,
  // unless that card ended with no answer.
  msgs.forEach((m, i) => {
    if (m.kind !== "question" || m.failed) return;
    const reply = cardReplyOf(m.input);
    if (!reply) return;
    const lost = (m.text === AUQ_SKIPPED_TEXT && !m.heldBack) || (m.text === undefined && !!input.ended);
    cands.push({
      key: `reply:${m.id ?? i}`, kind: "answer", tone: "primary", verdict: "", text: reply.text, at: rowMs(m), order: i,
      turn: null, writer: own, live: false, contextKey: null, cleared: lost ? null : "Dismissed",
      ...(reply.preview ? { replyPreview: reply.preview } : {}),
    });
  });

  // A report-style row stands until Joe writes after it or a newer one lands. It counts once the turn that sent it
  // ended, a "working" end too (`turnEnded`).
  let newestReport = -1;
  msgs.forEach((m, i) => {
    if (isOwnMessage(m) && FEED_REPORT_KINDS.has(messageKindOf(m)) && turnEnded(msgs, i, input.busy)) newestReport = i;
  });
  let newestPreview = -1;
  msgs.forEach((m, i) => { if (isOwnMessage(m) && messageKindOf(m) === "artifact" && previewSlugOf(m)) newestPreview = i; });

  msgs.forEach((m, i) => {
    const key = waitingKey(m);
    if (!key) return;
    if (isOwnMessage(m)) {
      const k = messageKindOf(m);
      const verdict = m.card?.verdict ?? "";
      const text = m.text ?? "";
      if (k === "blocker") {
        const targets = blockerTargets(m, input.subs);
        const elsewhere = targets.length > 0;
        // A card waiting on subs is an opener: it clears once every sub it names has finished (topic-clearing.ts `targetsDone`).
        const cleared = !ownBlockerLive(input, i, touch) ? "Resolved" : elsewhere && targetsDone(targets, input.subs, rowMs(m)) ? CLEAR_WORDS.opened : null;
        cands.push({ ...base(m, i, key), kind: "blocker", tone: elsewhere ? "border" : "danger", verdict, text, cleared });
      } else if (k === "do_this") {
        // Never dropped, even while an older question card is open: a do_this is a locked contract kind (feed-contract.ts),
        // and a dropped one is a thing only Joe can do that he never sees.
        cands.push({ ...base(m, i, key), kind: "do_this", tone: "warning", verdict, text, cleared: i > typed ? null : "You replied", ...stepsField(text) });
      } else if (k === "artifact" && previewSlugOf(m)) {
        cands.push({ ...base(m, i, key), kind: "preview", tone: "primary", verdict, text, previewSlug: previewSlugOf(m)!, cleared: i < newestPreview ? "Replaced" : null });
      } else if (FEED_REPORT_KINDS.has(k) && turnEnded(msgs, i, input.busy)) {
        // "You replied" is Joe typing after it: answering some other question card covers nothing (feed contract).
        const cleared = i < typed ? "You replied" : i < newestReport ? "Replaced" : restatesPlan(m, input) ? FINISH_CLEAN : null;
        // A report that lists a move of Joe's or work left undone brings back a topic he closed; a plain one is news.
        const open = m.card ? openCounts(m.card) : null;
        const waits = !!open && open.yours + open.notDone > 0;
        // A report that still waits on Joe is drawn like an only-you-can-do card (amber), never as the green done check.
        cands.push({
          ...base(m, i, key), kind: k === "report" ? "report" : "other", tone: k === "report" ? (waits ? "warning" : "success") : "border", verdict, text, cleared,
          ...(waits ? { needsJoe: true } : {}),
        });
      }
    } else if (m.subCard?.kind === "blocker" && m.kind === "message" && !m.failed && !m.retracted && !isGoodNews(m.subCard)) {
      const elsewhere = blockerTargets(m, input.subs).length > 0;
      // A sub's red message stays listed once resolved (it must never vanish before Joe saw it), one
      // row each; one that waits on something else is not his to read and clears like any other.
      cands.push({
        ...base(m, i, key), ...(elsewhere ? {} : { turn: null }), kind: "blocker", tone: elsewhere ? "border" : "danger", verdict: m.subCard.verdict, text: m.subCard.text,
        writer: { id: m.subCard.sub_id ?? null, name: m.subCard.sub_name ?? "a subchat", own: false },
        // The card is a row of this chat's transcript, not a message in the sub's: what it answers is the message
        // of Joe's the daemon stamped on it, or the task the sub started for when none reached the sub.
        ...blockerContext(m.subCard), ...detailsOf(m),
        // Whether a resolved row stays listed follows the card's own `waiting_on`, never the sub list: a sub that is
        // queued, or a list that has not loaded, must not flip a row in and out of History.
        cleared: subBlockerLive(input, i) ? null : "Resolved", staysCleared: !m.subCard.waiting_on?.length,
      });
    } else {
      const note = subNoteRow(m, i, msgs, input.now ?? Date.now());
      if (note) {
        cands.push({
          ...base(m, i, key), ...note, turn: null,
          writer: { id: m.subCard!.sub_id ?? null, name: m.subCard!.sub_name ?? "a subchat", own: false },
          ...blockerContext(m.subCard!), ...detailsOf(m),
        });
      }
    }
  });

  cands.push(...stoppedSubRows(input));

  const drafts = draftRows(input);
  if (drafts) {
    const at = (id: string | null): { at: number; order: number } => {
      const i = id ? lastIndexWhere(msgs, (m) => m.kind === "draft" && m.draftId === id) : -1;
      return { at: i >= 0 ? rowMs(msgs[i]!) : 0, order: i };
    };
    for (const [list, cleared] of [[drafts.toSend, null], [drafts.copied, "Copied"], [drafts.older, "Older"], [drafts.archived, "Archived"]] as const) {
      for (const d of list) {
        cands.push({
          key: `draft:${d.key}`, kind: "draft", tone: "primary", verdict: d.topic || "Draft", text: d.recipient ? `For ${d.recipient}. ${d.body}` : d.body,
          ...at(d.id), turn: null, writer: d.from ? { id: null, name: d.from, own: false } : own, live: false, contextKey: null, cleared, draftId: d.id,
          draftRecipient: d.recipient, draftBody: d.body,
        });
      }
    }
  }

  cands.push(...rodgeCandidates(input.rodgeDrafts));
  cands.push(...tinyCandidates(input.tiny, input.sessionId ?? null));
  cands.push(...reminderCandidates(input.reminders, input.sessionId ?? null));
  const joined = (input.joinDraftNotes ?? JOIN_DRAFT_NOTES) ? joinSameTurnNotes(cands, input) : cands;
  const all = input.jarvis ? scopeFeed(withJarvisAsks(joined, input.jarvis, input.sessionId, input.projectFeeds, input.tiny?.picks, input.tiny?.hidden), input.projectScope) : joined;
  return applyPlacement(all, input.feedKinds, input.projectFeedKinds);
}

/** On: a note and its draft are ONE Feed card with a Draft tab and a Note tab (variant T, Joe 2026-12-20, docs/design/
 *  feed-draft-one-card-tabs/). Variant B (the note in the card's "1 update" fold) was rejected on 2026-12-19. */
export const JOIN_DRAFT_NOTES = true;

/** The kinds of a note that folds into a draft's card. A blocker and an only-you-can-do wait on Joe and a page is its
 *  own card (a preview), so none of them hides behind a draft. */
const JOINABLE_NOTE_KINDS: ReadonlySet<string> = new Set(["answer", "report", "other"]);

/** One card per draft (Joe, 2026-12-18): a note this chat sent in the same turn as one of its drafts is a member of that
 *  draft's card, drawn under its Note tab (feed-html.ts `joinedNotes`). The link is two numbers the daemon stamped, never a guess from the words: the
 *  turn a `send_message` went out in (`RenderedMessage.sentTurn`, its reply) and the turn the draft was first written in
 *  (`draftTurn`, off the write_draft result), the pair also in one transcript turn. A draft written alone, a draft from
 *  before the daemon stamped it and a note without a turn keep their own cards. A note takes its draft's "cleared" when the draft has one
 *  (sent, older, archived), so the two leave the Feed together. */
function joinSameTurnNotes(cands: FeedCandidate[], input: DashboardInput): FeedCandidate[] {
  const drafted = new Set<string>();
  for (const c of cands) if (c.kind === "draft" && c.draftId) drafted.add(c.draftId);
  if (drafted.size === 0) return cands;
  const clearedOf = new Map<string, FeedCandidate["cleared"]>();
  for (const id of drafted) {
    const mine = cands.filter((c) => c.kind === "draft" && c.draftId === id);
    clearedOf.set(id, mine.every((c) => c.cleared) ? mine[0]!.cleared : null);
  }
  const subDraft = subDraftsOfTurn(input, drafted);
  // A sub's card is a row of this transcript, or (an older one the page never loaded) only in the renderer's pool.
  const cards = new Map<string, SubCardEntry>();
  for (const e of input.subCards ?? []) cards.set(e.id, e);
  for (const m of input.messages) if (m.kind === "message" && m.subCard) cards.set(m.subCard.id, m.subCard);
  const joinSub = (c: FeedCandidate): FeedCandidate => {
    const card = cards.get(c.key);
    if (c.kind !== "answer" || c.cleared === "Dismissed" || !card?.sub_id || typeof card.turn !== "number") return c;
    const d = subDraft.get(`${card.sub_id}:${card.turn}`);
    if (!d || Math.abs(c.at - d.at) > SUB_JOIN_WINDOW_MS) return c;
    return { ...c, joinsDraft: d.id, cleared: clearedOf.get(d.id) ?? c.cleared };
  };
  // The daemon's turn counter restarts at 0 with the daemon, so a bare number can repeat for an old draft and a new
  // note. The pair must also sit in the same transcript turn (`turnKeys`), which no restart can repeat. The drafts
  // store is deliberately not read: a stored draft has no transcript row to place in a turn.
  const turns = turnKeys(input.messages);
  const slot = (i: number, turn: number): string => `${turns[i]}:${turn}`;
  // The first draft this chat wrote in each turn (a second one in the same turn is its own card).
  const draftOfTurn = new Map<string, string>();
  input.messages.forEach((m, i) => {
    if (m.kind !== "draft" || !m.draftId || m.draftAction !== "add" || typeof m.draftTurn !== "number") return;
    if (drafted.has(m.draftId) && !draftOfTurn.has(slot(i, m.draftTurn))) draftOfTurn.set(slot(i, m.draftTurn), m.draftId);
  });
  return cands.map((c) => {
    if (!c.writer.own) return joinSub(c);
    // A report that still lists a move of Joe's joins too: the usual one is "send the draft", and it stands beside the draft
    // under the Note tab, never as a second card (Joe, 2026-12-27).
    if (draftOfTurn.size === 0 || !JOINABLE_NOTE_KINDS.has(c.kind) || c.order < 0) return c;
    const m = input.messages[c.order];
    if (!m || m.kind !== "message" || m.failed || typeof m.sentTurn !== "number") return c;
    // A reminder or a tiny yes/no is also an own `other` row whose `order` is a list index, not a transcript row: only
    // the candidate built from this very message (same time) is this note.
    if (c.at !== rowMs(m) || c.reminder || c.tiny) return c;
    const id = draftOfTurn.get(slot(c.order, m.sentTurn));
    if (!id) return c;
    // A note that waits on Joe keeps its own clearing: a copied draft must not take a move he still owes to History.
    return { ...c, joinsDraft: id, cleared: c.needsJoe ? c.cleared : clearedOf.get(id) ?? c.cleared };
  });
}

/** A sub's answer and a draft that sub first wrote in the same turn are one card too. The sub has no rows in this transcript,
 *  so the pair is read from the data instead: the card's `turn` (the daemon stamps it, `CardEntry::turn`) and the draft's
 *  `turn` plus its `origin_session_id`, which is the sub's id. The sub's turn counter restarts at 0 with its daemon, so a
 *  repeated number must also be near in time: a turn longer than this never pairs, a stale number never pairs wrongly. */
const SUB_JOIN_WINDOW_MS = 30 * 60_000;

/** The first draft each sub wrote in each of its turns (the drafts of this card list that the store holds), keyed `<sub id>:<turn>`. */
function subDraftsOfTurn(input: DashboardInput, drafted: ReadonlySet<string>): Map<string, { id: string; at: number }> {
  const out = new Map<string, { id: string; at: number }>();
  for (const d of input.draftStore?.drafts ?? []) {
    if (!drafted.has(d.id) || typeof d.turn !== "number" || d.origin_session_id === input.sessionId) continue;
    const at = Date.parse(d.created_at);
    if (Number.isNaN(at)) continue;
    const key = `${d.origin_session_id}:${d.turn}`;
    const had = out.get(key);
    if (!had || at < had.at) out.set(key, { id: d.id, at });
  }
  return out;
}
