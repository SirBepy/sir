// rodge's waiting Gmail drafts as Feed cards (PLAN-topic-cards.md round 10). The Drafts side panel was the only place
// they showed; its removal moves them here. Pure: a pointer row from `rodge_drafts_list` (ids and headers, never the
// text) becomes one draft-kind candidate keyed `rodge:<id>`, which is its own topic. The text is read live from Gmail
// through rodge only when the card is opened (views/sessions/drafts-rodge-editor.ts), so nothing here carries any.

import type { RodgeDraftPointer } from "../../../types/ipc.generated";
import type { FeedCandidate } from "./feed-model";

/** The topic and row key of one of rodge's drafts. */
export const rodgeKey = (id: string): string => `rodge:${id}`;

/** The id behind a `rodge:` key, null for any other key. */
export function rodgeIdOfKey(key: string): string | null {
  return key.startsWith("rodge:") ? key.slice("rodge:".length) || null : null;
}

/** What the card's title says: the conversation's subject, else what kind of mail it is. */
export function rodgeTitle(p: Pick<RodgeDraftPointer, "kind" | "subject">): string {
  return p.subject?.trim() || (p.kind === "new" ? "New mail" : "Reply");
}

/** The quiet line under the title: who it answers, and that nothing was sent. */
export function rodgeLine(p: Pick<RodgeDraftPointer, "kind" | "sender">): string {
  if (p.kind === "new") return "New mail, not sent";
  return p.sender?.trim() ? `Reply to ${p.sender.trim()}, not sent` : "Reply, not sent";
}

/** One candidate per pointer, newest first. A row the daemon sent twice is listed once. */
export function rodgeCandidates(pointers: readonly RodgeDraftPointer[] | undefined): FeedCandidate[] {
  const seen = new Set<string>();
  const out: FeedCandidate[] = [];
  for (const p of pointers ?? []) {
    if (!p?.id || seen.has(p.id)) continue;
    seen.add(p.id);
    const at = Date.parse(p.created_at);
    out.push({
      key: rodgeKey(p.id), kind: "draft", tone: "primary", verdict: rodgeTitle(p), text: rodgeLine(p),
      at: Number.isFinite(at) ? at : 0, order: -1, turn: null, live: false, contextKey: null, cleared: null,
      writer: { id: null, name: "rodge", own: false }, rodgeId: p.id,
      // Who a reply answers: the card's "For" line. A new mail names no one until it is opened.
      ...(p.kind !== "new" && p.sender?.trim() ? { draftRecipient: p.sender.trim() } : {}),
    });
  }
  return out.sort((a, b) => b.at - a.at);
}
