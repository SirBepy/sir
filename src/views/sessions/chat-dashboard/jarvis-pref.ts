// Which Jarvis screen a Jarvis chat draws (view A or B) and which look its Projects card takes (P1, P2, P3):
// two app-wide choices in Settings > Chat defaults, stored in settings.json's extra map like the chat view
// (chat-view-pref.ts), so they need no Rust field.

import { getSettings } from "../../../shared/state";
import { updateSettings } from "../../../shared/settings-update";
import type { JarvisLook, JarvisView } from "../../../shared/chat/dashboard/jarvis-model";
import { CHAT_VIEW_CHANGED } from "./chat-view-pref";

export const JARVIS_VIEW_KEY = "jarvisView";
export const JARVIS_LOOK_KEY = "jarvisProjectsLook";

export const JARVIS_VIEWS: readonly { id: JarvisView; label: string }[] = [
  { id: "a", label: "A: Needs you list" },
  { id: "b", label: "B: Project tiles" },
];

export const JARVIS_LOOKS: readonly { id: JarvisLook; label: string }[] = [
  { id: "p1", label: "P1: Seven chat slots" },
  { id: "p2", label: "P2: Icons with status circles" },
  { id: "p3", label: "P3: Icons with work bars" },
];

/** A is Joe's pick for the default (plan.md section 9); an absent or unknown value is it. */
export function readJarvisView(settings: Record<string, unknown> = getSettings()): JarvisView {
  return settings[JARVIS_VIEW_KEY] === "b" ? "b" : "a";
}

/** P1 is Joe's own idea and the default; he switches in Settings. */
export function readJarvisLook(settings: Record<string, unknown> = getSettings()): JarvisLook {
  const v = settings[JARVIS_LOOK_KEY];
  return v === "p2" || v === "p3" ? v : "p1";
}

/** Saves one choice, then tells every open chat to draw again. updateSettings refreshes the cache first. */
export function saveJarvisChoice(key: typeof JARVIS_VIEW_KEY | typeof JARVIS_LOOK_KEY, value: string): Promise<void> {
  return updateSettings((fresh) => ({ ...fresh, [key]: value }))
    .then(() => { document.dispatchEvent(new CustomEvent(CHAT_VIEW_CHANGED)); });
}
