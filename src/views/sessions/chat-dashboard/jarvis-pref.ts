// Which look the Jarvis screen's Projects card takes (P1, P2, P3): an app-wide choice in Settings > Chat defaults,
// stored in settings.json's extra map like the chat view (chat-view-pref.ts), so it needs no Rust field.

import { getSettings } from "../../../shared/state";
import { updateSettings } from "../../../shared/settings-update";
import type { JarvisLook } from "../../../shared/chat/dashboard/jarvis-model";
import { CHAT_VIEW_CHANGED } from "./chat-view-pref";

export const JARVIS_LOOK_KEY = "jarvisProjectsLook";

export const JARVIS_LOOKS: readonly { id: JarvisLook; label: string }[] = [
  { id: "p1", label: "P1: Seven chat slots" },
  { id: "p2", label: "P2: Icons with status circles" },
  { id: "p3", label: "P3: Icons with work bars" },
];

/** P1 is Joe's own idea and the default; he switches in Settings. */
export function readJarvisLook(settings: Record<string, unknown> = getSettings()): JarvisLook {
  const v = settings[JARVIS_LOOK_KEY];
  return v === "p2" || v === "p3" ? v : "p1";
}

/** Saves the choice, then tells every open chat to draw again. updateSettings refreshes the cache first. */
export function saveJarvisChoice(key: typeof JARVIS_LOOK_KEY, value: string): Promise<void> {
  return updateSettings((fresh) => ({ ...fresh, [key]: value }))
    .then(() => { document.dispatchEvent(new CustomEvent(CHAT_VIEW_CHANGED)); });
}
