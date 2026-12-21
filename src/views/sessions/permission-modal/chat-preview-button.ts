// The card's own way to the preview panel. A question draws its page tile only when the
// asker named `preview_slug` on it (linked-page.ts, never guessed), so a card whose text
// says "the plan is in the preview" but names no page had no way in at all. This button
// opens the chat's panel itself (no page is picked for the card) and shows whenever the
// asker's chat has pushed any page and no question already carries its page tile.

import { invoke } from "../../../shared/ipc";
import { scopeRoot } from "../shared-mockup-scope";
import { openRelatedPreview } from "./related-preview";
import type { PreviewMeta } from "../../../types/ipc.generated";

export function chatPreviewBtnHtml(): string {
  return `<button type="button" class="icon-btn-sq prompt-icon-btn prompt-chat-preview" data-act="open-chat-preview" title="Open this chat's preview" aria-label="Open preview"><i class="ph ph-monitor-play"></i></button>`;
}

/** Opens the panel of the chat in view. A plain click, never a minimize: Joe looks and comes back. */
export function openChatPreview(): void {
  openRelatedPreview("");
}

/** One lookup for the card's life: whether the asker's chat family has any page. A failed
 *  read counts as none (the next card asks again) and never raises the offline strip. */
export async function chatHasPreview(sessionId: string | undefined): Promise<boolean> {
  try {
    const list = await invoke<PreviewMeta[]>("list_previews", { sessionId: scopeRoot(sessionId ?? null) }, { background: true });
    return Array.isArray(list) && list.length > 0;
  } catch {
    return false;
  }
}
