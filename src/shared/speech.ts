// Spoken asks, page side (docs/architecture/speech.md): the Stop key and square, the toasts that
// tell Joe why nothing was read, and the plain words for each. The loop that speaks is
// `voice::speak::runner` in the GUI process; this file never decides what to say.

import { invoke } from "./ipc";
import { showToast } from "./toast";
import { getTransport, isRemote } from "./transport";
import { showView } from "./navigation";
import "./speech-stop.css";

/** Pause types nothing, so a stop never lands in a text box, and it is the one fixed Stop key. */
export const STOP_KEY_CODE = "Pause";

/** Whether this key press cuts the line being read: once per press, never a held repeat. */
export function stopKeyMatches(e: Pick<KeyboardEvent, "code" | "repeat">): boolean {
  return !e.repeat && e.code === STOP_KEY_CODE;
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

const STOP_SQUARE_ID = "speech-stop-square";

/** The small square that stops a line, present only while one is being read. */
export function setStopSquare(on: boolean): void {
  const old = document.getElementById(STOP_SQUARE_ID);
  if (!on) { old?.remove(); return; }
  if (old) return;
  const b = document.createElement("button");
  b.id = STOP_SQUARE_ID;
  b.type = "button";
  b.className = "speech-stop";
  b.title = "Stop reading";
  b.setAttribute("aria-label", "Stop reading");
  b.innerHTML = '<i class="ph ph-stop" aria-hidden="true"></i>';
  b.addEventListener("click", () => { void invoke("speech_stop"); });
  document.body.appendChild(b);
}

/** Desktop only: the voice plays on this PC's speakers, and the phone has no such setting. */
export function setupSpeech(): void {
  if (isRemote()) return;
  void getTransport().listen("speech-notice", (payload: unknown) => {
    const n = payload as SpeechNotice;
    showToast(noticeText(n), { onClick: () => showView("settings-speech"), ttlMs: 12000 });
  });
  void getTransport().listen("speech-speaking", (payload: unknown) => {
    setStopSquare(!!(payload as { on?: boolean })?.on);
  });
  document.addEventListener("keydown", (e) => {
    if (stopKeyMatches(e)) void invoke("speech_stop");
  });
}
