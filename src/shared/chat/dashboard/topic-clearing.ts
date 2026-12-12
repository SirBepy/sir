// How a Feed card clears (PLAN-topic-cards.md round 8, frame q-clear.png). Pure, no DOM and no daemon.
//
//   an answer     clears at once, with undo: Joe's reply, Done, Copy, Send. History reads "Answered".
//   an opener     waits: its button opens a thing (the chat's draft, a page, the chat a card waits on) and the card
//                 clears when that thing is finished. History reads "Dealt with".
//   a checklist   a card with two or more steps clears when every step is ticked. History reads "Done".
//
// This file holds what the rules read: where a checklist's steps come from, the key a tick is stored under, and the
// words of a cleared card. The rules that decide the opener's "done" sit in dashboard-model.ts (they read the chat's
// subs), and the daemon only stores the marks (ask/answer_marks.rs: `ticked`, `gone`).

/** One step of a checklist card. */
export interface CardStep {
  /** What the daemon's `ticked` mark is stored under: the message's key and the step's place in it. */
  key: string;
  text: string;
  ticked: boolean;
}

/** Why a card cleared, as History words it. Each is the daemon's `GoneReason` where Joe's own action wrote one. */
export type ClearWhy = "answered" | "opened" | "ticked";

/** The words of a cleared card's History line (its tooltip). `Answered` is the teal one (history-lines.ts). */
export const CLEAR_WORDS: Readonly<Record<ClearWhy, string>> = {
  answered: "Answered",
  opened: "Dealt with",
  ticked: "Done",
};

/** A checklist needs two steps: one step is one thing to do, which a card's own button answers. */
export const MIN_STEPS = 2;

/** The numbered list of a message: its items, in order, when there are at least `MIN_STEPS`. A bulleted list is not
 *  read as steps: it is as often a list of facts as a list of things to do. */
export function numberedSteps(text: string): string[] {
  const steps: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s{0,3}\d{1,2}[.)]\s+(\S.*)$/.exec(line);
    if (m) steps.push(m[1]!.replace(/\s+/g, " ").trim());
  }
  return steps.length >= MIN_STEPS ? steps : [];
}

/** The steps a message offers: the rows its sender named (a finish's "your move") when there are enough, else its numbered list. */
export function stepsOfMessage(text: string, rows?: readonly string[]): string[] {
  const named = (rows ?? []).map((r) => r.replace(/\s+/g, " ").trim()).filter(Boolean);
  return named.length >= MIN_STEPS ? named : numberedSteps(text);
}

/** The key a tick is stored under. The message's own key leads, so two cards never share one. */
export function stepKey(messageKey: string, index: number): string {
  return `${messageKey}#${index}`;
}

/** The steps of a card, each marked from the daemon's `ticked` map. Null when the card has no checklist. */
export function cardSteps(
  messageKey: string,
  steps: readonly string[] | undefined,
  ticked: Readonly<Record<string, number>> | undefined,
): CardStep[] | null {
  if (!steps || steps.length < MIN_STEPS) return null;
  return steps.map((text, i) => {
    const key = stepKey(messageKey, i);
    return { key, text, ticked: !!ticked && Object.prototype.hasOwnProperty.call(ticked, key) };
  });
}

/** Every step ticked: the card is done. A card with no checklist is never done by ticking. */
export function allTicked(steps: readonly CardStep[] | null): boolean {
  return !!steps && steps.length > 0 && steps.every((s) => s.ticked);
}

/** Ticking `key` would be the last tick of the card: the card clears with it, and one Ctrl+Z takes it back. */
export function completesWith(steps: readonly CardStep[] | null, key: string): boolean {
  if (!steps) return false;
  const step = steps.find((s) => s.key === key);
  return !!step && !step.ticked && steps.every((s) => s.ticked || s.key === key);
}

const LIST_ITEM = /^\s*(?:[-*+]|\d{1,2}[.)])\s+(\S.*)$/;
const norm = (s: string): string => s.replace(/\s+/g, " ").trim();

/** The message's text without the lines that are the card's steps: the checklist draws them, so the open text would say each twice.
 *  A "Your move" heading left with nothing under it goes too. */
export function textWithoutSteps(text: string, steps: readonly string[] | undefined): string {
  if (!steps || steps.length === 0) return text;
  const drop = new Set(steps.map(norm));
  const kept: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const item = LIST_ITEM.exec(line);
    if (item && drop.has(norm(item[1]!))) continue;
    kept.push(line);
  }
  // A heading whose list was the steps is left with nothing under it.
  const out = kept.filter((line, i) => {
    if (!/^\*\*[^*]+\*\*$/.test(line.trim())) return true;
    return kept.slice(i + 1).some((l) => l.trim() !== "");
  });
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

const MIN_NAME = 4;

/** The sub's name stands as a whole word in the target ("test" is not in "latest" or "contest"). */
function namesWord(target: string, name: string): boolean {
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^a-z0-9])${esc}($|[^a-z0-9])`).test(target);
}

/** A waiting card's targets are named done: every one of them names a sub that finished after the card was written.
 *  A target no sub answers to (a CI run, a person) is never done by this rule, so the card stays until something else clears it. */
export function targetsDone(
  targets: readonly string[],
  subs: readonly { id: string; name: string; kind: string; closing?: boolean; finishedAt: number | null }[] | undefined,
  since: number,
): boolean {
  if (targets.length === 0 || !subs || subs.length === 0) return false;
  return targets.every((t) => {
    const word = t.trim().toLowerCase();
    if (!word) return false;
    // A short name would match any sentence that happens to hold it.
    const named = subs.filter((s) => word === s.id.toLowerCase() || (s.name.length >= MIN_NAME && namesWord(word, s.name.toLowerCase())));
    if (named.length === 0) return false;
    // An undated finish says nothing (its date loads after the list): it never clears a card early.
    return named.every((s) => s.kind === "finished" && !s.closing && s.finishedAt !== null && s.finishedAt >= since);
  });
}
