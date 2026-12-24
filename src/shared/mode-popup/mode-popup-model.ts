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

export type ChatState = "running" | "waiting" | "queued" | "idle";

export interface PreviewChat {
  id: string;
  name: string;
  /** What the chat is doing now; an older daemon sends none, which reads as idle. */
  state?: ChatState;
}

/** The icon and word of a chat's state, the same marks the Plan card uses (code = running, hourglass = waiting). */
export const CHAT_STATES: Record<ChatState, { icon: string; word: string }> = {
  running: { icon: "ph-code", word: "Running" },
  waiting: { icon: "ph-hourglass", word: "Waiting" },
  /** A sub registered but not started (waits for a sibling, the writer slot or a hold). */
  queued: { icon: "ph-clock-countdown", word: "Queued" },
  idle: { icon: "ph-check", word: "Idle" },
};

const STATE_ORDER: readonly ChatState[] = ["running", "waiting", "queued", "idle"];

export function stateOf(c: PreviewChat): ChatState {
  return c.state && c.state in CHAT_STATES ? c.state : "idle";
}

/** A project's chats, the ones working first (a stable sort, so the daemon's order holds inside a state). */
export function chatsByState(chats: readonly PreviewChat[]): PreviewChat[] {
  return [...chats].sort((x, y) => STATE_ORDER.indexOf(stateOf(x)) - STATE_ORDER.indexOf(stateOf(y)));
}

/** Chats across a list of projects, for a tab's count. */
export function totalChats(projects: readonly { chats: readonly PreviewChat[] }[]): number {
  return projects.reduce((n, p) => n + p.chats.length, 0);
}

/** "2 running, 1 waiting, 1 queued" for a project's line; idle chats are the rest and stay unsaid. */
export function stateSummary(chats: readonly PreviewChat[]): string {
  const n = (s: ChatState) => chats.filter((c) => stateOf(c) === s).length;
  return [n("running") ? `${n("running")} running` : "", n("waiting") ? `${n("waiting")} waiting` : "", n("queued") ? `${n("queued")} queued` : ""].filter(Boolean).join(", ");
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

/** "3 chats", "1 chat". */
export function chatCount(n: number): string {
  return `${n} chat${n === 1 ? "" : "s"}`;
}

/** The one letter on a project's badge. */
export function badgeLetter(name: string): string {
  const first = [...name.trim()].find((c) => /[\p{L}\p{N}]/u.test(c));
  return (first ?? "?").toUpperCase();
}
