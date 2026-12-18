// The markup of a draft's Feed card (PLAN-topic-cards.md round 9; frames draft-collapsed-draft.png,
// draft-sent-draft.png, draft-vlist-edit-draft.png, default-draft.png). Pure string builders like
// feed-html.ts, which puts them in the row. A draft is a question card: the wording to send, who it is for,
// and two or three quiet buttons. Closed it reads in three lines; opened, the wording is edited in place
// (feed-draft-card.ts owns that box: the markup here only names where it goes); sent, it says so and keeps
// one way back.
//
// A row whose draft the store has not been read for yet (or no longer holds) draws the words it carries and no
// button: the next read of the store gives it its buttons, and a button that went nowhere would be a dead click.
// One of rodge's waiting Gmail drafts (a row with `rodgeId`) draws one line and an Open button; opened, an empty
// `.fd-dr-rodge` node that feed-rodge-draft.ts fills with rodge's editor.

import { escapeHtml } from "../../../shared/escape-html";
import { localTime } from "../../../shared/formatters";
import { serviceMarkHtml, serviceMarkTitle } from "../../../shared/service-mark";
import type { DraftCard } from "../../../shared/chat/dashboard/draft-card-model";
import type { FeedRow } from "../../../shared/chat/dashboard/feed-model";

const timeOf = (ms: number): string => (ms ? localTime(new Date(ms)) : "");

/** The line under the title: the place's mark (grey, a tooltip naming it), the ticket key in bold, then the tagged person. The version
 *  is not here: the opened card's bar says it. */
function forHtml(card: DraftCard): string {
  const ticket = card.ticket ? `<b class="fd-dr-ticket">${escapeHtml(card.ticket)}</b>` : "";
  const person = escapeHtml(card.person);
  const who = ticket && person ? `${ticket}<span class="fd-dr-person">${person}</span>` : ticket || `<span class="fd-dr-person">${person}</span>`;
  return `<div class="fd-dr-for"><span class="fd-dr-pf" role="img" aria-label="${escapeHtml(serviceMarkTitle(card.platform))}" title="${escapeHtml(serviceMarkTitle(card.platform))}">${serviceMarkHtml(card.platform)}</span>`
    + `<span class="fd-dr-who">${who}</span></div>`;
}

/** The one main button of the closed card. */
function btn(act: string, icon: string, label: string, title = "", longer = ""): string {
  return `<button type="button" class="fd-dr-btn" data-act="${act}"${title ? ` title="${escapeHtml(title)}"` : ""}><i class="ph ${icon}"></i>`
    + `<span>${label}</span>${longer ? `<span class="fd-dr-long">${longer}</span>` : ""}</button>`;
}

/** A bare icon button of the opened card's bar. */
function barIcon(act: string, icon: string, title: string): string {
  return `<button type="button" class="fd-dr-ico" data-act="${act}" title="${escapeHtml(title)}" aria-label="${escapeHtml(title)}"><i class="ph ${icon}"></i></button>`;
}

/** The time and the way back of a sent card, before the card's own time: "Sent 16:32" and the undo. */
export function draftSentMetaHtml(card: DraftCard | null): string {
  if (!card?.sent) return "";
  const at = timeOf(card.changedAt);
  return `<span class="fd-dr-sent"><i class="ph ph-paper-plane-tilt" aria-hidden="true"></i>${at ? `Sent ${escapeHtml(at)}` : "Sent"}</span>`
    + `<button type="button" class="fd-dr-undo" data-act="fd-dr-unsent" title="Not sent after all" aria-label="Not sent after all"><i class="ph ph-arrow-counter-clockwise"></i></button>`;
}

/** What goes under the card's title row: who it is for, then the words and their buttons, the editor's place, or the sent look. */
export function draftBodyHtml(row: FeedRow, card: DraftCard | null, open: boolean, plain: (md: string) => string): string {
  if (!card) {
    const who = row.draftRecipient ? `<div class="fd-dr-for"><span class="fd-dr-who">For <b>${escapeHtml(row.draftRecipient)}</b></span></div>` : "";
    if (row.rodgeId) {
      const line = `<div class="fd-dr-text">${escapeHtml(plain(row.text))}</div>`;
      if (open) return who + `<div class="fd-dr-rodge" data-rodge-id="${escapeHtml(row.rodgeId)}"></div>`;
      return who + line + `<div class="fd-dr-acts">${btn("fd-dr-open", "ph-pencil-simple", "Open", "Read it and edit it here", " to edit")}</div>`;
    }
    const text = plain(row.draftBody ?? "");
    return who + (text ? `<div class="fd-dr-text">${escapeHtml(text)}</div>` : "");
  }
  const head = forHtml(card);
  const words = escapeHtml(plain(card.body));
  if (card.sent) return head + `<div class="fd-dr-text">${words}</div>`;
  if (open) {
    // Empty: feed-draft-card.ts fills it, and a patch of the row leaves it alone while it is there.
    return head + `<div class="fd-dr-ed" data-draft-id="${escapeHtml(card.draft.id)}" data-recipient="${escapeHtml(card.variant.recipient)}"></div>`;
  }
  // The words are the way in: a click (or Enter) opens the editor where they stand, so the card needs no Open button.
  return head + `<div class="fd-dr-text" role="button" tabindex="0" title="Edit it here">${words}</div>`
    + `<div class="fd-dr-acts">${mainButtonHtml(card)}</div>`;
}

/** Where the draft names a ticket the daemon can post on, Send is the main button (a hold and an Undo follow the press, feed-draft-card.ts); elsewhere Copy. */
function mainButtonHtml(card: DraftCard): string {
  return card.canSend
    ? btn("fd-dr-send", "ph-paper-plane-tilt", "Send", `Post it as a comment on ${card.ticket || "the ticket"}, with a few seconds to undo`)
    : btn("fd-dr-copy", "ph-copy", "Copy", "Copy it and mark it sent");
}

/** The version chip and its list, in the open card's bar. The list sits under the chip, newest first. */
export function versionPickerHtml(card: DraftCard, listOpen: boolean): string {
  const pen = (mine: boolean): string => (mine ? `<i class="ph ph-pencil-simple" aria-label="your edit"></i>` : "");
  const shown = card.versions.find((v) => v.current);
  if (card.versions.length < 2) return `<span class="fd-dr-vonly">v${card.version || 1}${pen(!!shown?.mine)}</span>`;
  const list = listOpen
    ? `<div class="fd-dr-vlist" role="menu">${card.versions.map((v) =>
      `<button type="button" class="fd-dr-vrow${v.current ? " on" : ""}" data-dr-version="${v.n}" role="menuitem">`
      + `<span class="fd-dr-vn">v${v.n}</span><span class="fd-dr-vnote">${escapeHtml(v.note)}</span>${pen(v.mine)}</button>`).join("")}</div>`
    : "";
  return `<button type="button" class="fd-dr-vbtn${listOpen ? " open" : ""}" data-dr-versions aria-haspopup="menu" aria-expanded="${listOpen}" title="Versions">`
    + `v${card.version || 1}${pen(!!shown?.mine)}<i class="ph ph-caret-down fd-dr-caret"></i></button>${list}`;
}

const MARKS = [
  { cmd: "bold", icon: "ph-text-b", title: "Bold" },
  { cmd: "italic", icon: "ph-text-italic", title: "Italic" },
  { cmd: "insertUnorderedList", icon: "ph-list-bullets", title: "Bullets" },
  { cmd: "insertOrderedList", icon: "ph-list-numbers", title: "Numbered" },
] as const;

/** One id per draft variant: several cards can be open at once, and `aria-controls` must name this card's own box. */
function askBoxId(card: DraftCard): string {
  return `fd-dr-ask-${card.draft.id}-${card.variant.recipient}`.replace(/[^A-Za-z0-9_-]/g, "_");
}

/** The ask-again button beside the version chip: Claude looks into the draft again. `askOpen` is its note box's state. */
function askButtonHtml(card: DraftCard, askOpen: boolean): string {
  return `<button type="button" class="fd-dr-askbtn${askOpen ? " open" : ""}" data-dr-ask aria-expanded="${askOpen}" aria-controls="${askBoxId(card)}" `
    + `title="Ask Claude to look into it again" aria-label="Ask Claude to look into it again"><i class="ph ph-arrows-clockwise"></i><span class="fd-dr-asklbl">Ask again</span></button>`;
}

/** The one-line note box under the bar. It is always in the markup and closed by `inert`, so its open and close are a transition. */
export function draftAskHtml(card: DraftCard): string {
  return `<div class="fd-dr-ask" id="${askBoxId(card)}" inert><div class="fd-dr-ask-in"><div class="fd-dr-ask-row">`
    + `<input type="text" class="fd-dr-ask-field" data-dr-ask-field maxlength="300" autocomplete="off" spellcheck="true" `
    + `placeholder="Anything to change? e.g. make it shorter" aria-label="What Claude should change">`
    + `<button type="button" class="fd-dr-ico fd-dr-ask-go" data-dr-ask-send title="Send to Claude" aria-label="Send to Claude"><i class="ph ph-paper-plane-right"></i></button>`
    + `</div><div class="fd-dr-ask-hint" data-dr-ask-hint aria-live="polite"></div></div></div>`;
}

/** The bar over the opened card's wording: the version, Ask again, Copy, Mark sent and Archive. `ask` is null where the host cannot send one. */
export function draftBarHtml(card: DraftCard, listOpen: boolean, ask: { open: boolean } | null = null): string {
  return `<div class="fd-dr-bar"><span class="fd-dr-vwrap">${versionPickerHtml(card, listOpen)}</span>${ask ? askButtonHtml(card, ask.open) : ""}<span class="fd-dr-grow"></span>`
    + `${barIcon("fd-dr-copy", "ph-copy", "Copy it and mark it sent")}${barIcon("fd-dr-sent", "ph-checks", "Mark it sent without copying")}`
    + `${barIcon("fd-dr-archive", "ph-archive", "Archive: put it away without sending")}</div>`;
}

/** The bottom row of the opened card: Send on the left, where it posts (else Copy). After an edit Send grows a caret menu (Send now,
 *  Send after Claude checks) and Check sits to its right; what a failed check said sits last. The more used button keeps the left. */
export function draftFootHtml(card: DraftCard, menuOpen: boolean): string {
  const main = card.canSend
    ? `<button type="button" class="fd-dr-btn" data-act="fd-dr-send-open" title="Post it as a comment on ${escapeHtml(card.ticket || "the ticket")}, with a few seconds to undo"><i class="ph ph-paper-plane-tilt"></i><span>Send</span></button>`
    : `<button type="button" class="fd-dr-btn" data-act="fd-dr-copy" title="Copy it and mark it sent"><i class="ph ph-copy"></i><span>Copy</span></button>`;
  const caret = card.canSend && card.edited
    ? `<button type="button" class="fd-dr-btn fd-dr-caretbtn${menuOpen ? " open" : ""}" data-dr-sendmenu aria-haspopup="menu" aria-expanded="${menuOpen}" title="More ways to send" aria-label="More ways to send"><i class="ph ph-caret-down"></i></button>`
    : "";
  const menu = caret && menuOpen
    ? `<div class="fd-dr-sendlist" role="menu"><button type="button" class="fd-dr-vrow" role="menuitem" data-act="fd-dr-send-open">Send now</button>`
      + `<button type="button" class="fd-dr-vrow" role="menuitem" data-dr-send-checked>Send after Claude checks</button></div>`
    : "";
  const check = card.edited
    ? `<button type="button" class="fd-dr-btn" data-dr-check title="Ask Claude to check your edit"><i class="ph ph-seal-check"></i><span>Check</span></button>`
    : "";
  const note = card.checkNote ? `<span class="fd-dr-checknote" role="status"><i class="ph ph-warning-circle" aria-hidden="true"></i>${escapeHtml(card.checkNote)}</span>` : "";
  return `<div class="fd-dr-foot"><span class="fd-dr-split">${main}${caret}${menu}</span>${check}${note}</div>`;
}

/** The format row under the wording. */
export function draftFormatHtml(): string {
  return `<div class="fd-dr-fmt">${MARKS.map((m) =>
    `<button type="button" class="fd-dr-ico" data-dr-cmd="${m.cmd}" title="${m.title}" aria-label="${m.title}"><i class="ph ${m.icon}"></i></button>`).join("")}`
    + `<span class="fd-dr-sep"></span>`
    + `<button type="button" class="fd-dr-ico" data-dr-code title="Code" aria-label="Code"><i class="ph ph-code"></i></button>`
    + `<button type="button" class="fd-dr-ico" data-dr-cmd="formatBlock" data-arg="blockquote" title="Quote" aria-label="Quote"><i class="ph ph-quotes"></i></button></div>`;
}
