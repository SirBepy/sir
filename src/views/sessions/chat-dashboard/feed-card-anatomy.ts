// The pieces every Feed card shares (PLAN-topic-cards.md round 3, frame q-anat.png): the kind mark
// before the title (1), the body (2 and 3), the visual slot on the right (4), the quiet actions (5)
// and the time (6). Pure string builders like feed-html.ts, which composes them into a row. A card
// draws no status word and no New dot: what it is shows in its mark, and what happened to it in its
// time and its fade.

import { escapeHtml } from "../../../shared/escape-html";
import type { FeedRow, FeedTone } from "../../../shared/chat/dashboard/feed-model";
import type { TopicKind } from "../../../shared/chat/dashboard/topic-kind";
import { markOf, tipAttrs } from "../../../shared/chat/dashboard/feed-kind-marks";
import { EMPTY_SLOT } from "./feed-visual-slot";

/** The kind's words, for a tooltip or a label. */
export function kindWord(kind: TopicKind): string {
  return markOf(kind).word;
}

/** The kind's Phosphor class, for a mark drawn somewhere other than a card (the History line's icon). */
export function kindIcon(kind: TopicKind): string {
  return markOf(kind).icon;
}

/** (1) The mark before the title: it carries the kind at a glance, in the tone's colour. Its hover tip (row-tooltip.ts "below",
 *  wired on the Feed host) names the kind, says what it means and gives one real example. The row's own label names it for a
 *  screen reader, so the mark itself stays decorative. */
export function kindMarkHtml(kind: TopicKind, tone: FeedTone): string {
  return `<span class="fd-kind" data-tone="${tone}" ${tipAttrs(kind, escapeHtml)} aria-hidden="true"><i class="ph ${markOf(kind).icon}"></i></span>`;
}

/** The body (2, 3) and the slot (4) beside it (feed-visual-slot.ts: empty, and so no room, unless the card has visuals), as one block. A card with no text and no visuals has neither. */
export function midHtml(bodyHtml: string, slotHtml = EMPTY_SLOT): string {
  return bodyHtml || slotHtml !== EMPTY_SLOT ? `<div class="fd-mid">${bodyHtml}${slotHtml}</div>` : "";
}

/** The Draft | Note switch of a draft card that carries its same-turn note: the app's own `.fd-tab` buttons, Draft first.
 *  An unread dot sits on Note until it has been opened (the dot is a cue, never a count). */
export function cardTabsHtml(notes: number, noteOn: boolean, unread: boolean): string {
  const one = (id: "draft" | "note", word: string, label: string, dot: boolean): string =>
    `<button type="button" class="pf-tab fd-tab" data-act="fd-ctab" data-ctab="${id}" aria-pressed="${(id === "note") === noteOn}" aria-label="${label}"><span>${word}</span>${dot ? `<i class="fd-ctab-dot" aria-hidden="true"></i>` : ""}</button>`;
  const word = notes > 1 ? "Notes" : "Note";
  return `<span class="pf-tabs fd-tabs fd-ctabs" role="group" aria-label="Draft or note">${one("draft", "Draft", "Draft", false)}${one("note", word, unread ? `${word}, unread` : word, unread)}</span>`;
}

/** The fold of a card's other messages: "N updates", closed until clicked. `entries` is only built while it is open. */
export function updatesHtml(row: FeedRow, open: boolean, entries: string): string {
  const n = (row.members?.length ?? 0) - 1;
  if (n < 1) return "";
  return `<div class="fd-upd${open ? " is-open" : ""}"><button type="button" class="fd-upd-t" data-act="fd-upd" aria-expanded="${open}"><span>${n} ${n === 1 ? "update" : "updates"}</span><i class="ph ph-caret-down"></i></button>`
    + `<div class="fd-upd-w"><div class="fd-upd-in">${open ? entries : ""}</div></div></div>`;
}
