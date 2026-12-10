// Picks one page out of `list_previews` by slug. The daemon lists newest first,
// so the newest match is the FIRST one: taking the last (`.pop()`) opens the
// oldest page two chats of a family pushed under the same slug.

import type { PreviewMeta } from "../../types/ipc.generated";

/** The page for `slug`: the asker's own newest one if `ownSession` pushed it,
 *  else the newest of any chat in the list. */
export function pickPreview(list: unknown, slug: string, ownSession?: string): PreviewMeta | undefined {
  const all = (Array.isArray(list) ? (list as PreviewMeta[]) : []).filter((p) => p.slug === slug);
  return (ownSession ? all.find((p) => p.session_id === ownSession) : undefined) ?? all[0];
}
