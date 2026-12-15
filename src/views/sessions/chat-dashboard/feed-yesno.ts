// The tiny yes/no card's answer strip (PLAN-topic-cards.md round 12, frame q3-kinds-fade.png, "Yes or no"): Yes and No
// under the question, and a small reply box for an answer that is neither. Pure string builders and the two form events;
// feed-card.ts owns the behaviour (the card leaves at once, Ctrl+Z brings it back) and tiny-source.ts sends the answer
// once its undo window has passed.

import { escapeHtml } from "../../../shared/escape-html";
import type { FeedRow } from "../../../shared/chat/dashboard/feed-model";
import "./feed-yesno.css";

/** A reply is a sentence, not a document: far under the daemon's own cap. */
export const REPLY_MAX = 2000;

/** The strip under the question: Yes, No and the reply box. A card that was answered, or sits in History, has none. A card with
 *  buttons of its own (the brain's keep-or-drop) draws those, the first filled, and no reply box: words are not an answer to it. */
export function yesNoHtml(row: FeedRow): string {
  if (!row.tiny || row.tiny.answer !== undefined || row.reason !== null) return "";
  const label = escapeHtml(row.verdict || "this question");
  const choices = row.tiny.choices;
  if (choices?.length) {
    const buttons = choices.map((c, i) => `<button type="button" class="fd-yn-b${i === 0 ? " is-yes" : ""}" data-act="fd-yn" data-choice="${escapeHtml(c)}">${escapeHtml(c)}</button>`);
    return `<div class="fd-yn" data-yn><div class="fd-yn-btns" role="group" aria-label="Answer ${label}">${buttons.join("")}</div></div>`;
  }
  return `<div class="fd-yn" data-yn>`
    + `<div class="fd-yn-btns" role="group" aria-label="Answer ${label}">`
    + `<button type="button" class="fd-yn-b is-yes" data-act="fd-yn" data-answer="yes"><i class="ph ph-check"></i>Yes</button>`
    + `<button type="button" class="fd-yn-b" data-act="fd-yn" data-answer="no"><i class="ph ph-x"></i>No</button></div>`
    + `<form class="fd-yn-reply"><input class="fd-yn-in" type="text" maxlength="${REPLY_MAX}" autocomplete="off" placeholder="Or type a reply" aria-label="Or type a reply"/>`
    + `<button type="submit" class="fd-yn-send" aria-label="Send the reply" title="Send the reply" disabled><i class="ph ph-paper-plane-tilt"></i></button></form></div>`;
}

/** What a pressed answer button says: a card's own label as it is, or the word of Yes and No. */
export function tinyButtonAnswer(button: HTMLElement): string {
  return button.dataset.choice ?? (button.dataset.answer === "no" ? "no" : "yes");
}

/** The send button wakes once there is something to send. */
export function syncReplyButton(e: Event): void {
  const input = e.target instanceof HTMLInputElement && e.target.classList.contains("fd-yn-in") ? e.target : null;
  const send = input?.closest("form")?.querySelector<HTMLButtonElement>(".fd-yn-send");
  if (input && send) send.disabled = input.value.trim() === "";
}

/** A submitted reply: the card it belongs to and what was typed (null when the form is not a tiny card's or nothing was typed). */
export function submittedReply(e: Event): { key: string; text: string } | null {
  const form = e.target instanceof HTMLFormElement && e.target.classList.contains("fd-yn-reply") ? e.target : null;
  const input = form?.querySelector<HTMLInputElement>(".fd-yn-in");
  const text = input?.value.trim() ?? "";
  if (!form || !text) return null;
  e.preventDefault();
  return { key: form.closest<HTMLElement>(".fd-item")?.dataset.fdItem ?? "", text };
}
