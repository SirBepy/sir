// The mode popup's data and wording, apart from its DOM (mode-popup.ts). Picture:
// docs/design/jarvis-dashboard/layout-v8-mode-popup.png.

export type PickableMode = "normal" | "gaming" | "sleep";

export interface ModeCard {
  id: PickableMode;
  name: string;
  /** Phosphor icon class, regular weight (the picked card draws it filled). */
  icon: string;
  /** The (i) tooltip. */
  tip: string;
}

export const MODE_CARDS: readonly ModeCard[] = [
  { id: "normal", name: "Normal", icon: "ph-lightning", tip: "Everything runs as usual." },
  { id: "gaming", name: "Gaming", icon: "ph-game-controller", tip: "Chats pause and Conductor stays quiet until you switch back." },
  { id: "sleep", name: "Sleep", icon: "ph-moon", tip: "Questions wait for the morning. Only the final stamps you allowed are answered." },
];

/** What the daemon stores (`get_mode` / `mode-changed`). */
export interface StoredMode {
  mode?: string | null;
  flags?: string[];
  until?: string | null;
  event?: string | null;
}

export interface PreviewChat {
  id: string;
  name: string;
}

export interface PreviewProject {
  project_id: string;
  name: string;
  chats: PreviewChat[];
  /** Why the chats here keep going; empty for a project that pauses. */
  note: string;
}

/** `mode_preview`'s answer. */
export interface ModePreview {
  mode: string;
  headline: string;
  pause: PreviewProject[];
  keeps: PreviewProject[];
}

/**
 * The card that shows as picked for a stored mode. Away has no card (it is a Settings choice), so it
 * and an unknown mode pick nothing; "no mode" is Normal. A stored mode that carries `pause_chats`
 * without being called gaming (an older build wrote one) still reads as Gaming, because that is
 * what it does.
 */
export function pickedOf(stored: StoredMode | null | undefined, now: number = Date.now()): PickableMode | null {
  const mode = stored?.mode;
  if (!mode) return "normal";
  const until = stored?.until ? Date.parse(stored.until) : null;
  if (until !== null && !(until > now)) return "normal";
  if (mode === "sleep") return "sleep";
  if (mode === "gaming" || stored?.flags?.includes("pause_chats")) return "gaming";
  return mode === "normal" ? "normal" : null;
}

export function cardOf(id: PickableMode): ModeCard {
  return MODE_CARDS.find((c) => c.id === id)!;
}

/** "3 chats", "1 chat". */
export function chatCount(n: number): string {
  return `${n} chat${n === 1 ? "" : "s"}`;
}

/** The one letter on a project's badge. */
export function badgeLetter(name: string): string {
  const first = [...name.trim()].find((c) => /[\p{L}\p{N}]/u.test(c));
  return (first ?? "?").toUpperCase();
}
