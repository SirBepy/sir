// The small mark of a place a message is sent to (Slack, Shortcut, Linear, ...), drawn in the text colour of
// its surroundings so a card can keep it grey and tint it on hover (service-mark.css).
//
// Phosphor has a logo for some services (slack, trello, figma): those use its font. Shortcut and Linear
// have none, so their marks are CC0 simple-icons files drawn as a CSS mask filled with currentColor: a mask
// follows the colour like a font glyph does, and no svg markup goes into the page.

import "./service-mark.css";

const PHOSPHOR_LOGO: Record<string, string> = {
  slack: "ph-slack-logo",
  trello: "ph-trello-logo",
  figma: "ph-figma-logo",
  // A model provider, not a message place: the Google mark of a Gemini chat (the slash popup, the status bar).
  google: "ph-google-logo",
  codex: "ph-open-ai-logo",
};
// "claude" is the real Claude logo, a model provider's mark like "google".
const MASKED = new Set(["shortcut", "linear", "claude"]);

/** The mark's tooltip: "Shortcut comment", "Slack message". */
export function serviceMarkTitle(platform: string): string {
  const name = platform.trim();
  if (!name) return "Message";
  return /^(shortcut|linear)$/i.test(name) ? `${name} comment` : `${name} message`;
}

/** The mark as markup, `extra` classes added to it. A place with no mark of its own gets one speech bubble. */
export function serviceMarkHtml(platform: string, extra = ""): string {
  const key = platform.trim().toLowerCase();
  const cls = ["svc-mark", extra].filter(Boolean).join(" ");
  if (MASKED.has(key)) return `<span class="${cls} svc-mark-${key}" aria-hidden="true"></span>`;
  return `<i class="ph ${PHOSPHOR_LOGO[key] ?? "ph-chat-circle-text"} ${cls}" aria-hidden="true"></i>`;
}
