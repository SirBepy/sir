// A draft as its Feed card shows it (PLAN-topic-cards.md round 9): the drafts store's own draft behind
// a topic card (key `draft:<id>`), read down to what the card draws. Pure. The store is the single copy
// of the wording and of every version, so the card never keeps text of its own: it reads this, and
// writes back through the drafts store RPCs (set_draft_body, set_draft_version,
// set_draft_state).

import type { DraftVariant, MessageDraft } from "../../../types/ipc.generated";
import { currentVersion, handleOf } from "../../message-draft-utils";

/** One line of the version list. */
export interface DraftCardVersion {
  n: number;
  /** What the version says it changed, or who wrote it when it says nothing. */
  note: string;
  /** The user's own edit. */
  mine: boolean;
  /** The wording the card shows. */
  current: boolean;
}

export interface DraftCard {
  draft: MessageDraft;
  variant: DraftVariant;
  /** Who it goes to ("Lenar Rakhmatulin"), without the `#n` handle. */
  recipient: string;
  /** The tagged person as the card names them: the vault's display name, else the recipient. */
  person: string;
  /** The ticket key the comment goes on ("sc-56117"), "" when the draft names none. */
  ticket: string;
  /** Where it gets sent ("Shortcut"), "" when the draft names none. */
  platform: string;
  /** Markdown of the shown version. */
  body: string;
  /** The shown version's number, 0 when the variant holds none. */
  version: number;
  /** Newest first. */
  versions: DraftCardVersion[];
  /** Copied or posted: the card draws its sent look. */
  sent: boolean;
  /** The shown version is the user's own edit: Send gets its caret menu and the Check button appears. */
  edited: boolean;
  /** What Claude's last check found wrong with the shown version, "" when it found nothing or the wording changed since. */
  checkNote: string;
  /** The draft names a ticket the daemon can post a comment on (Shortcut or Linear): the card's main button is Send, else Copy. */
  canSend: boolean;
  /** When the draft last changed (ms): the time a sent card says it was sent, 0 when unknown. */
  changedAt: number;
}

/** The row fields the lookup reads: a topic card names its newest message's key (`draft:<id>|<recipient>`). */
export interface DraftRowRef {
  headKey?: string;
  key: string;
  draftId?: string | null;
  draftRecipient?: string;
}

/** The recipient a draft row's key names, "" when it names none. */
export function recipientOfKey(key: string): string {
  const bar = key.indexOf("|");
  return bar < 0 ? "" : key.slice(bar + 1);
}

function variantOf(draft: MessageDraft, row: DraftRowRef): DraftVariant | undefined {
  const named = recipientOfKey(row.headKey ?? row.key);
  return draft.variants.find((v) => v.recipient === named)
    ?? draft.variants.find((v) => handleOf(v) === row.draftRecipient)
    // The queue's draft card names the first unsent wording by its recipient (jarvis-feed.ts), not by a `|recipient` key.
    ?? draft.variants.find((v) => !v.sent && v.recipient === row.draftRecipient)
    ?? draft.variants[0];
}

/** The card of a draft row, or null while the store has not been read or no longer holds the draft. */
export function draftCardOf(row: DraftRowRef, drafts: ReadonlyMap<string, MessageDraft>): DraftCard | null {
  const draft = row.draftId ? drafts.get(row.draftId) : undefined;
  const variant = draft ? variantOf(draft, row) : undefined;
  if (!draft || !variant) return null;
  const shown = currentVersion(variant);
  const changed = Date.parse(draft.updated_at);
  const service = variant.target?.service;
  const sent = draft.state === "copied" || variant.sent;
  return {
    draft, variant,
    recipient: variant.recipient,
    person: (variant.person_name ?? "").trim() || variant.recipient,
    ticket: (variant.target?.key ?? "").trim(),
    platform: (variant.platform ?? "").trim(),
    body: shown?.body ?? "",
    version: shown?.n ?? 0,
    versions: variant.versions.slice().reverse().map((v) => ({
      n: v.n, mine: v.author === "user", current: v.n === shown?.n,
      note: v.author === "user" ? "Your edit" : v.note || "Claude",
    })),
    sent,
    edited: variant.versions.some((v) => v.n === shown?.n && v.author === "user"),
    checkNote: variant.check_note && variant.check_note.version === shown?.n ? variant.check_note.note : "",
    canSend: !sent && (service === "shortcut" || service === "linear"),
    changedAt: Number.isFinite(changed) ? changed : 0,
  };
}

/** The store's drafts by id. */
export function draftsById(drafts: readonly MessageDraft[]): Map<string, MessageDraft> {
  return new Map(drafts.map((d) => [d.id, d]));
}
