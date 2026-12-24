// A paste-ready block with its copy button; `handleCopyClick` (chat-click-handlers.ts) copies the
// `<pre>`. Its own module, not a part of chat-message-card.ts, so the question card can draw one
// without pulling the whole message-card graph into its imports.

import { escapeHtml } from "../escape-html";

export function copyBlockHtml(copy: string): string {
  return `<div class="copyable-block code-card"><pre>${escapeHtml(copy)}</pre><button class="copy-btn" aria-label="Copy"><i class="ph ph-copy"></i></button></div>`;
}
