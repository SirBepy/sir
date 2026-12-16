// Which chats a preview panel covers. A main chat's panel shows the previews of
// the chat and of its subs (the shared mockup and each sub's dedicated ones);
// every other chat still sees only its own. Reading a sub in place scopes the
// panel to the sub's family, so it shows the same page with that sub's chip.

import type { Instance } from "../../types/ipc.generated";
import { mainChatInfo } from "./main-chat";
import { chatKindGlyphHtml } from "./chat-kind-glyph";
import { subRingSpec } from "./sub-list";
import { ringHtml } from "./sidebar-ring";
import { state } from "./state";

function inst(sessionId: string | null | undefined): Instance | undefined {
  return sessionId ? state.sessions.find((s) => s.session_id === sessionId) : undefined;
}

/** The main chat a sub belongs to, else the chat itself. */
export function scopeRoot(sessionId: string | null): string | null {
  return inst(sessionId)?.subchat_of ?? sessionId;
}

/** Whether a preview filed under `owner` is shown by a panel scoped to `scope`. */
export function inFamily(owner: string | null | undefined, scope: string | null): boolean {
  if (!owner || !scope) return false;
  const root = scopeRoot(scope);
  return owner === scope || owner === root || inst(owner)?.subchat_of === root;
}

/** Whether a page filed under `owner` may belong to the family of `scope` on the host
 *  that owns `scope`, which is what a chat mirrored from a paired machine needs. The
 *  Mac clears `subchat_of` on a PC sub (machines::confine_subchat_of) and may not list
 *  the sub at all, so `inFamily` cannot see that the sub's page belongs to the main
 *  chat. The host already scoped its answer to the family; this only keeps out a
 *  local chat's page and another machine's. False for a chat that is not mirrored. */
export function onScopeHost(owner: string | null | undefined, scope: string | null): boolean {
  const host = inst(scopeRoot(scope))?.machine?.id;
  if (!host || !owner) return false;
  const row = inst(owner);
  return row ? row.machine?.id === host : true;
}

export interface OwnerTag {
  /** The sub's session id, for its right-click chat menu. */
  id: string;
  name: string;
  /** The avatar circle: the chat type icon with the sub's state ring around it. */
  avatarHtml: string;
}

/** The sub a preview was filed under, for the "Only <sub>" tag and the picker's
 *  owner column. Null for the main chat itself (nothing to tag). */
export function ownerTag(ownerId: string | null | undefined): OwnerTag | null {
  const owner = inst(ownerId);
  if (!owner?.subchat_of) return null;
  const main = inst(owner.subchat_of);
  const sub = main ? mainChatInfo(main, state.sessions).subs.find((s) => s.id === owner.session_id) : undefined;
  if (!sub) return null;
  return {
    id: owner.session_id,
    name: sub.name,
    avatarHtml: `<span class="sub-dot pvs-dot">${chatKindGlyphHtml(sub.id, sub.name, true)}${ringHtml(subRingSpec(sub, owner))}</span>`,
  };
}

/** The subs of the scope's main chat, for the row's dashed chips. */
export function familySubs(scope: string | null): ReturnType<typeof mainChatInfo>["subs"] {
  const root = inst(scopeRoot(scope));
  return root ? mainChatInfo(root, state.sessions).subs : [];
}
