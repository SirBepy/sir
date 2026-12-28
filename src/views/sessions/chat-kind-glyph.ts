// The chat type icon that stands for a chat wherever a face is needed: its head, its
// header, a sub's avatar and the name on a question card. A sub draws the kind stored on
// its brief (the name's guess until the read lands, as the Plan card does); any other chat
// draws the kind its name names, else a plain chat bubble.

import "./chat-kind-glyph.css";
import { invoke } from "../../shared/ipc";
import { CHAT_KIND_INFO, guessKind, kindFromName, normalizeKind, type ChatKind } from "../../shared/chat/chat-kinds";
import { escapeHtml } from "../../shared/escape-html";
import type { JarvisSlot } from "../../shared/chat/dashboard/jarvis-model";

const PLAIN_CHAT_ICON = "chat-circle";
const RETRY_AFTER_MS = 30_000;

const stored = new Map<string, ChatKind>();
const asked = new Set<string>();

const classFor = (icon: string): string => `ph ph-${icon} chat-kind-glyph`;

/** Records a sub's stored kind and repaints every glyph of that sub already in the page. The Plan
 *  card's own brief read (`SubKinds`) calls this too, so a sub it has read is never asked for again here. */
export function rememberSubKind(sessionId: string, kind: ChatKind): void {
  stored.set(sessionId, kind);
  asked.add(sessionId);
  for (const el of document.querySelectorAll<HTMLElement>("[data-kind-of]")) {
    if (el.dataset.kindOf === sessionId) el.className = classFor(CHAT_KIND_INFO[kind].icon);
  }
}

/** Reads a sub's stored kind once. */
async function readKind(sessionId: string): Promise<void> {
  const reply = await invoke<{ brief: { kind?: string } | null } | null>("get_sub_brief", { sessionId }, { background: true });
  const kind = normalizeKind(reply?.brief?.kind);
  if (kind) rememberSubKind(sessionId, kind);
}

/** The Phosphor icon name (without `ph-`) a chat draws right now. */
export function chatKindIcon(sessionId: string | null | undefined, name: string, isSub: boolean): string {
  if (!isSub) {
    const named = kindFromName(name);
    return named ? CHAT_KIND_INFO[named].icon : PLAIN_CHAT_ICON;
  }
  if (sessionId && !asked.has(sessionId)) {
    asked.add(sessionId);
    // A failed read (link drop, daemon not up yet) is asked again by a later draw, after a
    // pause so an offline PC is not asked on every redraw. The name's kind stands meanwhile.
    void readKind(sessionId).catch(() => setTimeout(() => asked.delete(sessionId), RETRY_AFTER_MS));
  }
  return CHAT_KIND_INFO[(sessionId ? stored.get(sessionId) : undefined) ?? guessKind(name)].icon;
}

/** Redraws a glyph already on screen, for a slot that outlives a change of its chat's name. */
export function paintKindGlyph(el: Element, sessionId: string, name: string, isSub: boolean): void {
  const next = classFor(chatKindIcon(sessionId, name, isSub));
  if (el.className !== next) el.className = next;
}

export function chatKindGlyphHtml(sessionId: string | null | undefined, name: string, isSub: boolean): string {
  const of = isSub && sessionId ? ` data-kind-of="${escapeHtml(sessionId)}"` : "";
  return `<i class="${classFor(chatKindIcon(sessionId, name, isSub))}"${of} aria-hidden="true"></i>`;
}

/** The icon a chat's line wears in the project lists (Jarvis's Projects card): a working chat its own type
 *  icon, every other state one icon of its own. The chat header draws the same mark, so the two never differ. */
export const SLOT_STATE_ICON: Record<Exclude<JarvisSlot, "working">, string> = {
  asking: "ph-seal-question", queued: "ph-hourglass", finished: "ph-check",
};

export function chatListIconHtml(slot: JarvisSlot | null, sessionId: string | null | undefined, name: string, isSub: boolean): string {
  return slot && slot !== "working"
    ? `<i class="ph ${SLOT_STATE_ICON[slot]} chat-state-glyph" aria-hidden="true"></i>`
    : chatKindGlyphHtml(sessionId, name, isSub);
}
