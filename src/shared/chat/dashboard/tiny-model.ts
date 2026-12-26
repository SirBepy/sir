// The tiny yes/no as Feed candidates (PLAN-topic-cards.md round 12). A chat asks one with
// `ask_user_question` and `kind: "yes_no"`; the daemon stores the prompt stamped `tiny: true`, raises no
// floating card and publishes no frame, so the only place Joe sees it is the Feed. The Feed reads the
// daemon's pending prompts (`list_pending_prompts`) and turns each tiny one into a card here. Pure: no DOM,
// no daemon.

import type { FeedCandidate, FeedWriter, TinyRef } from "./feed-model";
import type { TopicCandidate } from "./topic-keys";

/** An open tiny yes/no, read from one stored prompt. */
export interface TinyPrompt {
  id: string;
  /** The chat that asked. */
  asker: string;
  question: string;
  /** Only a card with buttons of its own (the brain's keep-or-drop, `daemon::brain::cards`): the labels to draw instead of
   *  Yes and No. The daemon takes no other answer for such a card, so it has no reply box. */
  choices?: string[];
  /** When the Feed first saw it (ms): the daemon stamps no time on a prompt, and a card's place in the list needs one. */
  at: number;
}

/** A tiny yes/no Joe answered. It stays a candidate once the daemon drops the prompt, so the card can be undone and
 *  its History line names the question and the answer. */
export interface TinyAnswered extends TinyPrompt {
  answer: string;
}

/** What the dashboard's derive reads. */
export interface TinySide {
  open: readonly TinyPrompt[];
  answered: readonly TinyAnswered[];
}

/** A question this short is the card's title; a longer one is its body under a plain title, so the title is never cut mid-question. */
export const TITLE_MAX = 70;
/** The plain title over a long question, by what the card offers. `feed-card.ts` reads the question back from the text under these. */
export const LONG_TITLE = "Yes or no?";
export const LONG_TITLE_CHOICES = "Your call";
export const isLongTitle = (verdict: string): boolean => verdict === LONG_TITLE || verdict === LONG_TITLE_CHOICES;
/** Most buttons a card can carry: the daemon sends the brain's options, which are never more. */
const CHOICES_MAX = 4;

/** The labels a prompt's `tiny_choices` names, or none. Anything that is not a short list of words reads as no buttons. */
function choicesOf(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > CHOICES_MAX) return undefined;
  const labels = raw.map((l) => (typeof l === "string" ? l.trim() : ""));
  return labels.every((l) => l !== "") ? labels : undefined;
}

/** The tiny prompts of one `list_pending_prompts` snapshot that show in `chatId`'s Feed: the chat's own, and each hidden
 *  sub's (`display_session_id`). `seen` gives the time a prompt was first read, so a poll does not move its card. */
/** `every`: every chat's questions, not only the ones shown in `chatId`'s window (the Jarvis chat's Feed holds every project's asks). */
export function tinyPromptsOf(prompts: unknown, chatId: string, seen: ReadonlyMap<string, number>, now: number, every = false): TinyPrompt[] {
  if (!Array.isArray(prompts) || !chatId) return [];
  const out: TinyPrompt[] = [];
  for (const raw of prompts) {
    const p = raw as { id?: unknown; event?: unknown; payload?: Record<string, unknown> | null } | null;
    const payload = p?.payload;
    if (!payload || typeof p?.id !== "string" || !p.id || p.event !== "question-requested" || payload.tiny !== true) continue;
    const asker = typeof payload.session_id === "string" ? payload.session_id : "";
    const display = typeof payload.display_session_id === "string" && payload.display_session_id ? payload.display_session_id : asker;
    if (!asker || (!every && display !== chatId)) continue;
    const questions = payload.questions;
    const first = Array.isArray(questions) ? (questions[0] as { question?: unknown } | undefined) : undefined;
    const question = typeof first?.question === "string" ? first.question.trim() : "";
    if (!question) continue;
    const choices = choicesOf(payload.tiny_choices);
    out.push({ id: p.id, asker, question, ...(choices ? { choices } : {}), at: seen.get(p.id) ?? now });
  }
  return out;
}

/** The answer as the card says it: Yes and No are the buttons' words, anything else is the typed reply as written. */
export function tinyAnswerWords(answer: string): string {
  const t = answer.trim();
  const l = t.toLowerCase();
  return l === "yes" ? "Yes" : l === "no" ? "No" : t;
}

function candidateOf(p: TinyPrompt, chatId: string, answer: string | undefined, order: number): TopicCandidate {
  const writer: FeedWriter = p.asker === chatId ? { id: null, name: "this chat", own: true } : { id: p.asker, name: "a subchat", own: false };
  const short = p.question.length <= TITLE_MAX && !p.question.includes("\n");
  const tiny: TinyRef = { id: p.id, asker: p.asker, ...(p.choices ? { choices: p.choices } : {}), ...(answer === undefined ? {} : { answer }) };
  const base: FeedCandidate = {
    key: `tiny:${p.id}`, kind: "other", tone: "warning",
    verdict: short ? p.question : p.choices ? LONG_TITLE_CHOICES : LONG_TITLE,
    // An answered card says what Joe answered: that is what its History line reads.
    text: answer === undefined ? (short ? "" : p.question) : `${short ? "" : `${p.question}\n`}You answered: ${answer}`,
    at: p.at, order, turn: null, writer, live: false, cleared: null, contextKey: null,
    tiny, topicKind: "yes_no",
  };
  // The question waits for Joe: it breaks a mute and brings a cleared topic back (topic-model.ts `asksJoe`).
  return { ...base, asks: answer === undefined };
}

/** The Feed candidates of the tiny questions: the open ones, and the answered ones (a prompt both open and answered, because
 *  the answer is still in its undo window, reads as answered). */
export function tinyCandidates(side: TinySide | undefined, chatId: string | null): TopicCandidate[] {
  if (!side || !chatId) return [];
  const done = new Map(side.answered.map((a) => [a.id, a]));
  const out: TopicCandidate[] = [];
  let order = 0;
  for (const p of side.open) {
    const a = done.get(p.id);
    out.push(candidateOf(a ?? p, chatId, a?.answer, order++));
    done.delete(p.id);
  }
  for (const a of done.values()) out.push(candidateOf(a, chatId, a.answer, order++));
  return out;
}
