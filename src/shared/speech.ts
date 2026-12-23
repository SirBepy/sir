// Spoken asks, page side (docs/architecture/speech.md): the Stop key, the toasts that tell Joe why
// nothing was read, and the plain words for each. The daemon-side loop is `voice::speak::runner`
// in the GUI process; this file never decides what to say.

import { invoke } from "./ipc";
import { showToast } from "./toast";
import { getTransport, isRemote } from "./transport";
import { showView } from "./navigation";

/** The key that cuts the line being read. Not tied to a chat: it works anywhere in the app window. */
export interface StopKey { code: string; label: string }

const STOP_KEY = "speech_stop_key";
/** Pause is a key that types nothing, so a stop never lands in a text box. */
export const DEFAULT_STOP_KEY: StopKey = { code: "Pause", label: "Pause" };

export function getStopKey(): StopKey | null {
  try {
    const raw = localStorage.getItem(STOP_KEY);
    if (raw === null) return DEFAULT_STOP_KEY;
    if (raw === "none") return null;
    const k = JSON.parse(raw) as StopKey;
    return typeof k?.code === "string" && typeof k?.label === "string" ? k : DEFAULT_STOP_KEY;
  } catch {
    return DEFAULT_STOP_KEY;
  }
}

/** `null` means "no stop key" on purpose, which is different from never having chosen one. */
export function setStopKey(k: StopKey | null): void {
  try {
    localStorage.setItem(STOP_KEY, k ? JSON.stringify(k) : "none");
  } catch {
    /* storage unavailable: the default key stays */
  }
}

export function stopKeyMatches(k: StopKey | null, e: Pick<KeyboardEvent, "code" | "repeat">): boolean {
  return !!k && !e.repeat && k.code === e.code;
}

const MODIFIER_CODES = /^(Shift|Control|Alt|Meta|OS)(Left|Right)$|^(CapsLock|NumLock|ScrollLock|Fn)$/;

/** A key that can be the Stop key: not a lone modifier, and not Tab, Enter or Escape (those do other jobs). */
export function stopKeyAllowed(code: string): boolean {
  return !MODIFIER_CODES.test(code) && !["Tab", "Enter", "NumpadEnter", "Escape"].includes(code);
}

/** Keys that type nothing, so they stop the voice even while a text box has focus. */
function typesNothing(code: string): boolean {
  return /^F\d{1,2}$/.test(code) || code === "Pause";
}

/** A key bound to something that types (a letter) must not fire while Joe types in a text box. */
export function stopKeyShouldFire(k: StopKey | null, e: Pick<KeyboardEvent, "code" | "repeat">, target: EventTarget | null): boolean {
  if (!stopKeyMatches(k, e)) return false;
  const el = target as HTMLElement | null;
  const editing = !!el && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName));
  return !editing || typesNothing(e.code);
}

export interface SpeechNotice { kind: string; detail?: string }

/** One sentence a toast can carry, in plain words. */
export function noticeText(n: SpeechNotice): string {
  switch (n.kind) {
    case "no_voice":
      return "Something is asking for you, but no voice is chosen for spoken asks. Click to choose one.";
    case "not_ready":
      return `The voice ${n.detail ? `"${n.detail}" ` : ""}is not set up on this PC yet. Click to see how.`;
    case "failed":
      return `Reading an ask aloud failed${n.detail ? `: ${n.detail}` : ""}.`;
    default:
      return "Spoken asks have a problem. Click to open them.";
  }
}

/** Desktop only: the voice plays on this PC's speakers, and the phone has no such setting. */
export function setupSpeech(): void {
  if (isRemote()) return;
  void getTransport().listen("speech-notice", (payload: unknown) => {
    const n = payload as SpeechNotice;
    showToast(noticeText(n), { onClick: () => showView("settings-speech"), ttlMs: 12000 });
  });
  document.addEventListener("keydown", (e) => {
    if (stopKeyShouldFire(getStopKey(), e, e.target)) void invoke("speech_stop");
  });
}
