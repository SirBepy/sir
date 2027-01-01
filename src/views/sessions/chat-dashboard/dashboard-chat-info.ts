// Small questions the dashboard asks about a chat id, answered from the sessions list
// (split out of chat-dashboard.ts, pc-1986).

import type { ParkedDraft } from "../state";
import { state } from "../state";
import { showsSubs } from "../main-chat";
import { loadDraft } from "../../../shared/chat/composer-persistence";
import type { JarvisParkedDraft } from "../../../shared/chat/dashboard/jarvis-model";

/** The chat is a project's main chat, not a sub: its Plan card lists the subs as features. */
export function isDashboardMainChat(sid: string | null | undefined): boolean {
  if (!sid) return false;
  const inst = state.sessions.find((x) => x.session_id === sid);
  return !inst?.subchat_of && showsSubs(sid, state.sessions);
}

/** The chat is a sub: it draws its own dashboard (Brief, Changes, Checks), not a main chat's. */
export function isDashboardSub(sid: string | null | undefined): boolean {
  return !!sid && !!state.sessions.find((x) => x.session_id === sid)?.subchat_of;
}

/** This window's put-aside new-chat drafts as the Jarvis Feed's cards read them. */
export function parkedDraftsOf(list: readonly ParkedDraft[]): JarvisParkedDraft[] {
  return list.map((d) => ({ id: d.placeholderId, projectName: d.projectName, text: loadDraft(d.placeholderId), at: d.parkedAt ?? 0 }));
}

/** The chat is the Jarvis chat: it draws the Projects card (jarvis-model.ts) and every project's asks in its Feed (jarvis-feed.ts). */
export function isJarvisChat(sid: string | null | undefined): boolean {
  return !!sid && !!state.sessions.find((x) => x.session_id === sid)?.jarvis;
}

/** `chatId` is a listed chat that is neither `rootId` nor one of its subs at any depth. */
export function outsideTree(chatId: string, rootId: string | null | undefined): boolean {
  let inst = state.sessions.find((s) => s.session_id === chatId);
  if (!inst) return false;
  // The seen set stops a sub cycle a broken list could hold.
  for (const seen = new Set<string>(); inst && !seen.has(inst.session_id); ) {
    if (inst.session_id === rootId) return false;
    seen.add(inst.session_id);
    const parent: string | null | undefined = inst.subchat_of;
    inst = parent ? state.sessions.find((s) => s.session_id === parent) : undefined;
  }
  return true;
}
