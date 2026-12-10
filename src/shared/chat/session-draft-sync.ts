// Thin typed wrappers around the 9 cross-surface draft-sync daemon RPCs
// (daemon/methods/drafts.rs). Hand-declared response shapes: these are raw
// daemon JSON-RPC methods, not in ipc.generated.ts's ts-rs export.

// Reachable from both surfaces: ipc/drafts.rs wraps these for desktop invoke,
// http-transport.ts routes them for the phone. Callers still degrade to
// localStorage-only on a rejected promise.

import { invoke } from "../ipc";
import type { ContentBlock } from "../../types/ipc.generated";

export interface ComposerDraftDto { text: string; updated_at: string }
export interface AuqDraftDto { prompt_id: string; payload: unknown; updated_at: string }
export interface HeldDraftItemDto { id: number; blocks: ContentBlock[]; updated_at: string }
export interface SessionDraftsDto {
  composer: ComposerDraftDto | null;
  auq: AuqDraftDto | null;
  held: HeldDraftItemDto[];
  held_updated_at: string | null;
}

/** `background`: a refresh nobody waits on (live poll, resume reconcile), so a
 *  slow answer never raises the phone's "Waiting for your PC" strip. */
export function getSessionDrafts(sessionId: string, background = false): Promise<SessionDraftsDto> {
  return invoke<SessionDraftsDto>("get_session_drafts", { sessionId }, { background });
}

export function setComposerDraft(sessionId: string, text: string): Promise<{ updated_at: string }> {
  return invoke("set_composer_draft", { sessionId, text });
}

export function clearComposerDraft(sessionId: string): Promise<{ updated_at: string }> {
  return invoke("clear_composer_draft", { sessionId });
}

export function setAuqDraft(sessionId: string, promptId: string, payload: unknown): Promise<{ updated_at: string }> {
  return invoke("set_auq_draft", { sessionId, promptId, payload });
}

export function clearAuqDraft(sessionId: string, promptId: string): Promise<{ cleared: boolean }> {
  return invoke("clear_auq_draft", { sessionId, promptId });
}

export function addHeldMessage(sessionId: string, blocks: ContentBlock[]): Promise<{ id: number; updated_at: string }> {
  return invoke("add_held_message", { sessionId, blocks });
}

export function updateHeldMessage(sessionId: string, id: number, blocks: ContentBlock[]): Promise<{ updated_at: string }> {
  return invoke("update_held_message", { sessionId, id, blocks });
}

export function removeHeldMessage(sessionId: string, id: number): Promise<{ updated_at: string }> {
  return invoke("remove_held_message", { sessionId, id });
}

/** `removed_ids` is the held ids the daemon itself removed; `injected_ids` the ones
 *  its mid-turn inject hook already delivered to the running turn; `taken_ids` the
 *  named ones another page's claim took first. A daemon older than a field omits it.
 *  With `ids` only those items leave the daemon's list (`claimer` names this page, so
 *  its own earlier claims are not reported back to it as another page's); without
 *  them the whole list does. */
export function clearHeldMessages(
  sessionId: string,
  ids?: number[],
  claimer?: string,
): Promise<{ updated_at: string; removed_ids?: number[]; injected_ids?: number[]; taken_ids?: number[] }> {
  return ids ? invoke("clear_held_messages", { sessionId, ids, claimer }) : invoke("clear_held_messages", { sessionId });
}
