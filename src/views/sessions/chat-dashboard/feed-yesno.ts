// The tiny yes/no card's answer strip (PLAN-topic-cards.md round 12, frame q3-kinds-fade.png, "Yes or no"): Yes and No
// under the question. An answer that is neither goes through the card's Reply button and the message box at the bottom
// (feed-card.ts replyTo), never a field on the card. Pure string builders; feed-card.ts owns the behaviour (the card leaves
// at once, Ctrl+Z brings it back) and tiny-source.ts sends the answer once its undo window has passed.

import { escapeHtml } from "../../../shared/escape-html";
import type { FeedRow } from "../../../shared/chat/dashboard/feed-model";
import "./feed-yesno.css";

/** The strip under the question: Yes and No. A card that was answered, or sits in History, has none. A card with
 *  buttons of its own (the brain's keep-or-drop) draws those, the first filled. */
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
    + `<button type="button" class="fd-yn-b" data-act="fd-yn" data-answer="no"><i class="ph ph-x"></i>No</button></div></div>`;
}

/** The options of another chat's question as buttons under its Feed card (the Jarvis Feed): one tap answers it. A card that was
 *  answered or sits in History has none, and a question with no buttons (several questions, a multi-select) stays with Reply. */
export function askPickHtml(row: FeedRow): string {
  const pick = row.ask?.pick;
  if (!pick || row.reason !== null || row.tiny) return "";
  const buttons = pick.labels.map((l) => `<button type="button" class="fd-yn-b" data-act="fd-ask" data-choice="${escapeHtml(l)}">${escapeHtml(l)}</button>`);
  return `<div class="fd-yn" data-yn><div class="fd-yn-btns" role="group" aria-label="Answer ${escapeHtml(pick.question)}">${buttons.join("")}</div></div>`;
}

/** What a pressed answer button says: a card's own label as it is, or the word of Yes and No. */
export function tinyButtonAnswer(button: HTMLElement): string {
  return button.dataset.choice ?? (button.dataset.answer === "no" ? "no" : "yes");
}
