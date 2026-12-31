// The tiny yes/no card's answer strip (PLAN-topic-cards.md round 12, frame q3-kinds-fade.png, "Yes or no"): Yes and No
// under the question. An answer that is neither goes through the card's Reply button and the message box at the bottom
// (feed-card.ts replyTo), never a field on the card. Pure string builders; feed-card.ts owns the behaviour (the card leaves
// at once, Ctrl+Z brings it back) and tiny-source.ts sends the answer once its undo window has passed.

import { escapeHtml } from "../../../shared/escape-html";
import { isRemote } from "../../../shared/transport";
import type { AskPick, FeedRow } from "../../../shared/chat/dashboard/feed-model";
import { PERMISSION_ALLOW, PERMISSION_DENY } from "../../../shared/chat/dashboard/tiny-model";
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

/** What the card shows above its buttons: a permission's tool and whole input, a secret's file and key. Text, never markup. */
function factsHtml(pick: AskPick): string {
  return pick.facts ? `<pre class="fd-yn-facts" tabindex="0">${escapeHtml(pick.facts)}</pre>` : "";
}

/** The options of another chat's question as buttons under its Feed card (the Jarvis Feed): one tap answers it. A permission is
 *  Allow and Deny under what it would run, and a secret a masked field (the phone only says where to enter it: the daemon takes a
 *  secret from the desktop alone). A card that was answered or sits in History has none, and a question with no buttons (several
 *  questions, a multi-select) stays with Reply. */
export function askPickHtml(row: FeedRow): string {
  const pick = row.ask?.pick;
  if (!pick || row.reason !== null || row.tiny) return "";
  const q = escapeHtml(pick.question);
  if (pick.kind === "secret") {
    if (isRemote()) return `<div class="fd-yn fd-yn-secret" data-yn>${factsHtml(pick)}<p class="fd-yn-note"><i class="ph ph-desktop"></i>Enter this secret on the desktop. A phone can't submit it.</p></div>`;
    return `<div class="fd-yn fd-yn-secret" data-yn>${factsHtml(pick)}`
      + `<input type="password" class="fd-secret-in" autocomplete="off" spellcheck="false" placeholder="Paste the secret value" aria-label="${q}">`
      + `<div class="fd-yn-btns" role="group" aria-label="Answer ${q}">`
      + `<button type="button" class="fd-yn-b is-yes" data-act="fd-secret-save" disabled>Save</button>`
      + `<button type="button" class="fd-yn-b" data-act="fd-secret-cancel">Cancel</button></div></div>`;
  }
  const icons: Record<string, string> = pick.kind === "permission" ? { [PERMISSION_ALLOW]: "check", [PERMISSION_DENY]: "x" } : {};
  const buttons = pick.labels.map((l, i) => {
    const icon = icons[l] ? `<i class="ph ph-${icons[l]}"></i>` : "";
    return `<button type="button" class="fd-yn-b${pick.kind === "permission" && i === 0 ? " is-yes" : ""}" data-act="fd-ask" data-choice="${escapeHtml(l)}">${icon}${escapeHtml(l)}</button>`;
  });
  return `<div class="fd-yn" data-yn>${factsHtml(pick)}<div class="fd-yn-btns" role="group" aria-label="Answer ${q}">${buttons.join("")}</div></div>`;
}

/** What a pressed answer button says: a card's own label as it is, or the word of Yes and No. */
export function tinyButtonAnswer(button: HTMLElement): string {
  return button.dataset.choice ?? (button.dataset.answer === "no" ? "no" : "yes");
}
