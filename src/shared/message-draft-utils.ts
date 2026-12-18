// Draft helpers shared by the two places that render a `DraftVariant`:
// `shared/chat/chat-draft-card.ts` (the inline transcript card) and
// `views/sessions/chat-dashboard/feed-draft-card.ts` (the Feed's draft card).
// Lives in `shared/`, not `shared/chat/`, since the Feed is not chat - both
// sides may import this, but `shared/` must never import from `views/`.

import type { DraftVariant } from "../types/ipc.generated";
import { isMobileViewport } from "./mobile-viewport";
import { showToast } from "./toast";

export function currentVersion(variant: DraftVariant) {
  return variant.versions.find((v) => v.n === variant.current) ?? variant.versions[variant.versions.length - 1];
}

export function handleOf(variant: DraftVariant): string {
  return `${variant.recipient} #${variant.handle_n}`;
}

/** Markdown rewritten into what Slack's composer shows cleanly when it only
 *  gets plain text: Slack never parses `[text](url)` or `**bold**`, so the
 *  link becomes `text (url)` (the bare URL auto-links) and bold uses Slack's
 *  own single-asterisk form. Code spans and fences pass through verbatim,
 *  and a URL may hold one level of balanced parentheses (`.../Foo_(bar)`). */
export function slackPlainText(markdown: string): string {
  return markdown
    .split(/(```[\s\S]*?```|`[^`\n]*`)/)
    .map((part, i) => i % 2 === 1 ? part : part
      .replace(/\[([^\]\n]+)\]\((https?:\/\/(?:[^\s()]|\([^\s()]*\))+)\)/g, (_, text: string, url: string) =>
        text === url ? url : `${text} (${url})`)
      .replace(/\*\*([^*\n]+)\*\*/g, "*$1*"))
    .join("");
}

/** Slack's composer renders each `<p>` as a bare line and drops the margin
 *  between them, so a draft written as paragraphs pastes as one tight block
 *  even though its plain half has the blank lines. An empty paragraph between
 *  two paragraphs restores the gap; Google Chat and Docs treat it as spacing
 *  too. Only paragraph-to-paragraph gaps are touched, lists keep their own. */
export function slackHtml(html: string): string {
  return html.replace(/<\/p>\s*<p(?=[\s>])/g, "</p><p><br></p><p");
}

/** Both payloads in one write: Slack and Google Chat read the tags, a plain
 *  field gets the markdown rather than stripped mush. On the phone, and on
 *  the plain-text-only fallback, the plain half is `slackPlainText` instead:
 *  Slack mobile pastes the plain half, and the fallback's plain text is all a
 *  rich field receives. Flips the copy icon to
 *  a check and reverts it after 1500ms, then runs the caller's own
 *  post-copy call (a `set_draft_state` invoke, or an editor's `setState`).
 *  Callers derive `plain` themselves - the card hands over its store copy,
 *  the editor re-serializes the contenteditable DOM - since that is the one
 *  real difference between the two copy actions. */
export function copyDualPayload(html: string, plain: string, btn: HTMLElement, onDone: () => void): void {
  const flip = (): void => {
    const icon = btn.querySelector("i");
    if (icon) icon.className = "ph ph-check";
    setTimeout(() => {
      const back = btn.querySelector("i");
      if (back) back.className = "ph ph-copy";
    }, 1500);
    onDone();
  };
  const slackPlain = slackPlainText(plain);
  const plainHalf = isMobileViewport() ? slackPlain : plain;
  // Three ways, each tried only when the one before refused (a webview that lost the document's focus or the press's user
  // activation rejects the async API, and then the old execCommand copy often still works). Only when all three refuse does
  // the card say so: a Copy that silently did nothing is worse than one that fails loudly (Joe, 2026-12-18), and the draft is
  // then NOT marked sent.
  // ClipboardItem is missing in some webviews; that throws synchronously,
  // so it is built inside the promise chain to reach the same fallback.
  void Promise.resolve()
    .then(() => navigator.clipboard.write([
      new ClipboardItem({
        "text/html": new Blob([slackHtml(html)], { type: "text/html" }),
        "text/plain": new Blob([plainHalf], { type: "text/plain" }),
      }),
    ]))
    .catch(() => navigator.clipboard.writeText(slackPlain))
    .catch(() => { if (!execCommandCopy(slackPlain)) throw new Error("clipboard refused every write"); })
    .then(flip, (err) => {
      console.warn("[copyDualPayload] clipboard refused", err);
      showToast("Could not copy - select the text in the box and copy it yourself.");
    });
}

/** The pre-async-API copy: a hidden textarea, selected, `execCommand("copy")`. Restores the selection and focus it borrowed. */
function execCommandCopy(text: string): boolean {
  const keep = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.cssText = "position:fixed;top:0;left:0;opacity:0;pointer-events:none";
  document.body.appendChild(area);
  area.select();
  try {
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    area.remove();
    keep?.focus({ preventScroll: true });
  }
}
