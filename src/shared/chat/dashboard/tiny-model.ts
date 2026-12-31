// The tiny yes/no as Feed candidates (PLAN-topic-cards.md round 12). A chat asks one with
// `ask_user_question` and `kind: "yes_no"`; the daemon stores the prompt stamped `tiny: true`, raises no
// floating card and publishes no frame, so the only place Joe sees it is the Feed. The Feed reads the
// daemon's pending prompts (`list_pending_prompts`) and turns each tiny one into a card here. Pure: no DOM,
// no daemon.

import type { AskPick, FeedCandidate, FeedWriter, TinyRef } from "./feed-model";
import type { TopicCandidate } from "./topic-keys";
import { needsHumanApproval } from "../../../views/sessions/permission-modal/capture-facts";
import { extractQuestions } from "../../../views/sessions/permission-modal/question-state";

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
  /** The ordinary question cards of any chat that a button can answer (`askPicksOf`): the Jarvis Feed draws them on the ask. */
  picks?: readonly AskPick[];
  /** Prompt ids Joe answered with a button on an ask card, still held for the undo window or sent: the queue still lists such an
   *  ask for a moment (it only drops it once the daemon closed the prompt), and the card must not come back in between. */
  hidden?: readonly string[];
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

/** Most options a Feed card draws as buttons; a longer list is a choice that wants the real card (its descriptions, its note). */
const PICK_MAX = 5;

/** The labels of a permission card's two buttons: `answerPick` sends the label, `respond_permission` takes the behaviour. */
export const PERMISSION_ALLOW = "Allow";
export const PERMISSION_DENY = "Deny";
/** Longest permission input a Feed card shows whole. A longer one stays with the real card: an Allow on a command Joe could only
 *  read the start of would approve what he never saw. */
export const PERMISSION_FACTS_MAX = 1500;

/** The permission card of one stored prompt that Allow and Deny can answer, or null when the real card is needed: a tool call that
 *  is really a question (the fallback path of `showPermissionCard`), the page-to-file secret save (approved one element at a time),
 *  a daemon or broker card, or an input too long to show whole. */
function permissionPickOf(id: string, payload: Record<string, unknown>): AskPick | null {
  const asker = typeof payload.session_id === "string" ? payload.session_id : "";
  const tool = typeof payload.tool_name === "string" ? payload.tool_name.trim() : "";
  if (!asker || !tool) return null;
  if (payload.daemon_card === true || payload.broker_card || payload.quiet === true) return null;
  const input = payload.input;
  // The tools only a person's click on the real card may allow (the page-to-file capture, a project MCP add, a guarded schedule).
  if (needsHumanApproval({ tool_name: tool, input })) return null;
  // The same test the real card uses to turn a tool call into a question, plus any `questions` array it would not parse.
  if (extractQuestions(input) !== null) return null;
  if (input && typeof input === "object" && Array.isArray((input as { questions?: unknown }).questions)) return null;
  const shown = JSON.stringify(input ?? {}, null, 2) ?? "{}";
  if (shown.length > PERMISSION_FACTS_MAX) return null;
  return { id, asker, question: `Permission: ${tool}`, labels: [PERMISSION_ALLOW, PERMISSION_DENY], kind: "permission", facts: `${tool}\n${shown}`, input: input ?? {} };
}

/** The secret card of one stored prompt: its file and key, never a value (the daemon's payload holds none). */
function secretPickOf(id: string, payload: Record<string, unknown>): AskPick | null {
  const asker = typeof payload.session_id === "string" ? payload.session_id : "";
  const file = typeof payload.file === "string" ? payload.file : "";
  const key = typeof payload.key === "string" ? payload.key : "";
  if (!asker || !file || !key) return null;
  const temporary = payload.temporary === true ? "\nTemporary: deleted when this chat closes" : "";
  return { id, asker, question: `Secret: ${key}`, labels: [], kind: "secret", facts: `File: ${file}\nKey: ${key}${temporary}` };
}

/** The open cards of one `list_pending_prompts` snapshot that the Jarvis Feed answers in place. A question: one single-pick
 *  question whose options are plain labels. A permission: Allow or Deny, with its tool and input shown whole. A secret: a masked
 *  field. Everything else (several questions, a multi-select or ordered list, an option with a preview, a daemon or broker card,
 *  the final stamp, a quiet stall card, a tiny yes/no which has its own card) is left to the real card, which Reply brings up. Pure. */
export function askPicksOf(prompts: unknown): AskPick[] {
  if (!Array.isArray(prompts)) return [];
  const out: AskPick[] = [];
  for (const raw of prompts) {
    const p = raw as { id?: unknown; event?: unknown; payload?: Record<string, unknown> | null } | null;
    const payload = p?.payload;
    if (payload && typeof p?.id === "string" && p.id && p.event === "permission-requested") {
      const pick = permissionPickOf(p.id, payload);
      if (pick) out.push(pick);
      continue;
    }
    if (payload && typeof p?.id === "string" && p.id && p.event === "secret-requested") {
      const pick = secretPickOf(p.id, payload);
      if (pick) out.push(pick);
      continue;
    }
    if (!payload || typeof p?.id !== "string" || !p.id || p.event !== "question-requested") continue;
    if (payload.tiny === true || payload.daemon_card === true || payload.broker_card || payload.final_stamp || payload.quiet === true) continue;
    const asker = typeof payload.session_id === "string" ? payload.session_id : "";
    const qs = payload.questions;
    if (!asker || !Array.isArray(qs) || qs.length !== 1) continue;
    const q = qs[0] as { question?: unknown; multiSelect?: unknown; ordered?: unknown; options?: unknown; preview?: unknown; preview_slug?: unknown } | null;
    const question = typeof q?.question === "string" ? q.question.trim() : "";
    // A picture of its own is what the choice is about, and a card in a Feed row cannot show it.
    if (!question || q?.multiSelect === true || q?.ordered === true || q?.preview || q?.preview_slug) continue;
    const options = Array.isArray(q?.options) ? (q.options as Array<{ label?: unknown; preview?: unknown }>) : [];
    if (options.length === 0 || options.length > PICK_MAX || options.some((o) => !o || typeof o.label !== "string" || !o.label.trim() || o.preview)) continue;
    out.push({ id: p.id, asker, question, labels: options.map((o) => (o.label as string).trim()) });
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
